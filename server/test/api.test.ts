import type { Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Analysis, AnalysisSummary, Segment, UploadResponse } from '@workbench/shared';
import { MockProvider } from '../src/analysis/mockProvider.ts';
import { checkEvidence } from '../src/analysis/verify.ts';
import { closeOcr } from '../src/documents/extract.ts';
import { samplePath, testApp } from './helpers.ts';

async function analyse(app: Express, instruction: string, documentIds: string[]): Promise<Analysis> {
  const started = await request(app).post('/api/analyses').send({ instruction, documentIds }).expect(202);
  const { id } = started.body as AnalysisSummary;
  return vi.waitFor(async () => {
    const { body } = await request(app).get(`/api/analyses/${id}`).expect(200);
    expect((body as Analysis).status).not.toBe('running');
    return body as Analysis;
  });
}

describe('upload to analysis', () => {
  const app = testApp(new MockProvider());
  const ids: Record<string, string> = {};
  let upload: UploadResponse;

  beforeAll(async () => {
    const files = [
      '01-application-form.pdf',
      '02-trade-licence-scan.png',
      '03-financial-statement.csv',
      '04-facility-agreement.pdf',
      '05-calder-ridge-profile.txt',
      'invalid/damaged.pdf',
      'invalid/unsupported.zip',
    ];
    const req = request(app).post('/api/documents');
    for (const file of files) req.attach('files', samplePath(file));
    upload = (await req.expect(201)).body as UploadResponse;
    for (const d of upload.accepted) ids[d.name.slice(0, 2)] = d.id;
  }, 30_000);
  afterAll(closeOcr);

  it('accepts good files and explains each rejected one', () => {
    expect(upload.accepted.map((d) => d.format)).toEqual(['pdf', 'image', 'csv', 'pdf', 'text']);
    expect(upload.rejected.map((r) => [r.name, r.code])).toEqual([
      ['damaged.pdf', 'UNREADABLE'],
      ['unsupported.zip', 'UNSUPPORTED_TYPE'],
    ]);
  });

  it('finds the planted inconsistencies and traces every fact to its source', async () => {
    const { result, documents } = await analyse(
      app,
      'Identify inconsistencies between the application form and supporting documents.',
      [ids['01']!, ids['02']!, ids['03']!, ids['04']!],
    );
    expect(result!.discrepancies.map((d) => d.title.replace(' differs between documents', '')).sort()).toEqual([
      'Company name',
      'Facility amount',
      'Licence expiry',
      'Licence number',
      'Registered address',
      'Revenue',
    ]);
    const revenue = result!.discrepancies.find((d) => d.title.startsWith('Revenue'))!;
    const cited = revenue.factIds.map((id) => result!.facts.find((f) => f.id === id)!);
    expect(cited.map((f) => [f.value, f.locator])).toEqual([
      ['GBP 4,850,000', 'Page 2'],
      ['4,310,000', 'Rows 2-7'],
    ]);
    // The CSV repeats the number under two year columns; it still matches the other documents.
    expect(result!.comparison.find((r) => r.label === 'Registration number')?.status).toBe('match');
    expect(result!.gaps.map((g) => g.label).sort()).toEqual(['Guarantor', 'Tax reference']);

    const segments = new Map<string, Segment>();
    for (const { id } of documents) {
      const { body } = await request(app).get(`/api/documents/${id}/segments`);
      for (const s of body as Segment[]) segments.set(s.id, s);
    }
    for (const f of result!.facts) {
      expect(segments.get(f.segmentId)!.documentId).toBe(f.documentId);
      expect(checkEvidence(segments.get(f.segmentId)!.text, f.quote, f.value)).toBeNull();
    }
  });

  it('compares different companies without calling the differences conflicts', async () => {
    const { result } = await analyse(app, 'Compare the financial position of the companies.', [ids['03']!, ids['05']!]);
    expect(result!.discrepancies).toEqual([]);
    expect(result!.comparison.find((r) => r.label === 'Revenue (FY2025)')?.status).toBe('different');
    expect(result!.missing).toMatchObject([{ documentId: ids['05'], item: 'Total liabilities' }]);
  });

  it('extracts dates and obligations', async () => {
    const { result } = await analyse(app, 'Extract key dates and obligations.', [ids['04']!]);
    expect(result!.facts.filter((f) => f.category === 'obligation')).toHaveLength(3);
    expect(result!.facts.map((f) => f.value)).toContain('30 November 2029');
  });

  it('refuses duplicates and removes dependent analyses with a document', async () => {
    const again = await request(app).post('/api/documents').attach('files', samplePath('05-calder-ridge-profile.txt'));
    expect(again.status).toBe(422);
    expect((again.body as UploadResponse).rejected[0]?.code).toBe('DUPLICATE');
    await request(app).delete(`/api/documents/${ids['05']}`).expect(204);
    const { body } = await request(app).get('/api/analyses');
    expect((body as AnalysisSummary[]).some((a) => a.documents.some((d) => d.id === ids['05']))).toBe(false);
    expect(body).toHaveLength(2);
  });
});

describe('request handling', () => {
  it('validates input', async () => {
    const app = testApp(new MockProvider(), { MAX_FILE_MB: '0.001' });
    await request(app).post('/api/analyses').send({ instruction: 'hi', documentIds: [] }).expect(400);
    await request(app).post('/api/analyses').set('content-type', 'application/json').send('{bad').expect(400);
    await request(app)
      .post('/api/analyses')
      .send({ instruction: 'Compare everything', documentIds: [crypto.randomUUID()] })
      .expect(404);
    await request(app).post('/api/documents').expect(400);
    const big = await request(app).post('/api/documents').attach('files', Buffer.alloc(5000, 'a'), 'big.txt');
    expect([big.status, big.body.error.code]).toEqual([413, 'TOO_LARGE']);
  });

  it('refuses state changes from other sites', async () => {
    const app = testApp(new MockProvider());
    await request(app).post('/api/documents').set('origin', 'https://evil.example').expect(403);
  });

  it('records provider failures without leaking internals', async () => {
    const provider = new MockProvider();
    provider.extract = async () => {
      throw new Error('secret stack detail');
    };
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = testApp(provider);
    const { body } = await request(app).post('/api/documents').attach('files', Buffer.from('Revenue: 5'), 'a.txt');
    const analysis = await analyse(app, 'Compare revenue', [(body as UploadResponse).accepted[0]!.id]);
    expect([analysis.status, analysis.error]).toEqual(['failed', 'The analysis failed unexpectedly.']);
    log.mockRestore();
  });
});
