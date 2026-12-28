import { randomUUID } from 'node:crypto';
import type { DocumentFormat, DocumentSummary, Segment } from '@workbench/shared';
import { transaction, type Database } from '../db.ts';
import type { Extraction } from './extract.ts';

interface DocumentRow {
  id: string;
  name: string;
  format: DocumentFormat;
  size_bytes: number;
  sha256: string;
  char_count: number;
  warnings_json: string;
  created_at: string;
  segment_count: number;
}

const SELECT = `SELECT d.*, (SELECT COUNT(*) FROM segments s WHERE s.document_id = d.id) AS segment_count
  FROM documents d`;

export class DocumentRepository {
  constructor(private readonly db: Database) {}

  list(): DocumentSummary[] {
    const rows = this.db.prepare(`${SELECT} ORDER BY d.created_at, d.rowid`).all();
    return (rows as unknown as DocumentRow[]).map(toSummary);
  }

  get(id: string): DocumentSummary | null {
    return this.findBy('id', id);
  }

  findByHash(sha256: string): DocumentSummary | null {
    return this.findBy('sha256', sha256);
  }

  segments(documentId: string): Segment[] {
    return this.db
      .prepare(
        `SELECT id, document_id AS documentId, position AS "index", locator, text
         FROM segments WHERE document_id = ? ORDER BY position`,
      )
      .all(documentId) as unknown as Segment[];
  }

  create(
    input: Pick<DocumentSummary, 'name' | 'format' | 'sizeBytes' | 'sha256'>,
    extraction: Extraction,
  ): DocumentSummary {
    const id = randomUUID();
    const charCount = extraction.segments.reduce((sum, s) => sum + s.text.length, 0);
    transaction(this.db, () => {
      this.db
        .prepare('INSERT INTO documents VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(
          id,
          input.name,
          input.format,
          input.sizeBytes,
          input.sha256,
          charCount,
          JSON.stringify(extraction.warnings),
          new Date().toISOString(),
        );
      const insert = this.db.prepare('INSERT INTO segments VALUES (?, ?, ?, ?, ?)');
      extraction.segments.forEach((s, i) => insert.run(randomUUID(), id, i, s.locator, s.text));
    });
    return this.get(id)!;
  }

  /** Also removes analyses that used the document, because they quote its text. */
  delete(id: string): boolean {
    return transaction(this.db, () => {
      this.db
        .prepare(
          'DELETE FROM analyses WHERE id IN (SELECT analysis_id FROM analysis_documents WHERE document_id = ?)',
        )
        .run(id);
      return Number(this.db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes) > 0;
    });
  }

  private findBy(column: 'id' | 'sha256', value: string): DocumentSummary | null {
    const row = this.db.prepare(`${SELECT} WHERE d.${column} = ?`).get(value);
    return row ? toSummary(row as unknown as DocumentRow) : null;
  }
}

function toSummary(row: DocumentRow): DocumentSummary {
  return {
    id: row.id,
    name: row.name,
    format: row.format,
    sizeBytes: row.size_bytes,
    sha256: row.sha256,
    segmentCount: row.segment_count,
    charCount: row.char_count,
    warnings: JSON.parse(row.warnings_json) as string[],
    createdAt: row.created_at,
  };
}
