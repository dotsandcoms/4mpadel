import { useEffect, useState } from 'react';

const lastReloadKey = '4m:admin:module-reload';
const entrySelector = 'script[type="module"][src^="/assets/admin-"]';

async function hasNewAdminBuild() {
  const current = document.querySelector(entrySelector)?.getAttribute('src');
  if (!current || !navigator.onLine) return false;

  // A deployment replaces the hashed entry and its lazy imports. Only reload
  // when fresh Admin HTML confirms a change, even on a flaky connection.
  const response = await fetch('/admin', {
    cache: 'no-store', headers: { Accept: 'text/html' }, signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) return false;
  const html = new DOMParser().parseFromString(await response.text(), 'text/html');
  const latest = html.querySelector(entrySelector)?.getAttribute('src');
  return Boolean(latest && latest !== current);
}

export default function AdminModuleRecovery() {
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let active = true;
    async function recover() {
      try {
        // Keep the guard across reloads in case different servers disagree.
        const lastReload = Number(sessionStorage.getItem(lastReloadKey));
        if (Date.now() - lastReload > 60_000 && await hasNewAdminBuild() && active) {
          sessionStorage.setItem(lastReloadKey, String(Date.now()));
          window.location.reload();
          return;
        }
      } catch { /* A failed check or blocked storage leaves the manual option. */ }
      if (active) setChecking(false);
    }
    void recover();
    return () => { active = false; };
  }, []);

  if (checking) return <main className="ap-loading hosted-review-loading"><p role="status">Checking for an Admin update…</p></main>;
  return <main className="ap-denied hosted-review-gate">
    <h1>This Admin page couldn’t load</h1>
    <p role="alert">Check your connection and reload to try again.</p>
    <button type="button" className="ap-primary" onClick={() => window.location.reload()}>Reload Admin</button>
  </main>;
}
