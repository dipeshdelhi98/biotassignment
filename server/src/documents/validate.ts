import { basename, extname } from 'node:path';
import type { DocumentFormat } from '@workbench/shared';
import { DocumentError } from '../errors.ts';

const EXTENSIONS: Record<string, DocumentFormat> = {
  '.pdf': 'pdf',
  '.txt': 'text',
  '.md': 'text',
  '.csv': 'csv',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
};

const MAX_IMAGE_PIXELS = 40_000_000;

/** The name is only ever displayed; it is never used as a path. */
export function sanitiseName(raw: string): string {
  const name = basename(raw.replaceAll('\\', '/'))
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .trim();
  return name.slice(-120) || 'unnamed';
}

/** Decides the format from the extension, then checks that the bytes agree. */
export function detectFormat(name: string, bytes: Buffer): DocumentFormat {
  const extension = extname(name).toLowerCase();
  const format = EXTENSIONS[extension];
  if (!format) {
    throw new DocumentError(
      'UNSUPPORTED_TYPE',
      `${extension || 'Files without an extension'} is not supported. Use PDF, TXT, MD, CSV, PNG or JPG.`,
    );
  }
  if (bytes.length === 0) throw new DocumentError('EMPTY', 'The file is empty.');

  if (format === 'pdf' && !bytes.subarray(0, 1024).includes('%PDF-')) {
    throw new DocumentError('CONTENT_MISMATCH', 'The file is named .pdf but its content is not a PDF.');
  }
  if (format === 'image') {
    const size = imageSize(bytes);
    if (!size) {
      throw new DocumentError('CONTENT_MISMATCH', 'The content is not a valid PNG or JPEG image.');
    }
    // A tiny file can declare huge dimensions and exhaust memory when decoded.
    if (size.width * size.height > MAX_IMAGE_PIXELS) {
      throw new DocumentError('UNREADABLE', 'The image is larger than 40 megapixels.');
    }
  }
  return format;
}

export function decodeText(bytes: Buffer): string {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DocumentError('UNREADABLE', 'The file is not valid UTF-8 text. Save it as UTF-8 and retry.');
  }
  if (text.includes('\0')) {
    throw new DocumentError('CONTENT_MISMATCH', 'The file contains binary data, not text.');
  }
  return text.replace(/\r\n?/g, '\n');
}

function imageSize(b: Buffer): { width: number; height: number } | null {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (b.length >= 24 && b.subarray(0, 8).equals(png)) {
    return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null;
  let offset = 2;
  while (offset + 9 <= b.length && b[offset] === 0xff) {
    const marker = b.readUInt8(offset + 1);
    if (marker === 0xff) {
      offset += 1; // padding byte
      continue;
    }
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) {
      return { height: b.readUInt16BE(offset + 5), width: b.readUInt16BE(offset + 7) };
    }
    offset += 2 + b.readUInt16BE(offset + 2);
  }
  return null;
}
