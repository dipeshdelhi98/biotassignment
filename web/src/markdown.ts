import type { Analysis, AnalysisResult } from '@workbench/shared';
import { EvidenceIndex, interpretationLabel } from './evidence.ts';

const cell = (text: string): string => text.replace(/\s+/g, ' ').replaceAll('|', '\\|');

/** The copied report keeps citations, so it stays traceable outside the app. */
export function toMarkdown(analysis: Analysis, result: AnalysisResult): string {
  const index = new EvidenceIndex(analysis, result);
  const interpretation = interpretationLabel(analysis.provider).toLowerCase();
  const cite = (ids: string[]): string => {
    const sources = ids.flatMap((id) => {
      const evidence = index.get(id);
      return evidence ? [`${index.document(evidence.documentId).ref}, ${evidence.locator}`] : [];
    });
    return sources.length > 0 ? ` [${[...new Set(sources)].join('; ')}]` : '';
  };
  const section = (title: string, lines: string[]): string[] =>
    lines.length > 0 ? [`## ${title}`, '', ...lines, ''] : [];

  const values = (ids: string[]): string =>
    ids.map((id) => index.get(id)).map((e) => (e && 'value' in e ? cell(e.value) : '')).join('; ') || '-';

  return [
    '# Document analysis',
    '',
    `Instruction: ${analysis.instruction}`,
    `Provider: ${analysis.provider}`,
    '',
    ...section('Documents', analysis.documents.map((d, i) => `- D${i + 1}: ${d.name}`)),
    ...section(`Summary (${interpretation})`, result.summary.map((c) => `- ${c.text}${cite(c.factIds)}`)),
    ...section(
      `Discrepancies (${interpretation})`,
      result.discrepancies.map((d) => `- **${d.title}** (${d.severity}): ${d.explanation}${cite(d.factIds)}`),
    ),
    ...section(
      'Comparison',
      result.comparison.length > 0
        ? [
            `| Field | ${analysis.documents.map((_, i) => `D${i + 1}`).join(' | ')} | Result |`,
            `|${' --- |'.repeat(analysis.documents.length + 2)}`,
            ...result.comparison.map(
              (row) => `| ${cell(row.label)} | ${row.cells.map((c) => values(c.factIds)).join(' | ')} | ${row.status} |`,
            ),
          ]
        : [],
    ),
    ...section('Missing information', [
      ...result.gaps.map((g) => `- ${g.label}: left blank or pending in ${index.document(g.documentId).name}${cite([g.id])}`),
      ...result.missing.map((m) => `- ${m.item}: ${index.document(m.documentId).name}. ${m.reason}${cite(m.factIds)}`),
    ]),
    ...section(
      'Extracted facts (verified against the source)',
      result.facts.map((f) => `- ${f.label}${f.period ? ` (${f.period})` : ''}: ${f.value}${cite([f.id])}`),
    ),
    ...section('Warnings', result.warnings.map((w) => `- ${w}`)),
  ].join('\n');
}
