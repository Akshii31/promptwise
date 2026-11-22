export const UNAVAILABLE = 'Unavailable';

export function formatTokenCount(value: number | null): string {
  if (value === null) return UNAVAILABLE;
  return value.toLocaleString('en-US');
}

export function formatPercent(value: number | null): string {
  if (value === null) return UNAVAILABLE;
  const rounded = Math.round(value * 10) / 10;
  return `${rounded}%`;
}
