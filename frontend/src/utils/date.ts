const locale = 'en-GB';
const shortDate = new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short' });
const fullDate = new Intl.DateTimeFormat(locale, { day: '2-digit', month: 'short', year: 'numeric' });
const time = new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long' });

export function formatShortDate(iso?: string): string {
  const date = new Date(iso ?? '');
  return Number.isNaN(date.getTime()) ? '' : shortDate.format(date);
}

export const formatDate = (date: Date) => fullDate.format(date);
export const formatTime = (date: Date) => time.format(date);
export const formatWeekday = (date: Date) => weekday.format(date);

export function dateFieldValue(iso: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return match ? `${match[3]}/${match[2]}/${match[1]}` : '';
}

export function parseDateField(value: string): string | undefined {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!match || match[3] === '0000') return undefined;
  const iso = `${match[3]}-${match[2]}-${match[1]}`;
  const date = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return undefined;
  return iso;
}
