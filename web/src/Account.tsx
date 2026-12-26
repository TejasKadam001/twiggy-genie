import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { api, type City, type Me, type Profile } from './api.ts';
import { DishArt } from './Dish.tsx';
import { FoodFields, Logo, Problem } from './ui.tsx';

const CITIES: City[] = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const BLANK: Profile = { name: '', diet: 'veg', allergens: [], budget: 500, city: 'Bengaluru', address_line: '', lat: 0, lng: 0 };

/** Coordinates are sent only if the city is unchanged, so moving city resets the map point. */
const toInput = (p: Profile, original?: Profile) => {
  const { lat, lng, ...rest } = p;
  return original && original.city === p.city ? { ...rest, lat, lng } : rest;
};

function ProfileFields({ value, onChange }: { value: Profile; onChange: (p: Profile) => void }) {
  const set = <K extends keyof Profile>(key: K, v: Profile[K]) => onChange({ ...value, [key]: v });
  return (
    <>
      <div className="row">
        <label>Name<input required maxLength={40} autoComplete="given-name" value={value.name} onChange={(e) => set('name', e.target.value)} /></label>
        <label>City<select value={value.city} onChange={(e) => set('city', e.target.value as City)}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
      </div>
      <label>Delivery address<input required maxLength={120} autoComplete="street-address" placeholder="Flat, street, area" value={value.address_line} onChange={(e) => set('address_line', e.target.value)} /></label>
      <FoodFields diet={value.diet} allergens={value.allergens} onDiet={(d) => set('diet', d)} onAllergens={(a) => set('allergens', a)} />
      <label>Budget per order, in rupees
        <input type="number" min={1} max={100000} inputMode="numeric" placeholder="No budget" value={value.budget ?? ''} onChange={(e) => set('budget', e.target.value ? Number(e.target.value) : null)} />
        <span className="hint">Genie asks a second time before going over it, and always above ₹2,000.</span>
      </label>
    </>
  );
}

export function SignIn({ onDone, note, start = 'signup' }: { onDone: () => void; note?: ReactNode; start?: 'signup' | 'login' }) {
  const [mode, setMode] = useState(start);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [profile, setProfile] = useState(BLANK);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const creating = mode === 'signup';
  useEffect(() => { scrollTo(0, 0); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem('');
    try {
      await api('POST', `/api/auth/${mode}`, creating ? { email, password, profile: toInput(profile) } : { email, password });
      onDone();
    } catch (error) { setProblem((error as Error).message); } finally { setBusy(false); }
  }

  return (
    <main className="signin">
      <form className="sheet" onSubmit={submit}>
        <a href="/" aria-label="Twiggy Genie home"><Logo /></a>
        {note}
        <h1>{creating ? 'Tell Genie how you eat' : 'Welcome back'}</h1>
        <div className="row">
          <label>Email<input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label>Password<input type="password" required minLength={creating ? 8 : 1} autoComplete={creating ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} /></label>
        </div>
        {creating && <ProfileFields value={profile} onChange={setProfile} />}
        <Problem>{problem}</Problem>
        <button className="primary" disabled={busy}>{creating ? 'Create account' : 'Log in'}</button>
        <button type="button" className="quiet" onClick={() => { setMode(creating ? 'login' : 'signup'); setProblem(''); }}>
          {creating ? 'I already have an account' : 'Create an account instead'}
        </button>
      </form>
      <section className="pitch">
        {['Veg Dum Biryani', 'Masala Dosa', 'Kadai Paneer'].map((name, n) => <span key={name} style={{ '--n': n } as CSSProperties}><DishArt name={name} /></span>)}
        <p>Nothing is ordered until you say yes.</p>
      </section>
    </main>
  );
}

function useDialog(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return { ref, onClose, onClick: (e: React.MouseEvent) => { if (e.target === ref.current) onClose(); } };
}

export function ProfileDialog({ me, onClose, onSaved }: { me: Me; onClose: () => void; onSaved: (p: Profile) => void }) {
  const [profile, setProfile] = useState(me.profile);
  const [problem, setProblem] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      onSaved((await api<{ profile: Profile }>('PUT', '/api/me', toInput(profile, me.profile))).profile);
      onClose();
    } catch (error) { setProblem((error as Error).message); }
  }
  return (
    <dialog {...useDialog(onClose)} aria-labelledby="profile-title">
      <form className="sheet" onSubmit={save}>
        <h2 id="profile-title">Your profile</h2>
        <ProfileFields value={profile} onChange={setProfile} />
        <Problem>{problem}</Problem>
        <div className="actions"><button className="primary">Save profile</button><button type="button" className="quiet" onClick={onClose}>Close</button></div>
      </form>
    </dialog>
  );
}

interface TokenRow { id: string; kind: string; label: string; expires_at: string; last_used_at: string | null }

export function ConnectDialog({ me, onClose }: { me: Me; onClose: () => void }) {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [label, setLabel] = useState('');
  const [fresh, setFresh] = useState('');
  const [problem, setProblem] = useState('');
  const load = () => api<{ tokens: TokenRow[] }>('GET', '/api/tokens').then((r) => setTokens(r.tokens)).catch((e: Error) => setProblem(e.message));
  useEffect(() => { void load(); }, []);
  async function create(e: FormEvent) {
    e.preventDefault();
    setProblem('');
    try {
      setFresh((await api<{ token: string }>('POST', '/api/tokens', { label })).token);
      setLabel('');
      await load();
    } catch (error) { setProblem((error as Error).message); }
  }
  const revoke = (id: string) => api('DELETE', `/api/tokens/${id}`).then(load).catch((e: Error) => setProblem(e.message));
  const snippet = JSON.stringify({ mcpServers: { twiggy: { url: me.mcp_url, headers: { Authorization: `Bearer ${fresh || 'YOUR_TOKEN'}` } } } }, null, 2);
  return (
    <dialog {...useDialog(onClose)} aria-labelledby="connect-title">
      <div className="sheet">
        <h2 id="connect-title">Use Twiggy from another assistant</h2>
        <p>Add this server address to Claude, Cursor or any MCP client. Clients that support sign-in will bring you back here to approve.</p>
        <code className="block">{me.mcp_url}</code>
        <form className="inline" onSubmit={create}>
          <label>For clients that need a token<input required maxLength={60} placeholder="Cursor on my laptop" value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <button className="primary">Create token</button>
        </form>
        {fresh && <p className="notice" role="status">Copy this configuration now. The token is not shown again.</p>}
        <pre className="block">{snippet}</pre>
        <Problem>{problem}</Problem>
        {tokens.length > 0 && (
          <ul className="tokens">
            {tokens.map((t) => (
              <li key={t.id}><span><b>{t.label}</b><small>{t.last_used_at ? `Last used ${new Date(t.last_used_at).toLocaleDateString('en-IN')}` : 'Never used'}</small></span>
                <button className="quiet danger" onClick={() => revoke(t.id)}>Revoke</button></li>
            ))}
          </ul>
        )}
        <button className="quiet" onClick={onClose}>Close</button>
      </div>
    </dialog>
  );
}

/** The OAuth approval page an outside assistant sends the user to. */
export function Consent({ signedIn, onSignedIn }: { signedIn: boolean; onSignedIn: () => void }) {
  const query = Object.fromEntries(new URLSearchParams(location.search));
  const [request, setRequest] = useState<{ client_name: string; redirect_host: string } | null>(null);
  const [problem, setProblem] = useState('');
  useEffect(() => { api<{ client_name: string; redirect_host: string }>('GET', `/api/oauth/request${location.search}`).then(setRequest).catch((e: Error) => setProblem(e.message)); }, []);
  if (problem) return <main className="alone"><div className="sheet"><h2>This link does not work</h2><p>{problem}</p><p>Start again from your assistant.</p></div></main>;
  if (!request) return null;
  if (!signedIn) return <SignIn onDone={onSignedIn} note={<p className="notice">Log in to connect {request.client_name}.</p>} />;
  const approve = () => api<{ redirect: string }>('POST', '/api/oauth/approve', query).then((r) => { location.href = r.redirect; }).catch((e: Error) => setProblem(e.message));
  return (
    <main className="alone">
      <div className="sheet">
        <Logo />
        <h2>Let {request.client_name} order for you?</h2>
        <p>It will be able to search, change your cart, place orders you confirm, and see your delivery address and past orders. It cannot change your diet, allergies or address.</p>
        <p className="hint">You will return to {request.redirect_host}. You can revoke access at any time under Connect.</p>
        <div className="actions"><button className="primary" onClick={approve}>Allow</button><a className="quiet button" href="/">Do not allow</a></div>
      </div>
    </main>
  );
}
