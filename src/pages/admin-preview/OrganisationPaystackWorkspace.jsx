import { useTableSort } from './useTableSort.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { verifyCalendarPlatformActor } from './calendarRecordActions.js';
import { financeDate } from './financeOverviewData.js';

const statusLabels = { off: 'Off', enabled: 'Enabled', paused: 'Paused' };
const safeMessages = [
  'Enter a Paystack subaccount', 'This subaccount was not found', 'Use an active ZAR subaccount',
  'Verify this payout subaccount', 'Verify the Paystack account details', 'The Paystack account details changed',
  'This Paystack subaccount is already linked', 'The saved subaccount changed', 'Pause the',
  'Choose a tournament', 'This tournament', 'Only enable', 'Live routing is disabled', 'Paystack is unavailable',
];
const accountVersion = account => account?.code ? account.updated_at : null;

async function callPaystack(client, expectedUserId, scopeId, action, input, signal) {
  await verifyCalendarPlatformActor({ client, expectedUserId, scopeId, isCurrent: () => !signal.aborted });
  const { data, error } = await client.functions.invoke('paystack-organisation-settlement', {
    body: { action, ...input }, signal, timeout: 25000,
  });
  signal.throwIfAborted();
  if (!error && data && !data.error) return data;
  if (error?.context?.status === 404) throw new Error('Paystack subaccount setup is unavailable on this connection.');
  if ([401,403].includes(error?.context?.status)) throw new Error('Current platform super-admin access is required.');
  const reply = await error?.context?.json?.().catch(() => null);
  signal.throwIfAborted();
  const message = reply?.error || data?.error;
  throw new Error(typeof message === 'string' && safeMessages.some(prefix => message.startsWith(prefix))
    ? message : 'Paystack could not complete the action. Refresh and review the current settings.');
}

function OrganisationRouting({ organisation, settings, request, busy, onBusy }) {
  const table = useTableSort([
    ['Tournament', 'name'], ['Status', row => statusLabels[row.status]], ['Checkout'],
  ]);
  const [snapshot, setSnapshot] = useState(null);
  const [revision, setRevision] = useState(0);
  const [code, setCode] = useState('');
  const [review, setReview] = useState(null);
  const [routing, setRouting] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const lifetime = useRef(null);
  const pending = useRef(false);
  const readEvents = useCallback(async signal => {
    const data = await request('events', { organisationId: organisation.id }, signal);
    if (!Array.isArray(data.events) || data.events.some(event =>
      !Number.isSafeInteger(event.id) || event.id < 1 || typeof event.name !== 'string' || !Object.hasOwn(statusLabels, event.status))) {
      throw new Error('Paystack tournament settings could not be verified.');
    }
    if (data.account?.code && typeof data.account.updated_at !== 'string') {
      throw new Error('The linked subaccount version could not be verified.');
    }
    return data;
  }, [organisation.id, request]);

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setSnapshot(null);
    setReview(null);
    setRouting(null);
    setError('');
    readEvents(controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setSnapshot(data);
        setCode(data.account?.code || '');
      }
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [revision, readEvents]);

  const account = snapshot?.account?.code ? snapshot.account : null;
  const refresh = () => { setMessage(''); setRevision(value => value + 1); };
  async function run(action, payload) {
    const signal = lifetime.current?.signal;
    if (!snapshot || !signal || signal.aborted || pending.current) return;
    pending.current = true;
    onBusy(true);
    setError('');
    setMessage('');
    try {
      if (action === 'enable' || action === 'pause') {
        const fresh = await readEvents(signal);
        const event = fresh.events.find(item => item.id === payload.eventId);
        if (event?.status !== routing.event.status || accountVersion(fresh.account) !== routing.accountVersion) {
          throw new Error('The tournament or subaccount changed. Refresh and review the current settings.');
        }
      }
      const result = await request(action, { organisationId: organisation.id, ...payload }, signal);
      if (action === 'preview') {
        const preview = result.account;
        if (preview?.code !== payload.code || typeof preview.accountHolder !== 'string'
          || preview.domain !== settings.mode || (preview.lastFour != null && !/^\d{4}$/.test(preview.lastFour))) {
          throw new Error('Paystack returned different subaccount details. Verify the code again.');
        }
        setReview({ account: preview, expectedVersion: accountVersion(account) });
      } else if (action === 'save') {
        if (result.account?.code !== payload.code || typeof result.account.updated_at !== 'string') {
          throw new Error('The saved subaccount could not be confirmed. Refresh before retrying.');
        }
        setSnapshot({ ...snapshot, account: result.account });
        setReview(null);
        setMessage('Paystack subaccount saved.');
      } else {
        const status = action === 'pause' ? 'paused' : 'enabled';
        if (result.status !== status) throw new Error('The routing update could not be confirmed. Refresh before retrying.');
        setSnapshot({ ...snapshot, events: snapshot.events.map(event => event.id === payload.eventId ? { ...event, status } : event) });
        setRouting(null);
        setMessage(status === 'paused' ? 'Online checkout paused for this tournament.' : 'Paystack routing enabled for this tournament.');
      }
    } catch (failure) {
      if (signal.aborted) return;
      setReview(null);
      setRouting(null);
      setError(failure.message);
      if (action !== 'preview') setSnapshot(null);
    } finally {
      pending.current = false;
      if (!signal.aborted) onBusy(false);
    }
  }

  return <section className="ap-section fo-breakdown" aria-label={organisation.name + ' Paystack settings'}>
    <div className="fo-heading"><div><h2>{organisation.name}</h2><p>{account ? account.code + ' · Linked' : snapshot ? 'No subaccount linked' : ''}</p></div>
      <button type="button" className="ap-secondary" disabled={busy} onClick={refresh}>Refresh settings</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!snapshot && !error && <p role="status">Loading tournament routing…</p>}
    {snapshot && <>
      <form className="fo-toolbar" onSubmit={event => { event.preventDefault(); void run('preview', { code: code.trim() }); }}>
        <label>Paystack subaccount code<input required autoComplete="off" spellCheck={false} placeholder="ACCT_…" value={code}
          disabled={busy || Boolean(routing)} onChange={event => { setCode(event.target.value); setReview(null); }} /></label>
        <button type="submit" className="ap-secondary" disabled={busy || !code.trim() || Boolean(routing)}>Verify code</button>
      </form>
      {review && <section className="lw-review" aria-label="Review Paystack subaccount" aria-live="polite">
        <h3>{review.account.accountHolder}</h3>
        <p>{review.account.bankName}{review.account.lastFour ? ' · Account ending ' + review.account.lastFour : ''}</p>
        {settings.mode === 'live' && !review.account.verified && <p>Verify this payout account in Paystack before enabling a tournament.</p>}
        <div className="lw-actions">
          <button type="button" className="ap-primary" disabled={busy} onClick={() => void run('save', {
            code: review.account.code, accountHolder: review.account.accountHolder, lastFour: review.account.lastFour,
            expectedVersion: review.expectedVersion,
          })}>{account && account.code !== review.account.code ? 'Replace subaccount' : 'Save subaccount'}</button>
          <button type="button" className="ap-secondary" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        </div>
      </section>}
      <h3>Tournament routing</h3>
      {!settings.canEnable && <p>Live routing requires Paystack confirmation that refunds are funded by the organisation.</p>}
      {snapshot.events.length === 0 ? <p>No upcoming tournaments available for routing.</p> :
        <div className="fo-table-scroll" role="region" aria-label="Tournament routing" tabIndex={0}>
          <table className="fo-detail-table"><thead><tr>{table.headers}</tr></thead>
            <tbody>{table.order(snapshot.events).map(event => {
              const enabled = event.status === 'enabled';
              const action = enabled ? 'Pause checkout' : event.status === 'paused' ? 'Resume routing' : 'Enable routing';
              return <tr key={event.id}>
                <th scope="row">{event.name}{event.startDate && <small>{financeDate(event.startDate)}</small>}</th>
                <td>{statusLabels[event.status]}</td>
                <td><button type="button" className="ap-secondary" aria-label={action + ' for ' + event.name}
                  disabled={busy || Boolean(review) || Boolean(routing) || (!enabled && (!account || !settings.canEnable))}
                  onClick={() => setRouting({ action: enabled ? 'pause' : 'enable', event, accountVersion: accountVersion(account) })}>{action}</button></td>
              </tr>;
            })}</tbody>
          </table>
        </div>}
      {routing && <section className="lw-review" aria-label="Review tournament routing">
        <h3>{routing.action === 'pause' ? 'Pause online checkout' : 'Enable Paystack routing'}</h3>
        <p>{routing.event.name}{routing.action === 'enable' && account ? ' · ' + account.code : ''}</p>
        {routing.action === 'pause' && <p>New online entry payments will pause. Earlier payments keep their original destination.</p>}
        <div className="lw-actions">
          <button type="button" className="ap-primary" disabled={busy} onClick={() => void run(routing.action, { eventId: routing.event.id })}>Confirm routing change</button>
          <button type="button" className="ap-secondary" disabled={busy} onClick={() => setRouting(null)}>Cancel</button>
        </div>
      </section>}
    </>}
  </section>;
}

export default function OrganisationPaystackWorkspace({ client, session, scopeId }) {
  const [settings, setSettings] = useState(null);
  const [organisationId, setOrganisationId] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const userId = session?.user?.id;
  const request = useCallback((action, input, signal) => callPaystack(client, userId, scopeId, action, input, signal),
    [client, userId, scopeId]);
  useEffect(() => {
    const controller = new AbortController();
    setSettings(null);
    setError('');
    request('list', {}, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (!['live', 'test'].includes(data.mode) || typeof data.canEnable !== 'boolean' || !Array.isArray(data.organisations)
        || data.organisations.some(org => typeof org.id !== 'string' || typeof org.name !== 'string')) {
        throw new Error('The Paystack organisation directory could not be verified.');
      }
      setSettings(data);
    }).catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, [request, revision]);
  const selected = settings?.organisations.find(org => org.id === organisationId);
  return <div className="fo-root">
    <header className="fo-heading"><div><p className="ap-kicker">Money / Finance reports</p><h1>Paystack subaccounts</h1>
      <p>Link one subaccount per organisation. Manage routing for each tournament.</p></div>
      {settings && <span>{settings.mode === 'live' ? 'Live' : 'Test'} Paystack</span>}
    </header>
    {error ? <section className="ap-section"><p role="alert">{error}</p><button type="button" className="ap-secondary"
      onClick={() => setRevision(value => value + 1)}>Retry organisations</button></section>
      : !settings ? <p role="status">Loading organisations…</p>
        : <label className="lw-field"><span>Organisation</span><SearchableDropdown value={organisationId} disabled={busy}
          onChange={event => setOrganisationId(event.target.value)}>
          <option value="">Choose an organisation</option>
          {settings.organisations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
        </SearchableDropdown></label>}
    {selected && <OrganisationRouting key={selected.id} organisation={selected} settings={settings}
      request={request} busy={busy} onBusy={setBusy} />}
  </div>;
}
