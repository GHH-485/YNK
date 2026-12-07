import { escapeHtml, safeHttpUrl } from '../lib/security';
import nodemailer, { Transporter } from 'nodemailer';
import { env } from '../env';

let transporter: Transporter | null = null;

export function mailConfigured(): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_USER);
}

export function getTransport(): Transporter | null {
  if (!mailConfigured()) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_SECURE === 'true',
      auth: { user: env.SMTP_USER!, pass: env.SMTP_PASSWORD ?? '' },
      tls: { rejectUnauthorized: false },
    });
  }
  return transporter;
}

export async function sendMail(options: {
  to: string;
  subject: string;
  text: string;
  html?: string;
}): Promise<boolean> {
  const transport = getTransport();
  if (!transport) {
    console.log('[mail] SMTP not configured, skipping:', options.subject);
    return false;
  }
  await transport.sendMail({
    from: env.MAIL_FROM,
    to: options.to,
    subject: options.subject,
    text: options.text,
    html: options.html ?? `<div style="font-family:Inter,sans-serif;font-size:14px">${escapeHtml(options.text).replace(/\n/g, '<br/>')}</div>`,
  });
  return true;
}

export function brandedEmail(title: string, body: string, cta?: { label: string; url: string }): string {
  return `<!doctype html><html><body style="margin:0;background:#0b0b12;padding:32px;font-family:Inter,Segoe UI,sans-serif">
  <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <table width="560" style="background:#14141f;border:1px solid #23233a;border-radius:16px;overflow:hidden">
      <tr><td style="padding:24px 28px;border-bottom:1px solid #23233a">
        <span style="font-weight:700;letter-spacing:.18em;color:#8b8bff;font-size:13px">YNK</span>
      </td></tr>
      <tr><td style="padding:28px">
        <h1 style="margin:0 0 12px;font-size:19px;color:#f4f4ff">${escapeHtml(title)}</h1>
        <div style="color:#a9a9c0;font-size:14px;line-height:1.65">${escapeHtml(body).replace(/\n/g, '<br/>')}</div>
        ${cta ? `<p style="margin:24px 0 0"><a href="${escapeHtml(safeHttpUrl(cta.url) ?? '#')}" style="background:#6366f1;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-size:14px">${escapeHtml(cta.label)}</a></p>` : ''}
      </td></tr>
      <tr><td style="padding:16px 28px;color:#5b5b78;font-size:11px">Sent by your self-hosted YNK workspace.</td></tr>
    </table>
  </td></tr></table></body></html>`;
}

/** Poll one IMAP account and return new messages (used by the email worker). */
export async function fetchInbox(account: {
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  username: string;
  password_enc: string;
}): Promise<Array<{ messageId?: string; from?: string; to?: string[]; subject?: string; text?: string; html?: string; date?: Date }>> {
  // imapflow is ESM-only; load lazily from CommonJS.
  const { ImapFlow } = (await import('imapflow' as any)) as any;
  const client = new ImapFlow({
    host: account.imap_host,
    port: account.imap_port,
    secure: account.imap_secure,
    auth: { user: account.username, pass: account.password_enc },
    logger: false,
  });
  const out: any[] = [];
  await client.connect();
  try {
    const lock = await client.getMailboxLock('INBOX');
    try {
      for await (const msg of client.fetch({ seen: false }, { envelope: true, source: true })) {
        const source = msg.source?.toString('utf8') ?? '';
        out.push({
          messageId: msg.envelope?.messageId,
          from: msg.envelope?.from?.[0]?.address,
          to: (msg.envelope?.to ?? []).map((t: any) => t.address),
          subject: msg.envelope?.subject,
          text: source,
          date: msg.envelope?.date,
        });
        if (out.length >= 20) break;
      }
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
  return out;
}
