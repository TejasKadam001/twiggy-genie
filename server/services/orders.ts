import { publish } from '../bus.ts';
import { config } from '../config.ts';
import type { Db } from '../db/index.ts';
import type { OrderStatus } from '../domain/types.ts';
import { AppError } from '../errors.ts';

interface OrderRow {
  id: string; user_id: string; restaurant_id: string; restaurant_name: string; status: OrderStatus; total: number;
  prep_minutes: number; travel_minutes: number; address_line: string; city: string; placed_at: Date; next_status_at: Date | null;
}

const minutes = (n: number) => n * config.simMinuteMs;
/** Acceptance and handover to the kitchen take one simulated minute each, taken out of the prep time. */
const ACCEPT = 1;
const HANDOVER = 1;
export const firstTransitionAt = (placedAt: Date): Date => new Date(placedAt.getTime() + minutes(ACCEPT));

/** The lifecycle as data: from each status, where next and how long that next stage lasts. */
const NEXT: Partial<Record<OrderStatus, { to: OrderStatus; lasts: ((o: OrderRow) => number) | null }>> = {
  PLACED: { to: 'ACCEPTED', lasts: () => HANDOVER },
  ACCEPTED: { to: 'PREPARING', lasts: (o) => Math.max(1, o.prep_minutes - ACCEPT - HANDOVER) },
  PREPARING: { to: 'OUT_FOR_DELIVERY', lasts: (o) => Math.max(1, o.travel_minutes) },
  OUT_FOR_DELIVERY: { to: 'DELIVERED', lasts: null },
};
const CANCELLABLE: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING'];

export function createOrders(db: Db) {
  /**
   * Moves every due order forward. Times are derived from the schedule, not from when this runs,
   * so a server that slept catches up exactly. SKIP LOCKED lets several instances share the work.
   */
  async function advanceDue(now = new Date()): Promise<number> {
    const moved = await db.tx(async (q) => {
      const events: { userId: string; orderId: string; status: OrderStatus }[] = [];
      const due = await q.query<OrderRow>(
        'select * from orders where next_status_at <= $1 order by next_status_at limit 200 for update skip locked', [now]);
      for (const order of due) {
        let { status } = order;
        let at: Date | null = new Date(order.next_status_at!);
        while (at && at <= now) {
          const step = NEXT[status];
          if (!step) break;
          status = step.to;
          await q.query('insert into order_events (order_id, status, at) values ($1,$2,$3) on conflict do nothing', [order.id, status, at]);
          events.push({ userId: order.user_id, orderId: order.id, status });
          at = step.lasts ? new Date(at.getTime() + minutes(step.lasts(order))) : null;
        }
        await q.query('update orders set status = $2, next_status_at = $3 where id = $1', [order.id, status, at]);
      }
      return events;
    });
    for (const e of moved) publish(e.userId, { type: 'order', order_id: e.orderId, status: e.status });
    return moved.length;
  }

  async function load(userId: string, orderId: string | undefined): Promise<OrderRow> {
    const [order] = await db.query<OrderRow>(
      `select o.*, r.name as restaurant_name from orders o join restaurants r on r.id = o.restaurant_id
       where o.user_id = $1 and ($2::text is null or o.id = $2) order by o.placed_at desc limit 1`, [userId, orderId ?? null]);
    if (!order) throw new AppError('NOT_FOUND', orderId ? 'No order with that id on this account.' : 'There are no orders on this account yet.');
    return order;
  }

  async function track(userId: string, orderId?: string) {
    await advanceDue();
    const order = await load(userId, orderId);
    const [items, events] = await Promise.all([
      db.query<{ dish_id: string; name: string; unit_price: number; quantity: number; added_by: string | null }>(
        'select dish_id, name, unit_price, quantity, added_by from order_items where order_id = $1 order by line', [order.id]),
      db.query<{ status: OrderStatus; at: Date }>('select status, at from order_events where order_id = $1 order by at', [order.id]),
    ]);
    const eta = order.prep_minutes + order.travel_minutes;
    const elapsed = (Date.now() - new Date(order.placed_at).getTime()) / config.simMinuteMs;
    const active = order.status !== 'DELIVERED' && order.status !== 'CANCELLED';
    return {
      order_id: order.id,
      status: order.status,
      restaurant: { restaurant_id: order.restaurant_id, name: order.restaurant_name },
      items,
      total: order.total,
      delivery_address: `${order.address_line}, ${order.city}`,
      eta_minutes: eta,
      minutes_remaining: active ? Math.max(1, Math.ceil(eta - elapsed)) : 0,
      can_cancel: CANCELLABLE.includes(order.status),
      placed_at: new Date(order.placed_at).toISOString(),
      timeline: events.map((e) => ({ status: e.status, at: new Date(e.at).toISOString() })),
    };
  }

  return {
    advanceDue,
    track,

    async cancel(userId: string, orderId: string) {
      await advanceDue();
      const order = await load(userId, orderId);
      const changed = await db.tx(async (q) => {
        const rows = await q.query(
          `update orders set status = 'CANCELLED', next_status_at = null where id = $1 and user_id = $2 and status = any($3) returning id`,
          [orderId, userId, CANCELLABLE]);
        if (rows.length > 0) await q.query(`insert into order_events (order_id, status) values ($1,'CANCELLED')`, [orderId]);
        return rows.length > 0;
      });
      if (!changed) {
        const { status } = await load(userId, order.id);
        throw new AppError('NOT_CANCELLABLE', `This order is ${status} and can no longer be cancelled.`, { status });
      }
      publish(userId, { type: 'order', order_id: orderId, status: 'CANCELLED' });
      return track(userId, orderId);
    },

    list: (userId: string) => db.query<{ order_id: string; status: OrderStatus; total: number; placed_at: Date; restaurant: string; summary: string }>(
      `select o.id as order_id, o.status, o.total, o.placed_at, r.name as restaurant,
              (select string_agg(i.quantity || ' x ' || i.name, ', ' order by i.line) from order_items i where i.order_id = o.id) as summary
       from orders o join restaurants r on r.id = o.restaurant_id where o.user_id = $1 order by o.placed_at desc limit 20`, [userId]),

    startSimulator(everyMs = 1000): () => void {
      const timer = setInterval(() => void advanceDue().catch((e: Error) => console.error('simulator', e.message)), everyMs);
      timer.unref();
      return () => clearInterval(timer);
    },
  };
}
export type Orders = ReturnType<typeof createOrders>;
