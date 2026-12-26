/** The live cart. After ordering, the tracking card appears above it. */
import { useState, type CSSProperties } from 'react';
import { api, rupees, type CartResult, type OrderResult } from './api.ts';
import { DishArt, Scooter } from './Dish.tsx';
import { useTicker } from './motion.ts';
import { Problem, VegMark } from './ui.tsx';

const STAGES = [
  ['PLACED', 'Placed'], ['ACCEPTED', 'Accepted'], ['PREPARING', 'Preparing'], ['OUT_FOR_DELIVERY', 'Out for delivery'], ['DELIVERED', 'Delivered'],
] as const;

export function Docket({ cart, order, onCart, onOrder, onCheckout, busy }: {
  cart: CartResult | null; order: OrderResult | null; onCart: (c: CartResult) => void; onOrder: (o: OrderResult | null) => void; onCheckout: () => void; busy: boolean;
}) {
  const [problem, setProblem] = useState('');
  const [link, setLink] = useState('');
  const attempt = async (work: () => Promise<void>) => { setProblem(''); try { await work(); } catch (e) { setProblem((e as Error).message); } };
  const setQuantity = (item: CartResult['items'][number], quantity: number) => attempt(async () => onCart(await api('PATCH', `/api/cart/items/${item.dish_id}`, { quantity, line_id: item.line_id })));
  const share = () => attempt(async () => {
    const { url } = await api<{ url: string }>('POST', '/api/group');
    setLink(url);
    await navigator.clipboard?.writeText(url).catch(() => {});
  });
  const total = useTicker(cart?.total ?? 0);
  const filled = cart !== null && cart.items.length > 0;

  return (
    <aside className="docket" aria-label="Cart and orders">
      {order && (
        <section className="slip stub">
          <header><h2>{order.restaurant.name}</h2><span className="num">#{order.order_id.slice(-5).toUpperCase()}</span></header>
          {order.status === 'CANCELLED' ? <p className="cancelled">Cancelled. You will not be charged.</p> : (
            <>
              <div className="eta">
                <p>{order.status === 'DELIVERED' ? <b>Delivered</b> : <><b className="num">{order.minutes_remaining}</b> min to go</>}</p>
                <div className="lane" style={{ '--at': STAGES.findIndex(([s]) => s === order.status) / 4 } as CSSProperties} aria-hidden="true"><Scooter /></div>
              </div>
              <ol className="stages">
                {STAGES.map(([status, label]) => {
                  const done = order.timeline.some((t) => t.status === status);
                  return <li key={status} className={order.status === status ? 'now' : done ? 'done' : ''} aria-current={order.status === status ? 'step' : undefined}>{label}</li>;
                })}
              </ol>
            </>
          )}
          <p className="line total"><span>{order.items.reduce((n, i) => n + i.quantity, 0) === 1 ? '1 item' : `${order.items.reduce((n, i) => n + i.quantity, 0)} items`} to {order.delivery_address}</span><span className="num">{rupees(order.total)}</span></p>
          <div className="actions">
            {order.can_cancel && <button className="quiet danger" onClick={() => attempt(async () => onOrder(await api('POST', `/api/orders/${order.order_id}/cancel`)))}>Cancel order</button>}
            {!order.can_cancel && <button className="quiet" onClick={() => onOrder(null)}>Hide</button>}
          </div>
        </section>
      )}

      {(filled || !order) && (
        <section className="slip">
          <header><h2>{filled ? cart.restaurant?.name : 'Your cart'}</h2>{filled && <span className="num">{cart.eta_minutes} min</span>}</header>
          {!filled ? <p className="hint">Nothing here yet. Dishes Genie picks for you will appear here.</p> : (
            <>
              <ul className="lines">
                {cart.items.map((item) => (
                  <li key={item.line_id}><DishArt name={item.name} />
                    <p className="line"><span><VegMark type={item.veg_type} /> {item.name}</span><i /><span className="num">{rupees(item.line_total)}</span></p>
                    <div className="stepper">
                      <button aria-label={`One less ${item.name}`} disabled={busy} onClick={() => setQuantity(item, item.quantity - 1)}>−</button>
                      <span className="num">{item.quantity}</span>
                      <button aria-label={`One more ${item.name}`} disabled={busy} onClick={() => setQuantity(item, item.quantity + 1)}>+</button>
                      <small>{item.added_by ? `Added by ${item.added_by}` : item.allergens.length > 0 ? `Contains ${item.allergens.map((a) => a.replaceAll('_', ' ')).join(', ')}` : 'No listed allergens'}</small>
                    </div>
                  </li>
                ))}
              </ul>
              <p className="line total"><span>Total</span><i /><span className="num">{rupees(total)}</span></p>
              {cart.warnings.map((w) => <p key={w} className="notice">{w}</p>)}
              <div className="actions">
                <button className="primary" disabled={busy} onClick={onCheckout}>Review order</button>
                <button className="quiet" onClick={share}>Order with friends</button>
              </div>
              {link && <p className="notice" role="status">Link copied. Friends can add dishes from this restaurant:<br /><a href={link}>{link}</a></p>}
            </>
          )}
          <Problem>{problem}</Problem>
        </section>
      )}
    </aside>
  );
}
