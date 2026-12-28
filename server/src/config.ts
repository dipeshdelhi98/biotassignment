import { resolve } from 'node:path';
import { z } from 'zod';

const repoRoot = resolve(import.meta.dirname, '../..');

const EnvSchema = z.object({
  LLM_PROVIDER: z.enum(['mock', 'anthropic']).default('mock'),
  ANTHROPIC_MODEL: z.string().min(1).default('claude-opus-5-6'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_PATH: z.string().default('./data/workbench.sqlite'),
  ALLOWED_ORIGINS: z
    .string()
    .default(
      'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4000,http://127.0.0.1:4000',
    ),
  MAX_FILE_MB: z.coerce.number().positive().max(50).default(10),
  MAX_FILES_PER_UPLOAD: z.coerce.number().int().positive().max(25).default(10),
  MAX_DOCUMENT_CHARS: z.coerce.number().int().min(1000).default(400_000),
});

export interface Config {
  provider: 'mock' | 'anthropic';
  model: string;
  host: string;
  port: number;
  databasePath: string;
  allowedOrigins: string[];
  maxFileMb: number;
  maxFiles: number;
  maxDocumentChars: number;
  webDist: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(parsed.error)}`);
  }
  const e = parsed.data;
  return {
    provider: e.LLM_PROVIDER,
    model: e.ANTHROPIC_MODEL,
    host: e.HOST,
    port: e.PORT,
    databasePath: e.DATABASE_PATH === ':memory:' ? ':memory:' : resolve(repoRoot, e.DATABASE_PATH),
    allowedOrigins: e.ALLOWED_ORIGINS.split(',').map((o) => o.trim()).filter(Boolean),
    maxFileMb: e.MAX_FILE_MB,
    maxFiles: e.MAX_FILES_PER_UPLOAD,
    maxDocumentChars: e.MAX_DOCUMENT_CHARS,
    webDist: resolve(repoRoot, 'web/dist'),
  };
}
