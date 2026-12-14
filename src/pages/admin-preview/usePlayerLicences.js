import { useEffect, useState } from 'react';

export function licencePlayerId(value) {
  const id = String(value ?? '');
  return /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

export function usePlayerLicences(playerId, read) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const publish = value => setResult({ playerId, read, ...value });
    if (!licencePlayerId(playerId)) return;
    read('get_player_licenses', { p_player_id: Number(playerId) }, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      if (!data) publish({ error: 'Player not found.' });
      else if (licencePlayerId(data.player_id) !== playerId || !Array.isArray(data.licenses)
        || data.licenses.some(row => !row || (row.player_id != null && licencePlayerId(row.player_id) !== playerId))) publish({ error: 'The selected player’s licence records could not be verified.' });
      else publish({ data });
    }).catch(error => {
      if (!controller.signal.aborted) publish({ error: error.message || 'Could not load player licences.' });
    });
    return () => controller.abort();
  }, [playerId, read]);
  return result?.playerId === playerId && result.read === read ? result : null;
}
