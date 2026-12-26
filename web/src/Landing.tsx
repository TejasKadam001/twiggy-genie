/** The signed-out front page. Dishes, prices and counts are real rows from the Bengaluru menus. */
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { rupees } from './api.ts';
import { DishArt, Leaf, Scooter } from './Dish.tsx';
import { calm, useTicker, useVisible } from './motion.ts';
import { Logo, Problem } from './ui.tsx';

const REPO = 'https://github.com/TejasKadam001/twiggy-genie';
interface LeafDish { name: string; price: number; spice: number; nut: boolean; eta: number; x: number; y: number; size: number }
const DISHES: LeafDish[] = [
  { name: 'Idli Sambar', price: 409, spice: 0, nut: false, eta: 19, x: 8, y: 29, size: 1.05 },
  { name: 'Kung Pao Chicken', price: 286, spice: 4, nut: true, eta: 36, x: 21, y: 71, size: 1.1 },
  { name: 'Gulab Jamun', price: 187, spice: 1, nut: false, eta: 39, x: 23, y: 27, size: .85 },
  { name: 'Schezwan Fried Rice', price: 409, spice: 5, nut: false, eta: 42, x: 36, y: 74, size: 1 },
  { name: 'Paneer Butter Masala', price: 409, spice: 1, nut: false, eta: 28, x: 37, y: 27, size: 1.15 },
  { name: 'Mysore Masala Dosa', price: 272, spice: 4, nut: false, eta: 19, x: 50, y: 70, size: 1.25 },
  { name: 'Pani Puri', price: 143, spice: 3, nut: false, eta: 40, x: 52, y: 25, size: .95 },
  { name: 'Medu Vada', price: 341, spice: 1, nut: false, eta: 22, x: 65, y: 73, size: 1 },
  { name: 'Rogan Josh', price: 272, spice: 3, nut: false, eta: 36, x: 66, y: 28, size: 1.1 },
  { name: 'Dal Makhani', price: 286, spice: 2, nut: false, eta: 33, x: 79, y: 65, size: .95 },
  { name: 'Rasmalai', price: 124, spice: 1, nut: false, eta: 34, x: 80, y: 34, size: .85 },
  { name: 'Kadai Paneer', price: 184, spice: 4, nut: false, eta: 48, x: 7, y: 73, size: .95 },
];
const RULES: { chip: string; say: string; why: string; fails: (d: LeafDish) => boolean }[] = [
  { chip: 'Spicy', say: 'something spicy', why: 'too mild', fails: (d) => d.spice < 3 },
  { chip: 'No peanuts', say: ', no peanuts', why: 'has peanut', fails: (d) => d.nut },
  { chip: 'Under ₹300', say: ', under ₹300', why: 'too expensive', fails: (d) => d.price > 300 },
  { chip: 'In 30 minutes', say: ', in 30 minutes', why: 'too slow', fails: (d) => d.eta > 30 },
];
/** Matching dishes on the server for each combination of the four rules, as bits. */
const COUNTS = [450, 157, 371, 130, 345, 106, 277, 87, 120, 33, 100, 26, 84, 23, 65, 16];
const wait = (ms: number, signal: AbortSignal) => new Promise<void>((ok, stop) => {
  const timer = setTimeout(ok, ms);
  signal.addEventListener('abort', () => { clearTimeout(timer); stop(new Error('stopped')); }, { once: true });
});

function Hero({ onAsk, busy, problem }: { onAsk: (text: string) => void; busy: boolean; problem: string }) {
  const [on, setOn] = useState([false, false, false, false]);
  const [typed, setTyped] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const [auto, setAuto] = useState(!calm());
  const stage = useVisible<HTMLElement>(0.1);
  const mask = on.reduce((m, v, i) => m + (v ? 1 << i : 0), 0);
  const count = useTicker(COUNTS[mask]!);
  const done = mask === 15;

  useEffect(() => {
    if (!auto || !stage.visible) return;
    const stop = new AbortController();
    void (async () => {
      setOn([false, false, false, false]);
      setTyped('');
      await wait(1900, stop.signal);
      for (;;) {
        let text = '';
        for (const [i, rule] of RULES.entries()) {
          for (const letter of rule.say) { text += letter; setTyped(text); await wait(42, stop.signal); }
          await wait(220, stop.signal);
          setOn((now) => now.map((v, n) => v || n === i));
          await wait(i === 3 ? 5200 : 1250, stop.signal);
        }
        setTyped('');
        setOn([false, false, false, false]);
        await wait(2200, stop.signal);
      }
    })().catch(() => {});
    return () => stop.abort();
  }, [auto, stage.visible]);

  const sentence = RULES.filter((_, i) => on[i]).map((r) => r.say).join('').replace(/^, /, '');
  const toggle = (i: number) => { setAuto(false); setDraft(null); setTyped(''); setOn(auto ? on.map((_, n) => n === i) : on.map((v, n) => (n === i ? !v : v))); };
  const value = draft ?? (auto ? typed : sentence);
  const shown = auto && draft === null ? `${typed}|` : value;
  const submit = (e: FormEvent) => { e.preventDefault(); onAsk(value || RULES.map((r) => r.say).join('')); };

  return (
    <section className="hero" ref={stage.ref}>
      <h1><span>Hungry?</span> <span>Just say it.</span></h1>
      <div className="say">
      <form className="ask" onSubmit={submit}>
        <input aria-label="What do you feel like eating?" placeholder={auto ? '' : 'something spicy, no peanuts'} maxLength={300} value={shown} onFocus={() => { setAuto(false); setDraft(''); setOn([false, false, false, false]); }} onChange={(e) => setDraft(e.target.value)} />
        <button className="yes" disabled={busy}>{busy ? 'Opening' : 'Find it'}</button>
      </form>
      <div className="chips" role="group" aria-label="Try the rules">
        {RULES.map((r, i) => <button key={r.chip} aria-pressed={on[i]} onClick={() => toggle(i)}>{r.chip}</button>)}
      </div>
      </div>
      <Problem>{problem}</Problem>

      <div className={`leaf ${done ? 'settled' : ''}`}>
        <Leaf />
        <ul className="served" aria-label="Dishes that fit">
          {DISHES.map((d, i) => {
            const broken = RULES.find((r, n) => on[n] && r.fails(d));
            return (
              <li key={d.name} className={broken ? 'gone' : done ? 'chosen' : ''} aria-hidden={broken !== undefined}
                style={{ '--x': `${d.x}%`, '--y': `${d.y}%`, '--size': d.size, '--n': i, '--away': d.x < 50 ? -1 : 1 } as CSSProperties}>
                <div className="land"><div className="bob"><DishArt name={d.name} />{done && !broken && <span className="steam"><i /><i /><i /></span>}</div></div>
                <span className="why">{broken?.why}</span><span className="tag">{d.name}</span>
              </li>
            );
          })}
        </ul>
        <div className="verdict" aria-live="off">
          <div><b>Mysore Masala Dosa</b><span className="num">₹272, 19 minutes</span></div><span className="yes button" aria-hidden="true">Yes</span>
        </div>
        <p className="tally"><b className="num">{count}</b> {done ? 'dishes fit. This one is rated best.' : mask ? 'dishes still fit' : 'dishes near you'}</p>
      </div>
    </section>
  );
}

const BELT = ['Masala Dosa', 'Bhel Puri', 'Kadai Paneer', 'Kung Pao Chicken', 'Gulab Jamun', 'Veg Dum Biryani', 'Dabeli', 'Idli Sambar'];
const NUTTY = /bhel|kung|dabeli/i;
function Belt() {
  const { ref, visible } = useVisible<HTMLDivElement>(0.15);
  return (
    <div className={`belt ${visible ? '' : 'resting'}`} ref={ref} role="img" aria-label="Dishes pass a check. The ones with peanut are taken off before they reach the cart.">
      <div className="track" />
      {BELT.map((name, i) => (
        <div key={name} className={NUTTY.test(name) ? 'rider bad' : 'rider'} style={{ '--n': i } as CSSProperties}><DishArt name={name} />{NUTTY.test(name) && <span>has peanut</span>}</div>
      ))}
      <div className="gate"><i /><b>Peanut check</b></div>
    </div>
  );
}

function Stack() {
  const [plates, setPlates] = useState(3);
  const total = plates * 286;
  const shown = useTicker(total, 400);
  const twice = total > 2000;
  return (
    <div className="stacker">
      <div className="pile" style={{ '--count': plates } as CSSProperties} aria-hidden="true">
        {Array.from({ length: plates }, (_, i) => <i key={i} style={{ '--n': i } as CSSProperties} />)}
        <div className="on-top"><DishArt name="Dal Makhani" /></div>
      </div>
      <div className="till">
        <p className="sum num">{rupees(shown)}</p>
        <div className="stepper"><button aria-label="One plate less" disabled={plates <= 1} onClick={() => setPlates(plates - 1)}>−</button><span>{plates} dal makhani</span><button aria-label="One plate more" disabled={plates >= 12} onClick={() => setPlates(plates + 1)}>+</button></div>
        <p className="seals" aria-live="polite"><span className="seal">Yes</span>{twice && <span className="seal second">Yes, really</span>}<span className="visually-hidden">{twice ? 'Two confirmations needed' : 'One confirmation needed'}</span></p>
      </div>
    </div>
  );
}

const STOPS = ['Placed', 'Accepted', 'Cooking', 'On the way', 'At your door'];
function Route() {
  const box = useRef<HTMLDivElement>(null);
  const path = useRef<SVGPathElement>(null);
  const rider = useRef<SVGGElement>(null);
  const [stop, setStop] = useState(0);
  useEffect(() => {
    const line = path.current!;
    const length = line.getTotalLength();
    line.style.strokeDasharray = String(length);
    let frame = 0;
    const draw = () => {
      frame = 0;
      const { top, height } = box.current!.getBoundingClientRect();
      const t = calm() ? 1 : Math.min(1, Math.max(0, (innerHeight * .85 - top) / (innerHeight * .55 + height * .35)));
      const at = line.getPointAtLength(t * length);
      const next = line.getPointAtLength(Math.min(length, t * length + 6));
      const last = line.getPointAtLength(Math.max(0, t * length - 6));
      line.style.strokeDashoffset = String(length * (1 - t));
      rider.current!.setAttribute('transform', `translate(${at.x} ${at.y}) rotate(${(Math.atan2(next.y - last.y, next.x - last.x) * 180) / Math.PI})`);
      setStop(Math.min(4, Math.floor(t * 4 + .02)));
    };
    const queue = () => { frame ||= requestAnimationFrame(draw); };
    draw();
    addEventListener('scroll', queue, { passive: true });
    addEventListener('resize', queue);
    return () => { removeEventListener('scroll', queue); removeEventListener('resize', queue); cancelAnimationFrame(frame); };
  }, []);
  const road = 'M60 150C190 40 260 50 330 130S480 230 600 140 780 20 880 110s150 90 260 10';
  return (
    <div className="route" ref={box}>
      <svg viewBox="0 0 1200 240" aria-hidden="true">
        <path d={road} className="road" /><path d={road} className="ridden" ref={path} />
        <g ref={rider}><g transform="translate(-52 -72)"><g className="hum"><svg width="104" height="80" x="0" y="0" overflow="visible"><Scooter /></svg></g></g></g>
      </svg>
      <ol>{STOPS.map((s, i) => <li key={s} className={i <= stop ? 'reached' : ''}>{s}</li>)}</ol>
    </div>
  );
}

function Connect() {
  const url = `${location.origin}/mcp`;
  const [note, setNote] = useState('Copy');
  const { ref, seen } = useVisible<HTMLDivElement>(0.3);
  const copy = () => navigator.clipboard.writeText(url).then(() => { setNote('Copied'); setTimeout(() => setNote('Copy'), 1800); }).catch(() => setNote('Select and copy'));
  return (
    <div className={`wires ${seen ? 'in' : ''}`} ref={ref}>
      <ul>{['Claude', 'Cursor', 'Genie'].map((n) => <li key={n}>{n}</li>)}</ul>
      <svg viewBox="0 0 300 240" preserveAspectRatio="none" aria-hidden="true">
        {[36, 120, 204].map((y, i) => <g key={y}><path d={`M0 ${y}C140 ${y} 150 120 300 120`} className="wire" /><path d={`M0 ${y}C140 ${y} 150 120 300 120`} className="pulse" pathLength="100" style={{ '--n': i } as CSSProperties} /></g>)}
      </svg>
      <div className="socket"><p>One address, the same rules for all of them</p><code>{url}</code><button className="solid" onClick={copy}>{note}</button></div>
    </div>
  );
}

export function Landing({ onDemo }: { onDemo: (first?: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const open = (first?: string) => { setBusy(true); setProblem(''); onDemo(first).catch((e: Error) => { setProblem(e.message); setBusy(false); }); };
  return (
    <div className="site">
      <header className="top">
        <a href="#" aria-label="Twiggy Genie home"><Logo /></a>
        <div><a href={REPO}>Source</a><a href="#login">Log in</a><a className="button solid" href="#signup">Sign up</a></div>
      </header>
      <main>
        <Hero onAsk={open} busy={busy} problem={problem} />
        <section className="scene">
          <div className="words"><h2>Allergic? It never reaches your cart.</h2><p>Tell Genie once. The check sits in the server, not in the AI, so there is nothing to forget and nobody to sweet-talk.</p></div>
          <Belt />
        </section>
        <section className="scene beside">
          <Stack />
          <div className="words"><h2>Big order? It asks twice.</h2><p>Nothing is placed until you say yes. Go past ₹2,000, or past your own budget, and one yes is not enough. Add a few plates and see.</p></div>
        </section>
        <section className="scene">
          <div className="words"><h2>Then watch it come.</h2><p>Every step lands in the chat by itself. Change your mind and you can cancel until the rider leaves.</p></div>
          <Route />
        </section>
        <section className="scene" id="connect">
          <div className="words"><h2>Already have a favourite assistant? Bring it.</h2><p>Twiggy speaks MCP. Add the address, sign in, and order dinner from the chat you were already in.</p></div>
          <Connect />
        </section>
        <section className="last">
          <h2>So, what is for dinner?</h2>
          <button className="yes" disabled={busy} onClick={() => open()}>{busy ? 'Opening' : 'Try it, no account needed'}</button>
          <div className="peekers" aria-hidden="true">{['Veg Dum Biryani', 'Medu Vada', 'Kadai Paneer', 'Rasmalai', 'Veg Hakka Noodles', 'Pani Puri', 'Butter Chicken'].map((n, i) => <span key={n} style={{ '--n': i } as CSSProperties}><DishArt name={n} /></span>)}</div>
        </section>
      </main>
      <footer className="end"><p>A demo with 120 made-up restaurants. Nothing is charged or delivered.</p><a href={REPO}>Source on GitHub</a></footer>
    </div>
  );
}
