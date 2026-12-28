import type { FactCategory } from '@workbench/shared';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MULTIPLIERS: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, million: 1e6, bn: 1e9, billion: 1e9 };
const SYNONYMS: Record<string, string> = {
  limited: 'ltd',
  incorporated: 'inc',
  corporation: 'corp',
  company: 'co',
  street: 'st',
  road: 'rd',
  avenue: 'ave',
};

/** Collapses whitespace and typographic variants so quotes survive PDF line wraps. */
export function normaliseText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2010-\u2015]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function parseAmount(value: string): number | null {
  const match =
    /^\(?(-)?\s*(?:[A-Z]{3}|[£$€₹])?\s*(-)?(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|million|bn|billion)?\)?$/i.exec(
      value.trim(),
    );
  if (!match) return null;
  const amount = Number(match[3]!.replaceAll(',', '')) * (MULTIPLIERS[match[4]?.toLowerCase() ?? ''] ?? 1);
  const negative = Boolean(match[1] ?? match[2]) || /^\(.*\)$/.test(value.trim());
  return negative ? -amount : amount;
}

/** Returns YYYY-MM-DD. Slashed dates are read day first. */
export function parseDate(value: string): string | null {
  const text = value.trim().toLowerCase();
  let parts: [string, number, string] | null = null;
  let match: RegExpExecArray | null;
  if ((match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text))) {
    parts = [match[1]!, Number(match[2]), match[3]!];
  } else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text))) {
    parts = [match[3]!, Number(match[2]), match[1]!];
  } else if ((match = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})$/.exec(text))) {
    parts = [match[3]!, MONTHS.indexOf(match[2]!) + 1, match[1]!];
  } else if ((match = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(text))) {
    parts = [match[3]!, MONTHS.indexOf(match[1]!) + 1, match[2]!];
  }
  if (!parts || parts[1] < 1 || parts[1] > 12) return null;
  return `${parts[0]}-${String(parts[1]).padStart(2, '0')}-${parts[2].padStart(2, '0')}`;
}

/** Two values are "the same" when their canonical forms are equal. */
export function canonicalValue(value: string, category: FactCategory): string {
  const date = parseDate(value);
  if (date) return date;
  if (category === 'financial') {
    const amount = parseAmount(value);
    if (amount !== null) return String(amount);
  }
  return normaliseText(value)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .map((word) => SYNONYMS[word] ?? word)
    .join(' ');
}
