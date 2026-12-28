import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AnthropicProvider } from './analysis/anthropicProvider.ts';
import { MockProvider } from './analysis/mockProvider.ts';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { openDatabase } from './db.ts';
import { closeOcr } from './documents/extract.ts';

const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);
// An empty value copied from .env.example would hide other credential sources.
if (process.env.ANTHROPIC_API_KEY === '') delete process.env.ANTHROPIC_API_KEY;

const config = loadConfig();
const db = openDatabase(config.databasePath);
const provider = config.provider === 'anthropic' ? new AnthropicProvider(config.model) : new MockProvider();

const server = createApp(config, db, provider).listen(config.port, config.host, (error) => {
  if (error) throw error;
  console.log(`API on http://${config.host}:${config.port} using provider "${provider.name}"`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(async () => {
      await closeOcr();
      db.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
