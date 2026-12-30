import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  checkRateLimit,
  extractBearerToken,
  extractMediaToken,
  getClientIp,
  noStoreMiddleware,
  signSessionToken,
  verifySessionToken,
} from './server/auth';
import {
  assertSafeHost,
  fetchProductViewLive,
  fetchTikTokVideoLive,
} from './server/live-fetch';
import {
  isAllowedLocalImagePath,
  isAllowedMediaCdnUrl,
  sanitizeDownloadFilename,
  upgradeToOriginalImageUrl,
} from './src/lib/media-parsers';
import {
  addHistoryEntry,
  authenticateAdmin,
  authenticateMember,
  bootstrapAdminCredential,
  buildSessionUser,
  clearFinishedEnrichJobs,
  clearHistory,
  commitPromptImportBatch,
  createCategoryNode,
  createClientKey,
  createCollection,
  createPromptRuns,
  createPromptTemplate,
  createServiceRequest,
  deleteCatalogItem,
  deleteCategoryNode,
  deleteClientKey,
  deleteCollection,
  duplicatePromptTemplate,
  getEnrichQueueSnapshot,
  getPromptGeneratorState,
  getPublicSummary,
  deleteHistoryEntry,
  exportFullBackup,
  getAdminOverview,
  getAdminSetupState,
  getStore,
  getWorkspaceSnapshot,
  importCategorySourceUrlsCsv,
  isTokenVersionValid,
  regenerateClientKey,
  removeSavedItem,
  restoreCatalogBackup,
  rollbackPromptBatch,
  runCatalogImport,
  syncBus,
  updateCategoryNode,
  updateCategoryPromptMeta,
  updateClientKey,
  updatePromptGeneratorSettings,
  updatePromptRunStatus,
  updatePromptTemplate,
  updateServiceRequest,
  updateSettings,
  upsertSavedItem,
} from './server/store';
import type { AuthSessionUser, ImportSection, PromptDataType, SyncEventPayload } from './src/types';

declare global {
  namespace Express {
    interface Request {
      authUser?: AuthSessionUser;
    }
  }
}

function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ ok: false, code: 'SESSION_INVALID', error: 'Sesi login diperlukan.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || !isTokenVersionValid(payload.role, payload.sub, payload.tv)) {
    res.status(401).json({ ok: false, error: 'Sesi tidak valid atau telah dicabut.', code: 'SESSION_INVALID' });
    return;
  }
  const user = buildSessionUser(payload.role, payload.sub);
  if (!user) {
    res.status(401).json({ ok: false, error: 'Akun tidak aktif.', code: 'SESSION_INVALID' });
    return;
  }
  req.authUser = user;
  next();
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  requireAuth(req, res, () => {
    if (req.authUser?.role !== 'admin') {
      res.status(403).json({ ok: false, error: 'Akses khusus Administrator Studio.' });
      return;
    }
    next();
  });
}

function requireMediaAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractMediaToken(req);
  if (!token) {
    res.status(401).json({ ok: false, code: 'SESSION_INVALID', error: 'Sesi login diperlukan untuk mengakses media.' });
    return;
  }
  const payload = verifySessionToken(token);
  if (!payload || !isTokenVersionValid(payload.role, payload.sub, payload.tv)) {
    res.status(401).json({ ok: false, code: 'SESSION_INVALID', error: 'Sesi tidak valid atau telah dicabut.' });
    return;
  }
  const user = buildSessionUser(payload.role, payload.sub);
  if (!user) {
    res.status(401).json({ ok: false, code: 'SESSION_INVALID', error: 'Akun tidak aktif.' });
    return;
  }
  req.authUser = user;
  next();
}

async function fetchAllowlistedMediaWithRedirects(
  startUrl: string,
  extraHeaders: Record<string, string>,
  timeoutMs = 15_000
): Promise<{ response: globalThis.Response; finalUrl: string }> {
  let currentUrl = startUrl;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedMediaCdnUrl(currentUrl)) {
      throw new Error('DISALLOWED_MEDIA_HOST');
    }
    await assertSafeHost(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: globalThis.Response;
    try {
      response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          ...extraHeaders,
        },
      });
    } finally {
      clearTimeout(timer);
    }
    if (response.status >= 300 && response.status < 400 && response.headers.get('location')) {
      currentUrl = new URL(response.headers.get('location')!, currentUrl).toString();
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw new Error('TOO_MANY_REDIRECTS');
}

async function startServer() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '5mb' }));

  // Ensure store is initialized on boot
  getStore();

  // ---------- HEALTH ----------
  app.get('/api/health', (_req, res) => {
    const s = getStore();
    res.json({ ok: true, syncVersion: s.syncVersion, backend: 'json-store' });
  });

  app.get('/api/public/summary', noStoreMiddleware, (_req, res) => {
    res.json(getPublicSummary());
  });

  // ---------- AUTH ----------
  const authRouter = express.Router();
  authRouter.use(noStoreMiddleware);

  authRouter.get('/session-config', (_req, res) => {
    const setup = getAdminSetupState();
    res.json({ ok: true, ...setup, storageBackend: 'json-store' });
  });

  authRouter.post('/admin-bootstrap', (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`bootstrap:${ip}`, 10, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ ok: false, error: `Terlalu banyak percobaan. Coba lagi dalam ${limit.retryAfterSeconds} detik.` });
      return;
    }
    const password = String(req.body?.adminKey ?? '');
    const result = bootstrapAdminCredential(password);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    const authRes = authenticateAdmin(password);
    const token = signSessionToken('admin', 'admin', authRes.tokenVersion);
    const user = buildSessionUser('admin', 'admin');
    res.json({ ok: true, token, user });
  });

  authRouter.post('/login', (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`login:${ip}`, 25, 60_000);
    if (!limit.allowed) {
      res.status(429).json({ ok: false, error: `Terlalu banyak percobaan. Coba lagi dalam ${limit.retryAfterSeconds} detik.` });
      return;
    }

    const secretKey = String(req.body?.secretKey ?? '').trim();
    const mode = req.body?.mode === 'admin' ? 'admin' : 'member';

    if (mode === 'admin') {
      const check = authenticateAdmin(secretKey);
      if (!check.ok) {
        res.status(401).json({ ok: false, error: check.error });
        return;
      }
      const token = signSessionToken('admin', 'admin', check.tokenVersion);
      const user = buildSessionUser('admin', 'admin');
      res.json({ ok: true, token, user });
      return;
    }

    const check = authenticateMember(secretKey);
    if (!check.ok || !check.user) {
      res.status(401).json({ ok: false, error: check.error });
      return;
    }
    const token = signSessionToken(check.user.id, 'member', check.user.tokenVersion);
    const user = buildSessionUser('member', check.user.id);
    res.json({ ok: true, token, user });
  });

  authRouter.get('/me', requireAuth, (req, res) => {
    res.json({ ok: true, user: req.authUser });
  });

  authRouter.post('/logout', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter);

  // ---------- WORKSPACE ----------
  const wsRouter = express.Router();
  wsRouter.use(noStoreMiddleware, requireAuth);

  wsRouter.get('/data', (req, res) => {
    const user = req.authUser!;
    res.json({ ok: true, user, ...getWorkspaceSnapshot(user.id, user.role) });
  });

  wsRouter.post('/collections', (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const description = String(req.body?.description ?? '').trim();
    if (!name) {
      res.status(400).json({ ok: false, error: 'Nama folder koleksi wajib diisi.' });
      return;
    }
    const folder = createCollection(req.authUser!.id, name, description);
    res.json({ ok: true, folder });
  });

  wsRouter.delete('/collections/:id', (req, res) => {
    const removed = deleteCollection(req.authUser!.id, req.params.id);
    if (!removed) {
      res.status(400).json({ ok: false, error: 'Folder tidak dapat dihapus.' });
      return;
    }
    res.json({ ok: true });
  });

  wsRouter.post('/saved', (req, res) => {
    const item = req.body?.item;
    if (!item || !item.id || !item.title || !item.type) {
      res.status(400).json({ ok: false, error: 'Data item simpan tidak lengkap.' });
      return;
    }
    const savedItems = upsertSavedItem(req.authUser!.id, item);
    res.json({ ok: true, savedItems });
  });

  wsRouter.delete('/saved/:id', (req, res) => {
    const savedItems = removeSavedItem(req.authUser!.id, req.params.id);
    res.json({ ok: true, savedItems });
  });

  wsRouter.post('/history', (req, res) => {
    const entry = req.body?.entry;
    if (!entry || !entry.id || !entry.title) {
      res.status(400).json({ ok: false, error: 'Data riwayat tidak lengkap.' });
      return;
    }
    const history = addHistoryEntry(req.authUser!.id, entry);
    res.json({ ok: true, history });
  });

  wsRouter.delete('/history/:id', (req, res) => {
    const history = deleteHistoryEntry(req.authUser!.id, req.params.id);
    res.json({ ok: true, history });
  });

  wsRouter.delete('/history', (req, res) => {
    clearHistory(req.authUser!.id);
    res.json({ ok: true });
  });

  app.use('/api/workspace', wsRouter);

  // ---------- REQUESTS ----------
  app.post('/api/requests', noStoreMiddleware, requireAuth, (req, res) => {
    const title = String(req.body?.title ?? '').trim();
    const service = String(req.body?.service ?? 'Konten Trending').trim();
    const rawPriority = String(req.body?.priority ?? 'Normal');
    const priority = rawPriority === 'Urgent' ? 'Urgent' : rawPriority === 'Prioritas' ? 'Prioritas' : 'Normal';
    const notes = typeof req.body?.notes === 'string' ? req.body.notes : undefined;

    if (!title) {
      res.status(400).json({ ok: false, error: 'Judul request wajib diisi.' });
      return;
    }
    const result = createServiceRequest(req.authUser!.id, req.authUser!.name, { title, service, priority, notes });
    if (!result.ok) {
      res.status(429).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, request: result.request });
  });

  // ---------- LIVE PRODUCT VIEW ----------
  app.post('/api/product-view', noStoreMiddleware, requireAuth, async (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`pv:${ip}`, 30, 60_000);
    if (!limit.allowed) {
      res.status(429).json({
        ok: false,
        code: 'ACCESS_RESTRICTED',
        error: `Terlalu banyak permintaan. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }
    const query = String(req.body?.query ?? '').trim();
    const result = await fetchProductViewLive(query);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, error: result.error });
      return;
    }
    res.json({ ok: true, data: result.data });
  });

  app.get('/api/product-view/download-image', requireMediaAuth, async (req, res) => {
    const rawUrl = String(req.query.url ?? '').trim();
    const format = req.query.format === 'png' ? 'png' : 'jpeg';
    const filename = sanitizeDownloadFilename(
      String(req.query.filename ?? `produk-hd.${format === 'png' ? 'png' : 'jpg'}`)
    );

    if (!rawUrl) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', error: 'Parameter URL gambar wajib diisi.' });
      return;
    }

    // Safe local curated asset support (/images/...) with strict path confinement
    if (rawUrl.startsWith('/images/')) {
      if (!isAllowedLocalImagePath(rawUrl)) {
        res.status(400).json({ ok: false, code: 'INVALID_INPUT', error: 'Path gambar lokal tidak valid.' });
        return;
      }
      const baseDir = path.resolve(process.cwd(), 'public', 'images');
      const resolved = path.resolve(baseDir, rawUrl.slice('/images/'.length));
      if (!resolved.startsWith(baseDir + path.sep) || !fs.existsSync(resolved)) {
        res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'File gambar lokal tidak ditemukan.' });
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
      res.setHeader('Content-Type', mime);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      fs.createReadStream(resolved).pipe(res);
      return;
    }

    if (!isAllowedMediaCdnUrl(rawUrl)) {
      res.status(400).json({ ok: false, code: 'DISALLOWED_DOMAIN', error: 'Host gambar tidak diizinkan.' });
      return;
    }

    const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
    const upgraded = upgradeToOriginalImageUrl(rawUrl, format);
    const candidates = upgraded !== rawUrl && isAllowedMediaCdnUrl(upgraded) ? [upgraded, rawUrl] : [rawUrl];

    for (const candidate of candidates) {
      try {
        const { response } = await fetchAllowlistedMediaWithRedirects(candidate, {
          Accept: 'image/*,*/*;q=0.8',
          Referer: 'https://www.tiktok.com/',
        });
        if (!response.ok || !response.body) continue;
        const contentType = (response.headers.get('content-type') || '').toLowerCase();
        if (!contentType.startsWith('image/')) continue;

        const lenHeader = Number(response.headers.get('content-length') || 0);
        if (lenHeader > MAX_IMAGE_BYTES) {
          res.status(413).json({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Ukuran gambar melebihi batas 25 MB.' });
          return;
        }

        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');

        const reader = response.body.getReader();
        let sent = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value) continue;
          sent += value.byteLength;
          if (sent > MAX_IMAGE_BYTES) {
            await reader.cancel();
            res.destroy();
            return;
          }
          res.write(Buffer.from(value));
        }
        res.end();
        return;
      } catch (err) {
        if (err instanceof Error && err.message === 'DISALLOWED_MEDIA_HOST') {
          res.status(400).json({ ok: false, code: 'DISALLOWED_DOMAIN', error: 'Host gambar tidak diizinkan.' });
          return;
        }
      }
    }
    res.status(502).json({ ok: false, code: 'FETCH_FAILED', error: 'Gagal mengunduh gambar HD dari CDN sumber.' });
  });

  // ---------- LIVE TIKTOK VIDEO TOOLS ----------
  app.post('/api/tiktok-tools/resolve', noStoreMiddleware, requireAuth, async (req, res) => {
    const ip = getClientIp(req);
    const limit = checkRateLimit(`tt:${ip}`, 30, 60_000);
    if (!limit.allowed) {
      res.status(429).json({
        ok: false,
        code: 'ACCESS_RESTRICTED',
        error: `Terlalu banyak permintaan. Coba lagi dalam ${limit.retryAfterSeconds} detik.`,
      });
      return;
    }
    const query = String(req.body?.query ?? req.body?.url ?? '').trim();
    const result = await fetchTikTokVideoLive(query);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, code: result.code, error: result.error });
      return;
    }
    res.json({ ok: true, data: result.data });
  });

  app.get('/api/tiktok-tools/download', requireMediaAuth, async (req, res) => {
    const rawUrl = String(req.query.url ?? '').trim();
    const inline = req.query.download === '0' || req.query.inline === '1';
    const filename = sanitizeDownloadFilename(String(req.query.filename ?? 'tiktok-media.mp4'));

    if (!rawUrl) {
      res.status(400).json({ ok: false, code: 'INVALID_INPUT', error: 'Parameter URL media wajib diisi.' });
      return;
    }
    if (!isAllowedMediaCdnUrl(rawUrl)) {
      res.status(400).json({ ok: false, code: 'DISALLOWED_DOMAIN', error: 'Host media tidak diizinkan.' });
      return;
    }

    const MAX_MEDIA_BYTES = 300 * 1024 * 1024;
    const reqHeaders: Record<string, string> = {
      Referer: 'https://www.tiktok.com/',
      Accept: '*/*',
    };
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && /^bytes=\d*-\d*$/.test(rangeHeader)) {
      reqHeaders.Range = rangeHeader;
    }

    try {
      const { response } = await fetchAllowlistedMediaWithRedirects(rawUrl, reqHeaders, 25_000);
      if ((!response.ok && response.status !== 206) || !response.body) {
        res.status(502).json({ ok: false, code: 'FETCH_FAILED', error: 'Gagal mengambil media dari server sumber.' });
        return;
      }

      const contentType = (response.headers.get('content-type') || 'application/octet-stream').toLowerCase();
      const allowedType =
        contentType.startsWith('video/') ||
        contentType.startsWith('audio/') ||
        contentType.startsWith('image/') ||
        contentType === 'application/octet-stream';
      if (!allowedType) {
        res.status(415).json({ ok: false, code: 'INVALID_INPUT', error: 'Tipe file media tidak didukung.' });
        return;
      }

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_MEDIA_BYTES) {
        res.status(413).json({ ok: false, code: 'PAYLOAD_TOO_LARGE', error: 'Ukuran media melebihi batas 300 MB.' });
        return;
      }

      res.status(response.status === 206 ? 206 : 200);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${filename}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Accept-Ranges', 'bytes');
      const contentRange = response.headers.get('content-range');
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (contentLength > 0) res.setHeader('Content-Length', String(contentLength));

      const reader = response.body.getReader();
      let sent = 0;
      req.on('close', () => {
        reader.cancel().catch(() => {});
      });
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        sent += value.byteLength;
        if (sent > MAX_MEDIA_BYTES) {
          await reader.cancel();
          res.destroy();
          return;
        }
        res.write(Buffer.from(value));
      }
      res.end();
    } catch (err) {
      const disallowed = err instanceof Error && err.message === 'DISALLOWED_MEDIA_HOST';
      res.status(disallowed ? 400 : 502).json({
        ok: false,
        code: disallowed ? 'DISALLOWED_DOMAIN' : 'FETCH_FAILED',
        error: disallowed ? 'Host media tidak diizinkan.' : 'Gagal mengakses media sumber.',
      });
    }
  });

  // ---------- REALTIME SYNC STREAM (SSE) ----------
  const syncRouter = express.Router();
  syncRouter.get('/stream', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (payload: SyncEventPayload) => {
      try {
        res.write(`event: sync\ndata: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // connection closed
      }
    };

    const s = getStore();
    send({ type: 'connected', syncVersion: s.syncVersion, timestamp: s.updatedAt });

    const onSync = (event: SyncEventPayload) => {
      if (event.type === 'admin_updated' && req.authUser?.role !== 'admin') return;
      send(event);
    };

    syncBus.on('sync', onSync);
    const keepAlive = setInterval(() => {
      try {
        res.write(`: keepalive ${Date.now()}\n\n`);
      } catch {
        // ignore
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(keepAlive);
      syncBus.off('sync', onSync);
    });
  });
  app.use('/api/sync', syncRouter);

  // ---------- ADMIN API ----------
  const adminRouter = express.Router();
  adminRouter.use(noStoreMiddleware, requireAdmin);

  adminRouter.get('/overview', (req, res) => {
    const rawDays = Number(req.query.days ?? 30);
    const days = rawDays === 7 ? 7 : rawDays === 15 ? 15 : 30;
    res.json({ ok: true, ...getAdminOverview(days) });
  });

  adminRouter.post('/users', (req, res) => {
    const name = String(req.body?.name ?? '').trim();
    const plan = String(req.body?.plan ?? 'Agency Pro').trim();
    const durationDays = Number(req.body?.durationDays ?? 30);
    const customKey = typeof req.body?.customKey === 'string' ? req.body.customKey : undefined;
    const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
    if (!name) {
      res.status(400).json({ ok: false, error: 'Nama client wajib diisi.' });
      return;
    }
    const result = createClientKey({ name, plan, durationDays, customKey, note });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, client: result.client });
  });

  adminRouter.patch('/users/:id', (req, res) => {
    const client = updateClientKey(req.params.id, {
      toggleStatus: Boolean(req.body?.toggleStatus),
      addDays: typeof req.body?.addDays === 'number' ? req.body.addDays : undefined,
      plan: typeof req.body?.plan === 'string' ? req.body.plan : undefined,
      note: typeof req.body?.note === 'string' ? req.body.note : undefined,
    });
    if (!client) {
      res.status(404).json({ ok: false, error: 'Client tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, client });
  });

  adminRouter.post('/users/:id/regenerate-key', (req, res) => {
    const client = regenerateClientKey(req.params.id);
    if (!client) {
      res.status(404).json({ ok: false, error: 'Client tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, client });
  });

  adminRouter.delete('/users/:id', (req, res) => {
    const removed = deleteClientKey(req.params.id);
    if (!removed) {
      res.status(404).json({ ok: false, error: 'Client tidak ditemukan.' });
      return;
    }
    res.json({ ok: true });
  });

  adminRouter.post('/catalog/import', async (req, res) => {
    const sectionRaw = String(req.body?.section ?? '');
    if (sectionRaw !== 'content' && sectionRaw !== 'products' && sectionRaw !== 'keywords') {
      res.status(400).json({ ok: false, error: 'Section katalog tidak valid.' });
      return;
    }
    const rawInput = String(req.body?.rawInput ?? '');
    const dryRun = Boolean(req.body?.dryRun);
    const enrich = Boolean(req.body?.enrich);
    const rawBatch = req.body?.batchCategory;
    const batchCategory =
      rawBatch && typeof rawBatch === 'object'
        ? {
            cat: typeof rawBatch.cat === 'string' ? rawBatch.cat.trim() : undefined,
            subcat: typeof rawBatch.subcat === 'string' ? rawBatch.subcat.trim() : undefined,
          }
        : undefined;
    const rawBatchDate = req.body?.batchDate;
    const batchDate =
      rawBatchDate && typeof rawBatchDate === 'object' && (rawBatchDate.mode === 'single' || rawBatchDate.mode === 'range')
        ? {
            mode: rawBatchDate.mode as 'single' | 'range',
            date: typeof rawBatchDate.date === 'string' ? rawBatchDate.date : undefined,
            fromDate: typeof rawBatchDate.fromDate === 'string' ? rawBatchDate.fromDate : undefined,
            toDate: typeof rawBatchDate.toDate === 'string' ? rawBatchDate.toDate : undefined,
            overwrite: typeof rawBatchDate.overwrite === 'boolean' ? rawBatchDate.overwrite : true,
          }
        : undefined;
    const result = await runCatalogImport({
      section: sectionRaw as ImportSection,
      rawInput,
      dryRun,
      enrich,
      asyncEnrich: req.body?.asyncEnrich !== false,
      batchCategory,
      batchDate,
      actor: req.authUser?.name || 'Admin',
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
  });

  adminRouter.delete('/catalog/:section/:id', (req, res) => {
    const section = req.params.section;
    if (section !== 'content' && section !== 'products' && section !== 'keywords') {
      res.status(400).json({ ok: false, error: 'Section tidak valid.' });
      return;
    }
    const ok = deleteCatalogItem(section, req.params.id);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Item tidak ditemukan.' });
      return;
    }
    res.json({ ok: true });
  });

  adminRouter.post('/categories', (req, res) => {
    const name = String(req.body?.name ?? '');
    const parentId = req.body?.parentId ? String(req.body.parentId) : null;
    const aliases = Array.isArray(req.body?.aliases) ? req.body.aliases.map(String) : [];
    const result = createCategoryNode({ name, parentId, aliases });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, node: result.node });
  });

  adminRouter.patch('/categories/:id', (req, res) => {
    const node = updateCategoryNode(req.params.id, {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined,
      aliases: Array.isArray(req.body?.aliases) ? req.body.aliases.map(String) : undefined,
    });
    if (!node) {
      res.status(404).json({ ok: false, error: 'Kategori tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, node });
  });

  adminRouter.delete('/categories/:id', (req, res) => {
    const ok = deleteCategoryNode(req.params.id);
    if (!ok) {
      res.status(404).json({ ok: false, error: 'Kategori tidak ditemukan.' });
      return;
    }
    res.json({ ok: true });
  });

  adminRouter.patch('/requests/:id', (req, res) => {
    const rawStatus = req.body?.status;
    const status =
      rawStatus === 'Antrean' || rawStatus === 'Diproses' || rawStatus === 'Selesai'
        ? rawStatus
        : undefined;
    const adminNote = typeof req.body?.adminNote === 'string' ? req.body.adminNote : undefined;
    const updated = updateServiceRequest(req.params.id, { status, adminNote });
    if (!updated) {
      res.status(404).json({ ok: false, error: 'Request tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, request: updated });
  });

  adminRouter.patch('/settings', (req, res) => {
    const settings = updateSettings({
      dailyRequestLimit:
        typeof req.body?.dailyRequestLimit === 'number' ? req.body.dailyRequestLimit : undefined,
      announcement: typeof req.body?.announcement === 'string' ? req.body.announcement : undefined,
      maintenanceNote:
        typeof req.body?.maintenanceNote === 'string' ? req.body.maintenanceNote : undefined,
    });
    res.json({ ok: true, settings });
  });

  adminRouter.get('/backup', (_req, res) => {
    res.json({ ok: true, backup: exportFullBackup() });
  });

  adminRouter.post('/restore', (req, res) => {
    const result = restoreCatalogBackup(req.body?.backup);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  // ---------- GENERATOR PROMPT ADMIN API ----------
  adminRouter.get('/prompt-generator/state', (_req, res) => {
    res.json(getPromptGeneratorState());
  });

  adminRouter.post('/prompt-generator/templates', (req, res) => {
    const type = String(req.body?.type ?? '') as PromptDataType;
    if (type !== 'konten_trending' && type !== 'produk_trending' && type !== 'keyword_volume') {
      res.status(400).json({ ok: false, error: 'Jenis template tidak valid.' });
      return;
    }
    const result = createPromptTemplate({
      type,
      name: String(req.body?.name ?? ''),
      body: String(req.body?.body ?? ''),
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, template: result.template });
  });

  adminRouter.patch('/prompt-generator/templates/:id', (req, res) => {
    const result = updatePromptTemplate(req.params.id, {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      body: typeof req.body?.body === 'string' ? req.body.body : undefined,
      is_active: typeof req.body?.is_active === 'boolean' ? req.body.is_active : undefined,
      resetDefault: Boolean(req.body?.resetDefault),
    });
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, template: result.template });
  });

  adminRouter.post('/prompt-generator/templates/:id/duplicate', (req, res) => {
    const result = duplicatePromptTemplate(req.params.id);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true, template: result.template });
  });

  adminRouter.patch('/prompt-generator/settings', (req, res) => {
    const settings = updatePromptGeneratorSettings(req.body ?? {});
    res.json({ ok: true, settings });
  });

  adminRouter.patch('/prompt-generator/categories/:id', (req, res) => {
    const node = updateCategoryPromptMeta(req.params.id, {
      source_url: req.body?.source_url,
      is_pinned: typeof req.body?.is_pinned === 'boolean' ? req.body.is_pinned : undefined,
    });
    if (!node) {
      res.status(404).json({ ok: false, error: 'Kategori tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, node });
  });

  adminRouter.post('/prompt-generator/categories/import-urls', (req, res) => {
    const rawCsv = String(req.body?.rawCsv ?? '');
    if (!rawCsv.trim()) {
      res.status(400).json({ ok: false, error: 'CSV source_url kosong.' });
      return;
    }
    const result = importCategorySourceUrlsCsv(rawCsv);
    res.json({ ok: true, ...result });
  });

  adminRouter.post('/prompt-generator/runs', (req, res) => {
    const rawRuns = Array.isArray(req.body?.runs) ? req.body.runs : [];
    if (rawRuns.length === 0) {
      res.status(400).json({ ok: false, error: 'Daftar run kosong.' });
      return;
    }
    const runs = createPromptRuns(rawRuns);
    res.json({ ok: true, runs });
  });

  adminRouter.patch('/prompt-generator/runs/:id', (req, res) => {
    const rawStatus = req.body?.status;
    if (rawStatus !== 'pending' && rawStatus !== 'copied' && rawStatus !== 'imported') {
      res.status(400).json({ ok: false, error: 'Status run tidak valid.' });
      return;
    }
    const run = updatePromptRunStatus(
      req.params.id,
      rawStatus,
      typeof req.body?.import_batch_id === 'string' ? req.body.import_batch_id : undefined
    );
    if (!run) {
      res.status(404).json({ ok: false, error: 'Run tidak ditemukan.' });
      return;
    }
    res.json({ ok: true, run });
  });

  adminRouter.post('/prompt-generator/commit', async (req, res) => {
    const type = String(req.body?.type ?? '') as PromptDataType;
    if (type !== 'konten_trending' && type !== 'produk_trending' && type !== 'keyword_volume') {
      res.status(400).json({ ok: false, error: 'Jenis data tidak valid.' });
      return;
    }
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const rawPeriod = Number(req.body?.period_days ?? 7);
    const period_days: 7 | 15 | 30 = rawPeriod === 7 ? 7 : rawPeriod === 15 ? 15 : 30;
    const result = await commitPromptImportBatch({
      type,
      category_id: String(req.body?.category_id ?? ''),
      period_days,
      requested_n: typeof req.body?.requested_n === 'number' ? req.body.requested_n : null,
      rows,
      prompt_run_id: typeof req.body?.prompt_run_id === 'string' ? req.body.prompt_run_id : null,
      prompt_text: typeof req.body?.prompt_text === 'string' ? req.body.prompt_text : '',
      enrich: req.body?.enrich !== false,
    });
    res.json(result);
  });

  adminRouter.post('/prompt-generator/batches/:id/rollback', (req, res) => {
    const result = rollbackPromptBatch(req.params.id);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json({ ok: true });
  });

  // ---------- NON-BLOCKING BACKGROUND ENRICH QUEUE API ----------
  adminRouter.get('/enrich-queue/status', (_req, res) => {
    res.json({ ok: true, queue: getEnrichQueueSnapshot() });
  });

  adminRouter.post('/enrich-queue/clear', (_req, res) => {
    res.json({ ok: true, queue: clearFinishedEnrichJobs() });
  });

  app.use('/api/admin', adminRouter);

  // ---------- VITE / STATIC ----------
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`LarisData server running on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start LarisData server:', err);
  process.exit(1);
});
