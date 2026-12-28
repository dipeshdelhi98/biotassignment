/** API contract shared by the server and the browser. Types only, no runtime code. */

export type DocumentFormat = 'pdf' | 'text' | 'csv' | 'image';

export interface DocumentSummary {
  id: string;
  name: string;
  format: DocumentFormat;
  sizeBytes: number;
  sha256: string;
  segmentCount: number;
  charCount: number;
  /** Problems the user should know about, such as low OCR confidence or cut text. */
  warnings: string[];
  createdAt: string;
}

/** A bounded slice of one document. Every fact points at exactly one segment. */
export interface Segment {
  id: string;
  documentId: string;
  index: number;
  /** Human-readable position, for example "Page 2" or "Rows 2-26". */
  locator: string;
  text: string;
}

export type UploadErrorCode =
  | 'UNSUPPORTED_TYPE'
  | 'CONTENT_MISMATCH'
  | 'EMPTY'
  | 'UNREADABLE'
  | 'DUPLICATE';

export interface RejectedUpload {
  name: string;
  code: UploadErrorCode;
  message: string;
}

export interface UploadResponse {
  accepted: DocumentSummary[];
  rejected: RejectedUpload[];
}

export const FACT_CATEGORIES = [
  'identity',
  'address',
  'licence',
  'financial',
  'date',
  'obligation',
  'other',
] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];

interface Sourced {
  id: string;
  documentId: string;
  segmentId: string;
  locator: string;
  /** Verbatim text, checked by the server against the stored segment. */
  quote: string;
}

/** Something a document states. */
export interface Fact extends Sourced {
  key: string;
  label: string;
  value: string;
  category: FactCategory;
  /** Reporting period when the document gives one, for example "FY2025". */
  period: string | null;
}

/** A field the document contains but leaves blank or marks as pending. */
export interface Gap extends Sourced {
  label: string;
}

/** Everything below is interpretation. It may only refer to facts by id. */
export interface Claim {
  text: string;
  factIds: string[];
}

export type Severity = 'high' | 'medium' | 'low';

export interface Discrepancy {
  title: string;
  severity: Severity;
  explanation: string;
  factIds: string[];
}

export interface MissingItem {
  documentId: string;
  item: string;
  reason: string;
  /** Facts in other documents that make this absence notable. */
  factIds: string[];
}

export interface ComparisonRow {
  label: string;
  /** Computed by the server from normalised values, not by the model. */
  status: 'match' | 'different' | 'single';
  cells: { documentId: string; factIds: string[] }[];
}

export interface AnalysisResult {
  facts: Fact[];
  gaps: Gap[];
  summary: Claim[];
  comparison: ComparisonRow[];
  discrepancies: Discrepancy[];
  missing: MissingItem[];
  warnings: string[];
}

export type AnalysisStatus = 'running' | 'completed' | 'failed';

export interface AnalysisSummary {
  id: string;
  instruction: string;
  status: AnalysisStatus;
  provider: string;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
  documents: { id: string; name: string }[];
}

export interface Analysis extends AnalysisSummary {
  result: AnalysisResult | null;
}

export interface Health {
  status: 'ok';
  provider: string;
  limits: { maxFileMb: number; maxFiles: number };
}

export interface ApiError {
  error: { code: string; message: string };
}
