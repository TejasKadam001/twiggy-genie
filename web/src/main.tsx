import '@fontsource-variable/anek-latin/standard.css';
import { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Consent, SignIn } from './Account.tsx';
import { api, ApiError, type Me } from './api.ts';
import { Chat, FIRST_MESSAGE } from './Chat.tsx';
import { Group } from './Group.tsx';
import { Landing } from './Landing.tsx';
import './styles.css';
import { Problem } from './ui.tsx';

function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [problem, setProblem] = useState('');
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const read = () => setHash(location.hash);
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);
  const load = useCallback(() => {
    api<Me>('GET', '/api/me').then(setMe).catch((e: ApiError) => { if (e.status === 401) setMe(null); else setProblem(e.message); });
  }, []);
  useEffect(load, [load]);
  if (problem) return <main className="alone"><div className="sheet"><Problem>{problem}</Problem><button className="primary" onClick={() => location.reload()}>Try again</button></div></main>;
  if (me === undefined) return null;
  if (location.pathname === '/consent') return <Consent signedIn={me !== null} onSignedIn={load} />;
  if (me === null && (hash === '#login' || hash === '#signup')) return <SignIn key={hash} start={hash === '#login' ? 'login' : 'signup'} onDone={load} />;
  if (me === null) return <Landing onDemo={async (first) => { await api('POST', '/api/auth/demo'); if (first) sessionStorage.setItem(FIRST_MESSAGE, first); load(); }} />;
  return <Chat me={me} onProfile={(profile) => setMe({ ...me, profile })} onSignOut={() => { history.replaceState(null, '', '/'); setHash(''); setMe(null); }} />;
}

const group = /^\/g\/([\w-]+)$/.exec(location.pathname)?.[1];
createRoot(document.getElementById('root')!).render(group ? <Group code={group} /> : <App />);
