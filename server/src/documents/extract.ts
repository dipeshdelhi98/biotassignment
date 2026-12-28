import { join } from 'node:path';
import { createRequire } from 'node:module';
import { parse as parseCsv } from 'csv-parse/sync';
import { createWorker, type Worker } from 'tesseract.js';
import { extractText, getDocumentProxy } from 'unpdf';
import type { DocumentFormat } from '@workbench/shared';
import { DocumentError } from '../errors.ts';
import { decodeText } from './validate.ts';

export interface ExtractedSegment {
  locator: string;
  text: string;
}

export interface Extraction {
  segments: ExtractedSegment[];
  warnings: string[];
}

type Extractor = (bytes: Buffer) => Promise<Extraction>;

const MAX_SEGMENT_CHARS = 3000;
const MAX_PDF_PAGES = 300;
const CSV_ROWS_PER_SEGMENT = 25;
const LOW_OCR_CONFIDENCE = 70;

/** Adding a format means adding one entry here and one in validate.ts. */
const extractors: Record<DocumentFormat, Extractor> = {
  pdf: extractPdf,
  text: async (bytes) => ({ segments: segmentLines(decodeText(bytes), 'Lines'), warnings: [] }),
  csv: async (bytes) => extractCsv(decodeText(bytes)),
  image: extractImage,
};

export async function extractDocument(
  format: DocumentFormat,
  bytes: Buffer,
  maxChars: number,
): Promise<Extraction> {
  const { segments, warnings } = await extractors[format](bytes);
  const readable = segments.filter((s) => s.text.trim() !== '');
  if (readable.length === 0) {
    throw new DocumentError(
      'UNREADABLE',
      format === 'pdf'
        ? 'No text layer was found. If this is a scan, upload its pages as PNG or JPG for OCR.'
        : 'No readable text was found.',
    );
  }
  return limitLength(readable, warnings, maxChars);
}

function limitLength(segments: ExtractedSegment[], warnings: string[], maxChars: number): Extraction {
  let used = 0;
  const kept: ExtractedSegment[] = [];
  for (const segment of segments) {
    if (kept.length > 0 && used + segment.text.length > maxChars) {
      const last = kept.at(-1)?.locator;
      return {
        segments: kept,
        warnings: [...warnings, `Only the text up to "${last}" was kept; the rest is over the size limit.`],
      };
    }
    used += segment.text.length;
    kept.push(segment);
  }
  return { segments: kept, warnings };
}

async function extractPdf(bytes: Buffer): Promise<Extraction> {
  let pages: string[];
  const warnings: string[] = [];
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new DocumentError('UNREADABLE', `The PDF has more than ${MAX_PDF_PAGES} pages.`);
    }
    pages = (await extractText(pdf, { mergePages: false })).text;
    await pdf.loadingTask.destroy();
  } catch (error) {
    if (error instanceof DocumentError) throw error;
    const locked = error instanceof Error && error.name === 'PasswordException';
    throw new DocumentError(
      'UNREADABLE',
      locked ? 'The PDF is password protected.' : 'The PDF is damaged and could not be read.',
    );
  }
  const blank = pages.flatMap((text, i) => (text.trim() === '' ? [i + 1] : []));
  if (blank.length > 0 && blank.length < pages.length) {
    warnings.push(`No text on page ${blank.join(', ')}; it may be a scan.`);
  }
  const segments = pages.flatMap((text, i) => {
    const parts = segmentLines(text, 'Lines');
    return parts.map((part, p) => ({
      locator: parts.length > 1 ? `Page ${i + 1}, part ${p + 1}` : `Page ${i + 1}`,
      text: part.text,
    }));
  });
  return { segments, warnings };
}

function extractCsv(text: string): Extraction {
  let rows: string[][];
  try {
    rows = parseCsv(text, { bom: true, skip_empty_lines: true, relax_column_count: true, trim: true });
  } catch {
    throw new DocumentError('UNREADABLE', 'The CSV is malformed, for example an unclosed quote.');
  }
  const [header, ...body] = rows;
  if (!header || body.length === 0) {
    throw new DocumentError('UNREADABLE', 'The CSV needs a header row and at least one data row.');
  }
  // Repeating the header on each row keeps every row meaningful on its own.
  const lines = body.map((row) =>
    row.map((cell, i) => `${header[i] || `Column ${i + 1}`}: ${cell}`).join(' | '),
  );
  const segments: ExtractedSegment[] = [];
  let start = 0;
  while (start < lines.length) {
    let end = start;
    let size = 0;
    while (end < lines.length && end - start < CSV_ROWS_PER_SEGMENT) {
      size += lines[end]!.length;
      if (end > start && size > MAX_SEGMENT_CHARS) break;
      end += 1;
    }
    // Row 1 is the header, so data starts at row 2 as it does in a spreadsheet.
    segments.push({ locator: `Rows ${start + 2}-${end + 1}`, text: lines.slice(start, end).join('\n') });
    start = end;
  }
  return { segments, warnings: [] };
}

let ocrWorker: Promise<Worker> | null = null;

/** The language data comes from an npm package, so OCR never calls the network. */
function getOcrWorker(): Promise<Worker> {
  if (!ocrWorker) {
    const packageJson = createRequire(import.meta.url).resolve('@tesseract.js-data/eng/package.json');
    ocrWorker = createWorker('eng', 1, {
      langPath: join(packageJson, '..', '4.0.0_best_int'),
      gzip: true,
      cacheMethod: 'none',
      errorHandler: () => undefined, // failures reach the caller through recognize()
    });
    ocrWorker.catch(() => (ocrWorker = null));
  }
  return ocrWorker;
}

export async function closeOcr(): Promise<void> {
  const worker = await ocrWorker?.catch(() => null);
  ocrWorker = null;
  await worker?.terminate();
}

async function extractImage(bytes: Buffer): Promise<Extraction> {
  const worker = await getOcrWorker();
  let text: string;
  let confidence: number;
  try {
    ({ text, confidence } = (await worker.recognize(bytes)).data);
  } catch {
    throw new DocumentError('UNREADABLE', 'The image is damaged and could not be read.');
  }
  const warnings =
    confidence < LOW_OCR_CONFIDENCE
      ? [`OCR confidence is only ${Math.round(confidence)}%. Check the values against the image.`]
      : [];
  return { segments: segmentLines(text, 'OCR lines'), warnings };
}

/** Splits on line boundaries. Lines longer than a segment are split at spaces. */
export function segmentLines(text: string, prefix: string): ExtractedSegment[] {
  const segments: ExtractedSegment[] = [];
  let buffer: string[] = [];
  let size = 0;
  let first = 1;
  const flush = (last: number): void => {
    if (buffer.length > 0) {
      segments.push({ locator: `${prefix} ${first}-${last}`, text: buffer.join('\n') });
    }
    buffer = [];
    size = 0;
  };
  text.split('\n').forEach((line, i) => {
    for (const piece of splitLongLine(line)) {
      if (size + piece.length > MAX_SEGMENT_CHARS) {
        flush(Math.max(first, i));
        first = i + 1;
      }
      buffer.push(piece);
      size += piece.length + 1;
    }
  });
  flush(text.split('\n').length);
  return segments;
}

function splitLongLine(line: string): string[] {
  const pieces: string[] = [];
  let rest = line;
  while (rest.length > MAX_SEGMENT_CHARS) {
    const space = rest.lastIndexOf(' ', MAX_SEGMENT_CHARS);
    const cut = space > MAX_SEGMENT_CHARS / 2 ? space : MAX_SEGMENT_CHARS;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  return [...pieces, rest];
}
