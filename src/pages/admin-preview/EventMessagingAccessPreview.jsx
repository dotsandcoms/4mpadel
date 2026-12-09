import { useEffect, useRef, useState } from 'react';
import { ReviewDialog } from './ReviewNavigationDialogs.jsx';
import { CommunicationFeedback } from './CommunicationControls.jsx';
import './EventPaymentDialog.css';

const eventDate = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeZone: 'Africa/Johannesburg' });

async function verifyPreviewActor(client, actor, signal) {
  const { data, error } = await client.auth.getUser();
  signal.throwIfAborted();
  if (error || data?.user?.id !== actor.id || data?.user?.email !== actor.email) {
    throw new Error('Your signed-in account changed. Reopen the preview.');
  }
}

async function previewEvents(client, actor, email, query, signal) {
  await verifyPreviewActor(client, actor, signal);
  const { data, error } = await client.rpc('messaging_event_directory_preview', {
    p_email: email,
    p_query: query,
  }).abortSignal(signal);
  signal.throwIfAborted();
  if (error?.code === '42501') throw new Error('Current platform messaging access is required to preview an account.');
  if (error?.code === 'PGRST202' || error?.code === '42883') throw new Error('Account preview is unavailable on this server.');
  if (error || !Array.isArray(data)) throw new Error('Could not load this account’s events. Try again.');
  await verifyPreviewActor(client, actor, signal);
  return data;
}

export default function EventMessagingAccessPreview({ client, actor }) {
  const [opened, setOpened] = useState(false);
  return <>
    <button type="button" className="ap-secondary" onClick={() => setOpened(true)}>Preview organiser messaging access</button>
    {opened && <AccessPreviewDialog client={client} actor={actor} onClose={() => setOpened(false)} />}
  </>;
}

function AccessPreviewDialog({ client, actor, onClose }) {
  const [email, setEmail] = useState('');
  const [query, setQuery] = useState('');
  const [result, setResult] = useState(null);
  const request = useRef(null);
  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
  }, []);

  const clear = () => {
    request.current?.abort();
    request.current = null;
    setResult(null);
  };

  async function submit(event) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const account = email.trim().toLowerCase();
    setResult({ loading: true });
    try {
      const rows = await previewEvents(client, actor, account, query.trim(), controller.signal);
      if (request.current === controller) setResult({ rows, account });
    } catch (error) {
      if (request.current === controller) setResult({ error: error.message });
    } finally {
      if (request.current === controller) request.current = null;
    }
  }

  return <ReviewDialog title="Preview organiser messaging access" onClose={onClose}>
    <div className="ap-comms-preview">
      <p className="ap-comms-subtext">Check which assigned events are open for messaging. Your current sign-in stays active.</p>
      <form className="ap-comms-preview-form" onSubmit={submit}>
        <label className="ap-comms-field"><span>Account email</span>
          <input type="email" value={email} required maxLength={320} autoComplete="off" onChange={event => { clear(); setEmail(event.target.value); }} />
        </label>
        <label className="ap-comms-field"><span>Find an event</span>
          <input type="search" value={query} maxLength={120} placeholder="Event, organiser or venue" onChange={event => { clear(); setQuery(event.target.value); }} />
        </label>
        <button type="submit" className="ap-primary" disabled={Boolean(result?.loading)}>{result?.loading ? 'Checking access…' : 'Check messaging access'}</button>
      </form>
      <CommunicationFeedback error={result?.error} />
      {result?.loading && <p role="status">Looking up assigned events…</p>}
      {result?.rows && <>
        <p className="ap-comms-subtext" role="status">
          {result.rows.length ? `${result.rows.length === 100 ? 'First 100' : result.rows.length} ${result.rows.length === 1 ? 'event' : 'events'} open for messaging for ${result.account}.`
            : `No assigned events open for messaging for ${result.account} match this search.`}
        </p>
        {result.rows.length > 0 && <ul className="ap-comms-list" aria-label="Events open for messaging">
          {result.rows.map(row => <li key={row.id}>
            <div className="ap-comms-inline-row">
              <strong>{row.title || 'Unnamed event'}</strong><span className="ap-status ap-status--positive">Messaging open</span>
            </div>
            <small className="ap-comms-subtext">
              {[row.organisation, row.venue, row.date && !Number.isNaN(Date.parse(row.date)) && eventDate.format(new Date(row.date))].filter(Boolean).join(' · ')}
            </small>
          </li>)}
        </ul>}
      </>}
    </div>
  </ReviewDialog>;
}
