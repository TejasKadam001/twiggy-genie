import { config } from '../config.ts';
import { publish } from '../bus.ts';
import type { Db, Queryable } from '../db/index.ts';
import { canTakeOrders, etaMinutes, travelMinutes } from '../domain/delivery.ts';
import { assessDish, effectiveAllergens, tighten, untrackedAllergens } from '../domain/safety.ts';
import { explainStepUp, stepUpReasons } from '../domain/spending.ts';
import type { Dish, Eater, Profile, Restaurant } from '../domain/types.ts';
import { AppError } from '../errors.ts';
import type { Auth } from './auth.ts';

export const MAX_QUANTITY = 50;

export interface Guest extends Eater { id: string; name: string }

interface Line { id: number; dish: Dish; quantity: number; guest: Guest | null }
export interface CartSnapshot { restaurant: Restaurant | null; lines: Line[]; total: number }

export async function lockCart(q: Queryable, userId: string): Promise<void> {
  await q.query('select user_id from carts where user_id = $1 for update', [userId]);
}

export async function readCart(q: Queryable, userId: string): Promise<CartSnapshot> {
  const rows = await q.query<{ id: number; quantity: number; d: Dish; g: Guest | null }>(
    `select ci.id::int as id, ci.quantity, to_jsonb(d) as d, case when g.id is null then null else to_jsonb(g) end as g
     from cart_items ci join dishes d on d.id = ci.dish_id left join group_guests g on g.id = ci.guest_id
     where ci.user_id = $1 order by ci.id`, [userId]);
  const lines = rows.map((r) => ({ id: r.id, dish: r.d, quantity: r.quantity, guest: r.g }));
  const first = lines[0];
  const [restaurant] = first
    ? await q.query<Restaurant>('select * from restaurants where id = $1', [first.dish.restaurant_id])
    : [];
  return { restaurant: restaurant ?? null, lines, total: lines.reduce((sum, l) => sum + l.dish.price * l.quantity, 0) };
}

/** Throws unless this person may eat this dish. Used when adding, previewing and placing. */
export function requireSafe(eater: Eater, dish: Dish, who = 'you'): void {
  const verdict = assessDish(eater, dish);
  if (verdict.allowed) return;
  throw new AppError(
    verdict.allergens.length > 0 ? 'ALLERGEN_BLOCKED' : 'DIET_BLOCKED',
    `${dish.name} is blocked for ${who}: ${verdict.reasons.join(', ')}. This rule cannot be overridden from a tool call.`,
    { dish_id: dish.id, reasons: verdict.reasons });
}

export function requireOrderable(profile: Profile, restaurant: Restaurant): void {
  if (!canTakeOrders(restaurant, config.enforceOpenHours)) {
    throw new AppError('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot take orders.`, { restaurant_id: restaurant.id });
  }
  if (restaurant.city !== profile.city) {
    throw new AppError('OUT_OF_DELIVERY_AREA', `${restaurant.name} is in ${restaurant.city}. The delivery address is in ${profile.city}.`, { restaurant_id: restaurant.id });
  }
}

export function cartView(profile: Profile, cart: CartSnapshot) {
  const reasons = stepUpReasons(cart.total, profile.budget);
  const warnings: string[] = [];
  if (reasons.length > 0) warnings.push(`${explainStepUp(reasons, cart.total, profile.budget)}. A second confirmation will be required.`);
  const untracked = untrackedAllergens(profile.allergens);
  if (untracked.length > 0) {
    warnings.push(`Twiggy has no allergen data for: ${untracked.join(', ')}. Only dish names were checked. Ask the restaurant before eating.`);
  }
  return {
    restaurant: cart.restaurant
      ? { restaurant_id: cart.restaurant.id, name: cart.restaurant.name, is_open: canTakeOrders(cart.restaurant, config.enforceOpenHours) }
      : null,
    items: cart.lines.map(({ id, dish, quantity, guest }) => ({
      line_id: id, dish_id: dish.id, name: dish.name, quantity, unit_price: dish.price, line_total: dish.price * quantity,
      veg_type: dish.veg_type, spice_level: dish.spice_level, allergens: effectiveAllergens(dish), added_by: guest?.name ?? null,
    })),
    item_count: cart.lines.reduce((n, l) => n + l.quantity, 0),
    total: cart.total,
    eta_minutes: cart.restaurant ? etaMinutes(cart.lines.map((l) => l.dish), cart.restaurant, profile) : null,
    travel_minutes: cart.restaurant ? travelMinutes(cart.restaurant, profile) : null,
    budget: profile.budget,
    warnings,
  };
}
export type CartView = ReturnType<typeof cartView>;

export interface AddOptions {
  replaceCart?: boolean | undefined;
  /** Request-level limits, such as "no peanuts" said in chat. */
  excludeAllergens?: string[] | undefined;
  guest?: Guest | undefined;
}

export function createCart(db: Db, auth: Auth) {
  const view = async (userId: string, q: Queryable = db) => cartView(await auth.profile(userId, q), await readCart(q, userId));

  /** Runs a change under the cart lock, then tells open browsers. */
  async function change(userId: string, work: (q: Queryable, profile: Profile, cart: CartSnapshot) => Promise<void>): Promise<CartView> {
    const result = await db.tx(async (q) => {
      await lockCart(q, userId);
      const profile = await auth.profile(userId, q);
      await work(q, profile, await readCart(q, userId));
      return cartView(profile, await readCart(q, userId));
    });
    publish(userId, { type: 'cart' });
    return result;
  }

  return {
    view,

    add: (userId: string, dishId: string, quantity: number, options: AddOptions = {}) =>
      change(userId, async (q, profile, cart) => {
        const [dish] = await q.query<Dish>('select * from dishes where id = $1', [dishId]);
        if (!dish) throw new AppError('NOT_FOUND', `No dish with id ${dishId.slice(0, 40)}.`);
        const [restaurant] = await q.query<Restaurant>('select * from restaurants where id = $1', [dish.restaurant_id]);

        requireSafe(tighten(profile, { allergens: options.excludeAllergens }), dish);
        // The host pays and may share the food, so a guest's dish must suit both people.
        if (options.guest) requireSafe(options.guest, dish, options.guest.name);
        requireOrderable(profile, restaurant!);

        if (cart.restaurant && cart.restaurant.id !== dish.restaurant_id) {
          if (!options.replaceCart || options.guest) {
            throw new AppError('CART_RESTAURANT_CONFLICT',
              `The cart already holds items from ${cart.restaurant.name}. One order comes from one restaurant. Ask the user, then retry with replace_cart: true to start over.`,
              { cart_restaurant_id: cart.restaurant.id });
          }
          await q.query('delete from cart_items where user_id = $1', [userId]);
        }

        const guestId = options.guest?.id ?? null;
        const existing = cart.lines.find((l) => l.dish.id === dishId && (l.guest?.id ?? null) === guestId)?.quantity ?? 0;
        if (existing + quantity > MAX_QUANTITY) throw new AppError('QUANTITY_LIMIT', `At most ${MAX_QUANTITY} of one dish per order.`);
        await q.query(
          `insert into cart_items (user_id, dish_id, guest_id, quantity) values ($1,$2,$3,$4)
           on conflict (user_id, dish_id, coalesce(guest_id, '')) do update set quantity = cart_items.quantity + excluded.quantity`,
          [userId, dishId, guestId, quantity]);
        await q.query('update carts set restaurant_id = $2, updated_at = now() where user_id = $1', [userId, dish.restaurant_id]);
      }),

    /**
     * Quantity 0 removes. A guest may touch only their own lines; the host may touch any.
     * lineId tells apart the same dish added by two people.
     */
    setQuantity: (userId: string, dishId: string, quantity: number, { guest, lineId }: { guest?: Guest; lineId?: number | undefined } = {}) =>
      change(userId, async (q, profile, cart) => {
        const lines = cart.lines.filter((l) => l.dish.id === dishId && (lineId === undefined || l.id === lineId));
        const line = guest ? lines.find((l) => l.guest?.id === guest.id) : lines.find((l) => !l.guest) ?? lines[0];
        if (!line) throw new AppError('NOT_FOUND', 'That dish is not in the cart.');
        if (quantity === 0) {
          await q.query('delete from cart_items where user_id = $1 and id = $2', [userId, line.id]);
        } else {
          requireSafe(profile, line.dish);
          await q.query('update cart_items set quantity = $3 where user_id = $1 and id = $2', [userId, line.id, quantity]);
        }
      }),

    clear: (userId: string) => change(userId, async (q) => {
      await q.query('delete from cart_items where user_id = $1', [userId]);
    }),
  };
}
export type Cart = ReturnType<typeof createCart>;
