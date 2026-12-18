import { useEffect, useState } from 'react';
import { eventLifecycleStage, loadSettlementStates, payoutHold } from './settlementReview.js';
import { loadFinanceOverviewSummaries } from './eventListFinanceData.js';
import { ReviewDialog } from './EventSettlementAction.jsx';

export function useSapaStatus(event, access, revision = 0) {
  const { client, session, scopeId } = access || {};
  const userId = session?.user?.id;
  const accessToken = session?.access_token;
  const id = Number(event.id);
  const [record, setRecord] = useState();
  const [retry, refresh] = useState(0);
  const key = JSON.stringify([id, scopeId, userId, revision, retry]);
  const current = record?.key === key && record.client === client ? record : null;

  useEffect(() => {
    if (!client?.rpc || !userId || !id) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const state = (await loadSettlementStates(client, [id], signal)).get(id);
      if (signal.aborted || !state?.sapa || !state.finished_at) return;
      let settlement;
      if (state.signed_at && !state.hold) {
        await loadFinanceOverviewSummaries(client, [id], rows => { settlement = rows[0].settlement; }, { signal, accessToken });
      }
      if (!signal.aborted) setRecord({ client, key, state, settlement });
    }
    read().catch(() => {
      if (!signal.aborted) setRecord({ client, key, error: true });
    });
    return () => controller.abort();
  }, [client, userId, accessToken, id, key]);

  return { state: current?.state, error: current?.error, reload: () => refresh(value => value + 1),
    stage: eventLifecycleStage(event, current?.state, current?.settlement) };
}

export function SapaReview({ event, access, revision }) {
  const { state, stage, error, reload } = useSapaStatus(event, access, revision);
  const [review, setReview] = useState(null);
  if (error) return <p role="alert">Could not check SAPA review. <button className="tm-button" onClick={reload}>Retry</button></p>;
  if (!state) return null;
  const canSign = access.scopeId === 'all' && state.hold === 'signoff' && state.review_key;
  return <div className="tm-between">
    <div><h3>{stage}</h3>
      {state.hold && <p className="muted">{payoutHold(state)}</p>}
    </div>
    {canSign && <button className="tm-button primary" onClick={() => setReview(state)}>Finalise SAPA event</button>}
    {review && <ReviewDialog event={event} state={review} client={access.client} session={access.session}
      onClose={({ refresh }) => { setReview(null); if (refresh) reload(); }} />}
  </div>;
}
