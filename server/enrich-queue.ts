import type { ContentItem, ImportSection, ProductItem } from '../src/types';
import { enrichImportRecords } from './live-fetch';

export interface EnrichQueueJob {
  id: string;
  section: 'content' | 'products';
  ids: string[];
  status: 'pending' | 'processing' | 'done' | 'failed';
  total: number;
  processed: number;
  enriched: number;
  failed: number;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface EnrichQueueSnapshot {
  running: boolean;
  concurrency: number;
  queuedJobs: number;
  queuedItems: number;
  totalProcessed: number;
  totalEnriched: number;
  totalFailed: number;
  recentJobs: EnrichQueueJob[];
}

type ApplyEnrichedCallback = (
  section: 'content' | 'products',
  records: Array<ContentItem | ProductItem>,
  job: EnrichQueueJob
) => void;

type GetRecordsByIdsCallback = (
  section: 'content' | 'products',
  ids: string[]
) => Array<ContentItem | ProductItem>;

const CHUNK_SIZE = 4;
const MAX_ATTEMPTS = 2;
const MAX_RECENT_JOBS = 20;

const jobs: EnrichQueueJob[] = [];
const queuedItemKeySet = new Set<string>();
let running = false;
let totalProcessed = 0;
let totalEnriched = 0;
let totalFailed = 0;

let getRecordsFn: GetRecordsByIdsCallback | null = null;
let applyEnrichedFn: ApplyEnrichedCallback | null = null;
let onProgressFn: ((snapshot: EnrichQueueSnapshot) => void) | null = null;

export function configureEnrichQueue(hooks: {
  getRecordsByIds: GetRecordsByIdsCallback;
  applyEnriched: ApplyEnrichedCallback;
  onProgress?: (snapshot: EnrichQueueSnapshot) => void;
}): void {
  getRecordsFn = hooks.getRecordsByIds;
  applyEnrichedFn = hooks.applyEnriched;
  onProgressFn = hooks.onProgress ?? null;
}

export function getEnrichQueueSnapshot(): EnrichQueueSnapshot {
  const pendingJobs = jobs.filter((j) => j.status === 'pending' || j.status === 'processing');
  const queuedItems = pendingJobs.reduce((sum, j) => sum + Math.max(0, j.total - j.processed), 0);
  return {
    running,
    concurrency: CHUNK_SIZE,
    queuedJobs: pendingJobs.length,
    queuedItems,
    totalProcessed,
    totalEnriched,
    totalFailed,
    recentJobs: jobs.slice(0, MAX_RECENT_JOBS).map((j) => ({ ...j })),
  };
}

function notifyProgress(): void {
  if (!onProgressFn) return;
  try {
    onProgressFn(getEnrichQueueSnapshot());
  } catch {
    // non-fatal
  }
}

export function enqueueEnrichJob(section: ImportSection, ids: string[]): EnrichQueueJob | null {
  if (section !== 'content' && section !== 'products') return null;

  const uniqueNewIds: string[] = [];
  for (const rawId of ids) {
    const id = String(rawId ?? '').trim();
    if (!id) continue;
    const key = `${section}:${id}`;
    if (queuedItemKeySet.has(key)) continue;
    queuedItemKeySet.add(key);
    uniqueNewIds.push(id);
  }

  if (uniqueNewIds.length === 0) return null;

  const now = new Date().toISOString();
  const job: EnrichQueueJob = {
    id: `enq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    section,
    ids: uniqueNewIds,
    status: 'pending',
    total: uniqueNewIds.length,
    processed: 0,
    enriched: 0,
    failed: 0,
    attempts: 0,
    createdAt: now,
    updatedAt: now,
  };

  jobs.unshift(job);
  if (jobs.length > 60) {
    // Trim only completed/failed jobs
    const trimmed = jobs.filter((j) => j.status === 'pending' || j.status === 'processing');
    const finished = jobs.filter((j) => j.status === 'done' || j.status === 'failed').slice(0, MAX_RECENT_JOBS);
    jobs.length = 0;
    jobs.push(...trimmed, ...finished);
  }

  notifyProgress();
  scheduleWorker();
  return job;
}

export function clearFinishedEnrichJobs(): EnrichQueueSnapshot {
  const active = jobs.filter((j) => j.status === 'pending' || j.status === 'processing');
  jobs.length = 0;
  jobs.push(...active);
  notifyProgress();
  return getEnrichQueueSnapshot();
}

function scheduleWorker(): void {
  if (running) return;
  running = true;
  setImmediate(() => {
    void drainQueue();
  });
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function drainQueue(): Promise<void> {
  try {
    while (true) {
      // Pick oldest pending job (FIFO) so continuous submissions process fairly
      const nextJob = [...jobs].reverse().find((j) => j.status === 'pending');
      if (!nextJob) break;

      nextJob.status = 'processing';
      nextJob.attempts += 1;
      nextJob.updatedAt = new Date().toISOString();
      notifyProgress();

      try {
        const records = getRecordsFn ? getRecordsFn(nextJob.section, nextJob.ids) : [];
        if (records.length === 0) {
          nextJob.status = 'done';
          nextJob.processed = nextJob.total;
          nextJob.updatedAt = new Date().toISOString();
          continue;
        }

        // Process in controlled parallel chunks for speed without triggering rate limits
        for (let i = 0; i < records.length; i += CHUNK_SIZE) {
          const chunk = records.slice(i, i + CHUNK_SIZE).map((r) => ({ ...r })) as Array<
            ContentItem | ProductItem
          >;
          try {
            const res = await enrichImportRecords(nextJob.section, chunk);
            nextJob.processed += chunk.length;
            nextJob.enriched += res.enrichedCount;
            totalProcessed += chunk.length;
            totalEnriched += res.enrichedCount;

            if (applyEnrichedFn) {
              applyEnrichedFn(nextJob.section, chunk, nextJob);
            }
          } catch (chunkErr) {
            nextJob.processed += chunk.length;
            nextJob.failed += chunk.length;
            totalProcessed += chunk.length;
            totalFailed += chunk.length;
            nextJob.error = chunkErr instanceof Error ? chunkErr.message : 'Gagal enrich chunk';
          }

          nextJob.updatedAt = new Date().toISOString();
          notifyProgress();
          // Tiny yield to keep HTTP event loop super responsive during large backlogs
          await sleep(80);
        }

        nextJob.status = 'done';
        nextJob.updatedAt = new Date().toISOString();
      } catch (jobErr) {
        if (nextJob.attempts < MAX_ATTEMPTS) {
          nextJob.status = 'pending';
          nextJob.updatedAt = new Date().toISOString();
          await sleep(500 * nextJob.attempts);
        } else {
          nextJob.status = 'failed';
          nextJob.error = jobErr instanceof Error ? jobErr.message : 'Gagal memproses job enrich';
          nextJob.updatedAt = new Date().toISOString();
        }
      } finally {
        if (nextJob.status === 'done' || nextJob.status === 'failed') {
          for (const id of nextJob.ids) {
            queuedItemKeySet.delete(`${nextJob.section}:${id}`);
          }
        }
        notifyProgress();
      }
    }
  } finally {
    running = false;
    notifyProgress();
  }
}
