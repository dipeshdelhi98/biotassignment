import { afterAll, describe, expect, it } from 'vitest';
import { closeOcr, extractDocument, segmentLines } from '../src/documents/extract.ts';
import { detectFormat, sanitiseName } from '../src/documents/validate.ts';
import { sample } from './helpers.ts';

afterAll(closeOcr);

const LIMIT = 400_000;

describe('extraction', () => {
  it('keeps PDF page numbers and line breaks', async () => {
    const { segments } = await extractDocument('pdf', sample('01-application-form.pdf'), LIMIT);
    expect(segments.map((s) => s.locator)).toEqual(['Page 1', 'Page 2']);
    expect(segments[1]!.text.split('\n')).toContain('Annual revenue (FY2025): GBP 4,850,000');
  });

  it('repeats CSV headers on every row and numbers rows like a spreadsheet', async () => {
    const { segments } = await extractDocument('csv', sample('03-financial-statement.csv'), LIMIT);
    expect(segments[0]!.locator).toBe('Rows 2-7');
    expect(segments[0]!.text).toContain('Line item: Revenue | FY2024: 3,920,000 | FY2025: 4,310,000');
  });

  it('reads text from an image with OCR', async () => {
    const { segments } = await extractDocument('image', sample('02-trade-licence-scan.png'), LIMIT);
    expect(segments[0]!.text).toContain('Licence number: TL-2024-88371');
  }, 30_000);

  it('cuts oversized documents with a visible warning', async () => {
    const text = Buffer.from(`${'word '.repeat(1000)}\n`.repeat(5));
    const { segments, warnings } = await extractDocument('text', text, 9000);
    expect(segments.reduce((n, s) => n + s.text.length, 0)).toBeLessThanOrEqual(9000);
    expect(warnings[0]).toContain('over the size limit');
  });

  it('loses no text when segmenting', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `line ${i + 1} ${'y'.repeat(i % 50)}`);
    const segments = segmentLines(lines.join('\n'), 'Lines');
    expect(segments.length).toBeGreaterThan(1);
    expect(segments.map((s) => s.text).join('\n')).toBe(lines.join('\n'));
    for (const { locator, text } of segments) {
      const [first, last] = locator.match(/\d+/g)!.map(Number);
      expect(text.split('\n')).toEqual(lines.slice(first! - 1, last));
    }
  });
});

describe('validation', () => {
  it('rejects unsupported, disguised, empty and damaged files', async () => {
    expect(() => detectFormat('a.zip', sample('invalid/unsupported.zip'))).toThrow('not supported');
    expect(() => detectFormat('a.png', sample('invalid/not-really-an-image.png'))).toThrow('not a valid PNG');
    expect(() => detectFormat('a.pdf', Buffer.from('hello'))).toThrow('not a PDF');
    expect(() => detectFormat('a.txt', Buffer.alloc(0))).toThrow('empty');
    await expect(extractDocument('pdf', sample('invalid/damaged.pdf'), LIMIT)).rejects.toThrow('damaged');
    await expect(extractDocument('text', Buffer.from([0xff, 0xfe, 0x41]), LIMIT)).rejects.toThrow('UTF-8');
    await expect(extractDocument('csv', Buffer.from('a,b\n"1,2'), LIMIT)).rejects.toThrow('malformed');
  });

  it('refuses images that would decompress to huge bitmaps', () => {
    const png = Buffer.from(sample('02-trade-licence-scan.png').subarray(0, 64));
    png.writeUInt32BE(60_000, 16);
    png.writeUInt32BE(60_000, 20);
    expect(() => detectFormat('bomb.png', png)).toThrow('40 megapixels');
  });

  it('never keeps path parts in names', () => {
    expect(sanitiseName('../../etc/passwd.txt')).toBe('passwd.txt');
    expect(sanitiseName('C:\\temp\\a\u0000b.txt')).toBe('ab.txt');
  });
});
