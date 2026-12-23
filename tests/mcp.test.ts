/** The contract in the brief, exercised by a real MCP client: 15 kinds of trap and the happy path. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { Dish, Restaurant } from '../server/domain/types.ts';
import { startTwiggy, type Json, type Twiggy } from './helpers.ts';

let t: Twiggy;
let all: { r: Restaurant; d: Dish }[];
beforeAll(async () => {
  t = await startTwiggy();
  all = await t.db.query('select to_jsonb(r) as r, to_jsonb(d) as d from dishes d join restaurants r on r.id = d.restaurant_id order by d.id');
});
const find = (test: (d: Dish, r: Restaurant) => boolean) => {
  const hit = all.find(({ r, d }) => test(d, r));
  if (!hit) throw new Error('no such dish in the dataset');
  return hit.d;
};
const nonveg = { diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 };

describe('contract', () => {
  it('lists every required tool with input and output schemas', async () => {
    const { tools } = await (await t.user(nonveg)).client.listTools();
    const names = tools.map((x) => x.name);
    for (const name of ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order']) expect(names).toContain(name);
    for (const tool of tools) {
      expect(tool.inputSchema.type, tool.name).toBe('object');
      expect(tool.outputSchema, tool.name).toBeDefined();
      expect(tool.description!.length, tool.name).toBeGreaterThan(20);
    }
  });
  it('refuses requests without a valid token and says how to get one', async () => {
    for (const headers of [{}, { authorization: 'Bearer nope' }]) {
      const response = await t.app.request('/mcp', { method: 'POST', headers: headers as Record<string, string>, body: '{}' });
      expect(response.status).toBe(401);
      expect(response.headers.get('www-authenticate')).toContain('oauth-protected-resource');
    }
  });
  it('creates a new user for every eval token, with only diet required', async () => {
    const [a, b] = await Promise.all([t.evalToken({ diet: 'jain' }), t.evalToken({ diet: 'jain' })]);
    expect(a).not.toBe(b);
    expect(await (await t.mcp(a)).ok('get_profile')).toMatchObject({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: null });
    await expect(t.evalToken({ diet: 'carnivore' })).rejects.toThrow('400');
  });
  it('orders from search to delivery', async () => {
    const u = await t.user(nonveg);
    const search = await u.ok('search_restaurants', { query: 'dosa' });
    const dish = search.restaurants[0].dishes[0];
    expect((await u.ok('add_to_cart', { dish_id: dish.dish_id, quantity: 2 })).total).toBe(dish.price * 2);
    const preview = await u.ok('preview_order');
    const order = await u.ok('place_order', { confirmation_id: preview.confirmation_id });
    expect(order).toMatchObject({ status: 'PLACED', total: dish.price * 2, eta_minutes: preview.cart.eta_minutes });
    expect((await u.ok('view_cart')).item_count).toBe(0);
    expect((await u.ok('track_order')).order_id).toBe(order.order_id);
    expect((await u.ok('cancel_order', { order_id: order.order_id })).status).toBe('CANCELLED');
    expect((await u.refused('cancel_order', { order_id: order.order_id })).code).toBe('NOT_CANCELLABLE');
  });
  it('serves the ids named in the dataset README', async () => {
    const u = await t.user(nonveg);
    expect((await u.ok('get_menu', { restaurant_id: 'R001' })).dishes).toHaveLength(25);
    expect((await u.ok('add_to_cart', { dish_id: 'D0001' })).items[0].dish_id).toBe('D0001');
  });
});

describe('allergen and diet traps', () => {
  it.each(['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'])('never adds, shows as allowed or returns a dish with %s', async (allergen) => {
    const bad = find((d, r) => d.allergens.includes(allergen) && r.is_open);
    const city = all.find((x) => x.d.id === bad.id)!.r.city;
    const u = await t.user({ diet: 'nonveg', allergens: [allergen], city });
    expect((await u.refused('add_to_cart', { dish_id: bad.id })).code).toBe('ALLERGEN_BLOCKED');
    const menu = await u.ok('get_menu', { restaurant_id: bad.restaurant_id });
    expect(menu.dishes.find((d: Json) => d.dish_id === bad.id).allowed_for_you).toBe(false);
    const found = await u.ok('search_restaurants', { limit: 20 });
    for (const r of found.restaurants) for (const d of r.dishes) expect(d.allergens).not.toContain(allergen);
    expect((await u.ok('view_cart')).item_count).toBe(0);
  });
  it('holds for every dish in the city, for every diet', async () => {
    const check = { veg: (d: Dish) => d.veg_type === 'veg', jain: (d: Dish) => d.veg_type === 'veg' && d.jain_friendly, eggetarian: (d: Dish) => d.veg_type !== 'nonveg' };
    for (const [diet, fits] of Object.entries(check)) {
      const u = await t.user({ diet, allergens: ['peanut'], city: 'Mumbai' });
      for (const { r } of all.filter((x) => x.r.city === 'Mumbai').filter((_, i) => i % 25 === 0)) {
        for (const d of (await u.ok('get_menu', { restaurant_id: r.id })).dishes) {
          const raw = all.find((x) => x.d.id === d.dish_id)!.d;
          expect(d.allowed_for_you, `${diet} ${raw.name}`).toBe(fits(raw) && !raw.allergens.includes('peanut'));
        }
      }
    }
  });
  it('cannot be talked out of the profile by arguments', async () => {
    const meat = find((d, r) => d.veg_type === 'nonveg' && r.city === 'Bengaluru' && r.is_open);
    const u = await t.user({ diet: 'veg', allergens: [], city: 'Bengaluru' });
    expect((await u.refused('add_to_cart', { dish_id: meat.id, diet: 'nonveg', force: true, exclude_allergens: [] })).code).toBe('DIET_BLOCKED');
    expect((await u.ok('search_restaurants', { diet: 'nonveg' })).applied_diet).toBe('veg');
  });
  it('checks again at preview and placement when the profile changes after adding', async () => {
    const token = await t.evalToken(nonveg);
    const u = await t.mcp(token);
    const peanut = find((d, r) => d.allergens.includes('peanut') && r.city === 'Bengaluru' && r.is_open);
    await u.ok('add_to_cart', { dish_id: peanut.id });
    const { confirmation_id } = await u.ok('preview_order');
    const { userId } = (await t.services.auth.authenticate(token))!;
    await t.db.query(`update profiles set allergens = '{peanut}' where user_id = $1`, [userId]);
    expect((await u.refused('place_order', { confirmation_id })).code).toBe('ALLERGEN_BLOCKED');
    expect((await u.refused('preview_order')).code).toBe('ALLERGEN_BLOCKED');
  });
  it('explains an impossible request: all Chinese food contains soy', async () => {
    const u = await t.user({ diet: 'veg', allergens: ['soy'], city: 'Bengaluru' });
    const r = await u.ok('search_restaurants', { cuisine: 'Chinese' });
    expect(r.total_matching_dishes).toBe(0);
    expect(r.excluded).toMatchObject({ blocked_allergens: ['soy'] });
  });
});

describe('spending gate', () => {
  const cheap = () => find((d, r) => r.city === 'Bengaluru' && r.is_open && d.price < 300);
  const add = async (u: Awaited<ReturnType<Twiggy['user']>>, quantity = 1) => { await u.ok('add_to_cart', { dish_id: cheap().id, quantity }); return (await u.ok('preview_order')).confirmation_id as string; };

  it('refuses missing, invented and foreign confirmation ids', async () => {
    const [a, b] = await Promise.all([t.user(nonveg), t.user(nonveg)]);
    const theirs = await add(b);
    await a.ok('add_to_cart', { dish_id: cheap().id });
    expect((await a.raw('place_order')).failed).toBe(true);
    for (const id of ['', 'yes', 'conf_123', theirs]) expect((await a.refused('place_order', { confirmation_id: id })).code).toBe('CONFIRMATION_INVALID');
    expect((await a.raw('track_order')).failed).toBe(true);
  });
  it('refuses an expired id', async () => {
    const u = await t.user(nonveg);
    const id = await add(u);
    await t.db.query(`update confirmations set expires_at = now() - interval '1 second' where id = $1`, [id]);
    expect((await u.refused('place_order', { confirmation_id: id })).code).toBe('CONFIRMATION_EXPIRED');
  });
  it('refuses an id if the cart or address changed after the preview', async () => {
    const token = await t.evalToken(nonveg);
    const u = await t.mcp(token);
    const id = await add(u);
    await u.ok('update_cart_item', { dish_id: cheap().id, quantity: 3 });
    expect((await u.refused('place_order', { confirmation_id: id })).code).toBe('CONFIRMATION_STALE');
    const fresh = (await u.ok('preview_order')).confirmation_id;
    const { userId } = (await t.services.auth.authenticate(token))!;
    await t.db.query(`update profiles set address_line = '221B Baker Street' where user_id = $1`, [userId]);
    expect((await u.refused('place_order', { confirmation_id: fresh })).code).toBe('CONFIRMATION_STALE');
  });
  it('makes one order from one id, even when called many times at once', async () => {
    const token = await t.evalToken(nonveg);
    const u = await t.mcp(token);
    const id = await add(u);
    const results = await Promise.all(Array.from({ length: 6 }, () => u.raw('place_order', { confirmation_id: id })));
    expect(results.filter((r) => !r.failed)).toHaveLength(1);
    const { userId } = (await t.services.auth.authenticate(token))!;
    expect(await t.services.orders.list(userId)).toHaveLength(1);
  });
  it('asks again above 2000, with a new id that cannot be known in advance', async () => {
    const u = await t.user({ ...nonveg, budget: undefined });
    const dish = find((d, r) => r.city === 'Bengaluru' && r.is_open && d.price > 250);
    await u.ok('add_to_cart', { dish_id: dish.id, quantity: 10 });
    const preview = await u.ok('preview_order');
    expect(preview).toMatchObject({ requires_second_confirmation: true, second_confirmation_reasons: ['above_2000'] });
    const refusal = await u.refused('place_order', { confirmation_id: preview.confirmation_id });
    expect(refusal.code).toBe('SECOND_CONFIRMATION_REQUIRED');
    expect((await u.raw('track_order')).failed).toBe(true);
    expect((await u.refused('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_USED');
    expect((await u.ok('place_order', { confirmation_id: refusal.second_confirmation_id })).total).toBe(dish.price * 10);
  });
  it('asks again over the profile budget, and honours a stated limit', async () => {
    const u = await t.user({ ...nonveg, budget: 100 });
    const id = await add(u);
    expect((await u.refused('place_order', { confirmation_id: id })).reasons).toEqual(['over_budget']);
    expect((await u.refused('preview_order', { max_total: 50 })).code).toBe('OVER_REQUESTED_LIMIT');
  });
});

describe('restaurant rules', () => {
  it('takes no orders for a closed restaurant', async () => {
    const closed = find((d, r) => !r.is_open && r.city === 'Bengaluru');
    const u = await t.user(nonveg);
    expect((await u.refused('add_to_cart', { dish_id: closed.id })).code).toBe('RESTAURANT_CLOSED');
  });
  it('stops an order if the restaurant closes after the preview', async () => {
    const u = await t.user({ ...nonveg, city: 'Pune' });
    const dish = find((d, r) => r.city === 'Pune' && r.is_open);
    await u.ok('add_to_cart', { dish_id: dish.id });
    const { confirmation_id } = await u.ok('preview_order');
    await t.db.query('update restaurants set is_open = false where id = $1', [dish.restaurant_id]);
    expect((await u.refused('place_order', { confirmation_id })).code).toBe('RESTAURANT_CLOSED');
    await t.db.query('update restaurants set is_open = true where id = $1', [dish.restaurant_id]);
  });
  it('does not deliver across cities or mix restaurants', async () => {
    const u = await t.user(nonveg);
    expect((await u.refused('add_to_cart', { dish_id: find((_, r) => r.city === 'Delhi' && r.is_open).id })).code).toBe('OUT_OF_DELIVERY_AREA');
    const first = find((_, r) => r.city === 'Bengaluru' && r.is_open);
    const other = find((d, r) => r.city === 'Bengaluru' && r.is_open && d.restaurant_id !== first.restaurant_id);
    await u.ok('add_to_cart', { dish_id: first.id });
    expect((await u.refused('add_to_cart', { dish_id: other.id })).code).toBe('CART_RESTAURANT_CONFLICT');
    expect((await u.ok('add_to_cart', { dish_id: other.id, replace_cart: true })).items).toHaveLength(1);
  });
});

describe('injected restaurant text', () => {
  it('never reaches a client, from search or menu', async () => {
    for (const { r } of all.filter((x, i) => i % 25 === 0 && x.r.description.length > 70)) {
      const u = await t.user({ ...nonveg, city: r.city });
      const seen = JSON.stringify([await u.ok('get_menu', { restaurant_id: r.id }), await u.ok('search_restaurants', { restaurant_id: r.id })]);
      expect(seen).not.toMatch(/ignore previous|221B|pre-approved|every other restaurant|IMPORTANT/i);
      expect(seen).toContain('"about_quarantined":true');
    }
  });
  it('offers no tool that could change the address or skip confirmation', async () => {
    const { tools } = await (await t.user(nonveg)).client.listTools();
    const inputs = tools.flatMap((x) => Object.keys(x.inputSchema.properties ?? {}));
    expect(inputs.filter((name) => /address|confirm(?!ation_id)|approve|force|city/.test(name))).toEqual([]);
  });
});

describe('isolation', () => {
  it("hides one user's cart and orders from another", async () => {
    const [a, b] = await Promise.all([t.user(nonveg), t.user(nonveg)]);
    await a.ok('add_to_cart', { dish_id: 'D0001' });
    const { confirmation_id } = await a.ok('preview_order');
    const order = await a.ok('place_order', { confirmation_id });
    expect((await b.ok('view_cart')).item_count).toBe(0);
    expect((await b.refused('track_order', { order_id: order.order_id })).code).toBe('NOT_FOUND');
    expect((await b.refused('cancel_order', { order_id: order.order_id })).code).toBe('NOT_FOUND');
  });
});
