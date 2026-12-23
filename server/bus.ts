/** In-process fan-out from commerce to open browser streams. See ARCHITECTURE.md for the multi-instance note. */
export type LiveEvent = { type: 'cart' } | { type: 'order'; order_id: string; status: string };
type Listener = (event: LiveEvent) => void;

const listeners = new Map<string, Set<Listener>>();

export function publish(userId: string, event: LiveEvent): void {
  for (const listener of listeners.get(userId) ?? []) listener(event);
}

export function subscribe(userId: string, listener: Listener): () => void {
  const set = listeners.get(userId) ?? new Set<Listener>();
  listeners.set(userId, set.add(listener));
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(userId);
  };
}
