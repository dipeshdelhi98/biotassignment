import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AnalysisProvider } from '../src/analysis/provider.ts';
import { createApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { openDatabase } from '../src/db.ts';

export const samplePath = (name: string): string => resolve(import.meta.dirname, '../../samples', name);
export const sample = (name: string): Buffer => readFileSync(samplePath(name));

export function testApp(provider: AnalysisProvider, env: Record<string, string> = {}) {
  const config = loadConfig({ DATABASE_PATH: ':memory:', ...env });
  return createApp(config, openDatabase(config.databasePath), provider);
}
