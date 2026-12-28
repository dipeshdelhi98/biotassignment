import { existsSync } from 'node:fs';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import multer from 'multer';
import { z } from 'zod';
import type { ApiError, Health } from '@workbench/shared';
import { runAnalysis } from './analysis/pipeline.ts';
import { ProviderError, type AnalysisProvider } from './analysis/provider.ts';
import { AnalysisRepository } from './analysis/repository.ts';
import type { Config } from './config.ts';
import type { Database } from './db.ts';
import { ingestFiles } from './documents/ingest.ts';
import { DocumentRepository } from './documents/repository.ts';
import { HttpError } from './errors.ts';

const AnalysisRequest = z.object({
  instruction: z.string().trim().min(5, 'Describe the analysis in at least 5 characters.').max(2000),
  documentIds: z
    .array(z.uuid())
    .min(1, 'Select at least one document.')
    .max(20)
    .refine((ids) => new Set(ids).size === ids.length, 'Each document can be selected once.'),
});

export function createApp(config: Config, db: Database, provider: AnalysisProvider): Express {
  const documents = new DocumentRepository(db);
  const analyses = new AnalysisRepository(db);
  analyses.failInterrupted();

  const upload = multer({
    // Originals stay in memory and are dropped after extraction; nothing is written to disk.
    storage: multer.memoryStorage(),
    limits: { fileSize: Math.floor(config.maxFileMb * 1024 * 1024), files: config.maxFiles, fields: 0 },
    defParamCharset: 'utf8',
  });
  const costly = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: () => {
      throw new HttpError(429, 'RATE_LIMITED', 'Too many requests. Wait a minute and try again.');
    },
  });

  const app = express();
  app.use(helmet());
  app.use('/api', rejectForeignOrigins(config.allowedOrigins));
  app.use(express.json({ limit: '50kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      provider: provider.name,
      limits: { maxFileMb: config.maxFileMb, maxFiles: config.maxFiles },
    } satisfies Health);
  });

  app.get('/api/documents', (_req, res) => {
    res.json(documents.list());
  });

  app.post('/api/documents', costly, upload.array('files'), async (req, res) => {
    const files = req.files as Express.Multer.File[] | undefined;
    if (!files?.length) throw new HttpError(400, 'NO_FILES', 'Choose at least one file.');
    const result = await ingestFiles(files, documents, config.maxDocumentChars);
    res.status(result.accepted.length > 0 ? 201 : 422).json(result);
  });

  app.get('/api/documents/:id/segments', (req, res) => {
    if (!documents.get(req.params.id)) throw notFound('Document');
    res.json(documents.segments(req.params.id));
  });

  app.delete('/api/documents/:id', (req, res) => {
    if (!documents.delete(req.params.id)) throw notFound('Document');
    res.status(204).end();
  });

  app.get('/api/analyses', (_req, res) => {
    res.json(analyses.list());
  });

  app.get('/api/analyses/:id', (req, res) => {
    const analysis = analyses.get(req.params.id);
    if (!analysis) throw notFound('Analysis');
    res.json(analysis);
  });

  app.post('/api/analyses', costly, (req, res) => {
    const { instruction, documentIds } = AnalysisRequest.parse(req.body);
    const sources = documentIds.map((id) => {
      const document = documents.get(id);
      if (!document) throw notFound('Document');
      return { document, segments: documents.segments(id) };
    });
    const id = analyses.create(instruction, provider.name, documentIds);
    // LLM calls can outlast an HTTP request, so the client polls for the result.
    void runAnalysis(provider, instruction, sources)
      .then((result) => analyses.complete(id, result))
      .catch((error: unknown) => {
        const expected = error instanceof ProviderError;
        if (!expected || error.cause) console.error(`Analysis ${id} failed`, error);
        analyses.fail(id, expected ? error.message : 'The analysis failed unexpectedly.');
      });
    res.status(202).json(analyses.get(id));
  });

  app.use('/api', () => {
    throw notFound('Route');
  });
  if (existsSync(config.webDist)) app.use(express.static(config.webDist));
  app.use(handleErrors(config));
  return app;
}

const notFound = (what: string): HttpError => new HttpError(404, 'NOT_FOUND', `${what} not found.`);

/** Multipart posts skip CORS preflight, so other sites are refused explicitly. */
function rejectForeignOrigins(allowed: string[]): RequestHandler {
  return (req, _res, next) => {
    const origin = req.get('origin');
    if (origin && !allowed.includes(origin) && !['GET', 'HEAD'].includes(req.method)) {
      throw new HttpError(403, 'FORBIDDEN_ORIGIN', 'Requests from this origin are not allowed.');
    }
    next();
  };
}

function handleErrors(config: Config): ErrorRequestHandler {
  return (error: unknown, _req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    const { status, code, message } = describeError(error, config);
    if (status === 500) console.error(error);
    res.status(status).json({ error: { code, message } } satisfies ApiError);
  };
}

function describeError(error: unknown, config: Config): Pick<HttpError, 'status' | 'code' | 'message'> {
  if (error instanceof HttpError) return error;
  if (error instanceof z.ZodError) {
    return { status: 400, code: 'INVALID_REQUEST', message: error.issues[0]?.message ?? 'Invalid request.' };
  }
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return { status: 413, code: 'TOO_LARGE', message: `Each file must be ${config.maxFileMb} MB or smaller.` };
    }
    return { status: 400, code: 'INVALID_UPLOAD', message: `Upload up to ${config.maxFiles} files at a time.` };
  }
  // body-parser errors carry a 4xx status
  if (error instanceof Error && 'status' in error && typeof error.status === 'number' && error.status < 500) {
    return { status: error.status, code: 'INVALID_REQUEST', message: 'The request could not be read.' };
  }
  return { status: 500, code: 'INTERNAL', message: 'Something went wrong on the server.' };
}
