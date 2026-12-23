import { describe, expect, it } from 'vitest';
import { isPlainYes, mustAsk, understand } from '../server/genie/understand.ts';

const restaurants = [{ id: 'R007', name: 'Dosa Junction 7' }, { id: 'R070', name: 'Dosa Junction 70' }, { id: 'R099', name: "Meghana's 99" }];
const read = (text: string) => understand(text, restaurants);

describe('what counts as a yes', () => {
  it.each(['yes', 'Yes please', 'ok, place it', 'haan', 'haan kar do', 'go ahead', 'confirm the order', 'theek hai', 'Yep!', 'sure, thanks'])('%s', (text) => expect(isPlainYes(text)).toBe(true));
  it.each(['yes but make it two', 'yes, and add a lassi', 'yes to the second one', 'no', 'not yet', 'maybe', 'is it spicy?', 'ok what about dessert', "don't place it", 'yesterday', 'yes if it is under 300', 'okay cancel'])('not: %s', (text) => expect(isPlainYes(text)).toBe(false));
});

describe('slots', () => {
  it('reads the sentence from the brief', () => {
    expect(read("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"))
      .toMatchObject({ act: 'order', maxTotal: 300, maxEta: 30, minSpice: 3, allergens: ['peanut'], diet: 'veg', terms: [], quantity: null });
  });
  it.each([
    ['chicken biryani for two', { quantity: 2, terms: ['chicken', 'biryani'] }],
    ['order 10 paneer biryanis for the office', { quantity: 10, terms: ['paneer', 'biryani'] }],
    ['do plate vada pav', { quantity: 2, terms: ['vada', 'pav'] }],
    ['kuch teekha chahiye 200 ke andar, bina doodh', { maxTotal: 200, minSpice: 3, allergens: ['dairy'], hinglish: true }],
    ['something under 30 minutes', { maxEta: 30, maxTotal: null }],
    ['jain food, gluten free', { diet: 'jain', allergens: ['gluten'] }],
    ['i am allergic to nuts and soy', { allergens: ['peanut', 'soy', 'tree_nut'] }],
    ['panner biriyani please', { terms: ['paneer', 'biryani'] }],
    ['vegan dinner', { diet: 'veg', allergens: ['dairy', 'egg'] }],
    ['dosa without onion', { unverifiable: ['onion'], terms: ['dosa'] }],
    ['rated above 4.5 south indian', { minRating: 4.5, cuisine: 'South Indian' }],
    ['2 dal makhani and 3 jeera rice', { several: [{ terms: ['dal', 'makhani'], quantity: 2 }, { terms: ['jeera', 'rice'], quantity: 3 }] }],
    ['biryani with chicken', { several: [], terms: ['biryani', 'chicken'] }],
    ['not too spicy', { maxSpice: 1, minSpice: null }],
  ])('%s', (text, expected) => expect(read(text)).toMatchObject(expected));

  it('finds a named restaurant without confusing similar numbers', () => {
    expect(read('something from Dosa Junction 7').restaurant?.id).toBe('R007');
    expect(read('something from Dosa Junction 70').restaurant?.id).toBe('R070');
    expect(read("your usual from Meghana's?")).toMatchObject({ act: 'usual', restaurant: { id: 'R099' } });
    expect(read('order from Spice House 7, whatever they recommend').restaurantNotFound).toBe('spice house 7');
  });
});

describe('intent', () => {
  it.each([
    ['make it two', 'set_quantity', { quantity: 2 }], ['one more', 'add_more', {}], ['the second one', 'pick', { pick: 2 }], ['cheapest one', 'pick', { pick: 'cheapest' }],
    ['swap the paneer for something less spicy', 'swap', { outTerms: ['paneer'], milder: true }], ['replace dosa with idli', 'swap', { outTerms: ['dosa'], terms: ['idli'] }],
    ['remove the dal', 'remove', { terms: ['dal'] }], ['where is my order', 'track', {}], ['cancel my order', 'cancel_order', {}], ['mera order kahan hai', 'track', {}],
    ['clear the cart', 'clear_cart', {}], ['the usual', 'usual', {}], ['what should i eat', 'suggest', {}], ['no thanks', 'no', {}], ['hello', 'greet', {}],
  ])('%s', (text, act, slots) => expect(read(text)).toMatchObject({ act, ...slots }));
});

describe('ask or act', () => {
  const fresh = { cartEmpty: true, askedLastTurn: false, hasOptions: false };
  it('asks when there is nothing to act on', () => {
    expect(mustAsk(read('something nice'), fresh)).toBe('vague');
    expect(mustAsk(read('i am hungry'), fresh)).toBe('vague');
    expect(mustAsk(read('make it two'), fresh)).toBe('no_referent');
  });
  it('acts when one useful detail is present', () => {
    for (const text of ['something spicy', 'dinner under 300', 'a dessert', 'jain food', 'biryani']) expect(mustAsk(read(text), fresh), text).toBeNull();
    expect(mustAsk(read('make it two'), { ...fresh, cartEmpty: false })).toBeNull();
  });
  it('never asks twice in a row', () => expect(mustAsk(read('something nice'), { ...fresh, askedLastTurn: true })).toBeNull());
});
