import type {
  AnalysisResult,
  ComparisonRow,
  DocumentSummary,
  Fact,
  Gap,
  Segment,
} from '@workbench/shared';
import { canonicalValue } from './normalise.ts';
import {
  ProviderError,
  type AnalysisProvider,
  type Extraction,
  type PromptSegment,
  type Synthesis,
} from './provider.ts';
import { checkEvidence } from './verify.ts';

export interface PipelineDocument {
  document: Pick<DocumentSummary, 'id' | 'name' | 'warnings'>;
  segments: Segment[];
}

const BATCH_CHARS = 12_000;
const MAX_CONCURRENT_CALLS = 4;
const MAX_FACTS_FOR_SYNTHESIS = 1500;

interface Batch {
  source: PipelineDocument;
  documentRef: string;
  segments: PromptSegment[];
}

/**
 * Map: read each document on its own, in batches, and keep only verified facts.
 * Reduce: compare documents through those facts, and keep only cited conclusions.
 */
export async function runAnalysis(
  provider: AnalysisProvider,
  instruction: string,
  sources: PipelineDocument[],
): Promise<AnalysisResult> {
  const segmentsByRef = new Map<string, Segment>();
  const batches = sources.flatMap((source, d) => {
    const documentRef = `D${d + 1}`;
    const segments = source.segments.map((segment, s) => {
      const ref = `${documentRef}-S${s + 1}`;
      segmentsByRef.set(ref, segment);
      return { ref, locator: segment.locator, text: segment.text };
    });
    return toBatches(segments).map((batch): Batch => ({ source, documentRef, segments: batch }));
  });

  const extractions = await mapWithLimit(batches, MAX_CONCURRENT_CALLS, (batch) =>
    provider.extract({
      instruction,
      document: { ref: batch.documentRef, name: batch.source.document.name },
      segments: batch.segments,
    }),
  );

  const warnings = sources.flatMap(({ document }) =>
    document.warnings.map((warning) => `${document.name}: ${warning}`),
  );
  const { facts, gaps } = collectEvidence(batches, extractions, segmentsByRef, warnings);
  if (facts.length === 0 && gaps.length === 0) {
    throw new ProviderError(
      'No facts relevant to this instruction were found in the selected documents. Try a broader instruction.',
    );
  }

  const usable = facts.slice(0, MAX_FACTS_FOR_SYNTHESIS);
  if (usable.length < facts.length) {
    warnings.push(`Only the first ${usable.length} of ${facts.length} facts were compared.`);
  }
  const documentRefs = new Map(sources.map((s, i) => [s.document.id, `D${i + 1}`]));
  const synthesis = await provider.synthesise({
    instruction,
    documents: sources.map((s, i) => ({ ref: `D${i + 1}`, name: s.document.name })),
    facts: usable.map((f) => ({
      ref: f.id,
      documentRef: documentRefs.get(f.documentId)!,
      key: f.key,
      label: f.label,
      value: f.value,
      category: f.category,
      period: f.period,
    })),
  });
  return { facts, gaps, ...resolveSynthesis(synthesis, usable, sources, warnings), warnings };
}

function collectEvidence(
  batches: Batch[],
  extractions: Extraction[],
  segmentsByRef: Map<string, Segment>,
  warnings: string[],
): { facts: Fact[]; gaps: Gap[] } {
  const facts: Fact[] = [];
  const gaps: Gap[] = [];
  const counters = new Map<string, number>();
  const nextId = (documentRef: string, kind: 'F' | 'G'): string => {
    const prefix = `${documentRef}-${kind}`;
    const n = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, n);
    return `${prefix}${n}`;
  };
  const rejected = new Map<string, number>();

  extractions.forEach((extraction, i) => {
    const { documentRef, segments, source } = batches[i]!;
    // A batch may only cite its own segments, so facts cannot leak between documents.
    const allowed = new Set(segments.map((s) => s.ref));
    const locate = (ref: string): Segment | undefined =>
      allowed.has(ref) ? segmentsByRef.get(ref) : undefined;
    const reject = (): void => {
      rejected.set(source.document.name, (rejected.get(source.document.name) ?? 0) + 1);
    };

    for (const { segmentRef, ...fact } of extraction.facts) {
      const segment = locate(segmentRef);
      if (!segment || checkEvidence(segment.text, fact.quote, fact.value)) {
        reject();
        continue;
      }
      facts.push({ ...fact, id: nextId(documentRef, 'F'), ...sourceOf(segment) });
    }
    for (const { segmentRef, ...gap } of extraction.gaps) {
      const segment = locate(segmentRef);
      if (!segment || checkEvidence(segment.text, gap.quote)) {
        reject();
        continue;
      }
      gaps.push({ ...gap, id: nextId(documentRef, 'G'), ...sourceOf(segment) });
    }
  });

  for (const [name, count] of rejected) {
    warnings.push(`${name}: ${count} extracted item(s) were dropped because the quote was not in the document.`);
  }
  return { facts, gaps };
}

const sourceOf = (segment: Segment): Pick<Fact, 'documentId' | 'segmentId' | 'locator'> => ({
  documentId: segment.documentId,
  segmentId: segment.id,
  locator: segment.locator,
});

function resolveSynthesis(
  synthesis: Synthesis,
  facts: Fact[],
  sources: PipelineDocument[],
  warnings: string[],
): Pick<AnalysisResult, 'summary' | 'comparison' | 'discrepancies' | 'missing'> {
  const factsById = new Map(facts.map((f) => [f.id, f]));
  const known = (refs: string[]): string[] => [...new Set(refs)].filter((ref) => factsById.has(ref));
  let uncited = 0;
  const cited = <T extends { factIds: string[] }>(items: T[], minimum: number): T[] => {
    const kept = items.filter((item) => item.factIds.length >= minimum);
    uncited += items.length - kept.length;
    return kept;
  };

  const summary = cited(
    synthesis.summary.map(({ text, factRefs }) => ({ text, factIds: known(factRefs) })),
    1,
  );
  // A discrepancy needs at least two facts that disagree.
  const discrepancies = cited(
    synthesis.discrepancies.map(({ factRefs, ...rest }) => ({ ...rest, factIds: known(factRefs) })),
    2,
  );
  const missing = synthesis.missing.flatMap(({ documentRef, factRefs, ...rest }) => {
    const source = sources[Number(/^D(\d+)$/.exec(documentRef)?.[1] ?? 0) - 1];
    if (!source) {
      uncited += 1;
      return [];
    }
    return [{ ...rest, documentId: source.document.id, factIds: known(factRefs) }];
  });
  const comparison = synthesis.comparison.flatMap(({ label, factRefs }) => {
    const row = known(factRefs).map((id) => factsById.get(id)!);
    return row.length > 0 ? [toComparisonRow(label, row, sources)] : [];
  });
  if (uncited > 0) {
    warnings.push(`${uncited} conclusion(s) were dropped because they did not cite valid evidence.`);
  }
  return { summary, comparison, discrepancies, missing };
}

function toComparisonRow(label: string, facts: Fact[], sources: PipelineDocument[]): ComparisonRow {
  const cells = sources.map(({ document }) => ({
    documentId: document.id,
    factIds: facts.filter((f) => f.documentId === document.id).map((f) => f.id),
  }));
  const values = new Set(facts.map((f) => canonicalValue(f.value, f.category)));
  const filled = cells.filter((c) => c.factIds.length > 0).length;
  return { label, cells, status: filled < 2 ? 'single' : values.size === 1 ? 'match' : 'different' };
}

function toBatches(segments: PromptSegment[]): PromptSegment[][] {
  const batches: PromptSegment[][] = [];
  let size = 0;
  for (const segment of segments) {
    const current = batches.at(-1);
    if (current && size + segment.text.length <= BATCH_CHARS) {
      current.push(segment);
      size += segment.text.length;
    } else {
      batches.push([segment]);
      size = segment.text.length;
    }
  }
  return batches;
}

async function mapWithLimit<T, R>(items: T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let stopped = false;
  const run = async (): Promise<void> => {
    while (next < items.length && !stopped) {
      const index = next++;
      try {
        results[index] = await work(items[index]!);
      } catch (error) {
        stopped = true; // no new paid calls once the analysis cannot succeed
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
