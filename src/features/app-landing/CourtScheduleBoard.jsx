import { sampleEventName, sampleMatches } from './sampleTournament.js';
import './courtScheduleBoard.css';

const [firstSemi, secondSemi, final] = sampleMatches;

function Match({ match }) {
  return (
    <div className="fourm-court-board__match">
      <p className="fourm-court-board__meta">{match.time} · {match.stage}</p>
      <p className="fourm-court-board__pairs">{match.players[0]} <span>vs</span> {match.players[1]}</p>
    </div>
  );
}

export default function CourtScheduleBoard() {
  return (
    <div className="fourm-court-board" aria-hidden="true">
      <div className="fourm-court-board__sheet">
        <div className="fourm-court-board__header">
          <p>Sample schedule</p>
          <strong>{sampleEventName}</strong>
        </div>
        <div className="fourm-court-board__courts">
          <div>
            <strong>Court 1</strong>
            <Match match={firstSemi} />
            <Match match={final} />
          </div>
          <div>
            <strong>Court 2</strong>
            <Match match={secondSemi} />
          </div>
        </div>
      </div>
    </div>
  );
}
