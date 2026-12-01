import { CalendarDays, ChevronDown } from 'lucide-react';
import { sampleEventName, sampleMatches } from './sampleTournament.js';

export default function SampleSchedule() {
  return (
    <details className="landing-sample-schedule" id="tournament-schedule">
      <summary>
        <CalendarDays size={20} strokeWidth={1.7} aria-hidden="true" />
        Sample tournament schedule
        <ChevronDown size={17} aria-hidden="true" />
      </summary>
      <ul aria-label={`${sampleEventName} sample matches`}>
        {sampleMatches.map(({ court, players, stage, time }) => (
          <li key={stage}>
            <span>{time} · Court {court}</span>
            <span><strong>{stage}</strong><br />{players.join(' vs ')}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
