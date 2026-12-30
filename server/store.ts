import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { CATEGORY_LABELS_ID, DEFAULT_CATEGORY_TREE } from '../src/data/store';
import {
  buildCategoryNodesFromTree,
  collectDescendantIds,
} from '../src/lib/categories';
import { slugifyCategory } from '../src/lib/format';
import { normalizeAndValidateImport } from '../src/lib/import-engine';
import {
  DEFAULT_PROMPT_TEMPLATES,
  buildCategoryPathLabel,
  getTodayJakartaIso,
  validateTemplateBody,
} from '../src/lib/prompt-engine';
import type {
  AdminActivityLog,
  AdminOverviewData,
  AppSettings,
  AuthSessionUser,
  CategoryNode,
  ClientKeyRecord,
  CollectionFolder,
  ContentItem,
  HistoryItem,
  ImportHistoryRecord,
  ImportSection,
  KeywordItem,
  ProductItem,
  PromptDataType,
  PromptGeneratorSettings,
  PromptImportBatchRecord,
  PromptRunRecord,
  PromptTemplateRecord,
  PromptTemplateVersion,
  SavedItem,
  ServiceRequestItem,
  SyncEventPayload,
  WorkspaceSnapshot,
} from '../src/types';
import {
  fingerprintSecretKey,
  generateClientSecretKey,
  getEnvAdminKey,
  hashSecret,
  maskSecretKey,
  openSecret,
  sealSecret,
  timingSafeEqualString,
  verifyHashedSecret,
} from './auth';
import { enrichImportRecords } from './live-fetch';
import {
  clearFinishedEnrichJobs,
  configureEnrichQueue,
  enqueueEnrichJob,
  getEnrichQueueSnapshot,
} from './enrich-queue';

export interface StoredClientUser {
  id: string;
  name: string;
  plan: string;
  keyHash: string;
  keyFingerprint: string;
  keyMasked: string;
  keySealed: string;
  tokenVersion: number;
  status: 'active' | 'revoked';
  daysLeft: number;
  expiresAt: string;
  usage: number;
  lastActive: string;
  note?: string;
}

export interface PersistentStoreState {
  schemaVersion: number;
  syncVersion: number;
  updatedAt: string;
  adminCredentialHash: string | null;
  adminTokenVersion: number;
  settings: AppSettings;
  clients: StoredClientUser[];
  categories: CategoryNode[];
  content: ContentItem[];
  products: ProductItem[];
  keywords: KeywordItem[];
  requests: ServiceRequestItem[];
  importHistory: ImportHistoryRecord[];
  userCollections: Record<string, CollectionFolder[]>;
  userSaved: Record<string, SavedItem[]>;
  userHistory: Record<string, HistoryItem[]>;
  promptTemplates?: PromptTemplateRecord[];
  promptTemplateVersions?: PromptTemplateVersion[];
  promptRuns?: PromptRunRecord[];
  promptSettings?: PromptGeneratorSettings;
  promptBatches?: PromptImportBatchRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), '.data');
const STORE_PATH = path.join(DATA_DIR, 'larisdata-store.json');

export const syncBus = new EventEmitter();
syncBus.setMaxListeners(100);

function addDaysIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

function daysRemaining(expiresAt: string): number {
  const diff = new Date(expiresAt).getTime() - Date.now();
  return Math.max(0, Math.ceil(diff / 86_400_000));
}

function clientStatusLabel(u: StoredClientUser): ClientKeyRecord['status'] {
  if (u.status === 'revoked') return 'Nonaktif';
  const left = daysRemaining(u.expiresAt);
  if (left <= 0) return 'Nonaktif';
  if (left <= 5) return 'Hampir Habis';
  return 'Aktif';
}

function toPublicClient(u: StoredClientUser): ClientKeyRecord {
  const left = u.status === 'revoked' ? 0 : daysRemaining(u.expiresAt);
  const revealed = openSecret(u.keySealed);
  return {
    id: u.id,
    name: u.name,
    key: revealed || u.keyMasked,
    keyMasked: u.keyMasked,
    plan: u.plan,
    status: clientStatusLabel(u),
    daysLeft: left,
    expiresAt: u.expiresAt,
    usage: u.usage,
    lastActive: u.lastActive,
    note: u.note,
  };
}

function buildDefaultPromptTemplates(): PromptTemplateRecord[] {
  const now = new Date().toISOString();
  return (['konten_trending', 'produk_trending', 'keyword_volume'] as PromptDataType[]).map(
    (type) => ({
      id: `tpl_default_${type}`,
      type,
      name: DEFAULT_PROMPT_TEMPLATES[type].name,
      body: DEFAULT_PROMPT_TEMPLATES[type].body,
      is_default: true,
      is_active: true,
      version: 1,
      updated_at: now,
    })
  );
}

function buildDefaultPromptSettings(): PromptGeneratorSettings {
  return {
    defaults: {
      konten_trending: { period_days: 7, limit_n: 50 },
      produk_trending: { period_days: 7, limit_n: 50 },
      keyword_volume: { period_days: 30, limit_n: 50 },
    },
  };
}

function ensurePromptCollections(s: PersistentStoreState): boolean {
  let changed = false;
  if (!Array.isArray(s.promptTemplates) || s.promptTemplates.length === 0) {
    s.promptTemplates = buildDefaultPromptTemplates();
    changed = true;
  }
  if (!Array.isArray(s.promptTemplateVersions)) {
    s.promptTemplateVersions = [];
    changed = true;
  }
  if (!Array.isArray(s.promptRuns)) {
    s.promptRuns = [];
    changed = true;
  }
  if (!s.promptSettings || !s.promptSettings.defaults) {
    s.promptSettings = buildDefaultPromptSettings();
    changed = true;
  }
  if (!Array.isArray(s.promptBatches)) {
    s.promptBatches = [];
    changed = true;
  }
  return changed;
}

function buildSeedState(): PersistentStoreState {
  const categories = buildCategoryNodesFromTree(DEFAULT_CATEGORY_TREE, CATEGORY_LABELS_ID);

  return {
    schemaVersion: 2,
    syncVersion: 1,
    updatedAt: new Date().toISOString(),
    adminCredentialHash: null,
    adminTokenVersion: 1,
    settings: {
      dailyRequestLimit: 10,
      announcement: '',
      maintenanceNote: '',
    },
    clients: [],
    categories,
    content: [],
    products: [],
    keywords: [],
    requests: [],
    importHistory: [],
    userCollections: {},
    userSaved: {},
    userHistory: {},
    promptTemplates: buildDefaultPromptTemplates(),
    promptTemplateVersions: [],
    promptRuns: [],
    promptSettings: buildDefaultPromptSettings(),
    promptBatches: [],
  };
}

let cachedState: PersistentStoreState | null = null;

export function getStore(): PersistentStoreState {
  if (cachedState) return cachedState;
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as PersistentStoreState;
      if (parsed && Array.isArray(parsed.content) && Array.isArray(parsed.clients)) {
        const defaultNodes = buildCategoryNodesFromTree(DEFAULT_CATEGORY_TREE, CATEGORY_LABELS_ID);
        const existingMap = new Map((parsed.categories || []).map((c) => [c.id, c]));
        let changed = false;

        for (const node of defaultNodes) {
          const existing = existingMap.get(node.id);
          if (!existing) {
            parsed.categories = [...(parsed.categories || []), node];
            existingMap.set(node.id, node);
            changed = true;
          } else {
            if (node.labelId && existing.labelId !== node.labelId) {
              existing.labelId = node.labelId;
              changed = true;
            }
            if (node.aliases.length > 0 && (!existing.aliases || existing.aliases.length === 0)) {
              existing.aliases = node.aliases;
              changed = true;
            }
          }
        }
        if (ensurePromptCollections(parsed)) {
          changed = true;
        }
        if (changed) {
          persistStore(parsed);
        }
        cachedState = parsed;
        return cachedState;
      }
    }
  } catch {
    // Re-seed if store file is corrupted
  }
  const seeded = buildSeedState();
  cachedState = seeded;
  persistStore(seeded);
  return seeded;
}

function persistStore(state: PersistentStoreState): void {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
    }
    const tmp = `${STORE_PATH}.tmp`;
    // Compact JSON keeps disk writes and serialization fast as catalogs grow
    fs.writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, STORE_PATH);
  } catch {
    // Non-fatal in ephemeral containers — in-memory state stays authoritative
  }
}

let persistTimer: NodeJS.Timeout | null = null;
function schedulePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (cachedState) persistStore(cachedState);
  }, 400);
}

function bumpAndEmit(type: SyncEventPayload['type'], scope?: string): void {
  const s = getStore();
  s.syncVersion += 1;
  s.updatedAt = new Date().toISOString();
  persistStore(s);
  const payload: SyncEventPayload = {
    type,
    scope,
    syncVersion: s.syncVersion,
    timestamp: s.updatedAt,
  };
  syncBus.emit('sync', payload);
}

// Configure background enrichment queue hooks (runs asynchronously after instant saves)
configureEnrichQueue({
  getRecordsByIds: (section, ids) => {
    const s = getStore();
    const idSet = new Set(ids);
    if (section === 'content') {
      return s.content.filter((x) => idSet.has(x.id));
    }
    return s.products.filter((x) => idSet.has(x.id));
  },
  applyEnriched: (section, enrichedChunk) => {
    const s = getStore();
    let updatedAny = false;
    if (section === 'content') {
      for (const rec of enrichedChunk as ContentItem[]) {
        const idx = s.content.findIndex((x) => x.id === rec.id);
        if (idx < 0) continue;
        const existing = s.content[idx];
        // Source priority: never overwrite locked/manual records
        if (existing.dataSource === 'terkunci' || existing.dataSource === 'manual') continue;
        const hasMeta = Boolean(rec.thumb && rec.thumb.trim()) || (rec.title && !rec.title.startsWith('Video TikTok '));
        s.content[idx] = {
          ...existing,
          title: hasMeta && rec.title ? rec.title : existing.title,
          productName: rec.productName || existing.productName,
          creator: rec.creator && rec.creator !== 'Kreator TikTok' ? rec.creator : existing.creator,
          handle: rec.handle && rec.handle !== '@tiktok' ? rec.handle : existing.handle,
          thumb: rec.thumb || existing.thumb,
          videoUrl: rec.videoUrl || existing.videoUrl,
          shopUrl: rec.shopUrl || existing.shopUrl,
          priceIdr: existing.priceIdr > 0 ? existing.priceIdr : rec.priceIdr,
          views: rec.views > existing.views ? rec.views : existing.views,
          likes: rec.likes > existing.likes ? rec.likes : existing.likes,
          comments: rec.comments > existing.comments ? rec.comments : existing.comments,
          shares: rec.shares > existing.shares ? rec.shares : existing.shares,
          durationSec: rec.durationSec || existing.durationSec,
          durationLabel: rec.durationLabel !== '0:00' ? rec.durationLabel : existing.durationLabel,
          verificationStatus:
            existing.dataSource === 'ai'
              ? hasMeta
                ? 'verified_id'
                : 'draft_review'
              : existing.verificationStatus,
          isDraft: existing.dataSource === 'ai' ? !hasMeta : existing.isDraft,
          badge:
            existing.dataSource === 'ai'
              ? hasMeta
                ? 'ID terverifikasi · Angka AI'
                : 'Draft · Review'
              : existing.badge,
        };
        updatedAny = true;
      }
    } else {
      for (const rec of enrichedChunk as ProductItem[]) {
        const idx = s.products.findIndex((x) => x.id === rec.id);
        if (idx < 0) continue;
        const existing = s.products[idx];
        if (existing.dataSource === 'terkunci' || existing.dataSource === 'manual') continue;
        const hasMeta = Boolean(rec.thumb && rec.thumb.trim()) || (rec.name && !rec.name.startsWith('Produk '));
        s.products[idx] = {
          ...existing,
          name: hasMeta && rec.name ? rec.name : existing.name,
          shop: rec.shop && rec.shop !== 'TikTok Shop ID' ? rec.shop : existing.shop,
          thumb: rec.thumb || existing.thumb,
          priceIdr: existing.dataSource === 'ai' ? (rec.priceIdr > 0 ? rec.priceIdr : existing.priceIdr) : existing.priceIdr || rec.priceIdr,
          shopUrl: rec.shopUrl || existing.shopUrl,
          verificationStatus:
            existing.dataSource === 'ai'
              ? hasMeta
                ? 'verified_id'
                : 'draft_review'
              : existing.verificationStatus,
          isDraft: existing.dataSource === 'ai' ? !hasMeta : existing.isDraft,
          badge:
            existing.dataSource === 'ai'
              ? hasMeta
                ? 'ID terverifikasi · Angka AI'
                : 'Draft · Review'
              : existing.badge,
        };
        updatedAny = true;
      }
    }

    if (updatedAny) {
      s.syncVersion += 1;
      s.updatedAt = new Date().toISOString();
      schedulePersist();
      syncBus.emit('sync', {
        type: 'catalog_updated',
        scope: section,
        syncVersion: s.syncVersion,
        timestamp: s.updatedAt,
      });
    }
  },
  onProgress: () => {
    const s = getStore();
    syncBus.emit('sync', {
      type: 'admin_updated',
      scope: 'enrich-queue',
      syncVersion: s.syncVersion,
      timestamp: new Date().toISOString(),
    });
  },
});

export { getEnrichQueueSnapshot, clearFinishedEnrichJobs };

// ---------- AUTH & SESSION ----------

export function getAdminSetupState(): {
  adminConfiguredByEnv: boolean;
  adminClaimed: boolean;
  needsAdminSetup: boolean;
} {
  const envKey = getEnvAdminKey();
  const s = getStore();
  const adminConfiguredByEnv = envKey.length > 0;
  const adminClaimed = Boolean(s.adminCredentialHash);
  return {
    adminConfiguredByEnv,
    adminClaimed,
    needsAdminSetup: !adminConfiguredByEnv && !adminClaimed,
  };
}

export function bootstrapAdminCredential(password: string): { ok: boolean; error?: string } {
  const setup = getAdminSetupState();
  if (setup.adminConfiguredByEnv) {
    return { ok: false, error: 'Admin key sudah dikonfigurasi melalui environment server.' };
  }
  if (setup.adminClaimed) {
    return { ok: false, error: 'Kredensial Admin sudah diklaim sebelumnya.' };
  }
  if (password.trim().length < 6) {
    return { ok: false, error: 'Password/Key Admin minimal 6 karakter.' };
  }
  const s = getStore();
  s.adminCredentialHash = hashSecret(password.trim());
  s.adminTokenVersion += 1;
  bumpAndEmit('admin_updated', 'auth');
  return { ok: true };
}

export function authenticateAdmin(keyInput: string): { ok: boolean; tokenVersion: number; error?: string } {
  const cleaned = keyInput.trim();
  if (!cleaned) return { ok: false, tokenVersion: 0, error: 'Admin Secret Key wajib diisi.' };
  const s = getStore();
  const envKey = getEnvAdminKey();

  if (envKey) {
    if (timingSafeEqualString(cleaned, envKey)) {
      return { ok: true, tokenVersion: s.adminTokenVersion };
    }
    return { ok: false, tokenVersion: 0, error: 'Admin Secret Key tidak valid.' };
  }

  if (!s.adminCredentialHash) {
    return { ok: false, tokenVersion: 0, error: 'Admin belum dikonfigurasi. Buat Admin Key pertama kali di tab Setup Admin.' };
  }

  if (verifyHashedSecret(cleaned, s.adminCredentialHash)) {
    return { ok: true, tokenVersion: s.adminTokenVersion };
  }
  return { ok: false, tokenVersion: 0, error: 'Admin Secret Key tidak valid.' };
}

export function authenticateMember(keyInput: string): {
  ok: boolean;
  user?: StoredClientUser;
  error?: string;
} {
  const cleaned = keyInput.trim();
  if (!cleaned) return { ok: false, error: 'Secret Key tidak boleh kosong.' };
  const s = getStore();
  const fp = fingerprintSecretKey(cleaned);
  let matched = s.clients.find((c) => c.keyFingerprint === fp);
  if (!matched) {
    // Fallback check against scrypt hash in case signing key rotated in-memory
    matched = s.clients.find((c) => verifyHashedSecret(cleaned, c.keyHash));
  }
  if (!matched) {
    return { ok: false, error: 'Secret Key tidak terdaftar atau salah.' };
  }
  if (matched.status === 'revoked') {
    return { ok: false, error: 'Secret Key ini telah dinonaktifkan oleh Admin.' };
  }
  if (daysRemaining(matched.expiresAt) <= 0) {
    return { ok: false, error: 'Masa aktif Secret Key sudah berakhir.' };
  }
  matched.usage += 1;
  matched.lastActive = 'Baru saja';
  // Re-seal with current runtime key if needed
  matched.keyFingerprint = fp;
  matched.keySealed = sealSecret(cleaned);
  persistStore(s);
  return { ok: true, user: matched };
}

export function buildSessionUser(role: 'member' | 'admin', userId: string): AuthSessionUser | null {
  if (role === 'admin') {
    return {
      id: 'admin',
      role: 'admin',
      name: 'Administrator Studio',
      plan: 'Admin Full Access',
      keyMasked: 'ADMIN••••KEY',
      daysLeft: null,
      expiresAt: null,
    };
  }
  const s = getStore();
  const client = s.clients.find((c) => c.id === userId);
  if (!client || client.status === 'revoked') return null;
  const left = daysRemaining(client.expiresAt);
  if (left <= 0) return null;
  return {
    id: client.id,
    role: 'member',
    name: client.name,
    plan: client.plan,
    keyMasked: client.keyMasked,
    daysLeft: left,
    expiresAt: client.expiresAt,
  };
}

export function isTokenVersionValid(role: 'member' | 'admin', userId: string, tv: number): boolean {
  const s = getStore();
  if (role === 'admin') return tv === s.adminTokenVersion;
  const client = s.clients.find((c) => c.id === userId);
  if (!client || client.status === 'revoked') return false;
  if (daysRemaining(client.expiresAt) <= 0) return false;
  return tv === client.tokenVersion;
}

// ---------- WORKSPACE SNAPSHOT & USER DATA ----------

function ensureUserBuckets(userId: string) {
  const s = getStore();
  if (!s.userCollections[userId]) {
    s.userCollections[userId] = [
      { id: 'col_default', name: 'Riset Utama', description: 'Kandidat produk & video tersimpan', createdAt: new Date().toISOString().slice(0, 10) },
    ];
  }
  if (!s.userSaved[userId]) s.userSaved[userId] = [];
  if (!s.userHistory[userId]) s.userHistory[userId] = [];
}

export function getWorkspaceSnapshot(userId: string, role: 'member' | 'admin'): WorkspaceSnapshot {
  const s = getStore();
  ensureUserBuckets(userId);
  const requests = role === 'admin'
    ? s.requests
    : s.requests.filter((r) => !r.userId || r.userId === userId);

  return {
    syncVersion: s.syncVersion,
    updatedAt: s.updatedAt,
    settings: s.settings,
    content: s.content,
    products: s.products,
    keywords: s.keywords,
    categories: s.categories,
    collections: s.userCollections[userId],
    savedItems: s.userSaved[userId],
    history: s.userHistory[userId],
    requests,
  };
}

export function createCollection(userId: string, name: string, description: string): CollectionFolder {
  ensureUserBuckets(userId);
  const s = getStore();
  const folder: CollectionFolder = {
    id: `col_${Date.now()}`,
    name: name.trim(),
    description: description.trim(),
    createdAt: new Date().toISOString().slice(0, 10),
  };
  s.userCollections[userId].unshift(folder);
  persistStore(s);
  return folder;
}

export function deleteCollection(userId: string, folderId: string): boolean {
  ensureUserBuckets(userId);
  const s = getStore();
  if (folderId === 'col_default') return false;
  const before = s.userCollections[userId].length;
  s.userCollections[userId] = s.userCollections[userId].filter((c) => c.id !== folderId);
  if (s.userCollections[userId].length === before) return false;
  s.userSaved[userId] = s.userSaved[userId].map((item) =>
    item.collectionId === folderId ? { ...item, collectionId: 'col_default' } : item
  );
  persistStore(s);
  return true;
}

export function upsertSavedItem(userId: string, item: SavedItem): SavedItem[] {
  ensureUserBuckets(userId);
  const s = getStore();
  const list = s.userSaved[userId];
  const idx = list.findIndex((x) => x.id === item.id);
  const normalized: SavedItem = {
    ...item,
    collectionId: item.collectionId || 'col_default',
    savedAt: item.savedAt || new Date().toISOString().slice(0, 10),
  };
  if (idx >= 0) {
    list[idx] = normalized;
  } else {
    list.unshift(normalized);
  }
  persistStore(s);
  return s.userSaved[userId];
}

export function removeSavedItem(userId: string, itemId: string): SavedItem[] {
  ensureUserBuckets(userId);
  const s = getStore();
  s.userSaved[userId] = s.userSaved[userId].filter((x) => x.id !== itemId);
  persistStore(s);
  return s.userSaved[userId];
}

export function addHistoryEntry(userId: string, entry: HistoryItem): HistoryItem[] {
  ensureUserBuckets(userId);
  const s = getStore();
  s.userHistory[userId].unshift(entry);
  if (s.userHistory[userId].length > 100) {
    s.userHistory[userId] = s.userHistory[userId].slice(0, 100);
  }
  persistStore(s);
  return s.userHistory[userId];
}

export function deleteHistoryEntry(userId: string, entryId: string): HistoryItem[] {
  ensureUserBuckets(userId);
  const s = getStore();
  s.userHistory[userId] = s.userHistory[userId].filter((h) => h.id !== entryId);
  persistStore(s);
  return s.userHistory[userId];
}

export function clearHistory(userId: string): void {
  ensureUserBuckets(userId);
  const s = getStore();
  s.userHistory[userId] = [];
  persistStore(s);
}

// ---------- SERVICE REQUESTS ----------

export function createServiceRequest(
  userId: string,
  userName: string,
  payload: { title: string; service: string; priority: ServiceRequestItem['priority']; notes?: string }
): { ok: boolean; request?: ServiceRequestItem; error?: string } {
  const s = getStore();
  const today = new Date().toISOString().slice(0, 10);
  const todayCount = s.requests.filter((r) => r.userId === userId && r.date === today).length;
  if (todayCount >= s.settings.dailyRequestLimit) {
    return {
      ok: false,
      error: `Batas harian ${s.settings.dailyRequestLimit} request tercapai untuk hari ini.`,
    };
  }
  const code = `REQ-2026-${String(105 + s.requests.length).padStart(3, '0')}`;
  const reqItem: ServiceRequestItem = {
    id: code,
    userId,
    userName,
    title: payload.title.trim(),
    service: payload.service.trim(),
    priority: payload.priority,
    date: today,
    status: 'Antrean',
    notes: payload.notes?.trim() || undefined,
  };
  s.requests.unshift(reqItem);

  ensureUserBuckets(userId);
  s.userHistory[userId].unshift({
    id: `hist_${Date.now()}`,
    type: 'request',
    code,
    status: 'queued',
    statusLabel: 'Dalam Antrean',
    title: reqItem.title,
    subtitle: `${reqItem.service} · Prioritas ${reqItem.priority}`,
    time: 'Baru saja',
    steps: ['Diterima', 'Verifikasi', 'Riset Data', 'Selesai'],
    activeStep: 0,
    ctaLabel: 'Lihat Request',
    ctaRoute: 'request-layanan',
  });

  bumpAndEmit('request_updated', 'requests');
  return { ok: true, request: reqItem };
}

export function updateServiceRequest(
  id: string,
  patch: { status?: ServiceRequestItem['status']; adminNote?: string }
): ServiceRequestItem | null {
  const s = getStore();
  const req = s.requests.find((r) => r.id === id);
  if (!req) return null;
  if (patch.status) req.status = patch.status;
  if (patch.adminNote !== undefined) req.adminNote = patch.adminNote;

  // Sync status to owning user's history timeline
  if (req.userId && s.userHistory[req.userId]) {
    const hist = s.userHistory[req.userId].find((h) => h.code === req.id);
    if (hist) {
      hist.status = req.status === 'Selesai' ? 'done' : req.status === 'Diproses' ? 'processing' : 'queued';
      hist.statusLabel = req.status === 'Selesai' ? 'Selesai' : req.status === 'Diproses' ? 'Sedang Diproses' : 'Dalam Antrean';
      hist.activeStep = req.status === 'Selesai' ? 3 : req.status === 'Diproses' ? 2 : 0;
    }
  }
  bumpAndEmit('request_updated', 'requests');
  return req;
}

// ---------- ADMIN OVERVIEW & CLIENT KEYS ----------

export function getAdminOverview(daysRaw = 30): AdminOverviewData {
  const s = getStore();
  const clients = s.clients.map(toPublicClient);
  const days: 7 | 15 | 30 = daysRaw === 7 ? 7 : daysRaw === 15 ? 15 : 30;
  const now = new Date();
  const from = new Date(now.getTime() - (days - 1) * 86_400_000);
  const fromDate = from.toISOString().slice(0, 10);
  const toDate = now.toISOString().slice(0, 10);
  const fromMs = from.getTime();

  const contentBytes = Buffer.byteLength(JSON.stringify(s.content), 'utf8');
  const productsBytes = Buffer.byteLength(JSON.stringify(s.products), 'utf8');
  const keywordsBytes = Buffer.byteLength(JSON.stringify(s.keywords), 'utf8');
  const requestsBytes = Buffer.byteLength(JSON.stringify(s.requests), 'utf8');
  const categoriesBytes = Buffer.byteLength(JSON.stringify(s.categories), 'utf8');
  const totalBytes = contentBytes + productsBytes + keywordsBytes + requestsBytes + categoriesBytes;
  const storageQuotaBytes = 5 * 1024 * 1024; // 5 MB logical quota for fast JSON store
  const safeTotal = Math.max(1, totalBytes);

  const moduleBreakdown = [
    { id: 'content', label: 'Konten Trending', count: s.content.length, bytes: contentBytes },
    { id: 'products', label: 'Produk Trending', count: s.products.length, bytes: productsBytes },
    { id: 'keywords', label: 'Keyword Volume', count: s.keywords.length, bytes: keywordsBytes },
    { id: 'requests', label: 'Request Layanan', count: s.requests.length, bytes: requestsBytes },
    { id: 'categories', label: 'Pohon Kategori', count: s.categories.length, bytes: categoriesBytes },
  ].map((m) => ({
    ...m,
    kb: Math.round((m.bytes / 1024) * 10) / 10,
    pct: Math.round((m.bytes / safeTotal) * 100),
  }));

  const recentImports = s.importHistory.filter((h) => {
    const t = new Date(h.createdAt).getTime();
    return Number.isFinite(t) && t >= fromMs;
  });
  const rowsSyncedInPeriod = recentImports.reduce((sum, h) => sum + h.inserted + h.updated, 0);
  const requestsInPeriod = s.requests.filter((r) => r.date >= fromDate).length;

  const activityLogs: AdminActivityLog[] = [];
  for (const h of s.importHistory.slice(0, 8)) {
    activityLogs.push({
      id: `log_imp_${h.id}`,
      category: 'sync',
      title: `Impor ${h.section.toUpperCase()} (${h.format.toUpperCase()})`,
      detail: h.summary,
      badge: `+${h.inserted + h.updated} item`,
      timestamp: h.createdAt,
    });
  }
  for (const r of s.requests.slice(0, 6)) {
    activityLogs.push({
      id: `log_req_${r.id}`,
      category: 'request',
      title: `Request ${r.id}: ${r.title}`,
      detail: `${r.service} · Prioritas ${r.priority}${r.userName ? ` · ${r.userName}` : ''}`,
      badge: r.status,
      timestamp: `${r.date}T12:00:00.000Z`,
    });
  }
  for (const c of clients.slice(0, 5)) {
    activityLogs.push({
      id: `log_cli_${c.id}`,
      category: 'client',
      title: `Client ${c.name} (${c.plan})`,
      detail: `${c.keyMasked} · ${c.usage} pemakaian · ${c.lastActive}`,
      badge: c.status,
      timestamp: s.updatedAt,
    });
  }
  const activeRootCats = s.categories.filter((c) => c.level === 1 && c.isActive).length;
  activityLogs.push({
    id: `log_cat_tree_v${s.syncVersion}`,
    category: 'kategori',
    title: `Pohon Kategori 3 Level Aktif`,
    detail: `${activeRootCats} kategori utama · ${s.categories.length} total node tersinkronisasi`,
    badge: `v${s.syncVersion}`,
    timestamp: s.updatedAt,
  });

  activityLogs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

  return {
    syncVersion: s.syncVersion,
    updatedAt: s.updatedAt,
    counts: {
      content: s.content.length,
      products: s.products.length,
      keywords: s.keywords.length,
      categories: s.categories.length,
      activeClients: clients.filter((c) => c.status === 'Aktif' || c.status === 'Hampir Habis').length,
      totalClients: clients.length,
      pendingRequests: s.requests.filter((r) => r.status !== 'Selesai').length,
      totalUsage: clients.reduce((sum, c) => sum + c.usage, 0),
    },
    resourceStats: {
      totalBytes,
      totalKB: Math.round((totalBytes / 1024) * 10) / 10,
      storageQuotaBytes,
      storagePct: Math.min(100, Math.round((totalBytes / storageQuotaBytes) * 1000) / 10),
      moduleBreakdown,
    },
    periodStats: {
      days,
      fromDate,
      toDate,
      importsInPeriod: recentImports.length,
      rowsSyncedInPeriod,
      requestsInPeriod,
    },
    activityLogs: activityLogs.slice(0, 18),
    settings: s.settings,
    clients,
    requests: s.requests,
    categories: s.categories,
    importHistory: s.importHistory,
  };
}

export function getPublicSummary() {
  const s = getStore();
  const topProducts = [...s.products]
    .sort((a, b) => b.gmvIdr - a.gmvIdr)
    .slice(0, 6)
    .map((p) => ({
      id: p.id,
      name: p.name,
      cat: p.cat,
      thumb: p.thumb,
      commPct: p.commPct,
      sold7d: p.sold7d,
      gmvIdr: p.gmvIdr,
    }));

  return {
    ok: true as const,
    syncVersion: s.syncVersion,
    updatedAt: s.updatedAt,
    counts: {
      content: s.content.length,
      products: s.products.length,
      keywords: s.keywords.length,
      categories: s.categories.length,
    },
    topProducts,
  };
}

export function createClientKey(params: {
  name: string;
  plan: string;
  durationDays?: number;
  customKey?: string;
  note?: string;
}): { ok: boolean; client?: ClientKeyRecord; error?: string } {
  const s = getStore();
  const plain = params.customKey?.trim() || generateClientSecretKey(params.plan);
  if (plain.length < 6) {
    return { ok: false, error: 'Custom Secret Key minimal 6 karakter.' };
  }
  const fp = fingerprintSecretKey(plain);
  if (s.clients.some((c) => c.keyFingerprint === fp)) {
    return { ok: false, error: 'Secret Key tersebut sudah digunakan.' };
  }
  const days = Math.max(1, Math.min(365, Math.round(params.durationDays ?? 30)));
  const record: StoredClientUser = {
    id: `cli_${Date.now()}`,
    name: params.name.trim(),
    plan: params.plan.trim() || 'Agency Pro',
    keyHash: hashSecret(plain),
    keyFingerprint: fp,
    keyMasked: maskSecretKey(plain),
    keySealed: sealSecret(plain),
    tokenVersion: 1,
    status: 'active',
    daysLeft: days,
    expiresAt: addDaysIso(days),
    usage: 0,
    lastActive: 'Baru dibuat',
    note: params.note?.trim() || undefined,
  };
  s.clients.unshift(record);
  bumpAndEmit('admin_updated', 'clients');
  return { ok: true, client: toPublicClient(record) };
}

export function updateClientKey(
  id: string,
  patch: { toggleStatus?: boolean; addDays?: number; plan?: string; note?: string }
): ClientKeyRecord | null {
  const s = getStore();
  const client = s.clients.find((c) => c.id === id);
  if (!client) return null;
  if (patch.toggleStatus) {
    client.status = client.status === 'revoked' ? 'active' : 'revoked';
    client.tokenVersion += 1;
    if (client.status === 'active' && daysRemaining(client.expiresAt) <= 0) {
      client.expiresAt = addDaysIso(30);
    }
  }
  if (patch.addDays && patch.addDays > 0) {
    const baseMs = Math.max(Date.now(), new Date(client.expiresAt).getTime());
    client.expiresAt = new Date(baseMs + patch.addDays * 86_400_000).toISOString();
    client.status = 'active';
  }
  if (patch.plan) client.plan = patch.plan;
  if (patch.note !== undefined) client.note = patch.note;
  bumpAndEmit('admin_updated', 'clients');
  return toPublicClient(client);
}

export function regenerateClientKey(id: string): ClientKeyRecord | null {
  const s = getStore();
  const client = s.clients.find((c) => c.id === id);
  if (!client) return null;
  const fresh = generateClientSecretKey(client.plan);
  client.keyHash = hashSecret(fresh);
  client.keyFingerprint = fingerprintSecretKey(fresh);
  client.keyMasked = maskSecretKey(fresh);
  client.keySealed = sealSecret(fresh);
  client.tokenVersion += 1;
  bumpAndEmit('admin_updated', 'clients');
  return toPublicClient(client);
}

export function deleteClientKey(id: string): boolean {
  const s = getStore();
  const before = s.clients.length;
  s.clients = s.clients.filter((c) => c.id !== id);
  if (s.clients.length === before) return false;
  bumpAndEmit('admin_updated', 'clients');
  return true;
}

// ---------- CATEGORIES CRUD (3-LEVEL) ----------

export function createCategoryNode(params: {
  name: string;
  parentId: string | null;
  aliases?: string[];
}): { ok: boolean; node?: CategoryNode; error?: string } {
  const s = getStore();
  const name = params.name.trim();
  if (!name) return { ok: false, error: 'Nama kategori wajib diisi.' };
  const slug = slugifyCategory(name);
  let level: 1 | 2 | 3 = 1;
  if (params.parentId) {
    const parent = s.categories.find((c) => c.id === params.parentId);
    if (!parent) return { ok: false, error: 'Parent kategori tidak ditemukan.' };
    if (parent.level >= 3) return { ok: false, error: 'Maksimal kedalaman kategori adalah 3 level.' };
    level = (parent.level + 1) as 2 | 3;
  }
  const duplicate = s.categories.find((c) => c.parentId === (params.parentId || null) && c.slug === slug);
  if (duplicate) return { ok: false, error: 'Kategori dengan nama serupa sudah ada di level ini.' };
  const node: CategoryNode = {
    id: `cat_${slug}_${Date.now().toString(36)}`,
    parentId: params.parentId || null,
    name,
    slug,
    level,
    isActive: true,
    sortOrder: s.categories.filter((c) => c.parentId === (params.parentId || null)).length + 1,
    aliases: params.aliases ?? [],
  };
  s.categories.push(node);
  bumpAndEmit('categories_updated', 'categories');
  return { ok: true, node };
}

export function updateCategoryNode(
  id: string,
  patch: { name?: string; isActive?: boolean; aliases?: string[] }
): CategoryNode | null {
  const s = getStore();
  const node = s.categories.find((c) => c.id === id);
  if (!node) return null;
  if (patch.name?.trim()) {
    node.name = patch.name.trim();
    node.slug = slugifyCategory(node.name);
  }
  if (typeof patch.isActive === 'boolean') node.isActive = patch.isActive;
  if (Array.isArray(patch.aliases)) node.aliases = patch.aliases;
  bumpAndEmit('categories_updated', 'categories');
  return node;
}

export function deleteCategoryNode(id: string): boolean {
  const s = getStore();
  const target = s.categories.find((c) => c.id === id);
  if (!target) return false;
  const toRemove = collectDescendantIds(s.categories, id);
  s.categories = s.categories.filter((c) => !toRemove.has(c.id));
  bumpAndEmit('categories_updated', 'categories');
  return true;
}

// ---------- CATALOG IMPORT & MANUAL CRUD ----------

function normalizeIsoDate(raw?: string): string | null {
  if (!raw) return null;
  const s = raw.trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const ms = new Date(`${s}T00:00:00Z`).getTime();
  return Number.isFinite(ms) ? s : null;
}

function distributeDateInRange(fromIso: string, toIso: string, index: number, total: number): string {
  const startMs = new Date(`${fromIso}T00:00:00Z`).getTime();
  const endMs = new Date(`${toIso}T00:00:00Z`).getTime();
  const lo = Math.min(startMs, endMs);
  const hi = Math.max(startMs, endMs);
  if (hi <= lo || total <= 1) {
    return new Date(hi).toISOString().slice(0, 10);
  }
  // Newest date first (index 0 -> toIso, descending toward fromIso)
  const ratio = index / Math.max(1, total - 1);
  const target = hi - ratio * (hi - lo);
  return new Date(target).toISOString().slice(0, 10);
}

export async function runCatalogImport(params: {
  section: ImportSection;
  rawInput: string;
  dryRun: boolean;
  actor: string;
  enrich?: boolean;
  asyncEnrich?: boolean;
  batchCategory?: { cat?: string; subcat?: string };
  batchDate?: {
    mode: 'single' | 'range';
    date?: string;
    fromDate?: string;
    toDate?: string;
    overwrite?: boolean;
  };
}) {
  const s = getStore();
  const list =
    params.section === 'content' ? s.content : params.section === 'products' ? s.products : s.keywords;
  const existingIds = new Set(list.map((i) => i.id));
  const defaultThumb = '';
  const shouldEnrich = Boolean(params.enrich) && (params.section === 'content' || params.section === 'products');

  const parsed = normalizeAndValidateImport(
    params.section,
    params.rawInput,
    existingIds,
    defaultThumb,
    shouldEnrich
  );
  if (!parsed.ok || !parsed.preview) {
    return { ok: false as const, error: parsed.error || 'Gagal memproses data impor.' };
  }

  // Apply optional batch category override from Admin Studio 3-level selector
  const batchCat = params.batchCategory?.cat?.trim();
  const batchSubcat = params.batchCategory?.subcat?.trim();
  if (batchCat || batchSubcat) {
    for (const rec of parsed.records as Array<{ cat?: string; subcat?: string }>) {
      if (batchCat) rec.cat = batchCat;
      if (batchSubcat) rec.subcat = batchSubcat;
    }
  }

  // Apply optional batch date / date-range stamp from Admin Studio
  const bd = params.batchDate;
  if (bd) {
    const overwrite = bd.overwrite !== false;
    const total = parsed.records.length;
    const singleDate = normalizeIsoDate(bd.date);
    const fromIso = normalizeIsoDate(bd.fromDate);
    const toIso = normalizeIsoDate(bd.toDate);
    const rawHasDate = /"(publishedAt|published_at|tanggal|date|created_at)"|\b(tanggal|date|published_at)\b/i.test(
      params.rawInput
    );

    // Sort by primary sales metric first so highest-sales items receive the newest date in a range
    if (params.section === 'content') {
      (parsed.records as ContentItem[]).sort((a, b) => (b.sold || 0) - (a.sold || 0));
    } else if (params.section === 'products') {
      (parsed.records as ProductItem[]).sort((a, b) => (b.sold7d || 0) - (a.sold7d || 0));
    } else {
      (parsed.records as KeywordItem[]).sort((a, b) => (b.sales || 0) - (a.sales || 0) || (b.vol || 0) - (a.vol || 0));
    }

    parsed.records.forEach((recRaw, idx) => {
      const rec = recRaw as { publishedAt?: string };
      if (!overwrite && rawHasDate && normalizeIsoDate(rec.publishedAt)) return;
      if (bd.mode === 'single' && singleDate) {
        rec.publishedAt = singleDate;
      } else if (bd.mode === 'range' && fromIso && toIso) {
        rec.publishedAt = distributeDateInRange(fromIso, toIso, idx, total);
      }
    });
  }

  // Always sort preview rows: newest date first, then highest sales
  if (params.section === 'content') {
    (parsed.records as ContentItem[]).sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold || 0) - (a.sold || 0)
    );
  } else if (params.section === 'products') {
    (parsed.records as ProductItem[]).sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold7d || 0) - (a.sold7d || 0)
    );
  } else {
    (parsed.records as KeywordItem[]).sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sales || 0) - (a.sales || 0) || (b.vol || 0) - (a.vol || 0)
    );
  }
  parsed.preview.previewRows = parsed.records.slice(0, 8);

  let enrichedCount = 0;
  const useBackgroundEnrich = !params.dryRun && params.asyncEnrich !== false && shouldEnrich;
  if (shouldEnrich && !useBackgroundEnrich && parsed.records.length > 0) {
    const enrichRes = await enrichImportRecords(
      params.section,
      parsed.records as Array<ContentItem | ProductItem | Record<string, unknown>>
    );
    enrichedCount = enrichRes.enrichedCount;
    parsed.preview.enrichedCount = enrichedCount;
    parsed.preview.previewRows = parsed.records.slice(0, 8);
  }

  if (params.dryRun) {
    return { ok: true as const, dryRun: true, preview: parsed.preview };
  }

  let inserted = 0;
  let updated = 0;

  if (params.section === 'content') {
    for (const rec of parsed.records as ContentItem[]) {
      const idx = s.content.findIndex((x) => x.id === rec.id);
      if (idx >= 0) {
        s.content[idx] = rec;
        updated++;
      } else {
        s.content.unshift(rec);
        inserted++;
      }
    }
    s.content.sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold || 0) - (a.sold || 0)
    );
  } else if (params.section === 'products') {
    for (const rec of parsed.records as ProductItem[]) {
      const idx = s.products.findIndex((x) => x.id === rec.id);
      if (idx >= 0) {
        s.products[idx] = rec;
        updated++;
      } else {
        s.products.unshift(rec);
        inserted++;
      }
    }
    s.products.sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold7d || 0) - (a.sold7d || 0)
    );
  } else {
    for (const rec of parsed.records as KeywordItem[]) {
      const idx = s.keywords.findIndex((x) => x.id === rec.id);
      if (idx >= 0) {
        s.keywords[idx] = rec;
        updated++;
      } else {
        s.keywords.unshift(rec);
        inserted++;
      }
    }
    s.keywords.sort(
      (a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sales || 0) - (a.sales || 0) || (b.vol || 0) - (a.vol || 0)
    );
  }

  const skipped = parsed.preview.errorCount;
  let queuedJob = null;
  if (useBackgroundEnrich && parsed.records.length > 0) {
    const idsToEnrich = (parsed.records as Array<{ id: string }>).map((r) => r.id).filter(Boolean);
    queuedJob = enqueueEnrichJob(params.section, idsToEnrich);
  }

  const hist: ImportHistoryRecord = {
    id: `imp_${Date.now()}`,
    section: params.section,
    format: parsed.preview.format,
    totalRows: parsed.preview.totalRows,
    inserted,
    updated,
    skipped,
    createdAt: new Date().toISOString(),
    actor: params.actor,
    summary: `${inserted} baru, ${updated} diperbarui${
      queuedJob ? `, ${queuedJob.total} antre enrich` : enrichedCount ? `, ${enrichedCount} auto-render` : ''
    }${skipped ? `, ${skipped} dilewati` : ''}`,
  };
  s.importHistory.unshift(hist);
  if (s.importHistory.length > 40) s.importHistory = s.importHistory.slice(0, 40);

  bumpAndEmit('catalog_updated', params.section);
  return { ok: true as const, dryRun: false, preview: parsed.preview, record: hist, queuedJob };
}

export function deleteCatalogItem(section: ImportSection, id: string): boolean {
  const s = getStore();
  if (section === 'content') {
    const before = s.content.length;
    s.content = s.content.filter((x) => x.id !== id);
    if (s.content.length === before) return false;
  } else if (section === 'products') {
    const before = s.products.length;
    s.products = s.products.filter((x) => x.id !== id);
    if (s.products.length === before) return false;
  } else {
    const before = s.keywords.length;
    s.keywords = s.keywords.filter((x) => x.id !== id);
    if (s.keywords.length === before) return false;
  }
  bumpAndEmit('catalog_updated', section);
  return true;
}

export function updateSettings(patch: Partial<AppSettings>): AppSettings {
  const s = getStore();
  if (typeof patch.dailyRequestLimit === 'number' && Number.isFinite(patch.dailyRequestLimit)) {
    s.settings.dailyRequestLimit = Math.max(1, Math.min(100, Math.round(patch.dailyRequestLimit)));
  }
  if (typeof patch.announcement === 'string') {
    s.settings.announcement = patch.announcement.trim().slice(0, 240);
  }
  if (typeof patch.maintenanceNote === 'string') {
    s.settings.maintenanceNote = patch.maintenanceNote.trim().slice(0, 240);
  }
  bumpAndEmit('admin_updated', 'settings');
  return s.settings;
}

export function exportFullBackup() {
  const s = getStore();
  return {
    exportedAt: new Date().toISOString(),
    schemaVersion: s.schemaVersion,
    settings: s.settings,
    categories: s.categories,
    content: s.content,
    products: s.products,
    keywords: s.keywords,
    requests: s.requests,
    importHistory: s.importHistory,
  };
}

export function restoreCatalogBackup(payload: Partial<ReturnType<typeof exportFullBackup>>): { ok: boolean; error?: string } {
  const s = getStore();
  if (!payload || typeof payload !== 'object') {
    return { ok: false, error: 'Payload backup tidak valid.' };
  }
  if (Array.isArray(payload.content)) s.content = payload.content;
  if (Array.isArray(payload.products)) s.products = payload.products;
  if (Array.isArray(payload.keywords)) s.keywords = payload.keywords;
  if (Array.isArray(payload.categories)) s.categories = payload.categories;
  if (payload.settings) s.settings = { ...s.settings, ...payload.settings };
  bumpAndEmit('catalog_updated', 'all');
  return { ok: true };
}

// ---------- GENERATOR PROMPT MODULE (ADDITIVE) ----------

export function getPromptGeneratorState() {
  const s = getStore();
  ensurePromptCollections(s);
  return {
    ok: true as const,
    templates: s.promptTemplates!,
    versions: s.promptTemplateVersions!,
    runs: s.promptRuns!,
    settings: s.promptSettings!,
    batches: s.promptBatches!,
    categories: s.categories,
    todayJakarta: getTodayJakartaIso(),
  };
}

export function createPromptTemplate(payload: {
  type: PromptDataType;
  name: string;
  body: string;
}): { ok: boolean; template?: PromptTemplateRecord; error?: string } {
  const check = validateTemplateBody(payload.type, payload.body);
  if (!check.ok) return { ok: false, error: check.errors.join(' ') };
  const s = getStore();
  ensurePromptCollections(s);
  const now = new Date().toISOString();
  const tpl: PromptTemplateRecord = {
    id: `tpl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    type: payload.type,
    name: payload.name.trim() || `Template ${payload.type}`,
    body: payload.body,
    is_default: false,
    is_active: true,
    version: 1,
    updated_at: now,
  };
  s.promptTemplates!.push(tpl);
  s.promptTemplateVersions!.unshift({
    id: `tplv_${Date.now().toString(36)}`,
    template_id: tpl.id,
    version: 1,
    body: tpl.body,
    updated_at: now,
  });
  bumpAndEmit('admin_updated', 'prompt-templates');
  return { ok: true, template: tpl };
}

export function updatePromptTemplate(
  id: string,
  patch: { name?: string; body?: string; is_active?: boolean; resetDefault?: boolean }
): { ok: boolean; template?: PromptTemplateRecord; error?: string } {
  const s = getStore();
  ensurePromptCollections(s);
  const tpl = s.promptTemplates!.find((t) => t.id === id);
  if (!tpl) return { ok: false, error: 'Template tidak ditemukan.' };
  const now = new Date().toISOString();

  if (patch.resetDefault) {
    const def = DEFAULT_PROMPT_TEMPLATES[tpl.type];
    tpl.body = def.body;
    tpl.name = def.name;
    tpl.version += 1;
    tpl.updated_at = now;
    s.promptTemplateVersions!.unshift({
      id: `tplv_${Date.now().toString(36)}`,
      template_id: tpl.id,
      version: tpl.version,
      body: tpl.body,
      updated_at: now,
    });
    bumpAndEmit('admin_updated', 'prompt-templates');
    return { ok: true, template: tpl };
  }

  if (typeof patch.body === 'string' && patch.body !== tpl.body) {
    const check = validateTemplateBody(tpl.type, patch.body);
    if (!check.ok) return { ok: false, error: check.errors.join(' ') };
    tpl.body = patch.body;
    tpl.version += 1;
    s.promptTemplateVersions!.unshift({
      id: `tplv_${Date.now().toString(36)}`,
      template_id: tpl.id,
      version: tpl.version,
      body: tpl.body,
      updated_at: now,
    });
  }
  if (typeof patch.name === 'string' && patch.name.trim()) {
    tpl.name = patch.name.trim();
  }
  if (typeof patch.is_active === 'boolean') {
    tpl.is_active = patch.is_active;
  }
  tpl.updated_at = now;
  bumpAndEmit('admin_updated', 'prompt-templates');
  return { ok: true, template: tpl };
}

export function duplicatePromptTemplate(id: string): { ok: boolean; template?: PromptTemplateRecord; error?: string } {
  const s = getStore();
  ensurePromptCollections(s);
  const orig = s.promptTemplates!.find((t) => t.id === id);
  if (!orig) return { ok: false, error: 'Template asal tidak ditemukan.' };
  return createPromptTemplate({
    type: orig.type,
    name: `${orig.name} (Salinan)`,
    body: orig.body,
  });
}

export function updatePromptGeneratorSettings(
  patch: Partial<PromptGeneratorSettings>
): PromptGeneratorSettings {
  const s = getStore();
  ensurePromptCollections(s);
  if (patch.defaults) {
    for (const type of ['konten_trending', 'produk_trending', 'keyword_volume'] as PromptDataType[]) {
      const incoming = patch.defaults[type];
      if (!incoming) continue;
      const p: 7 | 15 | 30 = incoming.period_days === 7 ? 7 : incoming.period_days === 15 ? 15 : 30;
      const lim = Math.max(1, Math.min(200, Math.round(Number(incoming.limit_n) || 50)));
      s.promptSettings!.defaults[type] = { period_days: p, limit_n: lim };
    }
  }
  bumpAndEmit('admin_updated', 'prompt-settings');
  return s.promptSettings!;
}

export function updateCategoryPromptMeta(
  id: string,
  patch: { source_url?: string | null; is_pinned?: boolean }
): CategoryNode | null {
  const s = getStore();
  const node = s.categories.find((c) => c.id === id);
  if (!node) return null;
  if (patch.source_url !== undefined) {
    const cleaned = typeof patch.source_url === 'string' ? patch.source_url.trim() : '';
    node.source_url = cleaned ? cleaned : null;
  }
  if (typeof patch.is_pinned === 'boolean') {
    node.is_pinned = patch.is_pinned;
  }
  bumpAndEmit('categories_updated', 'categories');
  return node;
}

export function importCategorySourceUrlsCsv(rawCsv: string): { updated: number; unmatched: string[] } {
  const s = getStore();
  const lines = rawCsv
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  let updated = 0;
  const unmatched: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /category_id/i.test(line) && /source_url/i.test(line)) continue;
    const parts = line.split(',').map((p) => p.trim().replace(/^"|"$/g, ''));
    if (parts.length < 2) continue;
    const [rawCatId, rawUrl] = parts;
    if (!rawCatId) continue;
    const norm = rawCatId.toLowerCase();
    const node = s.categories.find(
      (c) =>
        c.id.toLowerCase() === norm ||
        c.id.toLowerCase() === `cat_${norm}` ||
        c.slug.toLowerCase() === norm
    );
    if (!node) {
      unmatched.push(rawCatId);
      continue;
    }
    node.source_url = rawUrl || null;
    updated++;
  }
  if (updated > 0) bumpAndEmit('categories_updated', 'categories');
  return { updated, unmatched };
}

export function createPromptRuns(
  runs: Array<{
    template_id: string;
    type: PromptDataType;
    category_id: string;
    category_label: string;
    period_days: 7 | 15 | 30;
    limit_n: number | null;
    prompt_text: string;
    status?: 'pending' | 'copied' | 'imported';
    batch_group?: string | null;
  }>
): PromptRunRecord[] {
  const s = getStore();
  ensurePromptCollections(s);
  const now = new Date().toISOString();
  const created: PromptRunRecord[] = runs.map((r, idx) => ({
    id: `prun_${Date.now().toString(36)}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
    template_id: r.template_id,
    type: r.type,
    category_id: r.category_id,
    category_label: r.category_label,
    period_days: r.period_days,
    limit_n: r.limit_n,
    prompt_text: r.prompt_text,
    status: r.status || 'pending',
    import_batch_id: null,
    batch_group: r.batch_group || null,
    created_at: now,
  }));
  s.promptRuns!.unshift(...created);
  if (s.promptRuns!.length > 500) {
    s.promptRuns = s.promptRuns!.slice(0, 500);
  }
  persistStore(s);
  return created;
}

export function updatePromptRunStatus(
  id: string,
  status: 'pending' | 'copied' | 'imported',
  importBatchId?: string | null
): PromptRunRecord | null {
  const s = getStore();
  ensurePromptCollections(s);
  const run = s.promptRuns!.find((r) => r.id === id);
  if (!run) return null;
  run.status = status;
  if (importBatchId !== undefined) run.import_batch_id = importBatchId;
  persistStore(s);
  return run;
}

function getCategoryNamesForStore(nodes: CategoryNode[], categoryId: string): { cat: string; subcat: string } {
  const map = new Map(nodes.map((n) => [n.id, n]));
  const chain: CategoryNode[] = [];
  let cur = map.get(categoryId);
  let guard = 0;
  while (cur && guard < 5) {
    chain.unshift(cur);
    cur = cur.parentId ? map.get(cur.parentId) : undefined;
    guard++;
  }
  return {
    cat: chain[0]?.name || 'Lainnya',
    subcat: chain[2]?.name || chain[1]?.name || 'Umum',
  };
}

export async function commitPromptImportBatch(params: {
  type: PromptDataType;
  category_id: string;
  period_days: 7 | 15 | 30;
  requested_n: number | null;
  rows: Array<Record<string, unknown>>;
  prompt_run_id?: string | null;
  prompt_text?: string;
  enrich?: boolean;
  asyncEnrich?: boolean;
}) {
  const s = getStore();
  ensurePromptCollections(s);
  const capturedOn = getTodayJakartaIso();
  const batchId = `pbatch_${Date.now().toString(36)}`;
  const { cat, subcat } = getCategoryNamesForStore(s.categories, params.category_id);
  const categoryLabel = buildCategoryPathLabel(s.categories, params.category_id);

  const insertedIds: string[] = [];
  const updatedSnapshots: Array<{ id: string; prev: Record<string, unknown> }> = [];
  let savedN = 0;
  let updatedN = 0;
  let failedN = 0;
  let draftN = 0;
  let verifiedIdN = 0;

  if (params.type === 'konten_trending') {
    const newRecords: ContentItem[] = [];
    for (const row of params.rows) {
      const videoId = String(row.video_id ?? '').trim();
      if (!/^\d{15,20}$/.test(videoId)) {
        failedN++;
        continue;
      }
      const productId = row.product_id ? String(row.product_id).trim() : undefined;
      const sold = typeof row.total_sales === 'number' && Number.isFinite(row.total_sales) ? Math.round(row.total_sales) : 0;
      const gmv = typeof row.gmv === 'number' && Number.isFinite(row.gmv) ? Math.round(row.gmv) : 0;
      const priceIdr = sold > 0 && gmv > 0 ? Math.round(gmv / sold) : 0;
      const rec: ContentItem = {
        id: videoId,
        title: `Video TikTok ${videoId}`,
        productName: productId ? `Produk ${productId}` : 'Produk TikTok Shop',
        creator: 'Kreator TikTok',
        handle: '@tiktok',
        cat,
        subcat,
        country: 'Indonesia',
        priceIdr,
        sold,
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        durationSec: 0,
        durationLabel: '0:00',
        publishedAt: capturedOn,
        thumb: '',
        videoUrl: `https://www.tiktok.com/video/${videoId}`,
        shopUrl: productId ? `https://shop-id.tokopedia.com/pdp/${productId}` : '',
        engagementRate: 0,
        badge: 'Belum diverifikasi',
        dataSource: 'ai',
        verificationStatus: 'unverified',
        isDraft: false,
        periodDays: params.period_days,
        capturedOn,
        importBatchId: batchId,
        productId,
      };
      newRecords.push(rec);
    }

    const useBackgroundEnrich = params.enrich !== false && params.asyncEnrich !== false;
    if (params.enrich !== false && !useBackgroundEnrich && newRecords.length > 0) {
      try {
        await enrichImportRecords('content', newRecords);
      } catch {
        // Non-fatal: rows without adapter match stay draft_review
      }
    }

    for (const rec of newRecords) {
      if (useBackgroundEnrich) {
        rec.verificationStatus = 'unverified';
        rec.isDraft = false;
        rec.badge = 'Antre enrich · Angka AI';
      } else {
        const idVerified = Boolean(rec.thumb && rec.thumb.trim()) || (rec.title !== `Video TikTok ${rec.id}`);
        if (idVerified) {
          rec.verificationStatus = 'verified_id';
          rec.isDraft = false;
          rec.badge = 'ID terverifikasi · Angka AI';
          verifiedIdN++;
        } else {
          rec.verificationStatus = 'draft_review';
          rec.isDraft = true;
          rec.badge = 'Draft · Review';
          draftN++;
        }
      }

      const idx = s.content.findIndex((x) => x.id === rec.id);
      if (idx >= 0) {
        const existing = s.content[idx];
        updatedSnapshots.push({ id: existing.id, prev: JSON.parse(JSON.stringify(existing)) });
        // Source priority: AI data MUST NOT overwrite adapter/manual/locked title, creator, price, or thumb
        const preserveIdentity =
          existing.dataSource === 'terkunci' ||
          existing.dataSource === 'manual' ||
          existing.dataSource === 'impor' ||
          existing.dataSource === 'adapter';
        s.content[idx] = {
          ...existing,
          ...(preserveIdentity
            ? {}
            : {
                title: rec.title,
                creator: rec.creator,
                handle: rec.handle,
                thumb: rec.thumb || existing.thumb,
                priceIdr: existing.priceIdr || rec.priceIdr,
              }),
          sold: existing.dataSource === 'terkunci' ? existing.sold : rec.sold,
          periodDays: params.period_days,
          capturedOn,
          importBatchId: batchId,
          productId: rec.productId || existing.productId,
          verificationStatus: rec.verificationStatus,
        };
        updatedN++;
      } else {
        s.content.unshift(rec);
        insertedIds.push(rec.id);
        savedN++;
      }
    }
    s.content.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold || 0) - (a.sold || 0));
    if (useBackgroundEnrich && newRecords.length > 0) {
      enqueueEnrichJob('content', newRecords.map((r) => r.id));
    }
  } else if (params.type === 'produk_trending') {
    const newRecords: ProductItem[] = [];
    for (const row of params.rows) {
      const productId = String(row.product_id ?? '').trim();
      if (!/^\d{15,20}$/.test(productId)) {
        failedN++;
        continue;
      }
      const harga = typeof row.harga_produk_idr === 'number' && Number.isFinite(row.harga_produk_idr) ? Math.round(row.harga_produk_idr) : 0;
      const commPct = typeof row.komisi_persen === 'number' && Number.isFinite(row.komisi_persen) ? row.komisi_persen : 0;
      const sold7d = typeof row.total_sales === 'number' && Number.isFinite(row.total_sales) ? Math.round(row.total_sales) : 0;
      const gmvIdr = typeof row.gmv_idr === 'number' && Number.isFinite(row.gmv_idr) ? Math.round(row.gmv_idr) : harga * sold7d;
      const rec: ProductItem = {
        id: productId,
        name: `Produk ${productId}`,
        shop: 'TikTok Shop ID',
        cat,
        subcat,
        publishedAt: capturedOn,
        country: 'Indonesia',
        priceIdr: harga,
        commPct,
        sold7d,
        gmvIdr,
        likes: 0,
        thumb: '',
        shopUrl: `https://shop-id.tokopedia.com/pdp/${productId}`,
        badge: 'Belum diverifikasi',
        dataSource: 'ai',
        verificationStatus: 'unverified',
        isDraft: false,
        periodDays: params.period_days,
        capturedOn,
        importBatchId: batchId,
      };
      newRecords.push(rec);
    }

    const useBackgroundEnrich = params.enrich !== false && params.asyncEnrich !== false;
    if (params.enrich !== false && !useBackgroundEnrich && newRecords.length > 0) {
      try {
        await enrichImportRecords('products', newRecords);
      } catch {
        // Non-fatal
      }
    }

    for (const rec of newRecords) {
      if (useBackgroundEnrich) {
        rec.verificationStatus = 'unverified';
        rec.isDraft = false;
        rec.badge = 'Antre enrich · Angka AI';
      } else {
        const idVerified = Boolean(rec.thumb && rec.thumb.trim()) || rec.name !== `Produk ${rec.id}`;
        if (idVerified) {
          rec.verificationStatus = 'verified_id';
          rec.isDraft = false;
          rec.badge = 'ID terverifikasi · Angka AI';
          verifiedIdN++;
        } else {
          rec.verificationStatus = 'draft_review';
          rec.isDraft = true;
          rec.badge = 'Draft · Review';
          draftN++;
        }
      }

      const idx = s.products.findIndex((x) => x.id === rec.id);
      if (idx >= 0) {
        const existing = s.products[idx];
        updatedSnapshots.push({ id: existing.id, prev: JSON.parse(JSON.stringify(existing)) });
        const preserveIdentity =
          existing.dataSource === 'terkunci' ||
          existing.dataSource === 'manual' ||
          existing.dataSource === 'impor' ||
          existing.dataSource === 'adapter';
        s.products[idx] = {
          ...existing,
          ...(preserveIdentity
            ? {}
            : {
                name: rec.name,
                shop: rec.shop,
                priceIdr: existing.priceIdr || rec.priceIdr,
                thumb: rec.thumb || existing.thumb,
              }),
          sold7d: existing.dataSource === 'terkunci' ? existing.sold7d : rec.sold7d,
          gmvIdr: existing.dataSource === 'terkunci' ? existing.gmvIdr : rec.gmvIdr,
          commPct: existing.dataSource === 'terkunci' ? existing.commPct : rec.commPct,
          periodDays: params.period_days,
          capturedOn,
          importBatchId: batchId,
          verificationStatus: rec.verificationStatus,
        };
        updatedN++;
      } else {
        s.products.unshift(rec);
        insertedIds.push(rec.id);
        savedN++;
      }
    }
    s.products.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.sold7d || 0) - (a.sold7d || 0));
    if (useBackgroundEnrich && newRecords.length > 0) {
      enqueueEnrichJob('products', newRecords.map((r) => r.id));
    }
  } else {
    // keyword_volume -> ALWAYS draft until admin publishes
    for (const row of params.rows) {
      const kw = String(row.keyword ?? '').trim();
      if (!kw) {
        failedN++;
        continue;
      }
      const id = `kw_${slugifyCategory(kw).slice(0, 48)}`;
      const vol = typeof row.est_search_volume === 'number' && Number.isFinite(row.est_search_volume) ? Math.round(row.est_search_volume) : 0;
      const growth = typeof row.growth_persen === 'number' && Number.isFinite(row.growth_persen) ? Number(row.growth_persen.toFixed(1)) : 0;
      const compRaw = String(row.competition ?? 'Medium').toLowerCase();
      const comp: KeywordItem['comp'] = compRaw === 'low' ? 'Low' : compRaw === 'high' ? 'High' : 'Medium';
      const sales = typeof row.content_count === 'number' && Number.isFinite(row.content_count) ? Math.round(row.content_count) : 0;

      const rec: KeywordItem = {
        id,
        kw,
        cat,
        subcat,
        vol,
        sales,
        growth,
        comp,
        publishedAt: capturedOn,
        peak: capturedOn.slice(0, 7),
        windowLabel: `${params.period_days} hari`,
        thumb: '',
        likes: 0,
        bars: [40, 52, 60, 68, 76, 88],
        related: [kw],
        dataSource: 'ai',
        verificationStatus: 'draft',
        isDraft: true,
        periodDays: params.period_days,
        capturedOn,
        importBatchId: batchId,
      };
      draftN++;

      const idx = s.keywords.findIndex((x) => x.id === id || x.kw.toLowerCase() === kw.toLowerCase());
      if (idx >= 0) {
        const existing = s.keywords[idx];
        updatedSnapshots.push({ id: existing.id, prev: JSON.parse(JSON.stringify(existing)) });
        s.keywords[idx] = { ...existing, ...rec, id: existing.id };
        updatedN++;
      } else {
        s.keywords.unshift(rec);
        insertedIds.push(rec.id);
        savedN++;
      }
    }
    s.keywords.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || (b.vol || 0) - (a.vol || 0));
  }

  const batch: PromptImportBatchRecord = {
    id: batchId,
    type: params.type,
    category_id: params.category_id,
    category_label: categoryLabel,
    period_days: params.period_days,
    captured_on: capturedOn,
    requested_n: params.requested_n,
    received_n: params.rows.length,
    saved_n: savedN,
    updated_n: updatedN,
    failed_n: failedN,
    draft_n: draftN,
    verified_id_n: verifiedIdN,
    rolled_back: false,
    prompt_run_id: params.prompt_run_id || null,
    prompt_text: params.prompt_text || '',
    inserted_ids: insertedIds,
    updated_snapshots: updatedSnapshots,
    created_at: new Date().toISOString(),
  };

  s.promptBatches!.unshift(batch);
  if (s.promptBatches!.length > 200) {
    s.promptBatches = s.promptBatches!.slice(0, 200);
  }
  if (params.prompt_run_id) {
    const run = s.promptRuns!.find((r) => r.id === params.prompt_run_id);
    if (run) {
      run.status = 'imported';
      run.import_batch_id = batch.id;
    }
  }

  bumpAndEmit('catalog_updated', params.type);
  return { ok: true as const, batch };
}

export function rollbackPromptBatch(batchId: string): { ok: boolean; error?: string } {
  const s = getStore();
  ensurePromptCollections(s);
  const batch = s.promptBatches!.find((b) => b.id === batchId);
  if (!batch) return { ok: false, error: 'Batch tidak ditemukan.' };
  if (batch.rolled_back) return { ok: false, error: 'Batch sudah dibatalkan sebelumnya.' };

  const insertedSet = new Set(batch.inserted_ids);
  if (batch.type === 'konten_trending') {
    s.content = s.content.filter((x) => !insertedSet.has(x.id));
    for (const snap of batch.updated_snapshots) {
      const idx = s.content.findIndex((x) => x.id === snap.id);
      if (idx >= 0) s.content[idx] = snap.prev as unknown as ContentItem;
    }
  } else if (batch.type === 'produk_trending') {
    s.products = s.products.filter((x) => !insertedSet.has(x.id));
    for (const snap of batch.updated_snapshots) {
      const idx = s.products.findIndex((x) => x.id === snap.id);
      if (idx >= 0) s.products[idx] = snap.prev as unknown as ProductItem;
    }
  } else {
    s.keywords = s.keywords.filter((x) => !insertedSet.has(x.id));
    for (const snap of batch.updated_snapshots) {
      const idx = s.keywords.findIndex((x) => x.id === snap.id);
      if (idx >= 0) s.keywords[idx] = snap.prev as unknown as KeywordItem;
    }
  }

  batch.rolled_back = true;
  if (batch.prompt_run_id) {
    const run = s.promptRuns!.find((r) => r.id === batch.prompt_run_id);
    if (run) {
      run.status = 'copied';
      run.import_batch_id = null;
    }
  }

  bumpAndEmit('catalog_updated', batch.type);
  return { ok: true };
}
