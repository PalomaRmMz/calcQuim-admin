const DAY = 86_400_000;
const iso = timestamp => new Date(timestamp).toISOString().slice(0, 10);
export const daysBetween = (from, to) => (Date.parse(to) - Date.parse(from)) / DAY + 1;

export function recordCoverage(dates) {
    let first = null, last = null;
    for (const date of dates) {
        if (!first || date < first) first = date;
        if (!last || date > last) last = date;
    }
    return { first, last };
}

export function observedWindow(coverage, from, to, today) {
    const end = to && to < today ? to : today;
    const start = coverage.first && (!from || coverage.first > from) ? coverage.first : from;
    if (!coverage.first || !start || start > end) return { start: null, end: null, days: null, partial: true };
    return {
        start, end, days: daysBetween(start, end),
        partial: Boolean(from && from < coverage.first || to && to >= today || end === today),
    };
}

export function monthlyHistory(trend, coverage, from, to, today) {
    const windows = Object.fromEntries(Object.entries(coverage).map(([key, value]) => [key, observedWindow(value, from, to, today)]));
    const start = Object.values(windows).map(w => w.start).filter(Boolean).sort()[0];
    if (!start) return [];
    const end = to && to < today ? to : today;
    const rows = [];
    for (let cursor = Date.parse(start.slice(0, 7) + '-01'); cursor <= Date.parse(end);) {
        const first = iso(cursor);
        const month = first.slice(0, 7);
        const date = new Date(cursor);
        date.setUTCMonth(date.getUTCMonth() + 1);
        cursor = date.valueOf();
        const last = iso(cursor - DAY);
        const totals = trend.get(month);
        const row = { month };
        for (const [key, window] of Object.entries(windows)) {
            const overlaps = window.start && window.start <= last && window.end >= first;
            const complete = overlaps && window.start <= first && window.end >= last && last < today;
            const amount = overlaps ? totals?.[key] ?? 0 : null;
            row[key] = { amount: amount === null ? null : amount / 100, status: !overlaps ? 'unavailable' : complete ? 'complete' : 'partial' };
        }
        rows.push(row);
    }
    return rows;
}


export function latestCompleteComparison(rows, key) {
    const complete = rows.filter(row => row[key].status === 'complete');
    const current = complete.at(-1), previous = complete.at(-2);
    if (!current || !previous) return null;
    const next = new Date(previous.month + '-01T00:00:00Z');
    next.setUTCMonth(next.getUTCMonth() + 1);
    if (iso(next.valueOf()).slice(0, 7) !== current.month) return null;
    return {
        current: current.month, previous: previous.month,
        difference: Math.round((current[key].amount - previous[key].amount) * 100) / 100,
    };
}
