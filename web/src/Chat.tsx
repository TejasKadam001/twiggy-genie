import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { api, chat, rupees, type CartResult, type Me, type OrderResult, type OrderSummary, type Option, type Profile, type TraceStep, type TurnResult } from './api.ts';
import { ConnectDialog, ProfileDialog } from './Account.tsx';
import { Docket } from './Docket.tsx';
import { DishArt } from './Dish.tsx';
import { Logo, Problem, VegMark } from './ui.tsx';
import { canListen, canSpeak, hush, listen, speak } from './voice.ts';

type Step = Omit<TraceStep, 'ok' | 'ms'> & { ok: boolean | null; ms: number | null };
interface Message {
  key: number; role: 'user' | 'assistant' | 'update'; text: string; steps: Step[]; options?: Option[]; preview?: TurnResult['preview']; again?: boolean; brain?: string;
}

const STATUS_TEXT: Record<string, string> = {
  ACCEPTED: 'The restaurant accepted your order.', PREPARING: 'Your food is being prepared.', OUT_FOR_DELIVERY: 'Your order is out for delivery.',
  DELIVERED: 'Delivered. Enjoy your meal.', CANCELLED: 'Your order was cancelled.',
};
/** What a visitor typed on the front page, sent as soon as the chat opens. */
export const FIRST_MESSAGE = 'twiggy_first';
let nextKey = 0;
const message = (role: Message['role'], text: string, rest: Partial<Message> = {}): Message => ({ key: nextKey++, role, text, steps: [], ...rest });

function Trace({ steps, live }: { steps: Step[]; live: boolean }) {
  if (steps.length === 0) return null;
  return (
    <details className="trace" open={live}>
      <summary>{steps.length} {steps.length === 1 ? 'tool call' : 'tool calls'}</summary>
      <ol>
        {steps.map((s, i) => (
          <li key={i} className={s.ok === null ? 'running' : s.ok ? '' : 'refused'}>
            <span><b>{s.tool}</b> {s.by === 'runtime' && <em>by the app</em>}</span>
            <span>{s.ok === null ? 'running' : s.summary}{s.ms !== null && `, ${s.ms} ms`}</span>
            {Object.keys(s.args).length > 0 && <code>{Object.entries(s.args).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join('   ')}</code>}
          </li>
        ))}
      </ol>
    </details>
  );
}

function Burst() {
  return <div className="burst" aria-hidden="true">{Array.from({ length: 34 }, (_, n) => {
    const angle = n * 2.4;
    const reach = 22 + (n % 7) * 5;
    return <i key={n} style={{ '--n': n, '--dx': `${Math.cos(angle) * reach}vw`, '--dy': `${Math.sin(angle) * reach - 14}vh`, '--turn': `${n * 97}deg` } as CSSProperties} />;
  })}</div>;
}

export function Chat({ me, onProfile, onSignOut }: { me: Me; onProfile: (p: Profile) => void; onSignOut: () => void }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [cart, setCart] = useState<CartResult | null>(null);
  const [order, setOrder] = useState<OrderResult | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [aloud, setAloud] = useState(false);
  const [problem, setProblem] = useState('');
  const [dialog, setDialog] = useState<'profile' | 'connect' | null>(null);
  const [idea, setIdea] = useState<{ reason: string; cuisines: string[] } | null>(null);
  const [slipOpen, setSlipOpen] = useState(false);
  const [party, setParty] = useState(0);
  const log = useRef<HTMLDivElement>(null);
  const stopListening = useRef(() => {});
  const sending = useRef(false);

  const loadCart = useCallback(() => api<CartResult>('GET', '/api/cart').then(setCart).catch(() => {}), []);
  const loadOrder = useCallback((id: string) => api<OrderResult>('GET', `/api/orders/${id}`).then(setOrder).catch(() => {}), []);

  useEffect(() => {
    void loadCart();
    api<{ messages: { role: 'user' | 'assistant'; content: string; trace: TraceStep[] }[] }>('GET', '/api/chat')
      .then((r) => setMessages((now) => (now.length > 0 ? now : r.messages.map((m) => message(m.role, m.content, { steps: m.trace }))))).catch(() => {});
    api<{ orders: OrderSummary[] }>('GET', '/api/orders').then((r) => {
      const active = r.orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
      if (active) void loadOrder(active.order_id);
    }).catch(() => {});
    api<{ reason: string; cuisines: string[] }>('GET', '/api/suggestions').then(setIdea).catch(() => {});

    if (!me.live) return () => { hush(); stopListening.current(); };
    const events = new EventSource('/api/events');
    // Reconnecting means updates may have been missed, so read the current state again.
    events.addEventListener('ready', () => void loadCart());
    events.onmessage = (e) => {
      const event = JSON.parse(e.data as string) as { type: 'cart' } | { type: 'order'; order_id: string; status: string };
      if (event.type === 'cart') { void loadCart(); return; }
      void loadOrder(event.order_id);
      const text = STATUS_TEXT[event.status];
      if (text) setMessages((all) => [...all, message('update', text)]);
    };
    return () => { events.close(); hush(); stopListening.current(); };
  }, [loadCart, loadOrder, me.live]);

  // Without a push channel the page asks instead, but only while somebody is using it. An idle tab must let the database sleep.
  useEffect(() => {
    if (me.live) return;
    let usedAt = Date.now();
    const used = () => { usedAt = Date.now(); };
    const ask = () => { if (!document.hidden && Date.now() - usedAt < 120_000) void loadCart(); };
    const back = () => { if (!document.hidden) { used(); ask(); } };
    const timer = setInterval(ask, 6000);
    document.addEventListener('visibilitychange', back);
    addEventListener('pointermove', used);
    addEventListener('keydown', used);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', back); removeEventListener('pointermove', used); removeEventListener('keydown', used); };
  }, [loadCart, me.live]);

  // The same goes for order news: read it from the timeline, so no step is skipped between two reads.
  const told = useRef({ id: '', steps: 0 });
  useEffect(() => {
    if (me.live || !order) return;
    const steps = order.timeline.length;
    const news = told.current.id === order.order_id ? order.timeline.slice(told.current.steps) : [];
    told.current = { id: order.order_id, steps: Math.max(steps, told.current.id === order.order_id ? told.current.steps : 0) };
    const texts = news.map((e) => STATUS_TEXT[e.status]).filter((t) => t !== undefined);
    if (texts.length > 0) setMessages((all) => [...all, ...texts.map((t) => message('update', t))]);
  }, [order, me.live]);

  // Keep the countdown honest between status changes.
  const active = order && order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? order.order_id : null;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void loadOrder(active), 5000);
    return () => clearInterval(timer);
  }, [active, loadOrder]);

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [messages]);

  async function send(raw: string) {
    const text = raw.trim();
    if (!text || sending.current) return;
    sending.current = true;
    hush();
    setProblem('');
    setDraft('');
    setBusy(true);
    const answer = message('assistant', '');
    const update = (change: (m: Message) => Message) => setMessages((all) => all.map((m) => (m.key === answer.key ? change(m) : m)));
    setMessages((all) => [...all.map((m) => ({ ...m, options: undefined, preview: null, again: false }) as Message), message('user', text), answer]);
    try {
      await chat(text, (event) => {
        if (event.type === 'text') update((m) => ({ ...m, text: m.text + event.delta }));
        else if (event.type === 'tool_start') update((m) => ({ ...m, text: '', steps: [...m.steps, { tool: event.tool, args: event.args, by: event.by, ok: null, summary: '', ms: null }] }));
        else if (event.type === 'tool_end') update((m) => ({ ...m, steps: m.steps.map((s, i) => (i === event.id ? { ...s, ok: event.ok, summary: event.summary, ms: event.ms } : s)) }));
        else if (event.type === 'error') throw new Error(event.message);
        else {
          const { reply, options, preview, outcome, order: placed, cart: latest } = event.result;
          update((m) => ({ ...m, text: reply, options, preview: outcome === 'previewed' ? preview : null, again: outcome === 'asked_again', brain: event.result.brain }));
          if (latest) setCart(latest);
          if (placed) { setOrder(placed); setParty((n) => n + 1); }
          if (aloud) speak(reply);
        }
      });
    } catch (error) {
      setProblem((error as Error).message);
      setMessages((all) => all.filter((m) => m.key !== answer.key || m.text));
    } finally { sending.current = false; setBusy(false); }
  }

  useEffect(() => {
    const first = sessionStorage.getItem(FIRST_MESSAGE);
    sessionStorage.removeItem(FIRST_MESSAGE);
    if (first) void send(first);
  }, []);

  function talk() {
    if (listening) { stopListening.current(); return; }
    hush();
    setProblem('');
    setListening(true);
    stopListening.current = listen({
      text: (heard, final) => { setDraft(heard); if (final) void send(heard); },
      end: () => setListening(false), error: setProblem,
    });
  }

  const starters = [
    'Something spicy under ₹300 in 30 minutes',
    ...(idea?.cuisines[0] ? [`Best rated ${(/food|desserts/i.test(idea.cuisines[0]) ? idea.cuisines[0].toLowerCase() : `${idea.cuisines[0]} food`)} near me`] : []),
    'Kuch halka khana hai, 250 ke andar', 'My usual',
  ];

  return (
    <div className="app">
      <header className="bar">
        <Logo />
        <nav>
          {canSpeak && <button aria-pressed={aloud} onClick={() => { hush(); setAloud(!aloud); }}>{aloud ? 'Voice on' : 'Voice off'}</button>}
          <button onClick={() => setDialog('connect')}>Connect</button>
          <button onClick={() => setDialog('profile')}>{me.profile.name}</button>
          <button onClick={() => api('POST', '/api/auth/logout').then(onSignOut).catch((e: Error) => setProblem(e.message))}>Log out</button>
        </nav>
      </header>

      <main className="talk">
        <div className="log" ref={log} role="log" aria-live="polite">
          {messages.length === 0 && (
            <section className="welcome">
              <h1>What are you hungry for?</h1>
              <p className="lead">{idea ? `${idea.reason}. ` : ''}Ask in English or Hinglish. Genie follows your {me.profile.diet === 'nonveg' ? 'preferences' : `${me.profile.diet} diet`}{me.profile.allergens.length > 0 ? ' and avoids your allergens' : ''}.</p>
              <ul>{starters.map((s, i) => <li key={s}><button onClick={() => void send(s)}><DishArt name={['Mysore Masala Dosa', 'Paneer Butter Masala', 'Quinoa Salad', 'Dal Makhani'][i]!} />{s}</button></li>)}</ul>
            </section>
          )}
          {messages.map((m, i) => {
            const last = i === messages.length - 1 || messages.slice(i + 1).every((x) => x.role === 'update');
            if (m.role === 'update') return <p key={m.key} className="update">{m.text}</p>;
            if (m.role === 'user') return <p key={m.key} className="said">{m.text}</p>;
            return (
              <article key={m.key} className="reply">
                <Trace steps={m.steps} live={last} />
                {m.text ? <p>{m.text}</p> : <p className="thinking"><DishArt name="Dal Makhani" />Looking</p>}
                {m.options && m.options.length > 0 && (
                  <ul className="options">
                    {m.options.map((o, n) => (
                      <li key={o.id}><button disabled={busy} onClick={() => void send(`option ${n + 1}`)}>
                        <DishArt name={o.label} /><b>{o.veg_type && <VegMark type={o.veg_type} />} {o.label}</b><small>{o.detail}</small>
                        {o.price !== null && <span className="num">{rupees(o.price)}, {o.eta} min</span>}
                      </button></li>
                    ))}
                  </ul>
                )}
                {(m.preview || m.again) && last && (
                  <div className="actions">
                    <button className="yes" disabled={busy} onClick={() => void send('Yes')}>{m.again ? 'Yes, order it' : `Yes, order for ${rupees(m.preview!.cart.total)}`}</button>
                    <button className="quiet" disabled={busy} onClick={() => void send('No')}>Not yet</button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
        <Problem>{problem}</Problem>
        <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(draft); }}>
          <input aria-label="Message Genie" placeholder={listening ? 'Listening' : 'Paneer biryani for two, no nuts'} maxLength={1000} value={draft} onChange={(e) => setDraft(e.target.value)} />
          {canListen && <button type="button" className="quiet" aria-pressed={listening} onClick={talk}>{listening ? 'Stop' : 'Speak'}</button>}
          <button className="primary" disabled={busy || !draft.trim()}>Send</button>
        </form>
        <p className="foot">
          <span>{me.genie === 'planner' ? 'Rule-based mode, no AI model connected' : `Model: ${me.genie}`}</span>
          {messages.length > 0 && <button className="link" disabled={busy} onClick={() => api('DELETE', '/api/chat').then(() => setMessages([])).catch((e: Error) => setProblem(e.message))}>Start a new chat</button>}
        </p>
      </main>

      <div className={`side ${slipOpen ? 'open' : ''}`}>
        <button className="peek" aria-expanded={slipOpen} onClick={() => setSlipOpen(!slipOpen)}>
          <span>{cart && cart.item_count > 0 ? `${cart.item_count} in cart` : active ? 'Track order' : 'Cart'}</span>
          <span className="num">{cart && cart.total > 0 ? rupees(cart.total) : ''} {slipOpen ? 'Close' : 'Open'}</span>
        </button>
        <Docket cart={cart} order={order} onCart={setCart} onOrder={setOrder} busy={busy} onCheckout={() => { setSlipOpen(false); void send('checkout'); }} />
      </div>
      {party > 0 && <Burst key={party} />}
      {dialog === 'profile' && <ProfileDialog me={me} onClose={() => setDialog(null)} onSaved={(p) => { onProfile(p); void loadCart(); }} />}
      {dialog === 'connect' && <ConnectDialog me={me} onClose={() => setDialog(null)} />}
    </div>
  );
}
