import 'dotenv/config';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().default(4000),
  APP_ORIGIN: z.string().default('http://localhost:5173'),
  APP_NAME: z.string().default('YNK'),

  DATABASE_URL: z.string().default('postgres://ynk:ynk@127.0.0.1:55432/ynk'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),

  S3_ENDPOINT: z.string().default('http://127.0.0.1:59000'),
  S3_PUBLIC_ENDPOINT: z.string().default('/storage'),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().default('ynk-files'),
  S3_ACCESS_KEY: z.string().default('ynk-local-admin'),
  S3_SECRET_KEY: z.string().default('ynk-local-secret'),
  S3_USE_SSL: z.string().default('false'),

  JWT_SECRET: z.string().default('dev-only-insecure-secret-change-me'),
  JWT_ACCESS_TTL: z.coerce.number().default(900),
  JWT_REFRESH_TTL: z.coerce.number().default(2592000),

  YNK_BOOTSTRAP_EMAIL: z.string().default('owner@ynk.local'),
  YNK_DEVELOPER_USER_ID: z.string().uuid().optional(),
  YNK_BOOTSTRAP_PASSWORD: z.string().default('ChangeMe123!'),
  YNK_BOOTSTRAP_WORKSPACE: z.string().default('YNK HQ'),

  OLLAMA_URL: z.string().default('http://127.0.0.1:11434'),
  OLLAMA_CHAT_MODEL: z.string().default('llama3.1:8b'),
  OLLAMA_EMBED_MODEL: z.string().default('nomic-embed-text'),
  AI_EMBED_DIM: z.coerce.number().default(768),
  OLLAMA_TEMPERATURE: z.coerce.number().default(0.2),
  OPENAI_API_KEY: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),

  WHISPER_URL: z.string().default('http://127.0.0.1:58000'),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_SECURE: z.string().default('false'),
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  MAIL_FROM: z.string().default('YNK <ynk@localhost>'),
  VAPID_PUBLIC_KEY: z.string().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  VAPID_SUBJECT: z.string().optional(),

  BACKUP_DIR: z.string().default('./data/backups'),
  LOG_LEVEL: z.string().default('info'),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().default(600),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
  TURN_URL: z.string().default('turn:localhost:53478'),
  TURN_USERNAME: z.string().default('ynk'),
  TURN_PASSWORD: z.string().default('ynk'),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

// Refuse to start in production with a guessable signing secret: anyone who knows it can forge logins.
if (env.NODE_ENV === 'production') {
  const weak = /change-?me|dev-only|insecure|example|secret$|password/i.test(env.JWT_SECRET) || env.JWT_SECRET.length < 32;
  if (weak) {
    console.error(
      '\nFATAL: JWT_SECRET is missing, too short, or still a placeholder.\n' +
      '  Put a long random value in .env, for example generated with:\n' +
      '    PowerShell:  -join ((48..57)+(97..122) | Get-Random -Count 64 | % {[char]$_})\n' +
      '    Linux/Mac:   openssl rand -hex 48\n',
    );
    process.exit(1);
  }
}
export const isProd = env.NODE_ENV === 'production';
export const allowedOrigins = env.APP_ORIGIN.split(',').map((o) => o.trim()).filter(Boolean);
