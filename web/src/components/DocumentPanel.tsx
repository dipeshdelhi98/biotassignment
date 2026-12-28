import { useRef, useState, type DragEvent } from 'react';
import type { DocumentSummary, Health, RejectedUpload } from '@workbench/shared';

interface Props {
  documents: DocumentSummary[];
  selected: ReadonlySet<string>;
  rejected: RejectedUpload[];
  uploading: boolean;
  limits: Health['limits'] | undefined;
  onUpload: (files: File[]) => void;
  onToggle: (id: string) => void;
  onOpen: (document: DocumentSummary) => void;
  onDelete: (document: DocumentSummary) => void;
}

export function DocumentPanel(props: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  const drop = (event: DragEvent): void => {
    event.preventDefault();
    setDragging(false);
    if (!props.uploading) props.onUpload([...event.dataTransfer.files]);
  };

  return (
    <aside className="documents">
      <h2>Documents</h2>
      <div
        className={dragging ? 'dropzone dragging' : 'dropzone'}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={drop}
      >
        <input
          ref={input}
          type="file"
          multiple
          hidden
          data-testid="file-input"
          onChange={(e) => {
            props.onUpload([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        <button type="button" className="secondary" disabled={props.uploading} onClick={() => input.current?.click()}>
          {props.uploading ? 'Reading files…' : 'Add files'}
        </button>
        <p>
          or drop them here. PDF, TXT, MD, CSV, PNG or JPG
          {props.limits && `, up to ${props.limits.maxFileMb} MB each`}.
        </p>
      </div>

      {props.rejected.length > 0 && (
        <ul className="rejected" role="alert">
          {props.rejected.map((r, i) => (
            <li key={i}>
              <strong>{r.name}</strong> {r.message}
            </li>
          ))}
        </ul>
      )}

      <ul className="document-list">
        {props.documents.map((d) => (
          <li key={d.id}>
            <input
              type="checkbox"
              id={`doc-${d.id}`}
              checked={props.selected.has(d.id)}
              onChange={() => props.onToggle(d.id)}
            />
            <div>
              <label htmlFor={`doc-${d.id}`}>{d.name}</label>
              <p>
                {d.format.toUpperCase()}, {d.charCount.toLocaleString()} characters
              </p>
              {d.warnings.map((w) => (
                <p key={w} className="warning">
                  {w}
                </p>
              ))}
              <button type="button" className="link" onClick={() => props.onOpen(d)}>
                View text
              </button>
              <button type="button" className="link" aria-label={`Delete ${d.name}`} onClick={() => props.onDelete(d)}>
                Delete
              </button>
            </div>
          </li>
        ))}
      </ul>
      {props.documents.length === 0 && <p className="empty">No documents yet. Add two or more to compare them.</p>}
    </aside>
  );
}
