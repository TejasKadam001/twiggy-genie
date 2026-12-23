import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createApp } from '../server/app.ts';
import { openScratchDb } from '../server/db/index.ts';
import type { Chat } from '../server/genie/llm.ts';
import type { TurnResult } from '../server/genie/state.ts';
import { createServices } from '../server/services/index.ts';

export type Json = Record<string, any>;
const JSON_TYPE = { 'content-type': 'application/json' };

/** The whole server, in process, on a fresh seeded database. */
export async function startTwiggy(options: { chat?: Chat | null } = {}) {
  const db = await openScratchDb();
  const services = createServices(db);
  const app = createApp(services, { chat: options.chat ?? null });

  async function evalToken(profile: Json): Promise<string> {
    const response = await app.request('/api/eval/token', { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(profile) });
    if (response.status !== 200) throw new Error(`eval token: ${response.status} ${await response.text()}`);
    return ((await response.json()) as { token: string }).token;
  }

  /** A real MCP client speaking Streamable HTTP. */
  async function mcp(token: string) {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
      fetch: (async (url: string | URL, init?: RequestInit) => app.fetch(new Request(url, init))) as typeof fetch,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }));
    const raw = async (name: string, args: Json = {}) => {
      const result = await client.callTool({ name, arguments: args });
      const text = (result.content as { text: string }[])[0]!.text;
      return { failed: result.isError === true, text, data: result.structuredContent as Json };
    };
    return {
      client,
      raw,
      async ok(name: string, args: Json = {}): Promise<Json> {
        const r = await raw(name, args);
        if (r.failed) throw new Error(`${name} failed: ${r.text}`);
        return r.data;
      },
      async refused(name: string, args: Json = {}): Promise<Json> {
        const r = await raw(name, args);
        if (!r.failed) throw new Error(`${name} should have been refused, got ${r.text.slice(0, 200)}`);
        return (JSON.parse(r.text) as { error: Json }).error;
      },
    };
  }
  const user = async (profile: Json) => mcp(await evalToken(profile));

  async function say(token: string, message: string): Promise<TurnResult> {
    const response = await app.request('/api/chat', { method: 'POST', headers: { ...JSON_TYPE, authorization: `Bearer ${token}` }, body: JSON.stringify({ message }) });
    const events = (await response.text()).split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)) as Json);
    const last = events.at(-1);
    if (last?.type !== 'done') throw new Error(`chat failed: ${JSON.stringify(last)}`);
    return last.result as TurnResult;
  }
  return { db, services, app, evalToken, mcp, user, say };
}
export type Twiggy = Awaited<ReturnType<typeof startTwiggy>>;
export const jsonHeaders = JSON_TYPE;
