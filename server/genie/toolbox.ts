/** Genie's only way to act: the public MCP server, over the same HTTP handler and token check as any other client. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Diet } from '../domain/types.ts';
import { rupees } from '../domain/spending.ts';
import type { CartResult, MenuResult, OrderResult, PreviewResult, SearchResult, UsualResult } from '../mcp/schemas.ts';
import type { GenieEvent, TraceStep } from './state.ts';

export type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

interface Results {
  search_restaurants: SearchResult; get_menu: MenuResult; add_to_cart: CartResult; update_cart_item: CartResult; clear_cart: CartResult;
  view_cart: CartResult; preview_order: PreviewResult; place_order: OrderResult; track_order: OrderResult; cancel_order: OrderResult;
  get_profile: Record<string, unknown>; get_usual_order: UsualResult;
}
export type ToolName = keyof Results;
export interface ToolError { code: string; message: string; [key: string]: unknown }
export type ToolReply<T> = { ok: true; data: T } | { ok: false; error: ToolError };

/** Limits the user stated, merged into every relevant call by code so that no brain can forget them. */
export interface Limits { allergens: string[]; diet: Diet | null; maxTotal: number | null }

const CHANGES_CART = new Set<string>(['add_to_cart', 'update_cart_item', 'clear_cart']);

function withLimits(tool: string, args: Record<string, unknown>, limits: Limits): Record<string, unknown> {
  const merged = { ...args };
  if (limits.allergens.length > 0 && ['search_restaurants', 'add_to_cart', 'preview_order'].includes(tool)) {
    merged.exclude_allergens = [...new Set([...((args.exclude_allergens as string[] | undefined) ?? []), ...limits.allergens])];
  }
  if (tool === 'search_restaurants') {
    if (limits.diet && !args.diet) merged.diet = limits.diet;
    if (limits.maxTotal !== null) merged.max_price = Math.min(Number(args.max_price ?? Infinity), limits.maxTotal);
  }
  if (tool === 'preview_order' && limits.maxTotal !== null) merged.max_total = limits.maxTotal;
  return merged;
}

function summarise(tool: string, data: any): string {
  switch (tool) {
    case 'search_restaurants': return `${data.total_matching_dishes} dishes at ${data.restaurants.length} ${data.restaurants.length === 1 ? 'restaurant' : 'restaurants'}`;
    case 'get_menu': return `${data.dishes.filter((d: any) => d.allowed_for_you).length} of ${data.dishes.length} dishes suit you`;
    case 'preview_order': return `${rupees(data.cart.total)}, ${data.cart.eta_minutes} min, id issued`;
    case 'place_order': case 'track_order': case 'cancel_order': return `${data.status}, ${rupees(data.total)}`;
    case 'get_usual_order': return data.found ? `${data.items.length} dishes from ${data.restaurant.name}` : 'no past orders';
    case 'get_profile': return `${data.diet}, ${data.city}`;
    default: return data.item_count === 0 ? 'cart is empty' : `${data.item_count} in cart, ${rupees(data.total)}`;
  }
}

export async function openToolbox(options: { url: string; token: string; fetch: FetchLike; limits: Limits; emit: (e: GenieEvent) => void }) {
  const client = new Client({ name: 'genie', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(options.url), {
    fetch: options.fetch as typeof fetch, requestInit: { headers: { authorization: `Bearer ${options.token}` } },
  }));
  const trace: TraceStep[] = [];
  const seen = { cartChanged: false, preview: null as PreviewResult | null, cart: null as CartResult | null, search: null as SearchResult | null };

  async function call<N extends ToolName>(tool: N, args: Record<string, unknown> = {}, by: TraceStep['by'] = 'genie'): Promise<ToolReply<Results[N]>> {
    const finalArgs = withLimits(tool, args, options.limits);
    const id = trace.length;
    const started = performance.now();
    // Secrets stay out of the visible trace.
    const shown = 'confirmation_id' in finalArgs ? { confirmation_id: 'held by runtime' } : finalArgs;
    options.emit({ type: 'tool_start', id, tool, args: shown, by });
    let reply: ToolReply<Results[N]>;
    try {
      const raw = await client.callTool({ name: tool, arguments: finalArgs });
      const text = (raw.content as { type: string; text?: string }[])[0]?.text ?? '';
      if (raw.isError) {
        let error: ToolError = { code: 'VALIDATION', message: text.slice(0, 300) };
        try { error = (JSON.parse(text) as { error: ToolError }).error; } catch { /* schema errors are plain text */ }
        reply = { ok: false, error };
      } else reply = { ok: true, data: raw.structuredContent as Results[N] };
    } catch (error) {
      reply = { ok: false, error: { code: 'TRANSPORT', message: (error as Error).message.slice(0, 300) } };
    }
    if (reply.ok) {
      if (CHANGES_CART.has(tool)) { seen.cartChanged = true; seen.preview = null; seen.cart = reply.data as CartResult; }
      if (tool === 'search_restaurants') seen.search = reply.data as SearchResult;
      if (tool === 'view_cart') seen.cart = reply.data as CartResult;
      if (tool === 'preview_order') { seen.preview = reply.data as PreviewResult; seen.cart = seen.preview.cart; }
    }
    const step: TraceStep = { tool, args: shown, ok: reply.ok, summary: reply.ok ? summarise(tool, reply.data) : reply.error.code, ms: Math.round(performance.now() - started), by };
    trace.push(step);
    options.emit({ type: 'tool_end', id, ok: step.ok, summary: step.summary, ms: step.ms });
    return reply;
  }
  return { call, trace, seen, limits: options.limits, listTools: async () => (await client.listTools()).tools, close: () => client.close() };
}
export type Toolbox = Awaited<ReturnType<typeof openToolbox>>;
