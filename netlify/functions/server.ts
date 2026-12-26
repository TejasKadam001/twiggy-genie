import '../environment.ts';
import { getConnectionString } from '@netlify/database';
import type { Config, Context } from '@netlify/functions';
import type { createApp } from '../../server/app.ts';

type App = ReturnType<typeof createApp>;
let starting: Promise<App> | null = null;

/** Netlify hands over the database address with each request and may change it, so it is passed as a function. */
async function start(): Promise<App> {
  const [{ createApp }, { openDb }, { createServices }] = await Promise.all([
    import('../../server/app.ts'), import('../../server/db/index.ts'), import('../../server/services/index.ts'),
  ]);
  return createApp(createServices(await openDb({ url: getConnectionString })));
}

/** The whole server as one function. No timer runs here: every read moves due orders forward by itself. */
export default async function handler(request: Request, context: Context): Promise<Response> {
  starting ??= start().catch((error: unknown) => { starting = null; throw error; });
  const app = await starting;
  return app.fetch(request, { clientIp: context.ip });
}

export const config: Config = {
  path: ['/api/*', '/mcp', '/oauth/*', '/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/healthz'],
};
