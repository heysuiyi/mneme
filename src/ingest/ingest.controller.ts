import { sendResult } from '../http/result.js';
import { AppError } from '../http/errors.js';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { IngestService } from './ingest.service.js';
import { normalizedUrl, sha256 } from './ingest.service.js';
import { parseUrl } from './parsers/url.parser.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const textSchema = z.object({ title: z.string().trim().min(1).optional(), content: z.string().min(1), source: z.string().trim().min(1).default('manual') });
const urlSchema = z.object({ url: z.string().url() });

export function ingestRouter(ingest: IngestService): Router {
  const router = Router();
  router.post('/text', async (req, res, next) => {
    try { const body = textSchema.parse(req.body); sendResult(res, await ingest.ingest({ sourceType: 'text', ...body }), 201); } catch (error) { next(error); }
  });
  router.post('/url', async (req, res, next) => {
    try {
      const { url } = urlSchema.parse(req.body); const canonical = normalizedUrl(url); const parsed = await parseUrl(canonical);
      sendResult(res, await ingest.ingest({ sourceType: 'url', source: canonical, url: canonical, title: parsed.title, content: parsed.content, documentId: sha256(canonical) }), 201);
    } catch (error) { next(error); }
  });
  router.post('/file', (req, res, next) => {
    upload.single('file')(req, res, (error: unknown) => {
      if (!error) { next(); return; }
      next(error instanceof multer.MulterError ? error : new AppError('FILE_UPLOAD_INVALID', { cause: error }));
    });
  }, async (req, res, next) => {
    try {
      if (!req.file) throw new AppError('FILE_REQUIRED');
      const name = req.file.originalname; const extension = name.slice(name.lastIndexOf('.')).toLowerCase();
      if (!['.md', '.txt'].includes(extension)) throw new AppError('FILE_TYPE_UNSUPPORTED');
      sendResult(res, await ingest.ingest({ sourceType: 'file', source: name, title: name, content: req.file.buffer.toString('utf8') }), 201);
    } catch (error) { next(error); }
  });
  return router;
}
