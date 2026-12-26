import type { CartResult, OrderResult } from '../../server/mcp/schemas.ts';
import type { GenieEvent, Option, TraceStep, TurnResult } from '../../server/genie/state.ts';
import type { Diet, City } from '../../server/domain/types.ts';

export type { CartResult, GenieEvent, OrderResult, Option, TraceStep, TurnResult, Diet, City };

export interface Profile {
  name: string; diet: Diet; allergens: string[]; budget: number | null; city: City; address_line: string; lat: number; lng: number;
}
export interface Me { profile: Profile; genie: string; live: boolean; mcp_url: string }
export interface OrderSummary { order_id: string; status: string; total: number; placed_at: string; restaurant: string; summary: string }

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function api<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method, headers: { ...(body !== undefined && { 'content-type': 'application/json' }), ...headers },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch { throw new ApiError(0, 'Cannot reach Twiggy. Check your connection and try again.'); }
  const data = await response.json().catch(() => null) as (T & { error?: { message: string } }) | null;
  if (!response.ok || !data) throw new ApiError(response.status, data?.error?.message ?? 'Something went wrong. Try again.');
  return data;
}

/** Sends one message and reports events as they stream in. */
export async function chat(message: string, onEvent: (event: GenieEvent) => void): Promise<void> {
  const response = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }) });
  if (!response.ok || !response.body) {
    const data = await response.json().catch(() => null) as { error?: { message: string } } | null;
    throw new ApiError(response.status, data?.error?.message ?? 'Genie could not answer. Try again.');
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buffer += value;
    const frames = buffer.split('\n\n');
    buffer = frames.pop() ?? '';
    for (const frame of frames) {
      const data = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('');
      if (data) onEvent(JSON.parse(data) as GenieEvent);
    }
  }
}

export const rupees = (n: number): string => `₹${n.toLocaleString('en-IN')}`;
