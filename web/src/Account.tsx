// Sign-in for device data. Simulated data has no accounts.
import { useState } from 'react';
import type { FormEvent } from 'react';
import type { LiveDataSource } from './data/source.ts';
import './account.css';

export function Account({ source, account, onSignedIn }: { source: LiveDataSource; account: string | null; onSignedIn?: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function act(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Try again.'); }
    finally { setBusy(false); }
  }
  function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // The password is only read here. It is never kept in React state.
    const form = new FormData(event.currentTarget);
    void act(async () => {
      await source.signIn(String(form.get('email')).trim(), String(form.get('password')));
      onSignedIn?.();
    });
  }
  const problem = error && <p className="account-error" role="alert">{error}</p>;
  if (account !== null) {
    return <div className="account"><span title={account}>{account}</span><button className="text-button" disabled={busy} onClick={() => void act(() => source.signOut())}>Sign out</button>{problem}</div>;
  }
  // "post" keeps the password out of the address bar if the script above ever fails.
  return <form className="sign-in" method="post" onSubmit={signIn}>
    <label>Email<input name="email" type="email" autoComplete="username" required /></label>
    <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
    {problem}
    <button disabled={busy}>{busy ? 'Signing in' : 'Sign in'}</button>
  </form>;
}
