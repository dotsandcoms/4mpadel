import { useEffect, useId, useRef, useState } from 'react';
import { ClipboardCheck, X } from 'lucide-react';
import { ProfileSummary } from './EntityProfileOverview.jsx';
import EntityProfileReviewValue from './EntityProfileReviewValue';
import { loadEntityDecision, loadEntityDecisionTargets, saveEntityDecision } from './entityDecisions';
import { decisionCount } from './adminReviewData.js';
import { dateLabel } from './playersData.js';

const options = [
  ['applications','application','Organisation applications','Review application'],
  ['sanctions','sanction','Event sanction requests','Review sanction'],
  ['amendments','amendment','Event amendments','Review amendment'],
];

function RequestDetails({ row }) {
  const tier = row.sapa_status?.toLowerCase() === 'none' ? 'Unranked' : row.sapa_status;
  const details = [row.start_date && dateLabel(row.start_date), row.venue || row.city, tier].filter(Boolean);
  return details.length ? <span className="of-request-details">{details.join(' · ')}</span> : null;
}

function FederationRequests({ data, disabled, inspect, status }) {
  return options.map(([list, type, label, button]) => data[list].length > 0 && (
    <section className="of-requests" key={list}>
      <h3>{label} <span className="of-profile-count is-pending">{data[list].length}</span></h3>
      <ul>{data[list].map(row => {
        const name = row.name || row.event_name || `Event #${row.event_id_text || row.id}`;
        const active = status.target === row && status.action === type;
        return <li key={row.event_id_text || row.id}>
          <div><strong>{name}</strong><RequestDetails row={row} />
            {active && status.error && <p role="alert">{status.error}</p>}
          </div>
          <button type="button" className="ap-secondary" disabled={disabled} aria-label={`${button} for ${name}`}
            onClick={event => inspect(type, row, event.currentTarget)}>
            {active && status.busy ? <span role="status">Checking access…</span> : button}
          </button>
        </li>;
      })}</ul>
    </section>
  ));
}

function FederationReview({ entity, review, busy, close, lockScroll, children }) {
  const dialog = useRef(null);
  const heading = useRef(null);
  const title = useId();
  const [, , , actionLabel] = options.find(([, type]) => type === review.action);
  useEffect(() => {
    const node = dialog.current;
    const overflow = document.body.style.overflow;
    if (lockScroll) document.body.style.overflow = 'hidden';
    node.showModal();
    heading.current.focus();
    return () => { node.close(); if (lockScroll) document.body.style.overflow = overflow; };
  }, [lockScroll]);
  return <dialog ref={dialog} className="ap-payment-dialog of-dialog of-decision-review" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); event.stopPropagation(); if (!busy) close(); }}>
    <header><div>
      <p>{entity.name}</p>
      <h2 id={title} tabIndex={-1} ref={heading}>{actionLabel}</h2>
    </div>
    <button className="of-profile-close" type="button" aria-label="Close review" disabled={busy} onClick={close}>
      <X size={20} aria-hidden="true" />
    </button></header>
    {children}
  </dialog>;
}

function AmendmentChanges({ fields }) {
  return <dl>{Object.entries(fields).map(([field, { from, to }])=><div key={field}><dt>{field.replaceAll('_',' ')}</dt>
    <dd className="of-review-pair">
      <div><small>Current</small><EntityProfileReviewValue field={field} value={from}/></div>
      <div><small>Proposed</small><EntityProfileReviewValue field={field} value={to}/></div>
    </dd>
  </div>)}</dl>;
}

export default function EntityDecisionPanel({
  kind, client, session, scopeId, entity, profileBusy, onBusyChange, onSaved, sanctionTarget, onOpenReview, onCloseReview, queued,
}) {
  const [snapshot, setSnapshot] = useState(null);
  const [revision, setRevision] = useState(0);
  const [review, setReview] = useState(null);
  const [outcome, setOutcome] = useState('');
  const [notes, setNotes] = useState('');
  const [status, setStatus] = useState({});
  const lifecycle = useRef(null);
  const reviewTrigger = useRef(null);
  const receipt = useRef(null);
  const attempt = useRef(false);
  const userId = session?.user?.id;

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, [client, kind, entity.id, userId, scopeId]);

  useEffect(() => {
    // The directory already loaded the complete, inbox-scoped set for every federation.
    if (queued) return;
    const controller = new AbortController();
    const context = { userId, scopeId, signal: controller.signal };
    const request = sanctionTarget
      ? loadEntityDecision(client, kind, entity, 'sanction', sanctionTarget, context).then(item => {
        if (String(item?.row?.id) !== String(sanctionTarget.id) || item.row.organisation_id !== entity.id
            || item.row.sapa_status !== sanctionTarget.sapa_status) {
          throw new Error('The selected event review could not be verified.');
        }
        if (!controller.signal.aborted) setReview(item);
      })
      : loadEntityDecisionTargets(client, kind, entity, context).then(data => {
        if (!controller.signal.aborted) setSnapshot({ revision, data });
      });
    request.catch(error => {
      if (!controller.signal.aborted) setSnapshot({ revision, error: error.message });
    });
    return () => controller.abort();
  }, [client, kind, entity, userId, scopeId, revision, sanctionTarget, queued]);

  async function inspect(action,target,trigger) {
    const signal = lifecycle.current?.signal;
    if (profileBusy || status.busy || signal?.aborted) return;
    reviewTrigger.current = trigger;
    attempt.current = false;
    setStatus({busy:true, action, target});
    setOutcome('');
    setNotes('');
    try {
      const item = await loadEntityDecision(client,kind,entity,action,target,{userId,scopeId,signal});
      if (!signal?.aborted) {
        onOpenReview?.();
        setReview(item);
        setStatus({});
      }
    } catch (error) {
      if (!signal?.aborted) setStatus({error:error.message, action, target});
    }
  }

  async function confirm() {
    const signal = lifecycle.current?.signal;
    if (!review || !outcome || profileBusy || status.busy || attempt.current || signal?.aborted) return;
    setStatus({busy:true});
    onBusyChange?.(true);
    try {
      const result = await saveEntityDecision(client,kind,entity,review,outcome,notes,{
        userId,scopeId,signal,onAttempt:()=>{attempt.current=true;},
      });
      if (!signal?.aborted) {
        setReview(null);
        const message = kind === 'federations' && review.name ? `${review.name} · ${result.message}` : result.message;
        setStatus({message});
        setRevision(value=>value+1);
        onSaved?.({...result, message});
        if (kind === 'federations' && !queued) requestAnimationFrame(() => receipt.current?.focus());
      }
    } catch (error) {
      if (!signal?.aborted) setStatus({error:error.message});
    } finally {
      onBusyChange?.(false);
    }
  }

  const data = queued || (snapshot?.revision === revision ? snapshot.data : null);
  if (!review && !data && !snapshot?.error && !status.message) {
    return <p role="status">{sanctionTarget ? 'Loading the event decision…' : 'Loading pending decisions…'}</p>;
  }
  if (snapshot?.error) return <div>
    <p role="alert">{snapshot.error}</p>
    <button type="button" className="ap-secondary" onClick={() => {
      setSnapshot(null);
      setRevision(value => value + 1);
    }}>Retry decision</button>
    {sanctionTarget && <button type="button" className="ap-secondary" onClick={onCloseReview}>Back to approvals</button>}
  </div>;
  if (data?.reviewer === false) return null;
  const disabled = profileBusy || status.busy;
  const close = () => {
    if (sanctionTarget) {
      onCloseReview?.();
      return;
    }
    setReview(null);
    setStatus({});
    if (queued) onCloseReview?.(attempt.current);
    else if (kind !== 'federations' || attempt.current) setRevision(value=>value+1);
    if (reviewTrigger.current) requestAnimationFrame(() => reviewTrigger.current?.focus());
  };
  const feedback = <>
    {status.message && <p className="of-notice" role="status">{status.message}</p>}
    {status.error && <p className="of-notice" role="alert">{status.error}</p>}
    {status.busy && !review && <p role="status">Checking review access…</p>}
  </>;
  const decision = review && <section className="of-notice" aria-label="Decision review">
      {!sanctionTarget && <h3>{review.name}</h3>}
      {kind === 'federations' && <RequestDetails row={review.row} />}
      {review.action === 'application' && <p>Approve the organisation for public listing and grant the applicant owner access.</p>}
      {review.action === 'sanction' && <p role={review.approvalBlock ? 'status' : undefined}>
        {review.federationOnly ? 'This approves federation sanctioning only. 4M reviews publication separately.'
          : review.approvalBlock || 'Approval publishes the sanctioned event.'}
      </p>}
      {review.action === 'amendment' && <><p>Review the proposed field changes. The current event stays live during review.</p>
        {review.approvalBlock && <p role="status">{review.approvalBlock}</p>}
        <AmendmentChanges fields={review.plan?.fields ?? Object.fromEntries(Object.entries(review.patch || {})
          .map(([field,to])=>[field,{from:review.row[field],to}]))}/>
        {review.plan?.divisions.length > 0 && <section aria-label="Division changes"><h4>Division changes</h4>
          {review.plan.divisions.map(({action,id,name,changes},index)=><div key={id ?? index}>
            <h5>{({add:'Add',update:'Update',remove:'Remove'})[action]} {name}</h5>
            {changes && <AmendmentChanges fields={changes}/>}
          </div>)}
        </section>}
      </>}
      <div className="of-decision-actions">
        <button type="button" className="ap-secondary" aria-pressed={outcome==='approve'} disabled={disabled || attempt.current || Boolean(review.approvalBlock)} onClick={()=>setOutcome('approve')}>Approve</button>
        <button type="button" className="ap-secondary" aria-pressed={outcome==='reject'} disabled={disabled || attempt.current} onClick={()=>setOutcome('reject')}>Reject</button>
      </div>
      {outcome==='reject' && <label className="of-decision-feedback"><span>Rejection feedback</span><textarea value={notes} maxLength={2000} disabled={disabled} onChange={e=>setNotes(e.target.value)}/></label>}
      <div className="of-decision-actions">
        <button type="button" className="ap-primary" disabled={disabled || attempt.current || !outcome || (outcome==='reject' && !notes.trim())} onClick={confirm}>
          {status.busy?'Saving decision…':outcome==='reject'?'Confirm rejection':'Confirm approval'}
        </button>
        <button type="button" className="ap-secondary" disabled={disabled} onClick={close}>{attempt.current ? 'Close and refresh' : sanctionTarget ? 'Back to approvals' : 'Back to decisions'}</button>
      </div>
    </section>;
  if (sanctionTarget) return <>{feedback}{decision}</>;
  const pendingCount = data ? decisionCount(data) : null;
  if (kind === 'federations') {
    const requests = data && <FederationRequests {...{ data, disabled, inspect, status }} />;
    return <>
      {queued ? requests : <details className="of-related of-profile-decisions" open={pendingCount > 0 || Boolean(status.message)}>
        <ProfileSummary icon={ClipboardCheck} count={pendingCount} pending={pendingCount > 0}>Pending decisions</ProfileSummary>
        {status.message && <p className="of-notice" role="status" ref={receipt} tabIndex={-1}>{status.message}</p>}
        {pendingCount === 0 ? <p>No decisions are waiting for review.</p> : requests}
      </details>}
      {review && <FederationReview {...{entity, review, close}} busy={disabled} lockScroll={Boolean(queued)}>
        {feedback}{decision}
      </FederationReview>}
    </>;
  }
  return <details className="of-related" open={review ? true : undefined}>
    <ProfileSummary icon={ClipboardCheck} count={pendingCount} pending={pendingCount > 0}>Pending decisions</ProfileSummary>
    {feedback}
    {decision || (data && options.map(([list,type,label,button])=><section className="of-decision-list" key={list}><h3>{label} ({data[list].length})</h3>
      {data[list].length ? <ul>{data[list].map(row=><li key={row.id}><span>{row.name || row.event_name}</span>
        <button type="button" className="ap-secondary" disabled={disabled} onClick={()=>inspect(type,row)}>{button}</button></li>)}</ul> : <p>No pending requests.</p>}
    </section>))}
  </details>;
}
