import type { Db } from '../db/index.ts';
import { createAuth } from './auth.ts';
import { createCart } from './cart.ts';
import { createCatalogue } from './catalogue.ts';
import { createCheckout } from './checkout.ts';
import { createGroups } from './groups.ts';
import { createOrders } from './orders.ts';
import { createTaste } from './taste.ts';

export function createServices(db: Db) {
  const auth = createAuth(db);
  const catalogue = createCatalogue(db);
  const cart = createCart(db, auth);
  return {
    db, auth, catalogue, cart,
    checkout: createCheckout(db, auth),
    orders: createOrders(db),
    groups: createGroups(db, auth, cart, catalogue),
    taste: createTaste(db),
  };
}
export type Services = ReturnType<typeof createServices>;
