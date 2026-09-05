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
    try { const body = textSchema.parse(req.body); res.status(201).json(await ingest.ingest({ sourceType: 'text', ...body })); } catch (error) { next(error); }
  });
  router.post('/url', async (req, res, next) => {
    try {
      const { url } = urlSchema.parse(req.body); const canonical = normalizedUrl(url); const parsed = await parseUrl(canonical);
      res.status(201).json(await ingest.ingest({ sourceType: 'url', source: canonical, url: canonical, title: parsed.title, content: parsed.content, documentId: sha256(canonical) }));
    } catch (error) { next(error); }
  });
  router.post('/file', upload.single('file'), async (req, res, next) => {
    try {
      if (!req.file) throw new Error('A multipart file field named "file" is required');
      const name = req.file.originalname; const extension = name.slice(name.lastIndexOf('.')).toLowerCase();
      if (!['.md', '.txt'].includes(extension)) throw new Error('Only .md and .txt files are supported');
      res.status(201).json(await ingest.ingest({ sourceType: 'file', source: name, title: name, content: req.file.buffer.toString('utf8') }));
    } catch (error) { next(error); }
  });
  return router;
}
