/**
 * Genie without a model. Rules decide, the MCP tools act, and every number in a reply comes from a tool result.
 * It is the default when no LLM key is set and the fallback when a provider fails.
 */
import { rupees } from '../domain/spending.ts';
import type { CartResult, PreviewResult, SearchResult } from '../mcp/schemas.ts';
import type { Option, State } from './state.ts';
import type { Toolbox, ToolError } from './toolbox.ts';
import type { Understanding } from './understand.ts';

export interface PlannerContext {
  u: Understanding;
  state: State;
  box: Toolbox;
  cart: CartResult;
  city: string;
  restaurants: { id: string; name: string }[];
  suggest: () => Promise<{ cuisines: string[]; reason: string; meal: string }>;
}
export interface PlannerReply { reply: string; options?: { items: Option[]; quantity: number }; asked?: boolean; replace?: State['replace'] }

type Found = SearchResult['restaurants'][number];
type FoundDish = Found['dishes'][number];
type CartLine = CartResult['items'][number];

const words = (list: string[]) => list.map((a) => a.replaceAll('_', ' ')).join(' or ');

export function dishOption(dish: FoundDish, restaurant: { name: string }): Option {
  return {
    kind: 'dish', id: dish.dish_id, label: dish.name, price: dish.price, eta: dish.eta_minutes, veg_type: dish.veg_type,
    detail: `${restaurant.name}, rated ${dish.rating}`,
  };
}

/** One option per dish name, best first, so three choices are really three choices. */
export function distinctOptions(result: SearchResult, limit = 3): Option[] {
  const out = new Map<string, Option>();
  const longest = Math.max(0, ...result.restaurants.map((r) => r.dishes.length));
  for (let i = 0; i < longest; i += 1) {
    for (const restaurant of result.restaurants) {
      const dish = restaurant.dishes[i];
      const base = dish?.name.replace(/ \((?:Combo|Large|Regular|Special)\)$/, '');
      if (dish && base && !out.has(base)) out.set(base, dishOption(dish, restaurant));
    }
  }
  return [...out.values()].slice(0, limit);
}

/** Dishes from a search that a reply names, in the order it names them. */
export function optionsMentioned(reply: string, result: SearchResult): Option[] {
  const text = reply.toLowerCase();
  const found = new Map<string, { at: number; option: Option }>();
  for (const restaurant of result.restaurants) {
    for (const dish of restaurant.dishes) {
      const at = text.indexOf(dish.name.toLowerCase());
      if (at >= 0 && !found.has(dish.name)) found.set(dish.name, { at, option: dishOption(dish, restaurant) });
    }
  }
  return [...found.values()].sort((a, b) => a.at - b.at).map((f) => f.option).slice(0, 5);
}

export function describePreview(p: PreviewResult, hinglish: boolean): string {
  // In a group order the same dish can be on two lines, one for each person.
  const count = new Map<string, number>();
  for (const i of p.cart.items) count.set(i.name, (count.get(i.name) ?? 0) + i.quantity);
  const items = [...count].map(([name, quantity]) => `${quantity} x ${name}`).join(', ');
  const base = hinglish
    ? `${items}, ${p.cart.restaurant?.name} se. Total ${rupees(p.cart.total)}, lagbhag ${p.cart.eta_minutes} minute.`
    : `${items} from ${p.cart.restaurant?.name}. Total ${rupees(p.cart.total)}, about ${p.cart.eta_minutes} minutes.`;
  const extra = p.requires_second_confirmation
    ? hinglish ? ' Amount zyada hai, isliye main do baar poochunga.' : ' That is high enough that I will check with you twice.'
    : '';
  return `${base}${extra} ${hinglish ? 'Order kar doon?' : 'Shall I place it?'}`;
}

export async function plan(ctx: PlannerContext): Promise<PlannerReply> {
  const { u, state, box, cart } = ctx;
  const say = (en: string, hi: string) => (u.hinglish ? hi : en);
  const failed = (e: ToolError): PlannerReply => ({ reply: say(`I could not do that. ${e.message}`, `Yeh nahi ho paya. ${e.message}`) });

  async function preview(prefix = ''): Promise<PlannerReply> {
    const result = await box.call('preview_order');
    if (!result.ok) return failed(result.error);
    return { reply: `${prefix}${describePreview(result.data, u.hinglish)}` };
  }

  async function addAndPreview(dishId: string, quantity: number, prefix = ''): Promise<PlannerReply> {
    const added = await box.call('add_to_cart', { dish_id: dishId, quantity });
    if (added.ok) {
      state.lastDishId = dishId;
      return preview(prefix);
    }
    if (added.error.code === 'CART_RESTAURANT_CONFLICT') {
      return {
        asked: true, replace: { dish_id: dishId, quantity },
        reply: say(
          `Your cart has items from ${cart.restaurant?.name}, and one order can only come from one restaurant. Shall I empty the cart and start with this instead?`,
          `Cart mein ${cart.restaurant?.name} ka khana hai, aur ek order ek hi restaurant se hota hai. Cart khali karke yeh daal doon?`),
      };
    }
    return failed(added.error);
  }

  const filters = (quantity: number) => ({
    ...(u.cuisine && { cuisine: u.cuisine }),
    ...(u.maxTotal !== null && { max_price: Math.max(1, Math.floor(u.maxTotal / quantity)) }),
    ...(u.maxEta !== null && { max_eta_minutes: u.maxEta }),
    ...(u.minRating !== null && { min_rating: u.minRating }),
    ...(u.minSpice !== null && { min_spice: u.minSpice }),
    ...(u.maxSpice !== null && { max_spice: u.maxSpice }),
    ...(u.milder && { max_spice: 2 }),
  });

  /** Why nothing matched, taken from the server's own exclusion counts. */
  function explainNothing(r: SearchResult, wanted: string): string {
    const { excluded: x } = r;
    if (x.matched_before_filters === 0) return say(`No restaurant in ${ctx.city} on Twiggy sells ${wanted}.`, `${ctx.city} mein Twiggy par ${wanted} koi nahi bechta.`);
    const top = Object.entries({ allergen: x.allergen, diet: x.diet, closed: x.closed, price: x.price, too_slow: x.too_slow, rating: x.rating, spice: x.spice })
      .sort((a, b) => b[1] - a[1])[0]![0];
    if (top === 'allergen') return say(`I will not add ${wanted}: every match contains ${words(x.blocked_allergens)}, which you avoid.`, `${wanted} nahi daal sakta: sab mein ${words(x.blocked_allergens)} hai, jo aap avoid karte hain.`);
    if (top === 'diet') return say(`${wanted} does not fit your ${r.applied_diet} diet.`, `${wanted} aapki ${r.applied_diet} diet mein nahi aata.`);
    const reason: Record<string, [string, string]> = {
      closed: ['the places that sell it are closed now', 'jahan milta hai woh abhi band hain'],
      price: ['the matches cost more than your limit', 'sab aapke budget se mehenge hain'],
      too_slow: ['nothing would arrive in time', 'time par koi nahi pahunchega'],
      rating: ['nothing is rated that high', 'itni rating wala kuch nahi hai'],
      spice: ['nothing has that spice level', 'us spice level ka kuch nahi hai'],
    };
    return say(`I could not find ${wanted}: ${reason[top]![0]}.`, `${wanted} nahi mila: ${reason[top]![1]}.`);
  }

  async function alternatives(quantity: number, firstSearch: SearchResult): Promise<Option[]> {
    const x = firstSearch.excluded;
    const soft = x.price + x.too_slow + x.spice + x.rating > 0;
    const base = u.terms.length > 0 ? { query: u.terms.join(' ') } : {};
    const attempts: Record<string, unknown>[] = [];
    // Same food with the soft limits lifted, closest first. The reply states the real price and time.
    if (u.terms.length > 1) for (const term of [...u.terms].reverse()) attempts.push({ ...filters(quantity), query: term });
    if (soft) attempts.push({ ...base, ...(u.cuisine && { cuisine: u.cuisine }), sort: x.too_slow > x.price ? 'eta' : 'price' });
    attempts.push({ ...filters(quantity), cuisine: undefined }, { sort: 'price' });
    for (const attempt of attempts) {
      // Without its own price filter an attempt is allowed past the stated limit. The reply says so, and nothing is added.
      if (!('max_price' in attempt)) box.limits.maxTotal = null;
      const r = await box.call('search_restaurants', { ...attempt, limit: 6 });
      if (r.ok && r.data.total_matching_dishes > 0) return distinctOptions(r.data);
    }
    return [];
  }

  /** Several dishes in one sentence must come from one restaurant. Returns null if no restaurant has them all. */
  async function orderSeveral(): Promise<PlannerReply | null> {
    const found: { quantity: number; byRestaurant: Map<string, FoundDish> }[] = [];
    for (const { terms, quantity } of u.several) {
      const r = await box.call('search_restaurants', { ...filters(1), query: terms.join(' '), limit: 20, ...(u.restaurant && { restaurant_id: u.restaurant.id }) });
      if (!r.ok || r.data.total_matching_dishes === 0) return null;
      found.push({ quantity, byRestaurant: new Map(r.data.restaurants.map((x) => [x.restaurant_id, x.dishes[0]!])) });
    }
    const shared = [...found[0]!.byRestaurant.keys()].filter((id) => found.every((f) => f.byRestaurant.has(id)));
    const home = shared.find((id) => id === cart.restaurant?.restaurant_id) ?? shared[0];
    if (!home) return null;
    if (cart.restaurant && cart.restaurant.restaurant_id !== home) return addAndPreview(found[0]!.byRestaurant.get(home)!.dish_id, found[0]!.quantity);
    for (const { quantity, byRestaurant } of found) {
      const dish = byRestaurant.get(home)!;
      const added = await box.call('add_to_cart', { dish_id: dish.dish_id, quantity: u.quantity && found.every((f) => f.quantity === 1) ? u.quantity : quantity });
      if (!added.ok) return failed(added.error);
      state.lastDishId = dish.dish_id;
    }
    return preview();
  }

  async function order(): Promise<PlannerReply> {
    if (u.restaurantNotFound) {
      const asked = u.restaurantNotFound;
      const number = /\d+/.exec(asked)?.[0];
      const askedWords = asked.split(/\W+/).filter((w) => w.length > 2 && !/\d/.test(w));
      const score = (name: string) => (number && new RegExp(`\\b${number}$`).test(name) ? 2 : 0) + askedWords.filter((w) => name.toLowerCase().includes(w)).length;
      const close = ctx.restaurants.map((r) => ({ r, s: score(r.name) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 3);
      const items: Option[] = close.map(({ r }) => ({ kind: 'restaurant', id: r.id, label: r.name, detail: ctx.city, price: null, eta: null }));
      return {
        asked: true, ...(items.length > 0 && { options: { items, quantity: Math.max(1, u.quantity ?? 1) } }),
        reply: say(
          `There is no restaurant called "${asked}" in ${ctx.city}.${items.length > 0 ? ' Did you mean one of these?' : ' Which food would you like?'}`,
          `${ctx.city} mein "${asked}" naam ka restaurant nahi hai.${items.length > 0 ? ' Inmein se koi?' : ' Kya khana hai?'}`),
      };
    }

    // The user may be naming one of the options just shown.
    const named = u.terms.length > 0 ? state.options?.items.find((o) => u.terms.every((t) => o.label.toLowerCase().includes(t))) : undefined;
    if (named?.kind === 'dish') return addAndPreview(named.id, Math.max(1, u.quantity ?? state.options!.quantity));

    let note = '';
    if (u.several.length > 1) {
      const all = await orderSeveral();
      if (all) return all;
      const [first] = u.several;
      note = say(`I could not find all of those at one restaurant, so I started with the ${first!.terms.join(' ')}. `, `Sab ek hi restaurant mein nahi mile, isliye pehle ${first!.terms.join(' ')}. `);
      u.terms = first!.terms;
      u.quantity = first!.quantity;
    }

    const quantity = Math.max(1, u.quantity ?? state.options?.quantity ?? 1);
    const query = u.terms.join(' ');
    let cuisine: string | null = u.cuisine;
    let prefix = note;
    if (!query && !cuisine && !u.restaurant && u.anything) {
      const idea = await ctx.suggest();
      cuisine = idea.cuisines[0] ?? null;
      prefix = say(`${idea.reason}: `, 'Yeh try kijiye: ');
    }
    const args = { ...filters(quantity), ...(query && { query }), ...(cuisine && { cuisine }), ...(u.restaurant && { restaurant_id: u.restaurant.id }) };

    // Stay with the restaurant already in the cart when it has a match.
    let result = cart.restaurant && !u.restaurant
      ? await box.call('search_restaurants', { ...args, restaurant_id: cart.restaurant.restaurant_id }) : null;
    if (!result?.ok || result.data.total_matching_dishes === 0) result = await box.call('search_restaurants', args);
    if (!result.ok) return failed(result.error);

    const pool = result.data.restaurants.flatMap((r) => r.dishes.map((d) => ({ r, d })));
    const best = (u.diet === 'nonveg' && pool.find((x) => x.d.veg_type === 'nonveg')) || pool[0];
    if (best) return addAndPreview(best.d.dish_id, quantity, prefix);

    const limit = u.maxTotal;
    const wanted = query || (cuisine && (/food|desserts|biryani/i.test(cuisine) ? cuisine.toLowerCase() : `${cuisine} food`)) || (u.restaurant ? `a match at ${u.restaurant.name}` : say('that', 'aisa kuch'));
    const items = await alternatives(quantity, result.data);
    const why = explainNothing(result.data, wanted);
    if (items.length === 0) return { reply: why, asked: true };
    const above = limit !== null && items.some((i) => (i.price ?? 0) * quantity > limit);
    return {
      asked: true, options: { items, quantity },
      reply: `${why} ${above
        ? say(`Nothing safe for you fits ${rupees(limit)}. These come closest. Want one?`, `${rupees(limit)} mein aapke liye kuch nahi mila. Yeh sabse kareeb hain. Koi chahiye?`)
        : say('These are safe for you. Want one?', 'Yeh aapke liye theek hain. Koi pasand hai?')}`,
    };
  }

  /** The line a phrase points at: by name, else the last one touched, else the only one. */
  function lineFor(terms: string[]): CartLine | undefined {
    if (terms.length > 0) return cart.items.find((i) => terms.every((t) => i.name.toLowerCase().includes(t)));
    return cart.items.find((i) => i.dish_id === state.lastDishId) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
  }
  const whichLine = (): PlannerReply => ({
    asked: true, reply: say(`Which one: ${cart.items.map((i) => i.name).join(', ')}?`, `Kaunsa: ${cart.items.map((i) => i.name).join(', ')}?`),
  });

  const notInCart = (terms: string[]): PlannerReply => ({
    asked: true, reply: say(
      `There is no ${terms.join(' ')} in your cart. You have ${cart.items.map((i) => i.name).join(', ')}. Which one should I change?`,
      `Cart mein ${terms.join(' ')} nahi hai. Abhi ${cart.items.map((i) => i.name).join(', ')} hai. Kaunsa badloon?`),
  });

  async function setQuantity(line: CartLine | undefined, quantity: number): Promise<PlannerReply> {
    if (!line) return whichLine();
    const result = await box.call('update_cart_item', { dish_id: line.dish_id, quantity });
    if (!result.ok) return failed(result.error);
    state.lastDishId = quantity > 0 ? line.dish_id : null;
    if (result.data.item_count === 0) return { reply: say('Removed. Your cart is empty now.', 'Hata diya. Cart ab khali hai.') };
    return preview();
  }

  async function swap(): Promise<PlannerReply> {
    if (cart.items.length === 0) return order();
    const line = lineFor(u.outTerms);
    if (!line) return u.outTerms.length > 0 ? notInCart(u.outTerms) : whichLine();
    if (u.milder && line.spice_level === 0) return { reply: say(`${line.name} is already not spicy at all.`, `${line.name} mein bilkul mirch nahi hai.`) };
    const found = await box.call('search_restaurants', {
      ...filters(line.quantity), restaurant_id: cart.restaurant!.restaurant_id,
      ...(u.terms.length > 0 && { query: u.terms.join(' ') }),
      ...(u.milder && { max_spice: line.spice_level - 1 }),
      ...(u.cheaper && { max_price: line.unit_price - 1 }),
    });
    if (!found.ok) return failed(found.error);
    const next = found.data.restaurants[0]?.dishes.find((d) => d.dish_id !== line.dish_id);
    if (!next) {
      return { reply: say(
        `${cart.restaurant!.name} has nothing that fits. I left ${line.name} in your cart.`,
        `${cart.restaurant!.name} mein aisa kuch nahi hai. ${line.name} cart mein hi hai.`) };
    }
    // Add before removing, so a refusal leaves the cart as it was.
    const added = await box.call('add_to_cart', { dish_id: next.dish_id, quantity: line.quantity });
    if (!added.ok) return failed(added.error);
    const removed = await box.call('update_cart_item', { dish_id: line.dish_id, quantity: 0 });
    if (!removed.ok) return failed(removed.error);
    state.lastDishId = next.dish_id;
    const heat = u.milder ? say(` (spice ${next.spice_level} instead of ${line.spice_level})`, ` (mirch ${line.spice_level} se ${next.spice_level})`) : '';
    return preview(say(`Swapped ${line.name} for ${next.name}${heat}. `, `${line.name} ki jagah ${next.name}${heat}. `));
  }

  async function pick(): Promise<PlannerReply> {
    const { items, quantity } = state.options!;
    const byLeast = (key: 'price' | 'eta') => [...items].sort((a, b) => (a[key] ?? Infinity) - (b[key] ?? Infinity))[0];
    const chosen = u.pick === 'last' ? items.at(-1) : u.pick === 'cheapest' ? byLeast('price') : u.pick === 'fastest' ? byLeast('eta') : items[(u.pick as number) - 1];
    if (!chosen) return { asked: true, reply: say(`I only showed ${items.length}. Which one?`, `Maine sirf ${items.length} dikhaye. Kaunsa?`) };
    if (chosen.kind === 'dish') return addAndPreview(chosen.id, quantity);
    const menu = await box.call('search_restaurants', { restaurant_id: chosen.id });
    if (!menu.ok) return failed(menu.error);
    const dish = menu.data.restaurants[0]?.dishes[0];
    if (!dish) return { asked: true, reply: explainNothing(menu.data, say(`anything at ${chosen.label}`, `${chosen.label} ka khana`)) };
    return addAndPreview(dish.dish_id, quantity, say(`Their best match for you: `, 'Aapke liye unka best: '));
  }

  async function usual(): Promise<PlannerReply> {
    const memory = await box.call('get_usual_order', u.restaurant ? { restaurant_id: u.restaurant.id } : {});
    if (!memory.ok) return failed(memory.error);
    const { found, restaurant, items, times_ordered } = memory.data;
    if (!found || !restaurant) return { asked: true, reply: say('I do not have a past order to go by yet. What would you like today?', 'Abhi tak koi purana order nahi hai. Aaj kya khana hai?') };
    if (!restaurant.is_open) return { asked: true, reply: say(`Your usual place, ${restaurant.name}, is closed now. Want something similar?`, `${restaurant.name} abhi band hai. Kuch aur dekhein?`) };
    const safe = items.filter((i) => i.allowed_for_you);
    if (safe.length === 0) return { asked: true, reply: say('Your usual no longer fits your diet or allergens. What would you like instead?', 'Aapka usual ab aapki diet mein fit nahi hota. Kuch aur?') };
    if (cart.restaurant && cart.restaurant.restaurant_id !== restaurant.restaurant_id) {
      return { reply: say(
        `Your usual is from ${restaurant.name}, but your cart has items from ${cart.restaurant.name}. Say "clear cart" first, then ask again.`,
        `Aapka usual ${restaurant.name} se hai, par cart mein ${cart.restaurant.name} ka khana hai. Pehle "clear cart" boliye.`) };
    }
    for (const item of safe) {
      const added = await box.call('add_to_cart', { dish_id: item.dish_id, quantity: item.quantity });
      if (!added.ok) return failed(added.error);
      state.lastDishId = item.dish_id;
    }
    return preview(say(`Your usual from ${restaurant.name}, ordered ${times_ordered} ${times_ordered === 1 ? 'time' : 'times'} before: `, `${restaurant.name} se aapka usual: `));
  }

  switch (u.act) {
    case 'greet':
      return { asked: true, reply: say('Hello. Tell me what you feel like eating, and any budget or time limit.', 'Namaste. Bataiye kya khana hai, aur budget ya time limit ho toh woh bhi.') };
    case 'thanks': return { reply: say('You are welcome. Enjoy your meal.', 'Shukriya. Khana enjoy kijiye.') };
    case 'help':
      return { asked: true, reply: 'Describe a meal, for example "something spicy under ₹300 in 30 minutes". I show a preview and order only after you say yes. You can also say "make it two", "swap the paneer", "my usual", "where is my order" or "cancel my order".' };
    case 'track': {
      const r = await box.call('track_order');
      if (!r.ok) return failed(r.error);
      const status = r.data.status.replaceAll('_', ' ').toLowerCase();
      const left = r.data.minutes_remaining;
      return { reply: say(
        `Your ${r.data.restaurant.name} order is ${status}${left > 0 ? `, about ${left} minutes to go` : ''}.`,
        `${r.data.restaurant.name} wala order: ${status}${left > 0 ? `, lagbhag ${left} minute aur` : ''}.`) };
    }
    case 'cancel_order': {
      const latest = await box.call('track_order');
      if (!latest.ok) return failed(latest.error);
      const r = await box.call('cancel_order', { order_id: latest.data.order_id });
      if (!r.ok) return failed(r.error);
      return { reply: say(`Cancelled your ${r.data.restaurant.name} order of ${rupees(r.data.total)}.`, `${r.data.restaurant.name} ka ${rupees(r.data.total)} wala order cancel kar diya.`) };
    }
    case 'clear_cart': {
      const r = await box.call('clear_cart');
      return r.ok ? { reply: say('Your cart is empty.', 'Cart khali kar diya.') } : failed(r.error);
    }
    case 'show_cart':
      if (cart.item_count === 0) return { asked: true, reply: say('Your cart is empty. What would you like?', 'Cart khali hai. Kya khana hai?') };
      return preview();
    case 'yes':
    case 'checkout':
      if (state.replace) {
        const { dish_id, quantity } = state.replace;
        const r = await box.call('add_to_cart', { dish_id, quantity, replace_cart: true });
        if (!r.ok) return failed(r.error);
        state.lastDishId = dish_id;
        return preview();
      }
      if (cart.item_count > 0) return preview();
      return { asked: true, reply: say('There is nothing in your cart yet. What would you like?', 'Cart mein abhi kuch nahi hai. Kya khana hai?') };
    case 'no':
      return { reply: cart.item_count > 0
        ? say('Fine, I have not ordered anything. Your cart is still there if you want to change it.', 'Theek hai, kuch order nahi kiya. Cart waisa hi hai.')
        : say('Fine. Tell me when you are hungry.', 'Theek hai. Bhook lage toh bataiye.') };
    case 'suggest': {
      const idea = await ctx.suggest();
      const items: Option[] = [];
      for (const cuisine of idea.cuisines.slice(0, 2)) {
        const r = await box.call('search_restaurants', { cuisine, limit: 3 });
        if (r.ok) items.push(...distinctOptions(r.data, 2));
      }
      if (items.length === 0) return order();
      return { asked: true, options: { items: items.slice(0, 3), quantity: 1 }, reply: say(`${idea.reason}. How about one of these?`, 'Yeh kaisa rahega?') };
    }
    case 'pick': return pick();
    case 'usual': return usual();
    case 'swap': return swap();
    case 'remove': {
      const line = lineFor(u.terms);
      return !line && u.terms.length > 0 ? notInCart(u.terms) : setQuantity(line, 0);
    }
    case 'add_more': {
      const line = lineFor([]);
      return setQuantity(line, (line?.quantity ?? 0) + 1);
    }
    case 'set_quantity': {
      const line = lineFor([]);
      if (!line && state.options) {
        return { asked: true, options: { ...state.options, quantity: Math.max(1, u.quantity ?? 1) }, reply: say('Sure. Which one?', 'Zaroor. Kaunsa?') };
      }
      return setQuantity(line, u.quantity === -2 ? (line?.quantity ?? 1) * 2 : u.quantity ?? 1);
    }
    case 'order': return order();
  }
}
