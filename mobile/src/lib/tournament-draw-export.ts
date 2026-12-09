import { drawMatchWhen, type DrawSection, type DrawTeam } from './tournament-draw';

export type DrawExportStage = { name: string; sections: DrawSection[] };

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string) => text.replace(/[&<>"']/g, character => entities[character]);

function teamLabel(team: DrawTeam) {
  const label = team.players.map(player => player.name).join(' / ') || team.placeholder || 'To be confirmed';
  return escape(team.seed ? `${label} (${team.seed})` : label);
}

export function tournamentDrawHtml(eventName: string, division: string, stages: DrawExportStage[]) {
  const contents = stages.filter(stage => stage.sections.length).map(stage => `
    <h2>${escape(stage.name)}</h2>
    ${stage.sections.map(section => `<h3>${escape(section.name)}</h3>
      ${section.standings.length ? `<table>
        <thead><tr><th>Pos.</th><th>Team</th><th>Played</th><th>Won</th><th>Lost</th><th>Points</th></tr></thead>
        <tbody>${section.standings.map(row => `<tr><td>${row.position}</td><td>${teamLabel(row.team)}</td>
          <td>${row.played}</td><td>${row.won}</td><td>${row.lost}</td><td>${row.points}</td></tr>`).join('')}</tbody>
      </table>` : ''}
      ${section.rounds.filter(round => round.matches.length).map(round => `<h4>${escape(round.name)}</h4>
        <table><thead><tr><th>Team 1</th><th>Team 2</th><th>Score and status</th><th>Time and court</th></tr></thead>
          <tbody>${round.matches.map(match => {
            const score = match.scores.map(set => set.join('–')).join('  ');
            const status = [score, match.status].filter(Boolean).join(' · ');
            const schedule = [drawMatchWhen(match.start), match.court].filter(Boolean).join(' · ');
            return `<tr><td class="${match.winner === 1 ? 'winner' : ''}">${teamLabel(match.one)}</td>
              <td class="${match.winner === 2 ? 'winner' : ''}">${teamLabel(match.two)}</td>
              <td>${escape(status)}</td><td>${escape(schedule || 'To be confirmed')}</td></tr>`;
          }).join('')}</tbody></table>`).join('')}
    `).join('')}
  `).join('');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(eventName)} Draw</title>
    <style>
      body{font:12px system-ui,sans-serif;color:#16251f}
      h1{font-size:24px;margin:0 0 6px}
      h2,h3,h4{break-after:avoid;margin-bottom:6px}
      table{width:100%;border-collapse:collapse;margin:0 0 12px;table-layout:fixed}
      thead{display:table-header-group;background:#edf1eb}
      th,td{text-align:left;padding:7px;border:1px solid #d8dfd7;overflow-wrap:anywhere}
      tr{break-inside:avoid;page-break-inside:avoid}
      .winner{font-weight:700;background:#e7f2e4}
    </style></head><body><h1>${escape(eventName)}</h1><p>${escape(division)} · Full draw</p>${contents}</body></html>`;
}
