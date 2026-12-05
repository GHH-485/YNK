#!/usr/bin/env node
// Applies the YNK schema to a fresh or existing database.
// Usage: DATABASE_URL=postgres://... node scripts/apply-schema.mjs
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const dir = path.resolve('infra/postgres/init');
const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
const client = new Client({ connectionString: url });

try {
  await client.connect();
  for (const file of files) {
    const sql = await readFile(path.join(dir, file), 'utf8');
    process.stdout.write(`→ ${file} ... `);
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    console.log('ok');
  }
  console.log('Schema applied.');
} catch (err) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('\nSchema failed:', err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
