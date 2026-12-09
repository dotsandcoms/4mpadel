import { useEffect, useId, useRef, useState } from 'react';
import SearchableDropdown from '../../components/SearchableDropdown';
import { loadFederationOrganisationLinks, reviewOrganisationRelationship, saveOrganisationRelationship } from './organisationRelationships.js';
import { useEventOperation } from './useEventOperation.js';

export default function FederationOrganisationLinks({ client, federation, session, scopeId, onBusyChange, onChanged }) {
  const [snapshot, setSnapshot] = useState(null);
  const [revision, setRevision] = useState(0);
  const [selection, setSelection] = useState('');
  const [review, setReview] = useState(null);
  const [message, setMessage] = useState('');
  const [validation, setValidation] = useState('');
  const heading = useRef(null);
  const userId = session?.user?.id;
  useEffect(() => {
    const controller = new AbortController();
    loadFederationOrganisationLinks(client, federation, { userId, scopeId, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setSnapshot({ revision, data }); })
      .catch(error => { if (!controller.signal.aborted) setSnapshot({ revision, error: error.message }); });
    return () => controller.abort();
  }, [client, federation, revision, scopeId, userId]);

  const current = snapshot?.revision === revision ? snapshot : null;
  const data = current?.data;
  const selected = data?.unlinked.find(organisation => organisation.id === selection);
  const refresh = () => {
    setSelection('');
    setValidation('');
    setRevision(value => value + 1);
  };
  const inspect = (organisation, action, trigger) => {
    setMessage('');
    setValidation('');
    try {
      const next = reviewOrganisationRelationship({
        organisation, federations: [data.federation],
      }, 'federation', data.federation.id, action);
      trigger.focus();
      setReview(next);
    } catch (issue) {
      setValidation(issue.message);
    }
  };
  const dismiss = shouldRefresh => {
    setReview(null);
    if (shouldRefresh) {
      refresh();
      requestAnimationFrame(() => heading.current?.focus());
    }
  };
  const saved = () => {
    setMessage(review.action === 'link' ? 'Organisation linked.' : 'Organisation unlinked.');
    dismiss(true);
    onChanged?.();
  };
  return <section className="of-decision-list">
    <h3 ref={heading} tabIndex={-1}>Organisations{data ? ` (${data.linked.length})` : ''}</h3>
    {message && <p role="status">{message}</p>}
    {(!current || validation || current.error) && <p role={current ? 'alert' : 'status'}>
      {validation || current?.error || 'Loading organisation links…'}
    </p>}
    {data && <>
      {data.linked.length ? <ul>{data.linked.map(organisation => <li key={organisation.id}>
        <span className="of-linked-organisation">{organisation.name} · {organisation.status}</span>
        <button type="button" className="ap-secondary" aria-label={`Review unlink for ${organisation.name}`}
          onClick={event => inspect(organisation, 'unlink', event.currentTarget)}>Review unlink</button>
      </li>)}</ul> : <p>No organisations linked.</p>}
      {data.unlinked.length ? <div className="of-decision-actions">
        <label>Unlinked organisation
          <SearchableDropdown value={selection} onChange={event => { setSelection(event.target.value); setValidation(''); }}>
            <option value="">Choose organisation</option>
            {data.unlinked.map(organisation => <option key={organisation.id} value={organisation.id}>{organisation.name}</option>)}
          </SearchableDropdown>
        </label>
        <button type="button" className="ap-secondary" disabled={!selected}
          onClick={event => inspect(selected, 'link', event.currentTarget)}>Review organisation link</button>
      </div> : <p>No unlinked organisations are available.</p>}
    </>}
    {current && <div className="of-decision-actions"><button type="button" className="ap-secondary"
      onClick={() => { setMessage(''); refresh(); }}>Refresh organisation links</button></div>}
    {review && <FederationLinkReview {...{ client, federation, session, scopeId, onBusyChange, review }}
      onDismiss={dismiss} onSaved={saved} />}
  </section>;
}

function FederationLinkReview({ client, federation, session, scopeId, onBusyChange, review, onDismiss, onSaved }) {
  const title = useId();
  const description = useId();
  const { bindDialog, busy, error, close, run } = useEventOperation({
    client, event: federation, session, scopeId, onBusyChange, onSaved, lockScroll: false,
    onClose: ({ refresh }) => onDismiss(refresh || Boolean(error)),
  });
  const linking = review.action === 'link';
  return <dialog ref={bindDialog} className="ap-payment-dialog of-dialog of-link-review"
    aria-labelledby={title} aria-describedby={description} onCancel={event => {
      event.preventDefault();
      event.stopPropagation();
      close();
    }}>
    <header><h2 id={title}>Review organisation {review.action}</h2></header>
    <div className="of-link-review-body">
      <div id={description}>
        <p>{linking ? 'Link' : 'Unlink'} <strong>{review.organisation.name}</strong> {linking ? 'to' : 'from'} <strong>{review.target.name}</strong>?</p>
        <p>This changes which federation staff can review the organisation’s eligible event amendments.</p>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" className="ap-secondary" autoFocus disabled={busy} onClick={close}>{error ? 'Close and refresh' : 'Cancel review'}</button>
        <button type="button" className={linking ? 'ap-primary' : 'ap-danger'} disabled={busy || Boolean(error)}
          onClick={() => run(checks => saveOrganisationRelationship(client, review, { userId: session?.user?.id, scopeId, ...checks }))}>
          {busy ? 'Saving…' : `Confirm organisation ${review.action}`}
        </button>
      </footer>
    </div>
  </dialog>;
}
