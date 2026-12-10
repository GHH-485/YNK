import { Worker, Job } from 'bullmq';
import { env } from '../env';
import { one, q } from '../db';
import { Q, getQueue } from '../queues';
import { dispatchTrigger } from '../lib/automation';
import { processDueRecurrences, spawnOccurrence } from '../lib/recurrence';
import { runDailyTasks } from '../lib/dailyTasks';
import { notify } from '../lib/activity';
import { assertPublicHttpUrl } from '../lib/security';
import { indexEntity, answerWithRag, chat, getAiConfig, parseJsonLoose } from '../services/ai';
import { getObjectBuffer, putObject } from '../services/storage';
import { transcribe } from '../services/whisper';
import { fetchInbox, sendMail } from '../services/mail';
import { publish } from '../redis';
import { sendWorkspacePush } from '../services/push';

const connection = (() => {
  const url = new URL(env.REDIS_URL);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    password: url.password || undefined,
    db: Number(url.pathname.replace('/', '') || 0),
    maxRetriesPerRequest: null as null,
  };
})();

function worker(name: string, handler: (job: Job) => Promise<unknown>) {
  const w = new Worker(name, handler, { connection, concurrency: 4 });
  w.on('failed', (job, err) => console.error(`[worker:${name}] ${job?.name} failed:`, err.message));
  w.on('error', (err) => {
    if (!String(err.message).includes('ECONNREFUSED')) console.warn(`[worker:${name}]`, err.message);
  });
  return w;
}

const workers: Worker[] = [];

export function startWorkers(): void {
  workers.push(worker(Q.notifications, async (job) => {
    if (job.name === 'web-push') await sendWorkspacePush(job.data.workspaceId, job.data.targets);
  }));

  // ── Automations ───────────────────────────────────────────────────────────
  workers.push(
    worker(Q.automation, async (job) => {
      if (job.name === 'dispatch') {
        return dispatchTrigger(job.data as any);
      }
      return null;
    }),
  );

  // ── Recurring scan + due-date reminders (repeatable) ─────────────────────
  workers.push(
    worker(Q.recurring, async (job) => {
      if (job.name === 'scan') {
        const recurring = await processDueRecurrences();
        return recurring + await runDailyTasks();
      }
      if (job.name === 'spawn') return spawnOccurrence(Number(job.data.taskId));
      if (job.name === 'reminders') {
        const due = await q<any>(
          `SELECT id, workspace_id, title, due_date,
                  (SELECT array_agg(user_id) FROM task_assignees WHERE task_id=t.id) AS assignees
           FROM tasks t
           WHERE deleted_at IS NULL AND completed_at IS NULL AND due_date IS NOT NULL
             AND due_date BETWEEN now() AND now() + interval '2 hours'
             AND NOT EXISTS (
               SELECT 1 FROM notifications n
               WHERE n.entity_type='task' AND n.entity_id=t.id::text AND n.kind='due_soon'
                 AND n.created_at > now() - interval '12 hours')`,
        );
        for (const task of due) {
          await notify({
            workspaceId: task.workspace_id,
            userIds: task.assignees ?? [],
            kind: 'due_soon',
            title: `Due soon: ${task.title}`,
            entityType: 'task',
            entityId: task.id,
            important: true,
          });
        }
        return due.length;
      }
      return null;
    }),
  );

  // ── AI jobs: indexing, field generation, RAG, summaries ──────────────────
  workers.push(
    worker(Q.ai, async (job) => {
      if (job.name === 'index') {
        const { workspaceId, entityType, entityId, text } = job.data;
        return indexEntity({ workspaceId, entityType, entityId, text });
      }
      if (job.name === 'ask') {
        const { workspaceId, question, history, userId } = job.data;
        const result = await answerWithRag(workspaceId, question, history ?? [], userId);
        if (job.data.threadId) {
          await q(
            `INSERT INTO ai_messages (thread_id, role, content, citations) VALUES ($1,'assistant',$2,$3)`,
            [job.data.threadId, result.answer, JSON.stringify(result.sources)],
          );
        }
        return result;
      }
      if (job.name === 'field') {
        const { fieldId, taskId } = job.data;
        const field = await one<any>('SELECT * FROM custom_field_defs WHERE id=$1', [fieldId]);
        const task = await one<any>('SELECT * FROM tasks WHERE id=$1', [taskId]);
        if (!field || !task) return null;
        const config = await getAiConfig(task.workspace_id);
        const output = await chat(config, [
          { role: 'system', content: field.ai_prompt ?? `You are a precise project analyst. Field type: ${field.field_type}. Reply with plain text only.` },
          {
            role: 'user',
            content: `Title: ${task.title}\nDescription: ${task.description_text ?? ''}\nPriority: ${task.priority}\nDue: ${task.due_date ?? 'none'}`,
          },
        ]);
        await q(
          `INSERT INTO custom_field_values (task_id, field_id, value, text_value)
           VALUES ($1,$2,$3,$4)
           ON CONFLICT (task_id, field_id) DO UPDATE SET value=EXCLUDED.value, text_value=EXCLUDED.text_value, updated_at=now()`,
          [taskId, fieldId, JSON.stringify(output), output],
        );
        await q(`UPDATE ai_field_jobs SET status='success', output=$1 WHERE field_id=$2 AND task_id=$3`, [
          JSON.stringify({ output }), fieldId, taskId,
        ]);
        return output;
      }
      if (job.name === 'exec_summary') {
        const { workspaceId, payload } = job.data;
        const config = await getAiConfig(workspaceId);
        return chat(config, [
          { role: 'system', content: 'You are an executive project analyst. Summarise health, risks and blockers in 4 short bullets. Be specific and factual.' },
          { role: 'user', content: JSON.stringify(payload).slice(0, 6000) },
        ]);
      }
      if (job.name === 'triage') {
        const { workspaceId, taskId } = job.data;
        const config = await getAiConfig(workspaceId);
        const task = await one<any>('SELECT * FROM tasks WHERE id=$1', [taskId]);
        if (!task) return null;
        const raw = await chat(
          config,
          [
            { role: 'system', content: 'You triage tasks. Return JSON only: {"priority":"urgent|high|normal|low","assigneeId":"uuid or null","reason":"short"}' },
            { role: 'user', content: `Task: ${task.title}\n${task.description_text ?? ''}` },
          ],
          { json: true },
        );
        const parsed = parseJsonLoose<any>(raw);
        if (parsed?.priority) {
          await q('UPDATE tasks SET priority=$1 WHERE id=$2', [parsed.priority, taskId]);
        }
        return parsed;
      }
      return null;
    }),
  );

  // ── Transcription pipeline ────────────────────────────────────────────────
  workers.push(
    worker(Q.transcription, async (job) => {
      const { transcriptionId } = job.data;
      const row = await one<any>('SELECT * FROM transcriptions WHERE id=$1', [transcriptionId]);
      if (!row) return null;
      await q(`UPDATE transcriptions SET status='running' WHERE id=$1`, [transcriptionId]);
      try {
        const attachment = await one<any>(
          `SELECT storage_key, mime_type FROM attachments
           WHERE entity_type=$1 AND entity_id=$2 AND deleted_at IS NULL
           ORDER BY created_at DESC LIMIT 1`,
          [row.entity_type, row.entity_id],
        );
        if (!attachment) throw new Error('No media attachment found to transcribe');
        const buffer = await getObjectBuffer(attachment.storage_key);
        const result = await transcribe(buffer, `audio-${transcriptionId}`, { language: row.language });
        await q(
          `UPDATE transcriptions SET status='success', text=$1, segments=$2, duration_seconds=$3, model=$4
           WHERE id=$5`,
          [result.text, JSON.stringify(result.segments), result.duration ?? null, result.model ?? 'faster-whisper', transcriptionId],
        );

        // Action items → tasks, summary → comment (local LLM)
        if (row.workspace_id) {
          const config = await getAiConfig(row.workspace_id);
          const analysis = await chat(
            config,
            [
              { role: 'system', content: 'Extract action items from a transcript. Reply JSON only: {"summary":"2 sentences","actionItems":[{"title":"...","owner":"name or null"}]}' },
              { role: 'user', content: result.text.slice(0, 12_000) },
            ],
            { json: true },
          );
          const parsed = parseJsonLoose<any>(analysis);
          if (parsed) {
            await q(
              `INSERT INTO transcriptions (workspace_id, entity_type, entity_id, text, status, speaker_map)
               VALUES ($1,$2,$3,$4,'success',$5)`,
              [row.workspace_id, row.entity_type, row.entity_id, JSON.stringify(parsed), JSON.stringify({ speakers: result.segments?.[0]?.speaker ?? null })],
            );
          }
        }
        await publish(`workspace:${row.workspace_id}`, { type: 'transcription.ready', entityId: row.entity_id });
        return result.text.slice(0, 500);
      } catch (err) {
        await q(`UPDATE transcriptions SET status='failed' WHERE id=$1`, [transcriptionId]);
        throw err;
      }
    }),
  );

  // ── Outbound webhooks ─────────────────────────────────────────────────────
  workers.push(
    worker(Q.webhooks, async (job) => {
      const { url, payload, secret, workspaceId } = job.data;
      if (!url) return null;
      const body = JSON.stringify({ event: job.data.event, payload, sentAt: new Date().toISOString() });
      const crypto = await import('node:crypto');
      const signature = secret
        ? crypto.createHmac('sha256', String(secret)).update(body).digest('hex')
        : '';
      // Re-check at delivery time: DNS can change after a webhook was saved (SSRF / DNS rebinding).
      await assertPublicHttpUrl(String(url));
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'YNK-Webhook/1.0',
          ...(signature ? { 'x-ynk-signature': signature } : {}),
        },
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
      await q(
        `UPDATE webhooks SET last_status=$1, last_fired_at=now() WHERE workspace_id=$2 AND url=$3`,
        [res.status, workspaceId, url],
      );
      if (!res.ok) throw new Error(`Webhook ${res.status}`);
      return res.status;
    }),
  );

  // ── Email (outbound + IMAP ingestion) ─────────────────────────────────────
  workers.push(
    worker(Q.email, async (job) => {
      if (job.name === 'send') {
        return sendMail(job.data as any);
      }
      if (job.name === 'poll') {
        const accounts = await q<any>('SELECT * FROM email_accounts WHERE active');
        let ingested = 0;
        for (const account of accounts) {
          try {
            const messages = await fetchInbox(account);
            for (const msg of messages) {
              const taskId = (msg.subject?.match(/YNK-(\d+)/i) ?? [])[1] ?? null;
              await q(
                `INSERT INTO email_messages
                  (account_id, workspace_id, message_id, thread_key, direction, from_addr, to_addrs,
                   subject, body_text, task_id)
                 VALUES ($1,$2,$3,$4,'inbound',$5,$6,$7,$8,$9)`,
                [
                  account.id, account.workspace_id, msg.messageId, msg.subject,
                  msg.from ?? 'unknown', msg.to ?? [], msg.subject ?? '(no subject)',
                  (msg.text ?? '').slice(0, 100_000), taskId,
                ],
              );
              if (taskId) {
                await q(
                  `INSERT INTO comments (workspace_id, entity_type, entity_id, body, body_text)
                   VALUES ($1,'task',$2,$3,$4)`,
                  [
                    account.workspace_id, String(taskId),
                    JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `📧 ${msg.subject}\n\n${msg.text}` }] }] }),
                    `📧 ${msg.subject}`,
                  ],
                );
              }
              ingested += 1;
            }
          } catch (err) {
            console.warn('[email] poll failed for', account.address, (err as Error).message);
          }
        }
        return ingested;
      }
      return null;
    }),
  );

  // Repeatable schedules
  const recurring = getQueue(Q.recurring);
  recurring.add('scan', {}, { repeat: { pattern: '* * * * *' }, jobId: 'recurring-scan' }).catch(() => {});
  recurring.add('reminders', {}, { repeat: { pattern: '*/10 * * * *' }, jobId: 'due-reminders' }).catch(() => {});
  getQueue(Q.email).add('poll', {}, { repeat: { pattern: '*/5 * * * *' }, jobId: 'imap-poll' }).catch(() => {});

  console.log(`[workers] started ${workers.length} workers`);
}

export async function stopWorkers(): Promise<void> {
  await Promise.all(workers.map((w) => w.close().catch(() => undefined)));
}
