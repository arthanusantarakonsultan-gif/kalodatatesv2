import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';

interface QueueState {
  running: boolean;
  concurrency: number;
  queuedJobs: number;
  queuedItems: number;
  totalProcessed: number;
  totalEnriched: number;
  totalFailed: number;
}

export function EnrichQueueBar() {
  const [queue, setQueue] = useState<QueueState | null>(null);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await api.getEnrichQueueStatus();
      setQueue(res.queue);
    } catch {
      // non-fatal
    }
  }, []);

  useEffect(() => {
    void fetchStatus();
  }, [fetchStatus]);

  useEffect(() => {
    const intervalMs = queue?.running || (queue?.queuedItems ?? 0) > 0 ? 1500 : 8000;
    const timer = setInterval(() => {
      void fetchStatus();
    }, intervalMs);
    return () => clearInterval(timer);
  }, [fetchStatus, queue?.queuedItems, queue?.running]);

  if (!queue) return null;
  if (!queue.running && queue.queuedItems === 0 && queue.totalProcessed === 0) {
    return null;
  }

  return (
    <div className="px-4 py-2.5 rounded-[10px] bg-surface border border-border-subtle flex flex-wrap items-center justify-between gap-2 text-[12px]">
      <div className="flex items-center gap-2 min-w-0">
        {queue.running || queue.queuedItems > 0 ? (
          <Loader2 className="w-4 h-4 text-promo animate-spin shrink-0" />
        ) : (
          <CheckCircle2 className="w-4 h-4 text-success shrink-0" />
        )}
        <span className="text-on-surface font-medium truncate">
          {queue.running || queue.queuedItems > 0 ? (
            <>
              Enrich berjalan di latar belakang: <strong className="font-mono text-promo">{queue.queuedItems}</strong> item antre ({queue.queuedJobs} job · {queue.concurrency} paralel).{' '}
              <span className="text-on-surface-muted">Anda bisa langsung lanjut impor batch berikutnya!</span>
            </>
          ) : (
            <>
              Antrean enrich selesai: <strong className="font-mono text-success">{queue.totalEnriched}</strong> berhasil auto-render dari{' '}
              <strong className="font-mono">{queue.totalProcessed}</strong> diproses.
            </>
          )}
        </span>
      </div>

      {!queue.running && queue.queuedItems === 0 && queue.totalProcessed > 0 && (
        <button
          type="button"
          onClick={async () => {
            try {
              await api.clearFinishedEnrichJobs();
              await fetchStatus();
            } catch {
              // ignore
            }
          }}
          className="h-7 px-2.5 rounded-[6px] bg-canvas border border-border-subtle text-[11px] text-on-surface-muted hover:text-on-surface inline-flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
          <span>Bersihkan</span>
        </button>
      )}
    </div>
  );
}
