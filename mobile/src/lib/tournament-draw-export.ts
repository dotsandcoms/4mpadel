import { drawMatchWhen, type DrawMatch, type DrawSection, type DrawTeam } from './tournament-draw';

export type DrawExportStage = { name: string; sections: DrawSection[]; publishedAt?: string | null };

const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string) => text.replace(/[&<>"']/g, character => entities[character]);
const cardWidth = 172;
const columnGap = 24;
const roundHeaderHeight = 34;
const pageMargin = 24;
const sectionGap = 16;
const logoWidth = 54;
const logoGap = 12;
const publishedDate = new Intl.DateTimeFormat('en-ZA', {
  timeZone: 'Africa/Johannesburg', day: 'numeric', month: 'long', year: 'numeric',
});

function teamLabel(team: DrawTeam) {
  const label = team.players.map(player => player.name).join(' / ') || team.placeholder || 'To be confirmed';
  return team.seed ? `${label} (${team.seed})` : label;
}

function matchStatus(match: DrawMatch) {
  const score = match.scores.map(set => set.join('-')).join('  ');
  return [score, match.status].filter(Boolean).join(' · ');
}

function matchSchedule(match: DrawMatch) {
  return [drawMatchWhen(match.start), match.court].filter(Boolean).join(' · ');
}

function knockoutBracket(section: DrawSection) {
  const rounds = section.rounds.filter(round => round.matches.length);
  const matches = rounds.flatMap(round => round.matches);
  if (!rounds.length) return { html: '', width: 0, height: 0 };

  // Allow team names and court names to wrap without covering another match.
  const teamLines = Math.max(1, ...matches.flatMap(match => [teamLabel(match.one), teamLabel(match.two)])
    .map(name => Math.ceil(name.length / 30)));
  const detailLines = Math.max(1, ...matches.map(match =>
    Math.ceil(matchStatus(match).length / 36) + Math.ceil(matchSchedule(match).length / 36)));
  const teamHeight = teamLines * 11 + 3;
  const matchHeight = 2 * teamHeight + detailLines * 9 + 9;
  const matchGap = 6;
  const plotHeight = Math.max(...rounds.map(round => round.matches.length)) * (matchHeight + matchGap);
  const width = rounds.length * (cardWidth + columnGap) - columnGap;
  const height = roundHeaderHeight + plotHeight;
  const columns = rounds.map((round, column) => ({
    round,
    left: column * (cardWidth + columnGap),
    cards: round.matches.map((match, index) => ({
      match,
      left: column * (cardWidth + columnGap),
      center: roundHeaderHeight + (index + 0.5) * plotHeight / round.matches.length,
    })),
  }));
  const cardsById = new Map(columns.flatMap(column => column.cards).map(card => [card.match.id, card]));
  const connectors = columns.flatMap(({ cards }, column) => cards.map((card, index) => {
    const next = columns[column + 1]?.cards;
    // RankedIn exposes the ordered bracket cells. Infer a link only at a complete binary round.
    const target = card.match.winnerToMatchId === undefined
      ? (next && next.length * 2 === cards.length ? next[Math.floor(index / 2)] : undefined)
      : card.match.winnerToMatchId ? cardsById.get(card.match.winnerToMatchId) : undefined;
    if (!target || target.left <= card.left || target.match.round <= card.match.round) return '';
    const start = card.left + cardWidth;
    const bend = start + columnGap / 2;
    return `<polyline data-from="${escape(card.match.id)}" data-to="${escape(target.match.id)}"
      points="${start},${card.center} ${bend},${card.center} ${bend},${target.center} ${target.left},${target.center}"/>`;
  })).join('');

  return { width, height, html: `<div class="knockout-bracket" style="width:${width}pt;height:${height}pt">
    <svg class="bracket-lines" aria-hidden="true" viewBox="0 0 ${width} ${height}" width="100%" height="100%"
      fill="none" stroke="#7b8881" stroke-width="1">${connectors}</svg>
    ${columns.map(({ round, left, cards }) => `
      <h3 class="round" style="left:${left}pt;width:${cardWidth}pt">${escape(round.name)}</h3>
      ${cards.map(({ match, center }) => {
        const schedule = matchSchedule(match);
        return `<article class="match" style="left:${left}pt;top:${center - matchHeight / 2}pt;width:${cardWidth}pt;min-height:${matchHeight}pt">
          <div class="team${match.winner === 1 ? ' winner' : ''}" style="min-height:${teamHeight}pt">${escape(teamLabel(match.one))}</div>
          <div class="team${match.winner === 2 ? ' winner' : ''}" style="min-height:${teamHeight}pt">${escape(teamLabel(match.two))}</div>
          <div class="details">${escape(matchStatus(match))}${schedule ? `<br>${escape(schedule)}` : ''}</div>
        </article>`;
      }).join('')}`).join('')}
  </div>` };
}

function groupTables(section: DrawSection) {
  const rounds = section.rounds.filter(round => round.matches.length);
  const started = section.standings.some(row => row.played > 0);
  const standingsHeight = section.standings.length ? 40 + section.standings.reduce((height, row) =>
    height + 15 + 13 * Math.ceil(teamLabel(row.team).length / 12), 0) : 0;
  const roundsHeight = rounds.reduce((height, round) => height + 64 + round.matches.reduce((roundHeight, match) =>
    roundHeight + 15 + 13 * Math.max(1, ...[teamLabel(match.one), teamLabel(match.two), matchStatus(match), matchSchedule(match)]
      .map(value => Math.ceil(value.length / 20))), 0), 0);
  const html = `
    ${section.standings.length ? `<table>
      <thead><tr><th>Pos.</th><th>Team</th><th>Played</th><th>Won</th><th>Lost</th><th>Points</th></tr></thead>
      <tbody>${section.standings.map(row => `<tr><td>${started && !row.needsReview ? row.position ?? '–' : '–'}</td><td>${escape(teamLabel(row.team))}</td>
        <td>${row.played}</td><td>${row.won}</td><td>${row.lost}</td><td>${row.points}</td></tr>`).join('')}</tbody>
    </table>` : ''}
    ${rounds.map(round => `<h3>${escape(round.name)}</h3>
      <table><thead><tr><th>Team 1</th><th>Team 2</th><th>Score and status</th><th>Time and court</th></tr></thead>
        <tbody>${round.matches.map(match => `<tr><td class="${match.winner === 1 ? 'winner' : ''}">${escape(teamLabel(match.one))}</td>
          <td class="${match.winner === 2 ? 'winner' : ''}">${escape(teamLabel(match.two))}</td>
          <td>${escape(matchStatus(match))}</td><td>${escape(matchSchedule(match) || 'To be confirmed')}</td></tr>`).join('')}</tbody>
      </table>`).join('')}`;
  return { html, width: 540, height: standingsHeight + roundsHeight };
}

export function tournamentDrawPdf(eventName: string, division: string, stages: DrawExportStage[], logo?: string | null) {
  const sections = stages.flatMap(stage => {
    const timestamp = stage.publishedAt ? Date.parse(stage.publishedAt) : NaN;
    const publication = Number.isFinite(timestamp) ? `Published ${publishedDate.format(timestamp)}` : '';
    return stage.sections.map(section => {
      const diagram = section.kind === 'knockout' ? knockoutBracket(section) : groupTables(section);
      const title = stage.name && stage.name !== division ? `${stage.name} · ${section.name}` : section.name;
      const headingHeight = 20 + 14 * Math.ceil(title.length / Math.max(20, Math.floor(diagram.width / 7)));
      return { ...diagram, title, publication, height: diagram.height + headingHeight };
    });
  }).filter(section => section.html);
  const firstPublication = sections[0]?.publication;
  const sharedPublication = firstPublication && sections.every(section => section.publication === firstPublication) ? firstPublication : '';
  const subtitle = [division, 'Tournament draw', sharedPublication].filter(Boolean).join(' · ');
  if (!sharedPublication) {
    for (const section of sections) if (section.publication) section.height += 16;
  }
  const layouts = [1, 2].map(columns => {
    const rows = [];
    for (let offset = 0; offset < sections.length; offset += columns) rows.push(sections.slice(offset, offset + columns));
    return {
      rows,
      contentWidth: Math.max(1, ...rows.map(row => row.reduce((width, section) => width + section.width, sectionGap * (row.length - 1)))),
      contentHeight: Math.max(1, rows.reduce((height, row) => height + Math.max(...row.map(section => section.height)), sectionGap * (rows.length - 1))),
    };
  });
  // Scale the whole drawing inside a fixed-size sheet so print engines cannot split the bracket.
  const fits = [{ width: 595, height: 842 }, { width: 842, height: 595 }].flatMap(paper => layouts.map(layout => {
    const usableWidth = paper.width - 2 * pageMargin;
    const headingWidth = usableWidth - logoWidth - logoGap;
    const headingHeight = Math.max(48, 19 * Math.ceil(eventName.length / Math.floor(headingWidth / 9))
      + 13 * Math.ceil(subtitle.length / Math.floor(headingWidth / 6))) + 14;
    // Leave room for the iOS formatter's rounding of scaled print coordinates.
    const usableHeight = paper.height - 2 * pageMargin - headingHeight - 40;
    const scale = Math.min(1, 0.90 * usableWidth / layout.contentWidth, usableHeight / layout.contentHeight);
    return { ...paper, ...layout, scale };
  }));
  const { width, height, rows, contentWidth, contentHeight, scale } = fits.sort((a, b) => b.scale - a.scale)[0];
  const contents = rows.map(row => `<div class="draw-row">
    ${row.map(section => `<section style="width:${section.width}pt">
      <h2>${escape(section.title)}</h2>
      ${!sharedPublication && section.publication ? `<p class="draw-publication">${escape(section.publication)}</p>` : ''}
      ${section.html}
    </section>`).join('')}
  </div>`).join('');

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escape(eventName)} Draw</title>
    <style>
      @page { size: ${width}pt ${height}pt; margin: 0 }
      * { box-sizing: border-box }
      body { margin: 0; font: 10pt/1.25 Arial, sans-serif; color: #16251f; print-color-adjust: exact; -webkit-print-color-adjust: exact }
      .draw-page { padding: ${pageMargin}pt }
      .draw-heading { display: flex; align-items: center; gap: ${logoGap}pt; margin-bottom: 12pt }
      .draw-brand { flex: 0 0 ${logoWidth}pt; height: 48pt; display: flex; align-items: center; justify-content: center; background: #16251f; color: white; font-weight: 700; text-align: center }
      .draw-brand img { width: 40pt; height: 30pt; object-fit: contain }
      .draw-heading-text { min-width: 0 }
      .draw-publication { margin: -4pt 0 7pt; color: #495d53 }
      .draw-viewport { position: relative; overflow: hidden; break-inside: avoid; height: ${contentHeight * scale}pt }
      .draw-content { position: absolute; top: 0; left: 0; display: flex; flex-direction: column; gap: ${sectionGap}pt; width: ${contentWidth}pt; transform: scale(${scale}); transform-origin: top left }
      .draw-row { display: flex; gap: ${sectionGap}pt }
      .draw-row > section { flex: none }
      h1 { font-size: 17pt; line-height: 19pt; margin: 0 0 3pt; overflow-wrap: anywhere }
      p { margin: 0; line-height: 13pt; color: #495d53; overflow-wrap: anywhere }
      h2 { font-size: 14pt; margin: 0 0 8pt; overflow-wrap: anywhere }
      .knockout-bracket { position: relative }
      .bracket-lines { position: absolute; inset: 0 }
      .round,.match { position: absolute; margin: 0; overflow-wrap: anywhere }
      .round { top: 0; font-size: 11pt; padding: 0 0 5pt; border-bottom: 1pt solid #8fa194 }
      .match { z-index: 1; border: .7pt solid #9bac9f; background: #fff }
      .team { display: flex; align-items: center; padding: 1pt 5pt; font-size: 9pt; line-height: 11pt }
      .team + .team,.details { border-top: .7pt solid #d8dfd7 }
      .details { padding: 2pt 5pt; font-size: 8pt; line-height: 9pt; color: #495d53 }
      table { width: 100%; border-collapse: collapse; margin: 0 0 12pt; table-layout: fixed }
      thead { display: table-header-group; background: #edf1eb }
      th,td { text-align: left; padding: 6pt; border: 1px solid #d8dfd7; overflow-wrap: anywhere }
      .winner { font-weight: 700; background: #e7f2e4 }
    </style></head><body><main class="draw-page">
      <header class="draw-heading">
        <div class="draw-brand">${logo ? `<img src="${escape(logo)}" alt="4M Padel">` : '4M Padel'}</div>
        <div class="draw-heading-text"><h1>${escape(eventName)}</h1><p>${escape(subtitle)}</p></div>
      </header>
      <div class="draw-viewport"><div class="draw-content">${contents}</div></div>
    </main></body></html>`;
  return { html, width, height };
}
