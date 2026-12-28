import type {
  Analysis,
  AnalysisSummary,
  ApiError,
  DocumentSummary,
  Health,
  Segment,
  UploadResponse,
} from '@workbench/shared';

async function request<T>(path: string, init?: RequestInit, alsoOk: number[] = []): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, init);
  } catch {
    throw new Error('The server could not be reached. Check that it is running.');
  }
  if (!response.ok && !alsoOk.includes(response.status)) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error.message ?? `The server returned an error (${response.status}).`);
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export const api = {
  health: () => request<Health>('/health'),
  documents: () => request<DocumentSummary[]>('/documents'),
  segments: (id: string) => request<Segment[]>(`/documents/${id}/segments`),
  deleteDocument: (id: string) => request<void>(`/documents/${id}`, { method: 'DELETE' }),
  upload: (files: File[]) => {
    const body = new FormData();
    for (const file of files) body.append('files', file);
    // 422 means every file was rejected; the body still explains each one.
    return request<UploadResponse>('/documents', { method: 'POST', body }, [422]);
  },
  analyses: () => request<AnalysisSummary[]>('/analyses'),
  analysis: (id: string) => request<Analysis>(`/analyses/${id}`),
  analyse: (instruction: string, documentIds: string[]) =>
    request<Analysis>('/analyses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ instruction, documentIds }),
    }),
};

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Something went wrong.';
