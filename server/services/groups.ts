/** Group orders: a share link lets friends add to the host's cart. Only the host can pay. */
import type { Db } from '../db/index.ts';
import { assessDish, normaliseAllergens } from '../domain/safety.ts';
import type { Eater } from '../domain/types.ts';
import { safeLabel } from '../domain/untrusted.ts';
import { AppError } from '../errors.ts';
import { digest, newId, newSecret } from '../ids.ts';
import type { Auth } from './auth.ts';
import type { Cart, Guest } from './cart.ts';
import { readCart } from './cart.ts';
import type { Catalogue } from './catalogue.ts';

const LIFE_MS = 2 * 3_600_000;

export function createGroups(db: Db, auth: Auth, cart: Cart, catalogue: Catalogue) {
  async function open(code: string) {
    const [session] = await db.query<{ code: string; user_id: string; expires_at: Date }>(
      'select * from group_sessions where code = $1 and closed_at is null and expires_at > now()', [code]);
    if (!session) throw new AppError('NOT_FOUND', 'This group order has ended or the link is wrong.');
    return session;
  }

  async function guestOf(code: string, token: string): Promise<{ hostId: string; guest: Guest }> {
    const session = await open(code);
    const [guest] = await db.query<Guest>('select id, name, diet, allergens from group_guests where code = $1 and digest = $2', [code, digest(token)]);
    if (!guest) throw new AppError('UNAUTHENTICATED', 'Join the group order first.');
    return { hostId: session.user_id, guest };
  }

  /** Guests see what they need to choose food. The host's address, budget and profile stay private. */
  async function view(code: string, token: string) {
    const { hostId, guest } = await guestOf(code, token);
    const [host, snapshot, current] = await Promise.all([auth.profile(hostId), readCart(db, hostId), cart.view(hostId)]);
    const menu = snapshot.restaurant ? await catalogue.menu(host, snapshot.restaurant.id) : null;
    const dishes = snapshot.restaurant
      ? await db.query<Parameters<typeof assessDish>[1]>('select * from dishes where restaurant_id = $1', [snapshot.restaurant.id])
      : [];
    const fitsGuest = new Map(dishes.map((d) => [d.id, assessDish(guest, d)]));
    return {
      host: host.name,
      guest: { name: guest.name, diet: guest.diet, allergens: guest.allergens },
      restaurant: menu ? { name: menu.restaurant.name, cuisine: menu.restaurant.cuisine } : null,
      dishes: (menu?.dishes ?? []).map(({ blocked_reasons, allowed_for_you, ...dish }) => {
        const mine = fitsGuest.get(dish.dish_id)!;
        return {
          ...dish,
          allowed: allowed_for_you && mine.allowed,
          reasons: mine.allowed ? (allowed_for_you ? [] : ['does not suit the host']) : mine.reasons,
        };
      }),
      items: current.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total, added_by: i.added_by ?? host.name, mine: i.added_by === guest.name })),
      total: current.total,
    };
  }

  return {
    view,

    async start(userId: string) {
      const snapshot = await readCart(db, userId);
      if (!snapshot.restaurant) throw new AppError('CART_EMPTY', 'Add one dish first, so friends know which restaurant you are ordering from.');
      const [existing] = await db.query<{ code: string }>(
        'select code from group_sessions where user_id = $1 and closed_at is null and expires_at > now()', [userId]);
      if (existing) return { code: existing.code };
      const code = newSecret('g').slice(2, 14);
      await db.query('insert into group_sessions (code, user_id, expires_at) values ($1,$2,$3)', [code, userId, new Date(Date.now() + LIFE_MS)]);
      return { code };
    },

    async info(code: string) {
      const { user_id } = await open(code);
      const [host, snapshot] = await Promise.all([auth.profile(user_id), readCart(db, user_id)]);
      return { host: host.name, restaurant: snapshot.restaurant?.name ?? null };
    },

    async join(code: string, input: Eater & { name: string }) {
      await open(code);
      const name = safeLabel(input.name, 24);
      if (!name) throw new AppError('VALIDATION', 'Enter a name.');
      const [count] = await db.query<{ n: number }>('select count(*)::int as n from group_guests where code = $1', [code]);
      if ((count?.n ?? 0) >= 20) throw new AppError('CONFLICT', 'This group order is full.');
      const token = newSecret('twg');
      await db.query('insert into group_guests (id, code, digest, name, diet, allergens) values ($1,$2,$3,$4,$5,$6)',
        [newId('gst'), code, digest(token), name, input.diet, normaliseAllergens(input.allergens)]);
      return { token };
    },

    async add(code: string, token: string, dishId: string) {
      const { hostId, guest } = await guestOf(code, token);
      await cart.add(hostId, dishId, 1, { guest });
      return view(code, token);
    },

    async setQuantity(code: string, token: string, dishId: string, quantity: number) {
      const { hostId, guest } = await guestOf(code, token);
      await cart.setQuantity(hostId, dishId, quantity, { guest });
      return view(code, token);
    },
  };
}
