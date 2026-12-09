import Papa from 'papaparse';

export const maxRosterExportBytes = 5_000_000;
const maxRosterMembers = 8_000;
const maxRosterClasses = 24;
const playerId = /^[RF](?!0{9}$)[0-9]{9}$/;

export function parseRankedinRosterExport(text) {
  if (text.length > maxRosterExportBytes) throw new Error('Choose a CSV up to 5 MB.');
  const { data, errors } = Papa.parse(text, { skipEmptyLines: 'greedy' });
  const [header = [], ...records] = data;
  const fields = header.map(field => field.trim().toLowerCase());
  const idFields = fields.filter(field => field === 'id' || field === 'rankedin id');
  if (idFields.length !== 1 || fields.filter(field => field === 'class').length !== 1) {
    throw new Error('Use the RankedIn players CSV with one Id or RankedIn ID column and one Class column.');
  }
  if (errors.length || records.some(row => row.length !== header.length)) {
    throw new Error('The CSV contains an incomplete row. Download the players list again and use the original file.');
  }
  if (!records.length || records.length > maxRosterMembers) {
    throw new Error('Choose a players CSV with between 1 and 8,000 class entries.');
  }

  const idColumn = fields.indexOf(idFields[0]);
  const classColumn = fields.indexOf('class');
  const classes = new Map();
  for (const row of records) {
    const id = row[idColumn].trim().toUpperCase();
    const rawClass = row[classColumn];
    const name = rawClass.normalize('NFC').trim();
    if (!playerId.test(id) || !name || name.length > 160 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(name)) {
      throw new Error('Each CSV row needs a valid RankedIn ID and Class. Download the full players list again.');
    }
    if (!classes.has(name)) classes.set(name, new Set());
    const players = classes.get(name);
    if (players.has(id)) throw new Error('A RankedIn ID appears twice in the same class. Download the full players list again.');
    players.add(id);
  }
  if (classes.size > maxRosterClasses) throw new Error('Choose a players CSV with up to 24 classes.');

  return { classes: Array.from(classes, ([name, players]) => ({ name, players: [...players] })) };
}
