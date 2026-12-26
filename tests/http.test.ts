import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { jsonHeaders, startTwiggy, type Json, type Twiggy } from './helpers.ts';

let t: Twiggy;
beforeAll(async () => { t = await startTwiggy(); });

const ORIGIN = 'http://localhost';
const profile = { name: 'Asha', diet: 'veg', allergens: ['peanuts'], budget: 500, city: 'Mumbai', address_line: '12 Hill Road, Bandra' };
const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  t.app.request(`${ORIGIN}${path}`, { method, headers: { ...jsonHeaders, host: 'localhost', origin: ORIGIN, ...headers }, ...(body !== undefined && { body: JSON.stringify(body) }) });
const read = async (r: Response) => (await r.json()) as Json;
let counter = 0;
async function member() {
  const email = `user${counter++}@example.test`;
  const response = await call('POST', '/api/auth/signup', { email, password: 'correct horse', profile });
  expect(response.status).toBe(201);
  const cookie = response.headers.get('set-cookie')!;
  return { email, setCookie: cookie, cookie: cookie.split(';')[0]! };
}

describe('accounts', () => {
  it('opens a guest session in one click', async () => {
    const opened = await call('POST', '/api/auth/demo', {});
    expect(opened.status).toBe(201);
    const cookie = opened.headers.get('set-cookie')!.split(';')[0]!;
    expect((await read(await call('GET', '/api/me', undefined, { cookie }))).profile).toMatchObject({ name: 'Guest', diet: 'veg', allergens: ['peanut'] });
  });
  it('signs up, logs in and logs out', async () => {
    const m = await member();
    expect(m.setCookie).toMatch(/HttpOnly/);
    expect(m.setCookie).toMatch(/SameSite=Lax/);
    const me = await read(await call('GET', '/api/me', undefined, { cookie: m.cookie }));
    expect(me.profile).toMatchObject({ name: 'Asha', allergens: ['peanut'], address_line: '12 Hill Road, Bandra' });
    expect((await call('POST', '/api/auth/login', { email: m.email.toUpperCase(), password: 'correct horse' })).status).toBe(200);
    await call('POST', '/api/auth/logout', {}, { cookie: m.cookie });
    expect((await call('GET', '/api/me', undefined, { cookie: m.cookie })).status).toBe(401);
  });
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const m = await member();
    const [a, b] = await Promise.all([m.email, 'nobody@example.test'].map(async (email) => read(await call('POST', '/api/auth/login', { email, password: 'wrong' }))));
    expect(a).toEqual(b);
  });
  it('stores no password or token in clear text', async () => {
    const m = await member();
    const dump = JSON.stringify([await t.db.query('select * from users'), await t.db.query('select * from access_tokens')]);
    expect(dump).not.toContain('correct horse');
    expect(dump).not.toContain(m.cookie.split('=')[1]);
  });
  it('rejects a weak password, a taken email and a cross-site request', async () => {
    const m = await member();
    expect((await call('POST', '/api/auth/signup', { email: 'x@example.test', password: 'short', profile })).status).toBe(400);
    expect((await call('POST', '/api/auth/signup', { email: m.email, password: 'correct horse', profile })).status).toBe(409);
    expect((await call('DELETE', '/api/cart', undefined, { cookie: m.cookie, origin: 'https://evil.example' })).status).toBe(403);
  });
  it('limits assistant tokens to MCP and lets the owner revoke them', async () => {
    const m = await member();
    const { token, id } = await read(await call('POST', '/api/tokens', { label: 'Cursor' }, { cookie: m.cookie }));
    expect((await (await t.mcp(token)).ok('get_profile')).name).toBe('Asha');
    for (const [method, path] of [['GET', '/api/tokens'], ['PUT', '/api/me'], ['GET', '/api/orders']]) {
      expect((await call(method!, path!, method === 'PUT' ? profile : undefined, { authorization: `Bearer ${token}` })).status, path).toBe(403);
    }
    expect((await call('DELETE', `/api/tokens/${id}`, undefined, { cookie: (await member()).cookie })).status).toBe(404);
    await call('DELETE', `/api/tokens/${id}`, undefined, { cookie: m.cookie });
    await expect(t.mcp(token)).rejects.toThrow();
  });
});

describe('OAuth for MCP clients', () => {
  const verifier = 'v'.repeat(50);
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirect_uri = 'http://127.0.0.1:9999/callback';
  const exchange = (fields: Json) => t.app.request('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri, ...fields }) });
  async function approved() {
    const client = await read(await call('POST', '/oauth/register', { client_name: 'Claude', redirect_uris: [redirect_uri] }));
    const request = { client_id: client.client_id, redirect_uri, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's1' };
    const page = await call('GET', `/oauth/authorize?${new URLSearchParams(request)}`);
    expect(page.headers.get('location')).toMatch(/^\/consent\?/);
    const { redirect } = await read(await call('POST', '/api/oauth/approve', request, { cookie: (await member()).cookie }));
    const url = new URL(redirect);
    expect(url.searchParams.get('state')).toBe('s1');
    return { client_id: client.client_id as string, code: url.searchParams.get('code')!, request };
  }
  it('issues a working token once', async () => {
    const { client_id, code } = await approved();
    const { access_token } = await read(await exchange({ client_id, code, code_verifier: verifier }));
    expect((await (await t.mcp(access_token)).ok('get_profile')).name).toBe('Asha');
    expect((await exchange({ client_id, code, code_verifier: verifier })).status).toBe(400);
  });
  it('refuses a wrong verifier, an unregistered redirect and dangerous schemes', async () => {
    const { client_id, code, request } = await approved();
    expect((await exchange({ client_id, code, code_verifier: 'wrong' })).status).toBe(400);
    expect((await call('GET', `/oauth/authorize?${new URLSearchParams({ ...request, redirect_uri: 'https://evil.example/' })}`)).status).toBe(400);
    for (const uri of ['javascript:alert(1)', 'http://evil.example/cb', 'data:text/html,x']) expect((await call('POST', '/oauth/register', { redirect_uris: [uri] })).status, uri).toBe(400);
  });
});

describe('order lifecycle', () => {
  it('passes through every status on schedule, even if the server slept', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Bengaluru' });
    const u = await t.mcp(token);
    await u.ok('add_to_cart', { dish_id: 'D0001' });
    const order = await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id });
    await t.services.orders.advanceDue(new Date(Date.now() + 24 * 3_600_000));
    const done = await u.ok('track_order', { order_id: order.order_id });
    expect(done.status).toBe('DELIVERED');
    expect(done.timeline.map((e: Json) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    const minutes = (Date.parse(done.timeline[4].at) - Date.parse(done.timeline[0].at)) / 3000;
    expect(Math.round(minutes)).toBe(done.eta_minutes);
    expect((await u.refused('cancel_order', { order_id: order.order_id })).code).toBe('NOT_CANCELLABLE');
  });
});

describe('group orders', () => {
  it('lets a friend add dishes that suit both people, and nothing else', async () => {
    const token = await t.evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 50_000 });
    const auth = { authorization: `Bearer ${token}` };
    expect((await call('POST', '/api/group', undefined, auth)).status).toBe(409);
    await call('POST', '/api/cart/items', { dish_id: 'D0001' }, auth);
    const { code } = await read(await call('POST', '/api/group', undefined, auth));
    expect((await call('GET', `/api/group/${code}/menu`)).status).toBe(401);
    const guest = { 'x-guest-token': (await read(await call('POST', `/api/group/${code}/join`, { name: 'Ravi', diet: 'nonveg', allergens: ['gluten'] }))).token as string };
    const view = await read(await call('GET', `/api/group/${code}/menu`, undefined, guest));
    expect(JSON.stringify(view)).not.toMatch(/address|budget/);
    const good = view.dishes.find((d: Json) => d.allowed && d.dish_id !== 'D0001');
    const bad = view.dishes.find((d: Json) => d.allergens.includes('gluten')) ?? view.dishes.find((d: Json) => d.veg_type === 'nonveg');
    expect((await call('POST', `/api/group/${code}/items`, { dish_id: good.dish_id }, guest)).status).toBe(200);
    expect((await call('POST', `/api/group/${code}/items`, { dish_id: bad.dish_id }, guest)).status).toBe(409);
    expect((await call('PATCH', `/api/group/${code}/items/D0001`, { quantity: 0 }, guest)).status).toBe(404);
    const cart = await read(await call('GET', '/api/cart', undefined, auth));
    expect(cart.items.map((i: Json) => i.added_by)).toEqual([null, 'Ravi']);
    // The same dish from two people is two lines, and the host edits exactly the one they point at.
    await call('POST', `/api/cart/items`, { dish_id: good.dish_id }, auth);
    const theirs = cart.items[1];
    const edited = await read(await call('PATCH', `/api/cart/items/${good.dish_id}`, { quantity: 3, line_id: theirs.line_id }, auth));
    expect(edited.items.map((i: Json) => [i.added_by, i.quantity])).toEqual([[null, 1], ['Ravi', 3], [null, 1]]);
    const u = await t.mcp(token);
    await u.ok('place_order', { confirmation_id: (await u.ok('preview_order')).confirmation_id });
    expect((await call('GET', `/api/group/${code}`)).status).toBe(404);
  });
});
