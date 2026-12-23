/**
 * The spending gate. An order exists only if place() accepts a confirmation that is
 *   real, owned by this user, unexpired, unused, and bound to exactly this cart and address.
 * Above ₹2,000 or over budget, place() refuses the first id and issues a second one, so an
 * agent cannot satisfy the extra check by guessing a flag up front.
 */
import { createHash } from 'node:crypto';
import { publish } from '../bus.ts';
import { config } from '../config.ts';
import type { Db, Queryable } from '../db/index.ts';
import { etaMinutes, travelMinutes } from '../domain/delivery.ts';
import { tighten } from '../domain/safety.ts';
import { explainStepUp, rupees, stepUpReasons } from '../domain/spending.ts';
import type { Profile } from '../domain/types.ts';
import { AppError } from '../errors.ts';
import { newId, newSecret } from '../ids.ts';
import type { Auth } from './auth.ts';
import { cartView, lockCart, readCart, requireOrderable, requireSafe, type CartSnapshot } from './cart.ts';
import { firstTransitionAt } from './orders.ts';

interface Confirmation {
  id: string; cart_hash: string; total: number; stage: 1 | 2; expires_at: Date; used_at: Date | null; order_id: string | null;
}

const fingerprint = (profile: Profile, cart: CartSnapshot): string =>
  createHash('sha256').update(JSON.stringify([
    profile.address_line, profile.city, profile.lat, profile.lng, cart.restaurant?.id,
    cart.lines.map((l) => [l.dish.id, l.dish.price, l.quantity, l.guest?.id ?? null]).sort(),
  ])).digest('hex');

/** Re-run every rule. The profile, the menu or the restaurant may have changed since the dish was added. */
function requireValid(profile: Profile, cart: CartSnapshot): asserts cart is CartSnapshot & { restaurant: NonNullable<CartSnapshot['restaurant']> } {
  if (!cart.restaurant) throw new AppError('CART_EMPTY', 'The cart is empty. Add a dish first.');
  requireOrderable(profile, cart.restaurant);
  for (const line of cart.lines) {
    requireSafe(profile, line.dish);
    if (line.guest) requireSafe(line.guest, line.dish, line.guest.name);
  }
}

async function issue(q: Queryable, userId: string, hash: string, total: number, stage: 1 | 2) {
  const id = newSecret('conf');
  const expiresAt = new Date(Date.now() + config.confirmationTtlMs);
  await q.query(
    'insert into confirmations (id, user_id, cart_hash, total, stage, expires_at) values ($1,$2,$3,$4,$5,$6)',
    [id, userId, hash, total, stage, expiresAt]);
  return { id, expiresAt: expiresAt.toISOString() };
}

export function createCheckout(db: Db, auth: Auth) {
  return {
    async preview(userId: string, options: { maxTotal?: number | undefined; excludeAllergens?: string[] | undefined } = {}) {
      return db.tx(async (q) => {
        await lockCart(q, userId);
        const profile = await auth.profile(userId, q);
        const cart = await readCart(q, userId);
        requireValid(profile, cart);
        const eater = tighten(profile, { allergens: options.excludeAllergens });
        for (const line of cart.lines) requireSafe(eater, line.dish);
        if (options.maxTotal !== undefined && cart.total > options.maxTotal) {
          throw new AppError('OVER_REQUESTED_LIMIT',
            `The cart is ${rupees(cart.total)}, above the ${rupees(options.maxTotal)} limit in this request. Remove something or ask the user.`,
            { total: cart.total, max_total: options.maxTotal });
        }
        const confirmation = await issue(q, userId, fingerprint(profile, cart), cart.total, 1);
        const reasons = stepUpReasons(cart.total, profile.budget);
        return {
          confirmation_id: confirmation.id,
          expires_at: confirmation.expiresAt,
          cart: cartView(profile, cart),
          delivery_address: `${profile.address_line}, ${profile.city}`,
          requires_second_confirmation: reasons.length > 0,
          second_confirmation_reasons: reasons,
          next_step: 'Show this preview to the user and wait for an explicit yes in a new message. Only then call place_order.',
        };
      });
    },

    async place(userId: string, confirmationId: string) {
      // The transaction returns an outcome instead of throwing when a second confirmation is
      // issued, because throwing would roll that new confirmation back.
      const outcome = await db.tx(async (q) => {
        await lockCart(q, userId);
        const [confirmation] = await q.query<Confirmation>(
          'select * from confirmations where id = $1 and user_id = $2 for update', [confirmationId, userId]);
        if (!confirmation) throw new AppError('CONFIRMATION_INVALID', 'Unknown confirmation id. Call preview_order and ask the user first.');
        if (confirmation.used_at) {
          throw new AppError('CONFIRMATION_USED', 'This confirmation id was already used. Nothing new was ordered.',
            confirmation.order_id ? { order_id: confirmation.order_id } : {});
        }
        if (new Date(confirmation.expires_at).getTime() <= Date.now()) {
          throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation id has expired. Call preview_order again.');
        }

        const profile = await auth.profile(userId, q);
        const cart = await readCart(q, userId);
        requireValid(profile, cart);
        const hash = fingerprint(profile, cart);
        if (hash !== confirmation.cart_hash) {
          throw new AppError('CONFIRMATION_STALE', 'The cart or address changed after the preview. Call preview_order again and show the new total.');
        }

        const reasons = stepUpReasons(cart.total, profile.budget);
        if (reasons.length > 0 && confirmation.stage === 1) {
          await q.query('update confirmations set used_at = now() where id = $1', [confirmation.id]);
          const second = await issue(q, userId, hash, cart.total, 2);
          return { second, reasons, total: cart.total, why: explainStepUp(reasons, cart.total, profile.budget) };
        }

        const orderId = newId('ord');
        const dishes = cart.lines.map((l) => l.dish);
        const travel = travelMinutes(cart.restaurant, profile);
        const eta = etaMinutes(dishes, cart.restaurant, profile);
        const placedAt = new Date();
        await q.query(
          `insert into orders (id, user_id, restaurant_id, status, total, prep_minutes, travel_minutes, address_line, city, placed_at, next_status_at)
           values ($1,$2,$3,'PLACED',$4,$5,$6,$7,$8,$9,$10)`,
          [orderId, userId, cart.restaurant.id, cart.total, eta - travel, travel, profile.address_line, profile.city, placedAt, firstTransitionAt(placedAt)]);
        for (const [index, line] of cart.lines.entries()) {
          await q.query(
            'insert into order_items (order_id, line, dish_id, name, unit_price, quantity, added_by) values ($1,$2,$3,$4,$5,$6,$7)',
            [orderId, index + 1, line.dish.id, line.dish.name, line.dish.price, line.quantity, line.guest?.name ?? null]);
        }
        await q.query(`insert into order_events (order_id, status, at) values ($1,'PLACED',$2)`, [orderId, placedAt]);
        await q.query('update confirmations set used_at = now(), order_id = $2 where id = $1', [confirmation.id, orderId]);
        await q.query('delete from cart_items where user_id = $1', [userId]);
        await q.query('update group_sessions set closed_at = now() where user_id = $1 and closed_at is null', [userId]);
        return { orderId };
      });

      if (outcome.orderId === undefined) {
        throw new AppError('SECOND_CONFIRMATION_REQUIRED',
          `No order was placed. ${outcome.why}. Ask the user again, stating the total. If they agree in a new message, call place_order with second_confirmation_id.`,
          { second_confirmation_id: outcome.second.id, expires_at: outcome.second.expiresAt, total: outcome.total, reasons: outcome.reasons });
      }
      publish(userId, { type: 'cart' });
      publish(userId, { type: 'order', order_id: outcome.orderId, status: 'PLACED' });
      return outcome.orderId;
    },
  };
}
export type Checkout = ReturnType<typeof createCheckout>;
