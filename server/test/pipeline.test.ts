import { describe, expect, it } from 'vitest';
import { runAnalysis, type PipelineDocument } from '../src/analysis/pipeline.ts';
import {
  ProviderError,
  type AnalysisProvider,
  type Extraction,
  type ExtractionInput,
  type Synthesis,
} from '../src/analysis/provider.ts';

const source = (id: string, ...texts: string[]): PipelineDocument => ({
  document: { id, name: `${id}.txt`, warnings: [] },
  segments: texts.map((text, index) => ({ id: `${id}-seg${index}`, documentId: id, index, locator: `Part ${index + 1}`, text })),
});

const fact = (segmentRef: string, value: string, quote: string): Extraction['facts'][number] => ({
  segmentRef,
  key: 'revenue',
  label: 'Revenue',
  value,
  category: 'financial',
  period: null,
  quote,
});

const empty: Synthesis = { summary: [], comparison: [], discrepancies: [], missing: [] };

function fakeProvider(
  extract: (input: ExtractionInput) => Extraction['facts'],
  synthesis: Partial<Synthesis> = {},
): AnalysisProvider & { calls: ExtractionInput[] } {
  const calls: ExtractionInput[] = [];
  return {
    name: 'fake',
    calls,
    extract: async (input) => {
      calls.push(input);
      return { facts: extract(input), gaps: [] };
    },
    synthesise: async () => ({ ...empty, ...synthesis }),
  };
}

describe('runAnalysis', () => {
  const documents = [source('app', 'Revenue: 500'), source('accounts', 'Revenue: 400')];

  it('drops hallucinated facts and facts attributed to another document', async () => {
    const provider = fakeProvider(({ document }) =>
      document.ref === 'D1'
        ? [
            fact('D1-S1', '500', 'Revenue: 500'),
            fact('D1-S1', '999', 'Revenue: 999'), // not in the text
            fact('D2-S1', '400', 'Revenue: 400'), // true, but from a document this call never saw
          ]
        : [],
    );
    const result = await runAnalysis(provider, 'Compare revenue', documents);
    expect(result.facts).toMatchObject([
      { id: 'D1-F1', documentId: 'app', segmentId: 'app-seg0', locator: 'Part 1', value: '500' },
    ]);
    expect(result.warnings).toEqual([expect.stringContaining('app.txt: 2 extracted item(s) were dropped')]);
  });

  it('drops conclusions without valid evidence', async () => {
    const provider = fakeProvider(
      ({ document }) => (document.ref === 'D1' ? [fact('D1-S1', '500', 'Revenue: 500')] : [fact('D2-S1', '400', 'Revenue: 400')]),
      {
        summary: [
          { text: 'Supported', factRefs: ['D1-F1', 'D9-F9'] },
          { text: 'Invented', factRefs: ['D9-F9'] },
        ],
        discrepancies: [
          { title: 'Real', severity: 'high', explanation: '', factRefs: ['D1-F1', 'D2-F1'] },
          { title: 'One-sided', severity: 'high', explanation: '', factRefs: ['D1-F1'] },
        ],
        missing: [{ documentRef: 'D7', item: 'x', reason: '', factRefs: [] }],
        comparison: [{ label: 'Revenue', factRefs: ['D1-F1', 'D2-F1'] }],
      },
    );
    const result = await runAnalysis(provider, 'Compare revenue', documents);
    expect(result.summary).toEqual([{ text: 'Supported', factIds: ['D1-F1'] }]);
    expect(result.discrepancies.map((d) => d.title)).toEqual(['Real']);
    expect(result.missing).toEqual([]);
    expect(result.comparison[0]?.status).toBe('different');
    expect(result.warnings).toEqual([expect.stringContaining('3 conclusion(s) were dropped')]);
  });

  it('reads documents separately and splits long ones into batches', async () => {
    const long = source('long', ...Array.from({ length: 10 }, (_, i) => `Revenue: ${i} ${'x'.repeat(2900)}`));
    const provider = fakeProvider(({ segments }) =>
      segments.map((s) => fact(s.ref, /\d+/.exec(s.text)![0], s.text.split(' x')[0]!)),
    );
    const result = await runAnalysis(provider, 'Extract revenue', [long, documents[0]!]);
    expect(provider.calls.length).toBe(4);
    for (const call of provider.calls) {
      expect(call.segments.every((s) => s.ref.startsWith(`${call.document.ref}-`))).toBe(true);
    }
    expect(result.facts).toHaveLength(11);
    expect(new Set(result.facts.map((f) => f.id)).size).toBe(11);
  });

  it('fails clearly when nothing relevant is found', async () => {
    await expect(runAnalysis(fakeProvider(() => []), 'Compare', documents)).rejects.toThrow(ProviderError);
  });
});
