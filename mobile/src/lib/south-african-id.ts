/** Suggest the most recent non-future birth date encoded by a South African ID. */
export function birthDateFromSouthAfricanId(value: string, today?: string): string | null {
  const digits = value.replace(/[\s-]/g, '');
  if (!/^\d{10}[01]\d{2}$/.test(digits)) return null;

  let checksum = 0;
  for (let index = 0; index < digits.length; index++) {
    const digit = Number(digits[index]);
    const weighted = digit * (index % 2 === 0 ? 1 : 2);
    checksum += weighted > 9 ? weighted - 9 : weighted;
  }
  if (checksum % 10 !== 0) return null;

  const localToday = today ?? new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
  const monthDay = '-' + digits.slice(2, 4) + '-' + digits.slice(4, 6);
  const century = Math.floor(Number(localToday.slice(0, 4)) / 100) * 100;
  const year = century + Number(digits.slice(0, 2));
  const birthDate = (year + monthDay > localToday ? year - 100 : year) + monthDay;
  const parsed = new Date(birthDate + 'T00:00:00Z');
  return birthDate >= '1900-01-01' && !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === birthDate
    ? birthDate
    : null;
}
