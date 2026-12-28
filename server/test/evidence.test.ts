import { describe, expect, it } from 'vitest';
import { canonicalValue, parseAmount, parseDate } from '../src/analysis/normalise.ts';
import { checkEvidence } from '../src/analysis/verify.ts';

describe('checkEvidence', () => {
  const source = 'Annual revenue (FY2025):\n  GBP 4,850,000\nDirector: Eleanor Marsh';

  it('accepts a quote that differs only in whitespace, case or typography', () => {
    expect(checkEvidence(source, 'annual revenue (FY2025): GBP 4,850,000', 'GBP 4,850,000')).toBeNull();
    expect(checkEvidence('the \u201cBorrower\u201d', 'The "Borrower"')).toBeNull();
  });

  it('rejects invented quotes, altered values and unknown sources', () => {
    expect(checkEvidence(source, 'Annual revenue: GBP 9,000,000')).toBe('quote-not-found');
    expect(checkEvidence(source, 'Director: Eleanor Marsh', 'Eleanor March')).toBe('value-not-in-quote');
    expect(checkEvidence(undefined, 'Director: Eleanor Marsh')).toBe('unknown-source');
    expect(checkEvidence(source, '  ')).toBe('quote-not-found');
  });
});

describe('canonical values', () => {
  it.each([
    ['GBP 4,850,000', 4_850_000],
    ['£4.85m', 4_850_000],
    ['(1,200)', -1200],
    ['-50', -50],
    ['12 Quayside Road', null],
  ])('parses the amount %s', (input, expected) => {
    expect(parseAmount(input)).toBe(expected);
  });

  it.each([
    ['31 March 2027', '2027-03-31'],
    ['March 31, 2027', '2027-03-31'],
    ['31/03/2027', '2027-03-31'],
    ['2027-03-31', '2027-03-31'],
    ['99/99/2027', null],
  ])('parses the date %s', (input, expected) => {
    expect(parseDate(input)).toBe(expected);
  });

  it('ignores formatting but keeps real differences', () => {
    const same = (a: string, b: string) => canonicalValue(a, 'identity') === canonicalValue(b, 'identity');
    expect(same('Meridian Trading Limited', 'MERIDIAN TRADING LTD.')).toBe(true);
    expect(same('Meridian Harbour', 'Meridian Harbor')).toBe(false);
  });
});
