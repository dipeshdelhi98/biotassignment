import type { Analysis, AnalysisResult, Fact, Gap } from '@workbench/shared';

export type Evidence = Fact | Gap;

/** Looks up evidence and the short document reference (D1, D2) used across the page. */
export class EvidenceIndex {
  private readonly byId: Map<string, Evidence>;
  private readonly documents: Map<string, { ref: string; name: string }>;

  constructor(analysis: Analysis, result: AnalysisResult) {
    this.byId = new Map([...result.facts, ...result.gaps].map((e) => [e.id, e]));
    this.documents = new Map(analysis.documents.map((d, i) => [d.id, { ref: `D${i + 1}`, name: d.name }]));
  }

  get(id: string): Evidence | undefined {
    return this.byId.get(id);
  }

  document(id: string): { ref: string; name: string } {
    return this.documents.get(id) ?? { ref: '?', name: 'Unknown document' };
  }
}

/** The offline mock is not AI, so its conclusions are not labelled as such. */
export const interpretationLabel = (provider: string): string =>
  provider === 'mock' ? 'Rule-based interpretation' : 'AI interpretation';

/** Finds a quote even when the source wraps it across lines. */
export function findQuote(text: string, quote: string): [number, number] | null {
  const words = quote.trim().split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const match = new RegExp(words.join('\\s+'), 'i').exec(text);
  return match ? [match.index, match.index + match[0].length] : null;
}
