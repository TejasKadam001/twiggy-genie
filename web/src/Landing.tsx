/** The signed-out front page. The ruler shows the real spending rule: above ₹2,000, one yes is not enough. */
import { useState } from 'react';
import { rupees } from './api.ts';
import { Logo, Problem, VegMark } from './ui.tsx';

const LIMIT = 2000;
const MAX = 4000;
const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const TOOLS = [
  ['search_restaurants', 'Dishes that fit the person asking'], ['get_menu', 'Every dish, with the reason if it is blocked'],
  ['add_to_cart', 'Refuses allergens and diet breaks'], ['view_cart', 'Items, total and delivery time'],
  ['preview_order', 'The only way to get a confirmation id'], ['place_order', 'Works once, for that exact cart'],
  ['track_order', 'Status and minutes left'], ['cancel_order', 'Until the food leaves the restaurant'],
];

function Ruler() {
  const [total, setTotal] = useState(640);
  const twice = total > LIMIT;
  return (
    <div className="tray">
      <div className="grain ruler-face">
        <p>Drag the ruler to see when Genie asks again</p>
        <div className="reading">
          <p className="figure num">{rupees(total)}</p>
          <p className="verdict"><b>{twice ? 'Two yeses' : 'One yes'}</b>
            <span>{twice ? `${rupees(total - LIMIT)} over the ₹2,000 line` : `${rupees(LIMIT - total)} below the ₹2,000 line`}</span></p>
        </div>
      </div>
      <div className="ruler">
        <div className="ticks" aria-hidden="true">
          {Array.from({ length: 81 }, (_, i) => <i key={i} className={`${i % 10 === 0 ? 'long' : ''} ${i * (MAX / 80) <= total ? 'on' : ''}`} />)}
        </div>
        <input type="range" min={0} max={MAX} step={20} value={total} aria-label="Order total in rupees" aria-valuetext={`${rupees(total)}, ${twice ? 'asks twice' : 'asks once'}`} onChange={(e) => setTotal(Number(e.target.value))} />
        <div className="scale num" aria-hidden="true">{[0, 1000, 2000, 3000, 4000].map((n) => <span key={n} style={{ left: `${(n / MAX) * 100}%` }} className={n === LIMIT ? 'mid' : ''}>{rupees(n)}</span>)}</div>
        <p className="hint">Your own budget works the same way. The rule runs on the server, so no assistant can talk its way past it.</p>
      </div>
    </div>
  );
}

export function Landing({ onDemo }: { onDemo: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [copied, setCopied] = useState(false);
  const url = `${location.origin}/mcp`;
  const demo = () => { setBusy(true); setProblem(''); onDemo().catch((e: Error) => { setProblem(e.message); setBusy(false); }); };
  const copy = () => navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => setProblem('Copying was blocked. Select the address and copy it.'));
  return (
    <div className="site">
      <header className="top">
        <a href="#" aria-label="Twiggy Genie home"><Logo /></a>
        <nav aria-label="Page">
          <a href="#how">How it works</a><a href="#connect">Connect</a><a href="https://github.com/TejasKadam001/twiggy-genie">Source</a>
        </nav>
        <div className="actions"><a className="button quiet" href="#login">Log in</a><a className="button primary" href="#signup">Sign up</a></div>
      </header>

      <main>
        <section className="split hero">
          <div>
            <h1>Say what you feel like eating.</h1>
            <div className="actions">
              <button className="primary" disabled={busy} onClick={demo}>{busy ? 'Opening' : 'Try it now'}</button>
              <a className="button quiet" href="#how">See how it works</a>
            </div>
            <Problem>{problem}</Problem>
          </div>
          <p>Genie finds the dish, checks it against your diet and allergies, and orders only after you say yes. Use it here, or from Claude, Cursor and any other assistant that speaks MCP. Trying it needs no account.</p>
        </section>
        <Ruler />

        <section className="cities">
          <p>120 demo restaurants and 3,000 dishes in six cities</p>
          <ul>{CITIES.map((c) => <li key={c}>{c}</li>)}</ul>
        </section>

        <section id="how" className="part">
          <div className="split">
            <h2>It checks the dish, then it asks you</h2>
            <p>You talk the way you would to a friend, in English or Hinglish. Every step Genie takes is on screen, and an allergy you mention once is remembered for the whole chat.</p>
          </div>
          <div className="pair">
            <figure className="grain">
              <div className="card">
                <p className="said">chinese food, I am allergic to soy</p>
                <p>I will not add chinese food: every match contains soy, which you avoid. These are safe for you. Want one?</p>
                <ul className="picks">
                  <li><VegMark type="veg" /><span>Medu Vada</span><span className="num">₹341</span></li>
                  <li><VegMark type="veg" /><span>Rasmalai</span><span className="num">₹124</span></li>
                  <li><VegMark type="veg" /><span>Masala Dosa</span><span className="num">₹343</span></li>
                </ul>
              </div>
              <figcaption>A refusal comes with something you can eat</figcaption>
            </figure>
            <figure>
              <div className="card">
                <p className="said">swap the dosa for something less spicy</p>
                <ol className="steps">
                  <li><b>search_restaurants</b><span>16 dishes, spice 3 or less</span></li>
                  <li><b>add_to_cart</b><span>Medu Vada, ₹341</span></li>
                  <li><b>update_cart_item</b><span>dosa removed</span></li>
                  <li><b>preview_order</b><span>₹341, 22 min</span></li>
                </ol>
                <p>1 x Medu Vada from Sweet Corner 85. Total ₹341, about 22 minutes. Shall I place it?</p>
                <p className="actions" aria-hidden="true"><span className="button primary">Yes, order for ₹341</span></p>
              </div>
              <figcaption>Every tool call is visible, and nothing is ordered yet</figcaption>
            </figure>
          </div>
        </section>

        <section id="connect" className="part">
          <div className="split">
            <h2>Order from the assistant you already use</h2>
            <div>
              <p>Add one address. Your assistant opens a sign-in page here, you approve it, and your diet, allergies and budget apply there too.</p>
              <div className="address"><code>{url}</code><button className="primary" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button></div>
            </div>
          </div>
          <ul className="tools">{TOOLS.map(([name, what]) => <li key={name}><code>{name}</code><span>{what}</span></li>)}</ul>
        </section>

        <section className="grain closing">
          <h2>Dinner in one sentence.</h2>
          <button className="light" disabled={busy} onClick={demo}>{busy ? 'Opening' : 'Try it now'}</button>
        </section>
      </main>
      <footer className="end"><Logo /><p>A demo. The restaurants are not real and nothing is charged or delivered.</p><a href="https://github.com/TejasKadam001/twiggy-genie">Source on GitHub</a></footer>
    </div>
  );
}
