import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, rupees, type Diet } from './api.ts';
import { DishArt } from './Dish.tsx';
import { FoodFields, Logo, Problem, VegMark } from './ui.tsx';

interface GroupDish { dish_id: string; name: string; price: number; veg_type: 'veg' | 'egg' | 'nonveg'; spice_level: number; allergens: string[]; rating: number; allowed: boolean; reasons: string[] }
interface GroupView {
  host: string; guest: { name: string }; restaurant: { name: string; cuisine: string } | null; dishes: GroupDish[];
  items: { dish_id: string; name: string; quantity: number; line_total: number; added_by: string; mine: boolean }[]; total: number;
}

export function Group({ code }: { code: string }) {
  const key = `twiggy_guest_${code}`;
  const [token, setToken] = useState(() => localStorage.getItem(key) ?? '');
  const [info, setInfo] = useState<{ host: string; restaurant: string | null } | null>(null);
  const [view, setView] = useState<GroupView | null>(null);
  const [name, setName] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [problem, setProblem] = useState('');
  const [ended, setEnded] = useState('');
  const headers = { 'x-guest-token': token };

  const refresh = useCallback(async () => {
    try { setView(await api<GroupView>('GET', `/api/group/${code}/menu`, undefined, { 'x-guest-token': token })); }
    catch (e) { setEnded((e as Error).message); }
  }, [code, token]);
  useEffect(() => { api<{ host: string; restaurant: string | null }>('GET', `/api/group/${code}`).then(setInfo).catch((e: Error) => setEnded(e.message)); }, [code]);
  useEffect(() => {
    if (!token) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 4000);
    return () => clearInterval(timer);
  }, [token, refresh]);

  async function join(e: FormEvent) {
    e.preventDefault();
    try {
      const joined = await api<{ token: string }>('POST', `/api/group/${code}/join`, { name, diet, allergens });
      localStorage.setItem(key, joined.token);
      setProblem('');
      setToken(joined.token);
    } catch (error) { setProblem((error as Error).message); }
  }
  const act = async (work: Promise<GroupView>) => { setProblem(''); try { setView(await work); } catch (e) { setProblem((e as Error).message); } };

  if (ended) return <main className="alone"><div className="sheet"><Logo /><h2>This group order is over</h2><p>{ended}</p></div></main>;
  if (!info) return null;
  if (!token) {
    return (
      <main className="alone">
        <form className="sheet" onSubmit={join}>
          <Logo />
          <h2>Join {info.host}'s order{info.restaurant ? ` from ${info.restaurant}` : ''}</h2>
          <label>Your name<input required maxLength={24} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <FoodFields diet={diet} allergens={allergens} onDiet={setDiet} onAllergens={setAllergens} />
          <Problem>{problem}</Problem>
          <button className="primary">Join order</button>
        </form>
      </main>
    );
  }
  if (!view) return null;
  return (
    <div className="app group">
      <header className="bar"><Logo /><span>{view.host}'s order</span></header>
      <main className="menu">
        <h1>{view.restaurant?.name ?? 'The cart is empty'}</h1>
        <p className="hint">{view.host} pays and places the order. Dishes that do not suit you or {view.host} are switched off.</p>
        <Problem>{problem}</Problem>
        <ul>
          {view.dishes.map((d) => (
            <li key={d.dish_id} className={d.allowed ? '' : 'off'}>
              <DishArt name={d.name} />
              <span><b><VegMark type={d.veg_type} /> {d.name}</b><small>{d.allowed ? `Rated ${d.rating}, spice ${d.spice_level} of 5` : d.reasons.join(', ')}</small></span>
              <span className="num">{rupees(d.price)}</span>
              <button className="quiet" disabled={!d.allowed} aria-label={`Add ${d.name}`} onClick={() => act(api('POST', `/api/group/${code}/items`, { dish_id: d.dish_id }, headers))}>Add</button>
            </li>
          ))}
        </ul>
      </main>
      <aside className="docket">
        <section className="slip">
          <header><h2>Everyone's dishes</h2></header>
          <ul className="lines">
            {view.items.map((i, n) => (
              <li key={n}><DishArt name={i.name} />
                <p className="line"><span>{i.quantity} x {i.name}</span><i /><span className="num">{rupees(i.line_total)}</span></p>
                <div className="stepper"><small>{i.mine ? 'You' : i.added_by}</small>
                  {i.mine && <button className="link" onClick={() => act(api('PATCH', `/api/group/${code}/items/${i.dish_id}`, { quantity: i.quantity - 1 }, headers))}>Remove one</button>}</div>
              </li>
            ))}
          </ul>
          <p className="line total"><span>Total</span><i /><span className="num">{rupees(view.total)}</span></p>
        </section>
      </aside>
    </div>
  );
}
