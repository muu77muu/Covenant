const DAY = 86_400_000;
export const toDay = (iso) => Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
export const daysBetween = (a, b) => Math.round((toDay(b) - toDay(a)) / DAY); // b - a
export const addDays = (iso, n) => new Date(toDay(iso) + n * DAY).toISOString().slice(0, 10);
export const later = (a, b) => (toDay(a) >= toDay(b) ? a : b);