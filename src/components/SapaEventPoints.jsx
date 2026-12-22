import { useEffect, useState } from 'react';
import { supabase } from '../supabaseClient';
import { awardDetails, loadProfilePoints } from '../../mobile/src/lib/website/sapa-event-points.ts';

export default function SapaEventPoints({ playerId }) {
  const [result, setResult] = useState();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    loadProfilePoints(supabase, String(playerId), true).then(
      rows => { if (active) setResult({ playerId, rows }); },
      () => { if (active) setResult({ playerId, error: true }); },
    );
    return () => { active = false; };
  }, [playerId, retry]);
  if (result?.playerId !== playerId || !result) return <p role="status" className="text-sm text-gray-300">Loading SAPA event points…</p>;
  if (result.error) return <p role="alert" className="text-sm text-amber-300">Could not load SAPA event points.{' '}
    <button type="button" className="underline" onClick={() => { setResult(null); setRetry(value => value + 1); }}>Retry</button></p>;
  if (!result.rows.length) return null;
  return <section className="relative mb-5 text-white">
    <h4 className="text-xs font-bold uppercase tracking-wider text-gray-300">SAPA event points</h4>
    <p className="mt-1 text-xs text-gray-400">Finalised awards. Leaderboard totals are published separately.</p>
    {result.rows.map(row => <div className="flex items-center justify-between gap-3 py-3 border-b border-white/10" key={row.eventId + '/' + row.divisionId}>
      <div className="min-w-0 break-words"><strong className="text-sm">{row.eventName}</strong>
        <p className="text-xs text-gray-300">{awardDetails(row)}</p></div>
      <strong className="text-padel-green text-sm whitespace-nowrap">{row.points} pts</strong>
    </div>)}
  </section>;
}
