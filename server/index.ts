import { serve } from '@hono/node-server';
import { createApp } from './app.ts';
import { config } from './config.ts';
import { openDb } from './db/index.ts';
import { createServices } from './services/index.ts';

const db = await openDb(config.databaseUrl ? { url: config.databaseUrl } : { dataDir: config.dataDir });
const services = createServices(db);
const app = createApp(services);
const stopSimulator = services.orders.startSimulator();
const server = serve({ fetch: app.fetch, port: config.port }, ({ port }) => {
  console.log(`Twiggy is listening on port ${port} (${config.databaseUrl ? 'Postgres' : 'embedded Postgres'}). MCP endpoint: ${config.publicUrl}/mcp`);
});

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), 10_000).unref(); // never hang a deploy
  stopSimulator();
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
