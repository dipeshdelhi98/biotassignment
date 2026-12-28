import { FACT_CATEGORIES, type Segment } from '@workbench/shared';
import { z } from 'zod';

/**
 * What a provider must return. Providers see short references (D1, D1-S2, D1-F3)
 * instead of database ids, and the pipeline rejects any reference it did not issue.
 */
export const ExtractionSchema = z.object({
  facts: z.array(
    z.object({
      segmentRef: z.string(),
      key: z.string(),
      label: z.string(),
      value: z.string(),
      category: z.enum(FACT_CATEGORIES),
      period: z.string().nullable(),
      quote: z.string(),
    }),
  ),
  gaps: z.array(z.object({ segmentRef: z.string(), label: z.string(), quote: z.string() })),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

const FactRefs = z.array(z.string());

export const SynthesisSchema = z.object({
  summary: z.array(z.object({ text: z.string(), factRefs: FactRefs })),
  comparison: z.array(z.object({ label: z.string(), factRefs: FactRefs })),
  discrepancies: z.array(
    z.object({
      title: z.string(),
      severity: z.enum(['high', 'medium', 'low']),
      explanation: z.string(),
      factRefs: FactRefs,
    }),
  ),
  missing: z.array(
    z.object({ documentRef: z.string(), item: z.string(), reason: z.string(), factRefs: FactRefs }),
  ),
});
export type Synthesis = z.infer<typeof SynthesisSchema>;

export interface PromptSegment extends Pick<Segment, 'locator' | 'text'> {
  ref: string;
}

export interface PromptFact {
  ref: string;
  documentRef: string;
  key: string;
  label: string;
  value: string;
  category: (typeof FACT_CATEGORIES)[number];
  period: string | null;
}

export interface PromptDocument {
  ref: string;
  name: string;
}

export interface ExtractionInput {
  instruction: string;
  document: PromptDocument;
  segments: PromptSegment[];
}

export interface SynthesisInput {
  instruction: string;
  documents: PromptDocument[];
  facts: PromptFact[];
}

export interface AnalysisProvider {
  readonly name: string;
  /** Reads part of ONE document. */
  extract(input: ExtractionInput): Promise<Extraction>;
  /** Compares documents using verified facts only; it never sees raw text. */
  synthesise(input: SynthesisInput): Promise<Synthesis>;
}

/** A provider failure whose message is safe to show to the user. */
export class ProviderError extends Error {}
