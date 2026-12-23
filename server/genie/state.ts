import type { Diet } from '../domain/types.ts';
import type { CartResult, OrderResult, PreviewResult } from '../mcp/schemas.ts';

export interface Option {
  kind: 'dish' | 'restaurant';
  id: string;
  label: string;
  detail: string;
  price: number | null;
  eta: number | null;
  veg_type?: 'veg' | 'egg' | 'nonveg';
}

/** What a conversation remembers between turns. Plain data, stored as JSON. */
export interface State {
  /** The preview the user is looking at. Set by the runtime only. */
  pending: { confirmation_id: string; total: number; second: boolean } | null;
  options: { items: Option[]; quantity: number } | null;
  /** Limits said in this conversation. They only ever get stricter. */
  allergens: string[];
  diet: Diet | null;
  asked: boolean;
  lastDishId: string | null;
  replace: { dish_id: string; quantity: number } | null;
}

export const emptyState = (): State => ({
  pending: null, options: null, allergens: [], diet: null, asked: false, lastDishId: null, replace: null,
});

export type Outcome = 'answered' | 'asked' | 'offered_options' | 'previewed' | 'asked_again' | 'placed';

export interface TraceStep { tool: string; args: Record<string, unknown>; ok: boolean; summary: string; ms: number; by: 'genie' | 'runtime' }

export type GenieEvent =
  | { type: 'tool_start'; id: number; tool: string; args: Record<string, unknown>; by: TraceStep['by'] }
  | { type: 'tool_end'; id: number; ok: boolean; summary: string; ms: number }
  | { type: 'text'; delta: string }
  | { type: 'done'; result: TurnResult }
  | { type: 'error'; message: string };

export interface TurnResult {
  reply: string;
  outcome: Outcome;
  brain: 'llm' | 'planner' | 'runtime';
  options: Option[];
  preview: PreviewResult | null;
  order: OrderResult | null;
  cart: CartResult | null;
  trace: TraceStep[];
  usage: { input_tokens: number; output_tokens: number; cost_usd: number };
  /** True if the configured model failed and the planner finished the turn. */
  fell_back: boolean;
}
