import { useEffect, useRef, useState } from 'react';
import type { Segment } from '@workbench/shared';
import { api, messageOf } from '../api.ts';
import { findQuote } from '../evidence.ts';

export interface SourceTarget {
  documentId: string;
  name: string;
  segmentId?: string;
  quote?: string;
}

export function SourcePanel({ target, onClose }: { target: SourceTarget; onClose: () => void }) {
  const [segments, setSegments] = useState<Segment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const cited = useRef<HTMLElement>(null);

  useEffect(() => {
    let current = true;
    setError(null);
    api
      .segments(target.documentId)
      .then((loaded) => current && setSegments(loaded))
      .catch((e: unknown) => current && setError(messageOf(e)));
    return () => {
      current = false;
    };
  }, [target.documentId]);

  useEffect(() => {
    cited.current?.scrollIntoView({ block: 'center' });
  }, [segments, target]);

  useEffect(() => {
    const close = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [onClose]);

  return (
    <aside className="source" aria-label="Source text">
      <header>
        <div>
          <h2>{target.name}</h2>
          <p>{target.quote ? 'The cited passage is highlighted.' : 'Text as extracted.'}</p>
        </div>
        <button type="button" className="secondary" onClick={onClose}>
          Close
        </button>
      </header>
      {error && <p className="error">{error}</p>}
      {segments
        .filter((s) => s.documentId === target.documentId)
        .map((segment) => {
          const range =
            segment.id === target.segmentId && target.quote ? findQuote(segment.text, target.quote) : null;
          return (
            <section key={segment.id}>
              <h3>{segment.locator}</h3>
              <pre>
                {range ? (
                  <>
                    {segment.text.slice(0, range[0])}
                    <mark ref={cited}>{segment.text.slice(...range)}</mark>
                    {segment.text.slice(range[1])}
                  </>
                ) : (
                  segment.text
                )}
              </pre>
            </section>
          );
        })}
    </aside>
  );
}
