import type {
  AdminOverviewData,
  AppSettings,
  AuthSessionUser,
  CategoryNode,
  ClientKeyRecord,
  CollectionFolder,
  HistoryItem,
  ImportHistoryRecord,
  ImportPreviewResult,
  ImportSection,
  ProductViewLiveResult,
  PromptDataType,
  PromptGeneratorSettings,
  PromptImportBatchRecord,
  PromptRunRecord,
  PromptTemplateRecord,
  PromptTemplateVersion,
  SavedItem,
  ServiceRequestItem,
  SessionConfigResponse,
  TikTokVideoLiveResult,
  WorkspaceSnapshot,
} from '../types';

const SESSION_TOKEN_STORAGE_KEY = 'larisdata_session_token';

function readStoredToken(): string | null {
  try {
    if (typeof window === 'undefined') return null;
    const saved = window.localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
    return saved && saved.trim() ? saved.trim() : null;
  } catch {
    return null;
  }
}

// Bearer token held in memory and persisted in localStorage so browser refreshes keep the session
let inMemoryToken: string | null = readStoredToken();

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
  try {
    if (typeof window === 'undefined') return;
    if (token && token.trim()) {
      window.localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, token.trim());
    } else {
      window.localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage quota/privacy errors
  }
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }
  const res = await fetch(url, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      String(data.error || `Permintaan gagal (${res.status})`),
      res.status,
      typeof data.code === 'string' ? data.code : undefined
    );
  }
  return data as T;
}

export const api = {
  getSessionConfig: () => requestJson<SessionConfigResponse>('/api/auth/session-config'),

  bootstrapAdmin: (adminKey: string) =>
    requestJson<{ ok: true; token: string; user: AuthSessionUser }>('/api/auth/admin-bootstrap', {
      method: 'POST',
      body: JSON.stringify({ adminKey }),
    }),

  login: (secretKey: string, mode: 'member' | 'admin') =>
    requestJson<{ ok: true; token: string; user: AuthSessionUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ secretKey, mode }),
    }),

  logout: () => requestJson<{ ok: true }>('/api/auth/logout', { method: 'POST' }),

  getWorkspaceData: () =>
    requestJson<{ ok: true; user: AuthSessionUser } & WorkspaceSnapshot>('/api/workspace/data'),

  createCollection: (name: string, description: string) =>
    requestJson<{ ok: true; folder: CollectionFolder }>('/api/workspace/collections', {
      method: 'POST',
      body: JSON.stringify({ name, description }),
    }),

  deleteCollection: (id: string) =>
    requestJson<{ ok: true }>(`/api/workspace/collections/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  saveItem: (item: SavedItem) =>
    requestJson<{ ok: true; savedItems: SavedItem[] }>('/api/workspace/saved', {
      method: 'POST',
      body: JSON.stringify({ item }),
    }),

  removeSavedItem: (id: string) =>
    requestJson<{ ok: true; savedItems: SavedItem[] }>(`/api/workspace/saved/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  addHistory: (entry: HistoryItem) =>
    requestJson<{ ok: true; history: HistoryItem[] }>('/api/workspace/history', {
      method: 'POST',
      body: JSON.stringify({ entry }),
    }),

  deleteHistory: (id: string) =>
    requestJson<{ ok: true; history: HistoryItem[] }>(`/api/workspace/history/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  clearHistory: () => requestJson<{ ok: true }>('/api/workspace/history', { method: 'DELETE' }),

  createRequest: (payload: {
    title: string;
    service: string;
    priority: ServiceRequestItem['priority'];
    notes?: string;
  }) =>
    requestJson<{ ok: true; request: ServiceRequestItem }>('/api/requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Live TikTok Shop Product View & Video Resolver
  fetchProductView: (query: string) =>
    requestJson<{ ok: true; data: ProductViewLiveResult }>('/api/product-view', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  resolveTikTokVideo: (query: string) =>
    requestJson<{ ok: true; data: TikTokVideoLiveResult }>('/api/tiktok-tools/resolve', {
      method: 'POST',
      body: JSON.stringify({ query }),
    }),

  buildImageDownloadUrl: (imageUrl: string, filename = 'produk-hd.jpg', format: 'jpeg' | 'png' = 'jpeg') => {
    const params = new URLSearchParams({ url: imageUrl, filename, format });
    if (inMemoryToken) params.set('token', inMemoryToken);
    return `/api/product-view/download-image?${params.toString()}`;
  },

  buildVideoDownloadUrl: (mediaUrl: string, filename = 'tiktok-media.mp4', inline = false) => {
    const params = new URLSearchParams({
      url: mediaUrl,
      filename,
      download: inline ? '0' : '1',
      inline: inline ? '1' : '0',
    });
    if (inMemoryToken) params.set('token', inMemoryToken);
    return `/api/tiktok-tools/download?${params.toString()}`;
  },

  // Admin API
  getAdminOverview: (days: 7 | 15 | 30 = 30) =>
    requestJson<{ ok: true } & AdminOverviewData>(`/api/admin/overview?days=${days}`),

  createClientKey: (payload: { name: string; plan: string; durationDays?: number; customKey?: string; note?: string }) =>
    requestJson<{ ok: true; client: ClientKeyRecord }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateClientKey: (id: string, patch: { toggleStatus?: boolean; addDays?: number; plan?: string; note?: string }) =>
    requestJson<{ ok: true; client: ClientKeyRecord }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  regenerateClientKey: (id: string) =>
    requestJson<{ ok: true; client: ClientKeyRecord }>(
      `/api/admin/users/${encodeURIComponent(id)}/regenerate-key`,
      { method: 'POST' }
    ),

  deleteClientKey: (id: string) =>
    requestJson<{ ok: true }>(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  importCatalog: (payload: {
    section: ImportSection;
    rawInput: string;
    dryRun: boolean;
    enrich?: boolean;
    batchCategory?: { cat?: string; subcat?: string };
    batchDate?: {
      mode: 'single' | 'range';
      date?: string;
      fromDate?: string;
      toDate?: string;
      overwrite?: boolean;
    };
  }) =>
    requestJson<{
      ok: true;
      dryRun: boolean;
      preview: ImportPreviewResult;
      record?: ImportHistoryRecord;
    }>('/api/admin/catalog/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCatalogItem: (section: ImportSection, id: string) =>
    requestJson<{ ok: true }>(`/api/admin/catalog/${section}/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  createCategory: (payload: { name: string; parentId: string | null; aliases?: string[] }) =>
    requestJson<{ ok: true; node: CategoryNode }>('/api/admin/categories', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCategory: (id: string, patch: { name?: string; isActive?: boolean; aliases?: string[] }) =>
    requestJson<{ ok: true; node: CategoryNode }>(`/api/admin/categories/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteCategory: (id: string) =>
    requestJson<{ ok: true }>(`/api/admin/categories/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  updateRequestStatus: (id: string, patch: { status?: ServiceRequestItem['status']; adminNote?: string }) =>
    requestJson<{ ok: true; request: ServiceRequestItem }>(`/api/admin/requests/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  updateSettings: (patch: Partial<AppSettings>) =>
    requestJson<{ ok: true; settings: AppSettings }>('/api/admin/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  exportBackup: () => requestJson<{ ok: true; backup: Record<string, unknown> }>('/api/admin/backup'),

  restoreBackup: (backup: Record<string, unknown>) =>
    requestJson<{ ok: true }>('/api/admin/restore', {
      method: 'POST',
      body: JSON.stringify({ backup }),
    }),

  // Generator Prompt Admin API
  getPromptGeneratorState: () =>
    requestJson<{
      ok: true;
      templates: PromptTemplateRecord[];
      versions: PromptTemplateVersion[];
      runs: PromptRunRecord[];
      settings: PromptGeneratorSettings;
      batches: PromptImportBatchRecord[];
      categories: CategoryNode[];
      todayJakarta: string;
    }>('/api/admin/prompt-generator/state'),

  createPromptTemplate: (payload: { type: PromptDataType; name: string; body: string }) =>
    requestJson<{ ok: true; template: PromptTemplateRecord }>('/api/admin/prompt-generator/templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePromptTemplate: (
    id: string,
    patch: { name?: string; body?: string; is_active?: boolean; resetDefault?: boolean }
  ) =>
    requestJson<{ ok: true; template: PromptTemplateRecord }>(
      `/api/admin/prompt-generator/templates/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    ),

  duplicatePromptTemplate: (id: string) =>
    requestJson<{ ok: true; template: PromptTemplateRecord }>(
      `/api/admin/prompt-generator/templates/${encodeURIComponent(id)}/duplicate`,
      { method: 'POST' }
    ),

  updatePromptSettings: (patch: Partial<PromptGeneratorSettings>) =>
    requestJson<{ ok: true; settings: PromptGeneratorSettings }>('/api/admin/prompt-generator/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  updateCategoryPromptMeta: (id: string, patch: { source_url?: string | null; is_pinned?: boolean }) =>
    requestJson<{ ok: true; node: CategoryNode }>(
      `/api/admin/prompt-generator/categories/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(patch) }
    ),

  importCategorySourceUrlsCsv: (rawCsv: string) =>
    requestJson<{ ok: true; updated: number; unmatched: string[] }>(
      '/api/admin/prompt-generator/categories/import-urls',
      { method: 'POST', body: JSON.stringify({ rawCsv }) }
    ),

  createPromptRuns: (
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
  ) =>
    requestJson<{ ok: true; runs: PromptRunRecord[] }>('/api/admin/prompt-generator/runs', {
      method: 'POST',
      body: JSON.stringify({ runs }),
    }),

  updatePromptRunStatus: (id: string, status: 'pending' | 'copied' | 'imported', import_batch_id?: string | null) =>
    requestJson<{ ok: true; run: PromptRunRecord }>(
      `/api/admin/prompt-generator/runs/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify({ status, import_batch_id }) }
    ),

  commitPromptImport: (payload: {
    type: PromptDataType;
    category_id: string;
    period_days: 7 | 15 | 30;
    requested_n: number | null;
    rows: Array<Record<string, unknown>>;
    prompt_run_id?: string | null;
    prompt_text?: string;
    enrich?: boolean;
  }) =>
    requestJson<{ ok: true; batch: PromptImportBatchRecord }>('/api/admin/prompt-generator/commit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  rollbackPromptBatch: (batchId: string) =>
    requestJson<{ ok: true }>(`/api/admin/prompt-generator/batches/${encodeURIComponent(batchId)}/rollback`, {
      method: 'POST',
    }),

  getEnrichQueueStatus: () =>
    requestJson<{
      ok: true;
      queue: {
        running: boolean;
        concurrency: number;
        queuedJobs: number;
        queuedItems: number;
        totalProcessed: number;
        totalEnriched: number;
        totalFailed: number;
        recentJobs: Array<{
          id: string;
          section: 'content' | 'products';
          status: 'pending' | 'processing' | 'done' | 'failed';
          total: number;
          processed: number;
          enriched: number;
          failed: number;
          createdAt: string;
        }>;
      };
    }>('/api/admin/enrich-queue/status'),

  clearFinishedEnrichJobs: () =>
    requestJson<{ ok: true }>('/api/admin/enrich-queue/clear', { method: 'POST' }),
};
