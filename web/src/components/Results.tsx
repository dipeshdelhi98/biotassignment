import { useMemo, useState, type ReactNode } from 'react';
import type { Analysis, AnalysisResult, ComparisonRow } from '@workbench/shared';
import { EvidenceIndex, interpretationLabel, type Evidence } from '../evidence.ts';
import { toMarkdown } from '../markdown.ts';

interface Props {
  analysis: Analysis;
  result: AnalysisResult;
  onCite: (evidence: Evidence) => void;
}

const STATUS: Record<ComparisonRow['status'], string> = {
  match: 'Match',
  different: 'Different',
  single: 'One source',
};

export function Results({ analysis, result, onCite }: Props) {
  const index = useMemo(() => new EvidenceIndex(analysis, result), [analysis, result]);

  const interpretation = interpretationLabel(analysis.provider);

  const cite = (ids: string[]): ReactNode => (
    <span className="citations">
      {ids.map((id) => {
        const evidence = index.get(id);
        if (!evidence) return null;
        const { ref, name } = index.document(evidence.documentId);
        return (
          <button key={id} type="button" className="cite" title={`${name}: "${evidence.quote}"`} onClick={() => onCite(evidence)}>
            {ref}, {evidence.locator}
          </button>
        );
      })}
    </span>
  );

  return (
    <div className="results">
      <header className="results-header">
        <div>
          <h2>{analysis.instruction}</h2>
          <ol className="legend">
            {analysis.documents.map((d, i) => (
              <li key={d.id}>
                <b>D{i + 1}</b> {d.name}
              </li>
            ))}
          </ol>
        </div>
        <div className="copy">
          <CopyButton label="Copy report" text={() => toMarkdown(analysis, result)} />
          <CopyButton label="Copy JSON" text={() => JSON.stringify(result, null, 2)} />
        </div>
      </header>

      {result.warnings.length > 0 && (
        <ul className="notice">
          {result.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      <Section title="Summary" kind={interpretation} count={result.summary.length} empty="No summary was produced.">
        <ul className="claims">
          {result.summary.map((claim, i) => (
            <li key={i}>
              {claim.text} {cite(claim.factIds)}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Discrepancies" kind={interpretation} count={result.discrepancies.length} empty="No conflicting values were found.">
        <ul className="discrepancies">
          {result.discrepancies.map((d, i) => (
            <li key={i} className={d.severity}>
              <h4>
                {d.title} <span className="severity">{d.severity}</span>
              </h4>
              <p>{d.explanation}</p>
              {cite(d.factIds)}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Comparison" kind={null} count={result.comparison.length} empty="There were no fields to compare.">
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Field</th>
                {analysis.documents.map((d, i) => (
                  <th key={d.id} scope="col" title={d.name}>
                    D{i + 1}
                  </th>
                ))}
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {result.comparison.map((row, i) => (
                <tr key={i} className={row.status}>
                  <th scope="row">{row.label}</th>
                  {row.cells.map((cell) => (
                    <td key={cell.documentId}>
                      {cell.factIds.map((id) => {
                        const evidence = index.get(id);
                        return evidence && 'value' in evidence ? (
                          <button key={id} type="button" className="value" onClick={() => onCite(evidence)}>
                            {evidence.value}
                          </button>
                        ) : null;
                      })}
                    </td>
                  ))}
                  <td className="status">{STATUS[row.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        title="Missing information"
        kind={result.missing.length > 0 ? interpretation : null}
        count={result.gaps.length + result.missing.length}
        empty="Nothing was marked as blank or missing."
      >
        <ul className="claims">
          {result.gaps.map((g) => (
            <li key={g.id}>
              <b>{g.label}</b> is blank or pending in {index.document(g.documentId).name}. {cite([g.id])}
            </li>
          ))}
          {result.missing.map((m, i) => (
            <li key={i}>
              <b>{m.item}</b> was not found in {index.document(m.documentId).name}. {m.reason} {cite(m.factIds)}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Extracted facts" kind={null} count={result.facts.length} empty="No facts were extracted.">
        {analysis.documents.map((d, i) => {
          const facts = result.facts.filter((f) => f.documentId === d.id);
          if (facts.length === 0) return null;
          return (
            <div key={d.id} className="fact-group">
              <h4>
                D{i + 1} {d.name}
              </h4>
              <dl>
                {facts.map((f) => (
                  <div key={f.id}>
                    <dt>
                      {f.label}
                      {f.period && ` (${f.period})`}
                    </dt>
                    <dd>
                      {f.value} {cite([f.id])}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          );
        })}
      </Section>
    </div>
  );
}

interface SectionProps {
  title: string;
  /** Label for interpretation, or null when the content is source text. */
  kind: string | null;
  count: number;
  empty: string;
  children: ReactNode;
}

/** Every section says whether it is source text or interpretation. */
function Section({ title, kind, count, empty, children }: SectionProps) {
  return (
    <section className={kind ? 'result-section ai' : 'result-section'}>
      <h3>
        {title}
        {count > 0 && <span className="count">{count}</span>}
        <span className="kind">{kind ?? 'From the documents'}</span>
      </h3>
      {count > 0 ? children : <p className="empty">{empty}</p>}
    </section>
  );
}

function CopyButton({ label, text }: { label: string; text: () => string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text());
      setState('copied');
    } catch {
      setState('failed');
    }
    setTimeout(() => setState('idle'), 2000);
  };
  return (
    <button type="button" className="secondary" onClick={() => void copy()}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </button>
  );
}
