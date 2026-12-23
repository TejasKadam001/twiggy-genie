/**
 * One chat turn. The order of the steps is the safety design:
 *   1. a plain yes to a visible preview places the order, in code, with no model involved
 *   2. a request that is too vague, or points at nothing, gets one question
 *   3. only then does a brain run (model or planner), with tools that cannot spend money
 *   4. any cart change ends in a fresh preview, whether or not the brain remembered
 */
import { config } from '../config.ts';
import { rupees } from '../domain/spending.ts';
import { normaliseAllergens } from '../domain/safety.ts';
import type { Diet } from '../domain/types.ts';
import { AppError } from '../errors.ts';
import { newId } from '../ids.ts';
import type { OrderResult } from '../mcp/schemas.ts';
import type { Services } from '../services/index.ts';
import { runAgent } from './agent.ts';
import { createChat, type Chat } from './llm.ts';
import { describePreview, optionsMentioned, plan, type PlannerReply } from './planner.ts';
import { emptyState, type GenieEvent, type Outcome, type State, type TurnResult } from './state.ts';
import { openToolbox, type FetchLike, type Limits } from './toolbox.ts';
import { mustAsk, understand } from './understand.ts';

const RANK: Record<Diet, number> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };
const stricter = (a: Diet | null, b: Diet | null): Diet | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
const CLAIMS_PLACED = /\border (?:has been|is|was) (?:now )?(?:placed|confirmed)|\bi(?:'ve| have)? (?:just )?placed\b|\bplaced (?:your|the) order\b/i;

export function createGenie(services: Services, fetchMcp: FetchLike, chat: Chat | null = createChat()) {
  const busy = new Set<string>();

  async function conversation(userId: string): Promise<{ id: string; state: State }> {
    const [row] = await services.db.query<{ id: string; state: Partial<State> }>(
      'select id, state from conversations where user_id = $1 order by created_at desc limit 1', [userId]);
    if (row) return { id: row.id, state: { ...emptyState(), ...row.state } };
    return startOver(userId);
  }
  async function startOver(userId: string) {
    const id = newId('cnv');
    await services.db.query('insert into conversations (id, user_id) values ($1,$2)', [id, userId]);
    return { id, state: emptyState() };
  }
  const history = (conversationId: string, limit: number) => services.db.query<{ role: 'user' | 'assistant'; content: string; trace: unknown[] }>(
    `select role, content, trace from (select * from messages where conversation_id = $1 order by id desc limit $2) m order by id`, [conversationId, limit]);

  async function turn(userId: string, token: string, text: string, emit: (e: GenieEvent) => void): Promise<TurnResult> {
    const [{ id, state }, profile] = await Promise.all([conversation(userId), services.auth.profile(userId)]);
    const restaurants = await services.catalogue.restaurantNames(profile.city);
    const u = understand(text, restaurants);

    // Things to avoid are remembered for the whole conversation. A price limit belongs to one request.
    state.allergens = normaliseAllergens([...state.allergens, ...u.allergens]);
    state.diet = stricter(state.diet, u.diet === 'nonveg' ? null : u.diet);
    const limits: Limits = { allergens: state.allergens, diet: state.diet, maxTotal: u.maxTotal };

    const box = await openToolbox({ url: `${config.publicUrl}/mcp`, token, fetch: fetchMcp, limits, emit });
    const usage = { input_tokens: 0, output_tokens: 0, cost_usd: 0 };
    let brain: TurnResult['brain'] = 'runtime';
    let fellBack = false;
    let outcome: Outcome = 'answered';
    let order: OrderResult | null = null;
    let answer: PlannerReply;
    let streamed = false;
    const say = (en: string, hi: string) => (u.hinglish ? hi : en);

    try {
      const pending = state.pending;
      state.pending = null; // A preview is good for exactly one reply.

      if (u.act === 'yes' && pending) {
        const placed = await box.call('place_order', { confirmation_id: pending.confirmation_id }, 'runtime');
        if (placed.ok) {
          order = placed.data;
          outcome = 'placed';
          state.options = null;
          state.replace = null;
          answer = { reply: say(
            `Ordered from ${order.restaurant.name} for ${rupees(order.total)}. It should reach you in about ${order.eta_minutes} minutes. I will update you here.`,
            `${order.restaurant.name} se ${rupees(order.total)} ka order ho gaya. Lagbhag ${order.eta_minutes} minute mein pahunchega. Main yahin update dunga.`) };
        } else if (placed.error.code === 'SECOND_CONFIRMATION_REQUIRED') {
          outcome = 'asked_again';
          state.pending = { confirmation_id: String(placed.error.second_confirmation_id), total: Number(placed.error.total), second: true };
          const over = (placed.error.reasons as string[]).includes('above_2000') ? rupees(2000) : `${rupees(profile.budget ?? 0)}`;
          answer = { asked: true, reply: say(
            `Checking once more: this order is ${rupees(state.pending.total)}, which is above ${over}. Do you still want it?`,
            `Ek baar phir pooch raha hoon: yeh order ${rupees(state.pending.total)} ka hai, ${over} se zyada. Pakka kar doon?`) };
        } else {
          const again = await box.call('preview_order', {}, 'runtime');
          if (again.ok) {
            outcome = 'previewed';
            state.pending = { confirmation_id: again.data.confirmation_id, total: again.data.cart.total, second: false };
          }
          answer = { reply: again.ok ? `${placed.error.message.split('. ')[0]}. ${describePreview(again.data, u.hinglish)}` : placed.error.message };
        }
      } else if (u.act === 'cancel_order' && pending) {
        // "Cancel my order" while a preview waits means this one, not an earlier order that is already on its way.
        answer = { reply: say('Fine, I have not placed it. Your cart is still there if you want to change it.', 'Theek hai, order nahi kiya. Cart waisa hi hai.') };
      } else {
        const cartNow = await services.cart.view(userId);
        const ask = mustAsk(u, { cartEmpty: cartNow.item_count === 0, askedLastTurn: state.asked, hasOptions: state.options !== null });
        const plannerContext = { u, state, box, cart: cartNow, city: profile.city, restaurants, suggest: () => services.taste.suggest(profile) };
        if (ask === 'no_referent') {
          answer = { asked: true, reply: say('Your cart is empty, so I am not sure what you mean. Which dish would you like?', 'Cart khali hai, isliye samajh nahi aaya. Kaunsi dish chahiye?') };
        } else if (ask === 'vague') {
          const idea = await services.taste.suggest(profile);
          const choices = idea.cuisines.slice(0, 2).join(say(' or ', ' ya ')) || 'something light';
          answer = { asked: true, reply: say(
            `Happy to help. What are you in the mood for: ${choices}, or a dish you have in mind?`,
            `Zaroor. Kya khane ka mood hai: ${choices}, ya koi khaas dish?`) };
        } else if (chat && u.act !== 'yes') {
          brain = 'llm';
          try {
            const past = (await history(id, 12)).map(({ role, content }) => ({ role, content }));
            const reply = await runAgent({
              chat, box, profile, cart: cartNow, state, text, history: past, mayCancel: u.act === 'cancel_order',
              onText: (delta) => { streamed = true; emit({ type: 'text', delta }); },
              onUsage: (input, output) => { usage.input_tokens += input; usage.output_tokens += output; },
            });
            answer = { reply, asked: reply.includes('?') };
            // Keep what the model offered, so that "the second one" works next turn.
            const items = box.seen.search && !box.seen.preview ? optionsMentioned(reply, box.seen.search) : [];
            if (items.length > 0) answer.options = { items, quantity: Math.max(1, u.quantity ?? state.options?.quantity ?? 1) };
          } catch (error) {
            console.error('model failed, planner takes over:', (error as Error).message);
            fellBack = true;
            brain = 'planner';
            // If the model already changed the cart, repeating the request could double it. Show what is there.
            answer = box.seen.cartChanged ? { reply: '' } : await plan(plannerContext);
          }
        } else {
          brain = 'planner';
          answer = await plan(plannerContext);
        }

        if (box.seen.cartChanged && !box.seen.preview && (box.seen.cart?.item_count ?? 0) > 0) {
          const forced = await box.call('preview_order', {}, 'runtime');
          answer.reply = forced.ok ? describePreview(forced.data, u.hinglish) : forced.error.message;
        }
        if (box.seen.preview) {
          outcome = 'previewed';
          state.pending = { confirmation_id: box.seen.preview.confirmation_id, total: box.seen.preview.cart.total, second: false };
        } else if (answer.options) outcome = 'offered_options';
        else if (answer.asked) outcome = 'asked';
        // A model may claim an order it cannot have placed. The facts win.
        const readAnOrder = box.trace.some((t) => t.ok && (t.tool === 'track_order' || t.tool === 'cancel_order'));
        if (brain === 'llm' && !readAnOrder && CLAIMS_PLACED.test(answer.reply)) {
          answer.reply = box.seen.preview ? describePreview(box.seen.preview, u.hinglish) : say('No order has been placed yet. What would you like?', 'Abhi koi order nahi hua hai. Kya chahiye?');
        }
        if (u.unverifiable.length > 0) {
          answer.reply += say(
            ` I cannot check for ${u.unverifiable.join(' or ')}, because the menu data does not list it.`,
            ` ${u.unverifiable.join(' ya ')} ka main check nahi kar sakta, menu data mein nahi hai.`);
        }
        state.options = answer.options ?? null;
        state.replace = answer.replace ?? null;
      }
    } finally {
      await box.close();
    }

    state.asked = outcome === 'asked' || outcome === 'offered_options';
    usage.cost_usd = (usage.input_tokens * config.llm.inputPricePerMTok + usage.output_tokens * config.llm.outputPricePerMTok) / 1e6;
    if (!streamed) for (const word of answer.reply.match(/\S+\s*/g) ?? []) emit({ type: 'text', delta: word });

    const result: TurnResult = {
      reply: answer.reply, outcome, brain, options: answer.options?.items ?? [], preview: box.seen.preview, order,
      cart: await services.cart.view(userId), trace: box.trace, usage, fell_back: fellBack,
    };
    await services.db.tx(async (q) => {
      await q.query('insert into messages (conversation_id, role, content) values ($1,$2,$3)', [id, 'user', text]);
      await q.query('insert into messages (conversation_id, role, content, trace) values ($1,$2,$3,$4::jsonb)', [id, 'assistant', result.reply, JSON.stringify(result.trace)]);
      await q.query('update conversations set state = $2::jsonb where id = $1', [id, JSON.stringify(state)]);
    });
    // The browser confirms by sending "yes", so it has no use for the id either.
    if (result.preview) result.preview = { ...result.preview, confirmation_id: '' };
    return result;
  }

  return {
    brain: chat ? `${config.llm.provider}/${config.llm.model}` : 'planner',

    async respond(userId: string, token: string, text: string, emit: (e: GenieEvent) => void): Promise<TurnResult> {
      if (busy.has(userId)) throw new AppError('CONFLICT', 'Genie is still answering your last message.');
      busy.add(userId);
      try {
        const result = await turn(userId, token, text, emit);
        emit({ type: 'done', result });
        return result;
      } finally {
        busy.delete(userId);
      }
    },
    async history(userId: string) {
      const { id } = await conversation(userId);
      return history(id, 60);
    },
    startOver,
  };
}
export type Genie = ReturnType<typeof createGenie>;
