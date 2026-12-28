import { createHash } from 'node:crypto';
import type { UploadResponse } from '@workbench/shared';
import { DocumentError } from '../errors.ts';
import { extractDocument } from './extract.ts';
import type { DocumentRepository } from './repository.ts';
import { detectFormat, sanitiseName } from './validate.ts';

export interface IncomingFile {
  originalname: string;
  buffer: Buffer;
}

/** validate -> extract -> segment -> store. One bad file never blocks the others. */
export async function ingestFiles(
  files: IncomingFile[],
  documents: DocumentRepository,
  maxChars: number,
): Promise<UploadResponse> {
  const response: UploadResponse = { accepted: [], rejected: [] };
  for (const file of files) {
    const name = sanitiseName(file.originalname);
    try {
      const format = detectFormat(name, file.buffer);
      const sha256 = createHash('sha256').update(file.buffer).digest('hex');
      const existing = documents.findByHash(sha256);
      if (existing) {
        throw new DocumentError('DUPLICATE', `The same file is already uploaded as "${existing.name}".`);
      }
      const extraction = await extractDocument(format, file.buffer, maxChars);
      response.accepted.push(
        documents.create({ name, format, sizeBytes: file.buffer.length, sha256 }, extraction),
      );
    } catch (error) {
      if (!(error instanceof DocumentError)) throw error;
      response.rejected.push({ name, code: error.code, message: error.message });
    }
  }
  return response;
}
