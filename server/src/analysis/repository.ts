import { randomUUID } from 'node:crypto';
import type {
  Analysis,
  AnalysisResult,
  AnalysisStatus,
  AnalysisSummary,
  Fact,
  FactCategory,
  Gap,
} from '@workbench/shared';
import { transaction, type Database } from '../db.ts';

interface AnalysisRow {
  id: string;
  instruction: string;
  status: AnalysisStatus;
  provider: string;
  error: string | null;
  interpretation_json: string | null;
  created_at: string;
  completed_at: string | null;
}

interface FactRow {
  id: string;
  kind: 'fact' | 'gap';
  document_id: string;
  segment_id: string;
  locator: string;
  key: string;
  label: string;
  value: string;
  category: FactCategory;
  period: string | null;
  quote: string;
}

type Interpretation = Omit<AnalysisResult, 'facts' | 'gaps'>;

export class AnalysisRepository {
  constructor(private readonly db: Database) {}

  create(instruction: string, provider: string, documentIds: string[]): string {
    const id = randomUUID();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO analyses (id, instruction, status, provider, created_at) VALUES (?, ?, 'running', ?, ?)`,
        )
        .run(id, instruction, provider, new Date().toISOString());
      const link = this.db.prepare('INSERT INTO analysis_documents VALUES (?, ?, ?)');
      documentIds.forEach((documentId, i) => link.run(id, documentId, i));
    });
    return id;
  }

  complete(id: string, { facts, gaps, ...interpretation }: AnalysisResult): void {
    transaction(this.db, () => {
      const updated = this.db
        .prepare(
          `UPDATE analyses SET status = 'completed', interpretation_json = ?, completed_at = ? WHERE id = ?`,
        )
        .run(JSON.stringify(interpretation satisfies Interpretation), new Date().toISOString(), id);
      if (Number(updated.changes) === 0) return; // deleted while it was running
      const insert = this.db.prepare('INSERT INTO facts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      facts.forEach((f, i) =>
        insert.run(id, f.id, i, f.segmentId, 'fact', f.key, f.label, f.value, f.category, f.period, f.quote),
      );
      gaps.forEach((g, i) =>
        insert.run(id, g.id, i, g.segmentId, 'gap', null, g.label, null, null, null, g.quote),
      );
    });
  }

  fail(id: string, message: string): void {
    this.db
      .prepare(`UPDATE analyses SET status = 'failed', error = ?, completed_at = ? WHERE id = ?`)
      .run(message, new Date().toISOString(), id);
  }

  /** Work in progress does not survive a restart, so it must not look alive. */
  failInterrupted(): void {
    this.db
      .prepare(
        `UPDATE analyses SET status = 'failed', error = 'The server restarted during this analysis. Run it again.',
         completed_at = ? WHERE status = 'running'`,
      )
      .run(new Date().toISOString());
  }

  list(): AnalysisSummary[] {
    const rows = this.db.prepare('SELECT * FROM analyses ORDER BY created_at DESC, rowid DESC LIMIT 50').all();
    return (rows as unknown as AnalysisRow[]).map((row) => this.toSummary(row));
  }

  get(id: string): Analysis | null {
    const row = this.db.prepare('SELECT * FROM analyses WHERE id = ?').get(id) as unknown as
      | AnalysisRow
      | undefined;
    if (!row) return null;
    const interpretation = row.interpretation_json
      ? (JSON.parse(row.interpretation_json) as Interpretation)
      : null;
    return {
      ...this.toSummary(row),
      result: interpretation && { ...this.evidence(id), ...interpretation },
    };
  }

  private evidence(analysisId: string): { facts: Fact[]; gaps: Gap[] } {
    const rows = this.db
      .prepare(
        `SELECT f.*, s.document_id, s.locator FROM facts f JOIN segments s ON s.id = f.segment_id
         WHERE f.analysis_id = ? ORDER BY f.position`,
      )
      .all(analysisId) as unknown as FactRow[];
    const source = (r: FactRow): Omit<Gap, 'label'> => ({
      id: r.id,
      documentId: r.document_id,
      segmentId: r.segment_id,
      locator: r.locator,
      quote: r.quote,
    });
    return {
      facts: rows
        .filter((r) => r.kind === 'fact')
        .map((r) => ({
          ...source(r),
          key: r.key,
          label: r.label,
          value: r.value,
          category: r.category,
          period: r.period,
        })),
      gaps: rows.filter((r) => r.kind === 'gap').map((r) => ({ ...source(r), label: r.label })),
    };
  }

  private toSummary(row: AnalysisRow): AnalysisSummary {
    const documents = this.db
      .prepare(
        `SELECT d.id, d.name FROM analysis_documents a JOIN documents d ON d.id = a.document_id
         WHERE a.analysis_id = ? ORDER BY a.position`,
      )
      .all(row.id) as unknown as { id: string; name: string }[];
    return {
      id: row.id,
      instruction: row.instruction,
      status: row.status,
      provider: row.provider,
      error: row.error,
      createdAt: row.created_at,
      completedAt: row.completed_at,
      documents,
    };
  }
}
