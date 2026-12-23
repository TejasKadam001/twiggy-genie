/**
 * OAuth 2.1 for MCP clients that cannot take a pasted token: dynamic registration,
 * authorization code with mandatory PKCE (S256), public clients only.
 */
import { createHash } from 'node:crypto';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { config } from '../config.ts';
import { safeLabel } from '../domain/untrusted.ts';
import { AppError } from '../errors.ts';
import { digest, newId, newSecret } from '../ids.ts';
import type { Services } from '../services/index.ts';
import { body, clientIp, parse, rateLimit, requireUser, type AppEnv } from './guards.ts';

function redirectAllowed(raw: string): boolean {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  if (url.hash) return false;
  if (url.protocol === 'https:') return true;
  if (url.protocol === 'http:') return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !['javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:'].includes(url.protocol);
}

const authorizeInput = z.object({
  client_id: z.string().max(60),
  redirect_uri: z.string().max(500),
  response_type: z.literal('code'),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/, 'must be a base64url SHA-256 digest'),
  code_challenge_method: z.literal('S256'),
  state: z.string().max(1000).optional(),
});

export function oauthRoutes(s: Services) {
  const app = new Hono<AppEnv>();
  const issuer = config.publicUrl;
  app.use('/.well-known/*', cors());
  app.use('/oauth/*', cors());

  const resource = { resource: `${issuer}/mcp`, authorization_servers: [issuer], bearer_methods_supported: ['header'], resource_name: 'Twiggy' };
  app.get('/.well-known/oauth-protected-resource', (c) => c.json(resource));
  app.get('/.well-known/oauth-protected-resource/mcp', (c) => c.json(resource));
  app.get('/.well-known/oauth-authorization-server', (c) => c.json({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    registration_endpoint: `${issuer}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
  }));

  app.post('/oauth/register', rateLimit(20, clientIp), async (c) => {
    const input = await body(c, z.object({ client_name: z.string().max(200).optional(), redirect_uris: z.array(z.string().max(500)).min(1).max(10) }));
    if (!input.redirect_uris.every(redirectAllowed)) return c.json({ error: 'invalid_redirect_uri' }, 400);
    const id = newId('cli');
    const name = safeLabel(input.client_name ?? '', 60) || 'MCP client';
    await s.db.query('insert into oauth_clients (id, name, redirect_uris) values ($1,$2,$3)', [id, name, input.redirect_uris]);
    return c.json({ client_id: id, client_name: name, redirect_uris: input.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code'], response_types: ['code'] }, 201);
  });

  /** Never redirects to an address that was not registered. */
  async function checkRequest(raw: unknown) {
    const input = parse(authorizeInput, raw);
    const [client] = await s.db.query<{ name: string; redirect_uris: string[] }>('select name, redirect_uris from oauth_clients where id = $1', [input.client_id]);
    if (!client?.redirect_uris.includes(input.redirect_uri)) throw new AppError('VALIDATION', 'Unknown client or redirect address.');
    return { input, client };
  }

  app.get('/oauth/authorize', async (c) => {
    await checkRequest(c.req.query());
    return c.redirect(`/consent?${new URL(c.req.url).searchParams}`);
  });
  app.get('/api/oauth/request', async (c) => {
    const { input, client } = await checkRequest(c.req.query());
    return c.json({ client_name: client.name, redirect_host: new URL(input.redirect_uri).host || new URL(input.redirect_uri).protocol });
  });
  app.post('/api/oauth/approve', requireUser(s.auth, ['session']), async (c) => {
    const { input } = await checkRequest(await body(c, z.record(z.string(), z.unknown())));
    const code = newSecret('twc');
    await s.db.query(
      'insert into oauth_codes (digest, client_id, user_id, redirect_uri, code_challenge, expires_at) values ($1,$2,$3,$4,$5,$6)',
      [digest(code), input.client_id, c.var.identity.userId, input.redirect_uri, input.code_challenge, new Date(Date.now() + 60_000)]);
    const target = new URL(input.redirect_uri);
    target.searchParams.set('code', code);
    if (input.state) target.searchParams.set('state', input.state);
    return c.json({ redirect: target.toString() });
  });

  app.post('/oauth/token', rateLimit(60, clientIp), async (c) => {
    const form = await c.req.parseBody();
    const field = (name: string) => (typeof form[name] === 'string' ? form[name] : '');
    if (field('grant_type') !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400);
    // Marked used in the same statement that reads it, so a code can be redeemed once.
    const [code] = await s.db.query<{ client_id: string; user_id: string; redirect_uri: string; code_challenge: string; name: string }>(
      `update oauth_codes oc set used_at = now() from oauth_clients cl
       where oc.digest = $1 and oc.used_at is null and oc.expires_at > now() and cl.id = oc.client_id
       returning oc.client_id, oc.user_id, oc.redirect_uri, oc.code_challenge, cl.name`, [digest(field('code'))]);
    const challenge = createHash('sha256').update(field('code_verifier')).digest('base64url');
    if (!code || code.client_id !== field('client_id') || code.redirect_uri !== field('redirect_uri') || code.code_challenge !== challenge) {
      return c.json({ error: 'invalid_grant' }, 400);
    }
    const issued = await s.auth.issueToken(code.user_id, 'oauth', code.name);
    c.header('Cache-Control', 'no-store');
    return c.json({ access_token: issued.token, token_type: 'Bearer', expires_in: Math.floor((Date.parse(issued.expires_at) - Date.now()) / 1000) });
  });

  return app;
}
