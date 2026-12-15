const DAY_MS = 24 * 60 * 60 * 1000;

export function registrationCloseState(value, now = Date.now()) {
    const closesAt = value ? new Date(value).getTime() : NaN;
    if (!Number.isFinite(closesAt)) return { value: '—', label: 'Not set', tone: 'neutral' };

    const remaining = closesAt - now;
    if (remaining <= 0) return { value: 'Closed', label: '', tone: 'danger' };

    const days = Math.floor(remaining / DAY_MS);
    if (!days) return { value: 'Today', label: '', tone: 'warning' };
    return { value: String(days), label: days === 1 ? 'Day' : 'Days', tone: 'positive' };
}
