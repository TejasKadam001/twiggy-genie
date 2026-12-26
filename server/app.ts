import { readFile } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, setCookie } from 'hono/cookie';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { subscribe, type LiveEvent } from './bus.ts';
import { config } from './config.ts';
import { AppError } from './errors.ts';
import type { Chat } from './genie/llm.ts';
import { createGenie } from './genie/runtime.ts';
import type { GenieEvent } from './genie/state.ts';
import { body, clientIp, parse, rateLimit, requireUser, SESSION_COOKIE, type AppEnv } from './http/guards.ts';
import { evalProfileInput, guestInput, logInInput, profileInput, signUpInput } from './http/inputs.ts';
import { oauthRoutes } from './http/oauth.ts';
import { input } from './mcp/schemas.ts';
import { handleMcp } from './mcp/server.ts';
import type { Services } from './services/index.ts';

export function createApp(s: Services, options: { chat?: Chat | null } = {}) {
  const app = new Hono<AppEnv>();
  const genie = createGenie(s, async (url, init) => app.fetch(new Request(url, init)), options.chat);

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"], objectSrc: ["'none'"],
    },
  }));
  app.use(bodyLimit({ maxSize: 64 * 1024, onError: () => { throw new AppError('VALIDATION', 'The request is too large.'); } }));
  app.onError((error, c) => {
    if (error instanceof AppError) return c.json(error.toJSON(), error.status as 400);
    console.error(error);
    return c.json({ error: { code: 'INTERNAL', message: 'Something went wrong. Try again.' } }, 500);
  });

  app.get('/healthz', async (c) => {
    await s.db.query('select 1');
    return c.json({ ok: true, genie: genie.brain });
  });

  // MCP
  app.use('/mcp', cors({ origin: '*', allowHeaders: ['authorization', 'content-type', 'mcp-protocol-version', 'mcp-session-id', 'accept'], exposeHeaders: ['www-authenticate', 'mcp-session-id'] }));
  app.use('/mcp', async (c, next) => {
    const token = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1];
    const identity = token ? await s.auth.authenticate(token) : null;
    if (!identity || !token) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${config.publicUrl}/.well-known/oauth-protected-resource"`);
      return c.json({ error: { code: 'UNAUTHENTICATED', message: 'Send a bearer token. See POST /api/eval/token or the Connect page.' } }, 401);
    }
    c.set('identity', identity);
    c.set('token', token);
    await next();
  });
  app.post('/mcp', rateLimit(600, (c) => c.var.identity.userId), (c) => handleMcp(s, c.var.identity.userId, c.req.raw));
  // Stateless server: there is no session to stream from or to delete.
  app.all('/mcp', (c) => { c.header('Allow', 'POST'); return c.json({ error: { code: 'VALIDATION', message: 'Use POST.' } }, 405); });
  app.route('/', oauthRoutes(s));

  // Accounts
  app.post('/api/eval/token', rateLimit(240, clientIp), async (c) => {
    if (!config.evalTokensEnabled) throw new AppError('NOT_FOUND', 'Evaluation tokens are switched off.');
    const profile = await body(c, evalProfileInput);
    const { token, expires_at } = await s.auth.createEvalUser({ name: 'Eval user', ...profile });
    return c.json({ token, expires_at });
  });
  const session = (c: Parameters<typeof setCookie>[0], token: string) => setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true, sameSite: 'Lax', path: '/', secure: config.publicUrl.startsWith('https:'), maxAge: 14 * 86_400,
  });
  app.post('/api/auth/signup', rateLimit(20, clientIp), async (c) => {
    const data = await body(c, signUpInput);
    session(c, (await s.auth.signUp(data.email, data.password, data.profile)).token);
    return c.json({ ok: true }, 201);
  });
  // A guest gets a real account with no password, so visitors can try everything without filling in a form.
  app.post('/api/auth/demo', rateLimit(20, clientIp), async (c) => {
    session(c, (await s.auth.createEvalUser({ name: 'Guest', diet: 'veg', allergens: ['peanut'], budget: 600, city: 'Bengaluru' }, 'session')).token);
    return c.json({ ok: true }, 201);
  });
  app.post('/api/auth/login', rateLimit(20, clientIp), async (c) => {
    const data = await body(c, logInInput);
    session(c, (await s.auth.logIn(data.email, data.password)).token);
    return c.json({ ok: true });
  });

  const user = requireUser(s.auth, ['session', 'eval']);
  const accountOnly = requireUser(s.auth, ['session']);

  app.post('/api/auth/logout', accountOnly, async (c) => {
    await s.auth.revokeToken(c.var.identity.userId, c.var.identity.tokenId);
    deleteCookie(c, SESSION_COOKIE, { path: '/' });
    return c.json({ ok: true });
  });
  app.get('/api/me', user, async (c) => {
    const { user_id: _, ...profile } = await s.auth.profile(c.var.identity.userId);
    return c.json({ profile, genie: genie.brain, live: !config.serverless, mcp_url: `${config.publicUrl}/mcp` });
  });
  app.put('/api/me', accountOnly, async (c) => {
    const { user_id: _, ...profile } = await s.auth.updateProfile(c.var.identity.userId, await body(c, profileInput));
    return c.json({ profile });
  });
  app.get('/api/tokens', accountOnly, async (c) => c.json({ tokens: await s.auth.listTokens(c.var.identity.userId) }));
  app.post('/api/tokens', accountOnly, async (c) => {
    const { label } = await body(c, z.object({ label: z.string().trim().min(1).max(60) }));
    return c.json(await s.auth.issueToken(c.var.identity.userId, 'mcp', label), 201);
  });
  app.delete('/api/tokens/:id', accountOnly, async (c) => {
    await s.auth.revokeToken(c.var.identity.userId, c.req.param('id'));
    return c.json({ ok: true });
  });

  // Commerce. Same services and rules as the MCP tools.
  app.post('/api/restaurants/search', user, async (c) => c.json(await s.catalogue.search(await s.auth.profile(c.var.identity.userId), await body(c, input.search))));
  app.get('/api/restaurants/:id/menu', user, async (c) => c.json(await s.catalogue.menu(await s.auth.profile(c.var.identity.userId), c.req.param('id'))));
  app.get('/api/cart', user, async (c) => c.json(await s.cart.view(c.var.identity.userId)));
  app.post('/api/cart/items', user, async (c) => {
    const item = await body(c, input.add);
    return c.json(await s.cart.add(c.var.identity.userId, item.dish_id, item.quantity, { replaceCart: item.replace_cart, excludeAllergens: item.exclude_allergens }));
  });
  app.patch('/api/cart/items/:id', user, async (c) => {
    const { quantity, line_id } = await body(c, z.object({ quantity: z.number().int().min(0).max(50), line_id: z.number().int().optional() }));
    return c.json(await s.cart.setQuantity(c.var.identity.userId, c.req.param('id'), quantity, { lineId: line_id }));
  });
  app.delete('/api/cart', user, async (c) => c.json(await s.cart.clear(c.var.identity.userId)));
  app.post('/api/orders/preview', user, async (c) => c.json(await s.checkout.preview(c.var.identity.userId)));
  app.post('/api/orders', user, async (c) => {
    const { confirmation_id } = await body(c, input.place);
    const orderId = await s.checkout.place(c.var.identity.userId, confirmation_id);
    return c.json(await s.orders.track(c.var.identity.userId, orderId), 201);
  });
  app.get('/api/orders', user, async (c) => c.json({ orders: await s.orders.list(c.var.identity.userId) }));
  app.get('/api/orders/:id', user, async (c) => c.json(await s.orders.track(c.var.identity.userId, c.req.param('id'))));
  app.post('/api/orders/:id/cancel', user, async (c) => c.json(await s.orders.cancel(c.var.identity.userId, c.req.param('id'))));
  app.get('/api/suggestions', user, async (c) => c.json(await s.taste.suggest(await s.auth.profile(c.var.identity.userId))));

  // Genie
  app.get('/api/chat', user, async (c) => c.json({ messages: await genie.history(c.var.identity.userId) }));
  app.delete('/api/chat', user, async (c) => { await genie.startOver(c.var.identity.userId); return c.json({ ok: true }); });
  app.post('/api/chat', user, rateLimit(120, (c) => c.var.identity.userId), async (c) => {
    const { message } = await body(c, z.object({ message: z.string().trim().min(1).max(1000) }));
    const { identity, token } = c.var;
    return streamSSE(c, async (stream) => {
      // Writes are chained so that events arrive in the order they happened.
      let queue = Promise.resolve();
      const send = (event: GenieEvent) => { queue = queue.then(() => stream.writeSSE({ data: JSON.stringify(event) })); };
      try {
        await genie.respond(identity.userId, token, message, send);
      } catch (error) {
        if (!(error instanceof AppError)) console.error('chat', error);
        send({ type: 'error', message: error instanceof AppError ? error.message : 'Genie could not answer. Try again.' });
      }
      await queue;
    });
  });

  /** Live cart and order updates, from any client of this account. */
  app.get('/api/events', user, (c) => config.serverless ? c.body(null, 204) : streamSSE(c, async (stream) => {
    const pending: LiveEvent[] = [];
    let wake = () => {};
    const stop = subscribe(c.var.identity.userId, (event) => { pending.push(event); wake(); });
    stream.onAbort(() => { stop(); wake(); });
    await stream.writeSSE({ event: 'ready', data: '{}' });
    while (!stream.aborted) {
      for (let event = pending.shift(); event; event = pending.shift()) await stream.writeSSE({ data: JSON.stringify(event) });
      await new Promise<void>((resolve) => { const beat = setTimeout(resolve, 20_000); wake = () => { clearTimeout(beat); resolve(); }; });
      if (pending.length === 0 && !stream.aborted) await stream.writeSSE({ event: 'ping', data: '{}' });
    }
    stop();
  }));

  // Group orders
  app.post('/api/group', user, async (c) => {
    const { code } = await s.groups.start(c.var.identity.userId);
    return c.json({ code, url: `${config.publicUrl}/g/${code}` });
  });
  const guestLimit = rateLimit(120, clientIp);
  const guestToken = (c: { req: { header: (n: string) => string | undefined } }) => c.req.header('x-guest-token') ?? '';
  app.get('/api/group/:code', guestLimit, async (c) => c.json(await s.groups.info(c.req.param('code'))));
  app.post('/api/group/:code/join', guestLimit, async (c) => c.json(await s.groups.join(c.req.param('code'), await body(c, guestInput)), 201));
  app.get('/api/group/:code/menu', guestLimit, async (c) => c.json(await s.groups.view(c.req.param('code'), guestToken(c))));
  app.post('/api/group/:code/items', guestLimit, async (c) => {
    const { dish_id } = await body(c, z.object({ dish_id: z.string().max(40) }));
    return c.json(await s.groups.add(c.req.param('code'), guestToken(c), dish_id));
  });
  app.patch('/api/group/:code/items/:id', guestLimit, async (c) => {
    const { quantity } = parse(z.object({ quantity: z.number().int().min(0).max(20) }), await c.req.json().catch(() => null));
    return c.json(await s.groups.setQuantity(c.req.param('code'), guestToken(c), c.req.param('id'), quantity));
  });

  app.all('/api/*', () => { throw new AppError('NOT_FOUND', 'No such endpoint.'); });

  if (config.serverless) return app; // the host serves the files itself

  // The built web app, with a fallback so that deep links work.
  app.use('/assets/*', async (c, next) => { await next(); c.header('Cache-Control', 'public, max-age=31536000, immutable'); });
  app.use('*', serveStatic({ root: './dist' }));
  app.get('*', async (c) => {
    try { return c.html(await readFile('dist/index.html', 'utf8')); } catch { return c.text('The web app is not built. Run: npm run build', 404); }
  });
  return app;
}
