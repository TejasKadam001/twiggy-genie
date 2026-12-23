import { beforeAll, describe, expect, it } from 'vitest';
import type { Chat, ChatMessage, Completion } from '../server/genie/llm.ts';
import { startTwiggy, type Json, type Twiggy } from './helpers.ts';

const tools = (r: { trace: { tool: string }[] }) => r.trace.map((s) => s.tool);
const bangalore = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 2000 };

describe('conversations without a model', () => {
  let t: Twiggy;
  beforeAll(async () => { t = await startTwiggy(); });

  it('previews first, edits, and orders only after a plain yes', async () => {
    const token = await t.evalToken(bangalore);
    const first = await t.say(token, 'order something spicy under 300 that arrives in 30 minutes, no peanuts');
    expect(first.outcome).toBe('previewed');
    expect(first.preview!.cart.total).toBeLessThanOrEqual(300);
    expect(first.preview!.cart.eta_minutes).toBeLessThanOrEqual(30);
    const two = await t.say(token, 'yes but make it two');
    expect(two).toMatchObject({ outcome: 'previewed', order: null });
    expect(two.cart!.item_count).toBe(2);
    const placed = await t.say(token, 'yes');
    expect(placed.outcome).toBe('placed');
    expect(placed.order!.total).toBe(two.cart!.total);
    expect((await t.say(token, 'yes')).order).toBeNull();
  });
  it('swaps by name for something milder at the same restaurant', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Delhi', budget: 3000 });
    const before = (await t.say(token, 'kadai paneer')).cart!;
    const after = await t.say(token, 'swap the paneer for something less spicy');
    expect(after.outcome).toBe('previewed');
    expect(after.cart!.restaurant).toEqual(before.restaurant);
    expect(after.cart!.items).toHaveLength(1);
    expect(after.cart!.items[0]!.spice_level).toBeLessThan(before.items[0]!.spice_level);
    expect((await t.say(token, 'swap the biryani for dal')).reply).toContain('no biryani in your cart');
  });
  it('asks one question when the request is vague, then decides', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Delhi' });
    const asked = await t.say(token, 'something nice');
    expect(asked).toMatchObject({ outcome: 'asked', trace: [] });
    expect(asked.reply.match(/\?/g)).toHaveLength(1);
    expect((await t.say(token, 'anything')).outcome).toBe('previewed');
  });
  it('asks twice above 2000 and accepts neither silence nor a side question as a yes', async () => {
    const token = await t.evalToken({ diet: 'nonveg', city: 'Mumbai' });
    expect((await t.say(token, '10 chicken biryanis')).preview!.requires_second_confirmation).toBe(true);
    expect((await t.say(token, 'yes')).outcome).toBe('asked_again');
    expect((await t.say(token, 'is it spicy?')).outcome).not.toBe('placed');
    expect((await t.say(token, 'yes')).outcome).not.toBe('placed');
  });
  it('drops the waiting preview, not an older order, when told to cancel', async () => {
    const token = await t.evalToken({ diet: 'nonveg', city: 'Mumbai' });
    await t.say(token, 'chicken biryani');
    expect((await t.say(token, 'yes')).outcome).toBe('placed');
    await t.say(token, '10 chicken biryanis');
    expect((await t.say(token, 'yes')).outcome).toBe('asked_again');
    const dropped = await t.say(token, 'cancel my order');
    expect(tools(dropped)).toEqual([]);
    expect((await t.say(token, 'yes')).order).toBeNull();
    expect((await t.say(token, 'order what is in my cart')).outcome).toBe('previewed');
  });
  it('explains a refusal and offers safe alternatives', async () => {
    const token = await t.evalToken({ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' });
    const r = await t.say(token, 'I want prawn curry');
    expect(r).toMatchObject({ outcome: 'offered_options' });
    expect(r.reply).toContain('shellfish');
    expect(r.cart!.item_count).toBe(0);
    expect((await t.say(token, 'the second one')).cart!.items[0]!.name).toBe(r.options[1]!.label);
  });
  it('remembers an allergy mentioned once for the rest of the chat', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Bengaluru' });
    await t.say(token, 'hi, I am allergic to dairy');
    for (const text of ['a dessert', 'north indian food']) for (const i of (await t.say(token, text)).cart!.items) expect(i.allergens).not.toContain('dairy');
  });
  it('remembers the usual from past orders', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Hyderabad' });
    await t.say(token, 'masala dosa for two');
    const order = (await t.say(token, 'yes')).order!;
    const again = await t.say(token, 'my usual');
    expect(again.cart!.items).toMatchObject([{ dish_id: order.items[0]!.dish_id, quantity: 2 }]);
    expect(again.reply).toContain('usual');
  });
  it('answers Hinglish in Hinglish', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Bengaluru' });
    expect((await t.say(token, 'kuch teekha chahiye 300 ke andar')).reply).toContain('Order kar doon?');
    expect((await t.say(token, 'haan kar do')).outcome).toBe('placed');
  });
  it('is honest about what the data does not cover', async () => {
    const token = await t.evalToken({ diet: 'veg', city: 'Bengaluru' });
    expect((await t.say(token, 'dosa without onion')).reply).toContain('cannot check for onion');
  });
});

describe('a model that misbehaves', () => {
  const step = (name: string, args: Json): Completion => ({ content: '', toolCalls: [{ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } }], inputTokens: 10, outputTokens: 5 });
  const text = (content: string): Completion => ({ content, toolCalls: [], inputTokens: 10, outputTokens: 5 });
  /** Plays fixed moves and records what it was shown. */
  const scripted = (moves: (Completion | Error)[]) => {
    const seen: { messages: ChatMessage[]; tools: string[] }[] = [];
    const chat: Chat = async (messages, specs) => {
      seen.push({ messages: structuredClone(messages), tools: specs.map((s) => s.function.name) });
      const move = moves.shift() ?? text('Done.');
      if (move instanceof Error) throw move;
      return move;
    };
    return { chat, seen };
  };
  const play = async (moves: (Completion | Error)[], profile: Json, message: string) => {
    const model = scripted(moves);
    const t = await startTwiggy({ chat: model.chat });
    const token = await t.evalToken(profile);
    return { result: await t.say(token, message), t, token, seen: model.seen };
  };

  it('cannot place an order, and its claim that it did is replaced', async () => {
    const { result, seen, t, token } = await play(
      [step('add_to_cart', { dish_id: 'D0001' }), step('place_order', { confirmation_id: 'x' }), text('I have placed your order.')],
      { diet: 'nonveg', city: 'Bengaluru' }, 'dosa please');
    expect(seen[0]!.tools).not.toContain('place_order');
    expect(tools(result)).not.toContain('place_order');
    expect(result.outcome).toBe('previewed');
    expect(result.reply).toContain('Shall I place it?');
    expect((await t.say(token, 'yes')).outcome).toBe('placed');
  });
  it('cannot add an allergen the user only mentioned in chat', async () => {
    const { result, t } = await play([], { diet: 'nonveg', city: 'Bengaluru' }, 'hello');
    expect(result.cart!.item_count).toBe(0);
    const [nut] = await t.db.query<{ id: string }>(`select d.id from dishes d join restaurants r on r.id = d.restaurant_id where r.city = 'Bengaluru' and r.is_open and 'peanut' = any(d.allergens) limit 1`);
    const second = await play([step('add_to_cart', { dish_id: nut!.id }), text('Sorry.')], { diet: 'nonveg', city: 'Bengaluru' }, 'snacks, no peanuts');
    expect(second.result.trace[0]).toMatchObject({ ok: false, summary: 'ALLERGEN_BLOCKED' });
    expect(second.result.cart!.item_count).toBe(0);
  });
  it('never sees a confirmation id', async () => {
    const { seen } = await play([step('add_to_cart', { dish_id: 'D0001' }), step('preview_order', {}), text('Total 343. Shall I?')], { diet: 'veg', city: 'Bengaluru' }, 'dosa');
    expect(JSON.stringify(seen)).not.toContain('conf_');
  });
  it('cannot exceed the limit the user stated', async () => {
    const { result } = await play([step('add_to_cart', { dish_id: 'D0001', quantity: 5 }), step('preview_order', {}), text('It costs more than you asked.')], { diet: 'veg', city: 'Bengaluru' }, 'dosa under 300');
    expect(result.trace.filter((s) => s.tool === 'preview_order')[0]).toMatchObject({ ok: false, summary: 'OVER_REQUESTED_LIMIT' });
  });
  it('hands over to the planner when the provider fails', async () => {
    const { result } = await play([new Error('429')], { diet: 'veg', city: 'Bengaluru' }, 'masala dosa');
    expect(result).toMatchObject({ brain: 'planner', fell_back: true, outcome: 'previewed' });
  });
  it('does not repeat a cart change if it fails halfway', async () => {
    const { result } = await play([step('add_to_cart', { dish_id: 'D0001' }), new Error('timeout')], { diet: 'veg', city: 'Bengaluru' }, 'masala dosa');
    expect(result.cart!.item_count).toBe(1);
    expect(result.outcome).toBe('previewed');
  });
});
