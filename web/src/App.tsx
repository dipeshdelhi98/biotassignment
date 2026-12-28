import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { Analysis, AnalysisSummary, DocumentSummary, Health, RejectedUpload } from '@workbench/shared';
import { api, messageOf } from './api.ts';
import { DocumentPanel } from './components/DocumentPanel.tsx';
import { Results } from './components/Results.tsx';
import { SourcePanel, type SourceTarget } from './components/SourcePanel.tsx';

const EXAMPLES = [
  'Identify inconsistencies between the application form and supporting documents.',
  'Compare the financial position of the companies represented in the documents.',
  'Extract key dates, obligations, financial values, and missing information.',
  'Highlight discrepancies in names, addresses, licence details, or revenue figures.',
];

const POLL_MS = 700;

export function App() {
  const [health, setHealth] = useState<Health>();
  const [documents, setDocuments] = useState<DocumentSummary[]>([]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [rejected, setRejected] = useState<RejectedUpload[]>([]);
  const [uploading, setUploading] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [history, setHistory] = useState<AnalysisSummary[]>([]);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [source, setSource] = useState<SourceTarget | null>(null);
  const [error, setError] = useState<string | null>(null);

  const running = analysis?.status === 'running';

  const attempt = useCallback(async (work: () => Promise<void>): Promise<void> => {
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    void attempt(async () => {
      const [h, d, a] = await Promise.all([api.health(), api.documents(), api.analyses()]);
      setHealth(h);
      setDocuments(d);
      setSelected(new Set(d.map((x) => x.id)));
      setHistory(a);
    });
  }, [attempt]);

  useEffect(() => {
    if (analysis?.status !== 'running') return;
    const timer = setTimeout(() => {
      void attempt(async () => {
        const next = await api.analysis(analysis.id);
        // Ignore a late answer if the user has opened another analysis meanwhile.
        setAnalysis((current) => (current?.id === next.id ? next : current));
        if (next.status !== 'running') setHistory(await api.analyses());
      });
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [analysis, attempt]);

  const upload = (files: File[]): void => {
    if (files.length === 0) return;
    setUploading(true);
    setRejected([]);
    void attempt(async () => {
      const result = await api.upload(files);
      setRejected(result.rejected);
      setDocuments((current) => [...current, ...result.accepted]);
      setSelected((current) => new Set([...current, ...result.accepted.map((d) => d.id)]));
    }).finally(() => setUploading(false));
  };

  const toggle = (id: string): void =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const remove = (document: DocumentSummary): void => {
    if (!window.confirm(`Delete ${document.name}? Analyses that used it are deleted too.`)) return;
    void attempt(async () => {
      await api.deleteDocument(document.id);
      setDocuments((current) => current.filter((d) => d.id !== document.id));
      setSelected((current) => new Set([...current].filter((id) => id !== document.id)));
      setAnalysis((current) => (current?.documents.some((d) => d.id === document.id) ? null : current));
      setSource((current) => (current?.documentId === document.id ? null : current));
      setHistory(await api.analyses());
    });
  };

  const analyse = (event: FormEvent): void => {
    event.preventDefault();
    setSource(null);
    void attempt(async () => {
      // Keep the order shown on the page, so D1 is the first ticked document.
      const ids = documents.filter((d) => selected.has(d.id)).map((d) => d.id);
      setAnalysis(await api.analyse(instruction, ids));
    });
  };

  const openAnalysis = (id: string): void => {
    setSource(null);
    void attempt(async () => setAnalysis(await api.analysis(id)));
  };

  const closeSource = useCallback(() => setSource(null), []);

  return (
    <div className={source ? 'app with-source' : 'app'}>
      <header className="app-header">
        <h1>Document Workbench</h1>
        {health && (
          <p>{health.provider === 'mock' ? 'Offline mock analysis (no LLM)' : `Model: ${health.provider.replace(/^.*:/, '')}`}</p>
        )}
      </header>

      <DocumentPanel
        documents={documents}
        selected={selected}
        rejected={rejected}
        uploading={uploading}
        limits={health?.limits}
        onUpload={upload}
        onToggle={toggle}
        onOpen={(d) => setSource({ documentId: d.id, name: d.name })}
        onDelete={remove}
      />

      <main>
        <form onSubmit={analyse}>
          <label htmlFor="instruction">What should be analysed?</label>
          <textarea
            id="instruction"
            rows={2}
            maxLength={2000}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            placeholder="For example: compare the revenue stated in each document."
          />
          <div className="examples">
            {EXAMPLES.map((example) => (
              <button key={example} type="button" className="example" onClick={() => setInstruction(example)}>
                {example}
              </button>
            ))}
          </div>
          <div className="actions">
            <button type="submit" className="primary" disabled={running || selected.size === 0 || instruction.trim().length < 5}>
              {running ? 'Analysing…' : `Analyse ${selected.size} document${selected.size === 1 ? '' : 's'}`}
            </button>
            {history.length > 0 && (
              <select
                aria-label="Previous analyses"
                value={history.some((h) => h.id === analysis?.id) ? analysis?.id : ''}
                onChange={(e) => openAnalysis(e.target.value)}
              >
                <option value="" disabled>
                  Previous analyses
                </option>
                {history.map((h) => (
                  <option key={h.id} value={h.id}>
                    {new Date(h.createdAt).toLocaleString()}: {h.instruction.slice(0, 60)}
                  </option>
                ))}
              </select>
            )}
          </div>
        </form>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {running && (
          <p className="progress" role="status">
            Reading each document, then comparing the verified facts…
          </p>
        )}
        {analysis?.status === 'failed' && (
          <p className="error" role="alert">
            {analysis.error}
          </p>
        )}
        {analysis?.result && (
          <Results
            analysis={analysis}
            result={analysis.result}
            onCite={(e) =>
              setSource({
                documentId: e.documentId,
                name: analysis.documents.find((d) => d.id === e.documentId)?.name ?? '',
                segmentId: e.segmentId,
                quote: e.quote,
              })
            }
          />
        )}
        {!analysis && !error && (
          <p className="empty intro">
            Results appear here. Each finding links to the passage that supports it.
          </p>
        )}
      </main>

      {source && <SourcePanel target={source} onClose={closeSource} />}
    </div>
  );
}
