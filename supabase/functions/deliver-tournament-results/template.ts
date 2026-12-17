import { emailDetails, emailStyles, escapeEmailHtml as escape, renderEmail } from "../_shared/email-layout.ts";

type Row = { place: number; name: string; group?: string; won?: number; played?: number };
type Rotation = {
  variant?: string;
  players: { id: string; name: string }[];
  teams?: { players: string[]; name: string }[];
  fixtures: { one: string[]; two: string[]; score: number[] | null }[];
};
type Division = { name: string; ranked: boolean; rows: Row[]; rotation?: Rotation };
export type ResultDetails = {
  email: string;
  name: string;
  summary: {
    event: string;
    date: string;
    venue?: string;
    slug?: string;
    matches: number;
    divisions: Division[];
  };
};

const emailPattern = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
export function resultSender(value: string) {
  const sender = value.trim();
  const address = sender.includes("@") ? sender : "noreply@" + sender;
  if (!emailPattern.test(address) || /@(?:[^@]+\.)?resend\.dev$/i.test(address)) {
    throw new Error("A verified sender is required");
  }
  return `"4M Padel" <${address}>`;
}

// Match the public Americano table. For fixed partners count each pair once.
// Equal points, difference and wins share the same place.
function rotationRows(rotation: Rotation): Row[] {
  const participants = rotation.variant === "team"
    ? (rotation.teams ?? []).map(team => ({ id: team.players[0], name: team.name }))
    : rotation.players;
  const rows = participants.map(({ id, name }) => {
    let points = 0, margin = 0, won = 0, played = 0;
    for (const match of rotation.fixtures) {
      if (!Array.isArray(match.score) || match.score.length !== 2) continue;
      const side = match.one.includes(id) ? 0 : match.two.includes(id) ? 1 : -1;
      if (side < 0) continue;
      played++;
      points += match.score[side];
      margin += match.score[side] - match.score[1 - side];
      if (match.score[side] > match.score[1 - side]) won++;
    }
    return { name, points, margin, won, played };
  }).filter(row => row.played);
  rows.sort((a, b) => b.points - a.points || b.margin - a.margin || b.won - a.won);
  return rows.map(row => ({
    ...row,
    place: 1 + rows.findIndex(r => r.points === row.points && r.margin === row.margin && r.won === row.won),
  })).filter(row => row.place <= 4);
}

const labels = ["", "1st place", "2nd place", "3rd place", "4th place"];
const numbers = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const number = (value: number) => numbers[value] ?? String(value);
const clean = (value: string) => value.replace(/\s+/g, " ").trim();

export function tournamentResultEmail(details: ResultDetails, sender: string) {
  const { email, name, summary } = details;
  if (!emailPattern.test(email) || !summary.divisions.length) throw new Error("Invalid results email");
  const event = clean(summary.event);
  const subject = `Thank you for playing | ${event} results`;
  const day = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "long", timeZone: "UTC" })
    .format(new Date(summary.date + "T00:00:00Z"));
  const venue = summary.venue ? ` at ${escape(summary.venue)}` : "";
  const count = summary.matches;
  const intro = count > 1
    ? ` You gave us ${number(count)} great matches and plenty to cheer for${venue}.`
    : "";
  const tables = summary.divisions.map(division => {
    const rows = division.rotation ? rotationRows(division.rotation) : division.rows;
    const winners = rows.filter(row => row.place === 1 && !row.group);
    const congrats = winners.length === 1 ? (() => {
      const winner = winners[0];
      const run = winner.played && winner.played > 1 && winner.won === winner.played
        ? `, who won all ${number(winner.played)} of their matches` : "";
      const title = division.rotation && division.rotation.variant !== "team" ? "champion" : "champions";
      return `<p style="${emailStyles.body}">Congratulations to our ${escape(division.name)} ${title}, <strong>${escape(winner.name)}</strong>${run}.</p>`;
    })() : "";
    if (!rows.length) return `<p style="${emailStyles.body}">See the full results for <strong>${escape(division.name)}</strong> on the tournament page.</p>`;
    return congrats + emailDetails(`${division.name} · Final standings`, rows.map(row => [
      (row.group ? row.group + " · " : "") + labels[row.place], escape(row.name),
    ]));
  }).join("");
  const ranked = summary.divisions.some(division => division.ranked);
  const contentHtml = `
    <p style="${emailStyles.body}">${name?.trim() ? "Hi " + escape(clean(name).split(" ")[0]) : "Hi there"},</p>
    <p style="${emailStyles.body}">Thank you for joining us at <strong>${escape(event)}</strong> on ${day}${intro ? "" : venue}.${intro}</p>
    ${tables}
    ${ranked ? `<p style="${emailStyles.small}">SAPA ranking points are subject to review and will be published separately.</p>` : ""}
    <p style="${emailStyles.body}">Thanks to everyone who played, cheered and helped run the tournament. We hope to see you back on court soon!</p>`;
  const slug = summary.slug;
  const html = renderEmail({
    subject, section: "Tournament results", title: "Thank you for playing!", contentHtml,
    preheader: `See the final standings for ${event}.`,
    actionUrl: slug && /^[a-z0-9][a-z0-9_-]*$/i.test(slug) && !/^\d+$/.test(slug)
      ? `/native-draws/${encodeURIComponent(slug)}?tab=results` : undefined,
    actionLabel: "View tournament results",
    footerHtml: ranked ? "Sent by 4M Padel on behalf of the South African Padel Association (SAPA)." : undefined,
  });
  return { from: resultSender(sender), to: [email], subject, html };
}
