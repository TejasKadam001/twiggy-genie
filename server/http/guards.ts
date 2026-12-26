import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import { config } from '../config.ts';
import { AppError } from '../errors.ts';
import type { Auth, Identity, TokenKind } from '../services/auth.ts';

export const SESSION_COOKIE = 'twiggy_session';
export type AppEnv = { Variables: { identity: Identity; token: string } };

const bearer = (c: Context): string | undefined => /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];

/** A browser sends cookies by itself, so a cookie request that changes something must come from our own page. */
function requireSameOrigin(c: Context): void {
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return;
  const origin = c.req.header('origin');
  if (!origin) throw new AppError('FORBIDDEN', 'Missing Origin header.');
  const host = new URL(origin).host;
  if (host !== c.req.header('host') && origin !== new URL(config.publicUrl).origin) throw new AppError('FORBIDDEN', 'Cross-origin request refused.');
}

/** Tokens given to outside assistants reach /mcp only. They cannot edit the profile or mint new tokens. */
export function requireUser(auth: Auth, allowed: TokenKind[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = bearer(c);
    const token = header ?? getCookie(c, SESSION_COOKIE);
    const identity = token ? await auth.authenticate(token) : null;
    if (!token || !identity) throw new AppError('UNAUTHENTICATED', 'A valid access token is required.');
    if (!allowed.includes(identity.kind)) throw new AppError('FORBIDDEN', 'This token cannot be used here.');
    if (!header) requireSameOrigin(c);
    c.set('identity', identity);
    c.set('token', token);
    await next();
  };
}

export const clientIp = (c: Context): string => {
  const known = (c.env as { clientIp?: string } | undefined)?.clientIp;
  if (known) return known;
  const forwarded = config.production ? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() : undefined;
  const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
  return forwarded || socket || 'local';
};

/** Token bucket per key, in memory. */
export function rateLimit(perMinute: number, keyOf: (c: Context<AppEnv>) => string): MiddlewareHandler<AppEnv> {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return async (c, next) => {
    const now = Date.now();
    if (buckets.size > 10_000) for (const [key, b] of buckets) if (now - b.at > 60_000) buckets.delete(key);
    const key = keyOf(c);
    const bucket = buckets.get(key) ?? { tokens: perMinute, at: now };
    bucket.tokens = Math.min(perMinute, bucket.tokens + ((now - bucket.at) / 60_000) * perMinute);
    bucket.at = now;
    buckets.set(key, bucket);
    if (bucket.tokens < 1) {
      c.header('Retry-After', '10');
      throw new AppError('RATE_LIMITED', 'Too many requests. Wait a few seconds.');
    }
    bucket.tokens -= 1;
    await next();
  };
}

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { throw new AppError('VALIDATION', 'The request body must be JSON.'); }
  return parse(schema, raw);
}

export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  throw new AppError('VALIDATION', `${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid'}`);
}
