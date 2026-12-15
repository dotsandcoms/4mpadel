import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { saveRegistrationWhatsApp } from './registrationWorkspaceData.js';

export function useTeamGroupChecklist({ client, eventId, expectedUserId, scopeId, canEdit }) {
  const identity = useMemo(() => ({ client, eventId, expectedUserId, scopeId, canEdit }),
    [client, eventId, expectedUserId, scopeId, canEdit]);
  const requests = useRef(new Map());
  const [records, setRecords] = useState({});
  useLayoutEffect(() => {
    const pending = requests.current;
    return () => pending.clear();
  }, [identity]);

  function registrationState(registration) {
    const id = String(registration.id);
    const original = registration.whatsapp_added ?? null;
    const stored = records[id];
    const current = stored?.identity === identity && stored.original === original ? stored : null;
    return { id, original, value: current ? current.value : original, busy: Boolean(current?.busy), error: current?.error, saved: current?.saved };
  }

  async function update(registration) {
    const { id, original, value, error, saved } = registrationState(registration);
    if (!canEdit || error || requests.current.has(id)) return;
    const request = {};
    requests.current.set(id, request);
    const isCurrent = () => requests.current.get(id) === request;
    const publish = next => setRecords(previous => ({ ...previous, [id]: { identity, original, ...next } }));
    publish({ value, busy: true });
    let timeout;
    try {
      const save = saveRegistrationWhatsApp({ client, eventId, registration: { ...registration, whatsapp_added: value },
        expectedUserId, scopeId, isCurrent, onAttempt() {} });
      const deadline = new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('Could not confirm the change. Reload entries to check the saved group record.')), 30000);
      });
      const receipt = await Promise.race([save, deadline]);
      if (isCurrent()) publish({ value: receipt.whatsapp_added, saved: true });
    } catch (problem) {
      if (isCurrent()) publish({ value, saved, error: problem.message || 'The group record could not be confirmed.' });
    } finally {
      clearTimeout(timeout);
      if (isCurrent()) requests.current.delete(id);
    }
  }

  return { get: registrationState, update };
}
