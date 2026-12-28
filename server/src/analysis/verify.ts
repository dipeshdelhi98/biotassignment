import { normaliseText } from './normalise.ts';

export type Rejection = 'unknown-source' | 'quote-not-found' | 'value-not-in-quote';

/**
 * The guard between "a model said so" and "the document says so".
 * A fact is kept only if its quote is in the cited segment and its value is in the quote.
 */
export function checkEvidence(
  sourceText: string | undefined,
  quote: string,
  value?: string,
): Rejection | null {
  if (sourceText === undefined) return 'unknown-source';
  const normalisedQuote = normaliseText(quote);
  if (normalisedQuote === '' || !normaliseText(sourceText).includes(normalisedQuote)) {
    return 'quote-not-found';
  }
  if (value !== undefined) {
    const normalisedValue = normaliseText(value);
    if (normalisedValue === '' || !normalisedQuote.includes(normalisedValue)) {
      return 'value-not-in-quote';
    }
  }
  return null;
}
