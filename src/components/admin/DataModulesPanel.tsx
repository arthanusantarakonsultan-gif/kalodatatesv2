import { useEffect, useMemo, useState } from 'react';
import { Search, Trash2, Download, Upload } from 'lucide-react';
import { formatCompactIDR, formatCompactNumber, formatIDR } from '../../lib/format';
import type { ContentItem, ImportSection, KeywordItem, ProductItem } from '../../types';

interface DataModulesPanelProps {
  content: ContentItem[];
  products: ProductItem[];
  keywords: KeywordItem[];
  initialSection?: ImportSection;
  onDeleteItem: (section: ImportSection, id: string) => Promise<void>;
  onDownloadBackup: () => Promise<void>;
  onRestoreBackup: (rawJson: string) => Promise<void>;
}

export function DataModulesPanel({
  content,
  products,
  keywords,
  initialSection = 'products',
  onDeleteItem,
  onDownloadBackup,
  onRestoreBackup,
}: DataModulesPanelProps) {
  const [section, setSection] = useState<ImportSection>(initialSection);
  const [query, setQuery] = useState('');

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (section === 'products') {
      return products.filter((p) =>
        !q || `${p.name} ${p.shop} ${p.cat} ${p.id}`.toLowerCase().includes(q)
      );
    }
    if (section === 'content') {
      return content.filter((c) =>
        !q || `${c.title} ${c.creator} ${c.cat} ${c.id}`.toLowerCase().includes(q)
      );
    }
    return keywords.filter((k) =>
      !q || `${k.kw} ${k.cat} ${k.id}`.toLowerCase().includes(q)
    );
  }, [content, keywords, products, query, section]);

  const handleRestoreFile = (file: File | null) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      void onRestoreBackup(String(reader.result || ''));
    };
    reader.readAsText(file);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { id: 'products' as const, label: `Produk (${products.length})` },
            { id: 'content' as const, label: `Konten (${content.length})` },
            { id: 'keywords' as const, label: `Keyword (${keywords.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setSection(tab.id)}
              className={`px-3 py-1.5 rounded-[8px] text-[12px] font-medium whitespace-nowrap cursor-pointer ${
                section === tab.id
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface border border-border-subtle text-on-surface-muted hover:text-on-surface'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-none sm:w-60">
            <Search className="w-4 h-4 text-on-surface-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari item katalog..."
              className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-surface border border-border-subtle text-[12px] text-on-surface focus:outline-none focus:border-promo"
            />
          </div>
          <label className="h-9 px-3 rounded-[8px] bg-surface-elevated border border-border-subtle hover:bg-surface-hover text-[12px] font-medium text-on-surface inline-flex items-center gap-1.5 cursor-pointer">
            <Upload className="w-3.5 h-3.5" />
            <span>Restore</span>
            <input
              type="file"
              accept=".json"
              onChange={(e) => handleRestoreFile(e.target.files?.[0] ?? null)}
              className="sr-only"
            />
          </label>
          <button
            type="button"
            onClick={() => void onDownloadBackup()}
            className="h-9 px-3 rounded-[8px] bg-primary text-on-primary text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Backup JSON</span>
          </button>
        </div>
      </div>

      <div className="bg-surface border border-border-subtle rounded-[10px] overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-border-subtle bg-canvas/50 text-[11px] font-medium text-on-surface-muted">
              <th className="py-2.5 px-4">ID</th>
              <th className="py-2.5 px-3">Judul / Nama</th>
              <th className="py-2.5 px-3">Kategori</th>
              <th className="py-2.5 px-3 text-right">Metrik Utama</th>
              <th className="py-2.5 px-4 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle text-[13px]">
            {filtered.slice(0, 40).map((row) => {
              const title =
                section === 'products'
                  ? (row as ProductItem).name
                  : section === 'content'
                  ? (row as ContentItem).title
                  : (row as KeywordItem).kw;
              const metric =
                section === 'products'
                  ? `${formatIDR((row as ProductItem).priceIdr)} · ${formatCompactIDR((row as ProductItem).gmvIdr)}`
                  : section === 'content'
                  ? `${formatCompactNumber((row as ContentItem).views)} views · ${formatCompactNumber((row as ContentItem).sold)} terjual`
                  : `${formatCompactNumber((row as KeywordItem).vol)} vol · ${(row as KeywordItem).comp}`;
              return (
                <tr key={row.id} className="hover:bg-surface-elevated/40">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-on-surface-muted whitespace-nowrap">
                    {row.id}
                  </td>
                  <td className="py-2.5 px-3 max-w-[340px]">
                    <div className="font-medium text-on-surface truncate">{title}</div>
                  </td>
                  <td className="py-2.5 px-3 text-[12px] text-on-surface-muted whitespace-nowrap">
                    {row.cat}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono text-[12px] text-on-surface tabular-nums whitespace-nowrap">
                    {metric}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    <button
                      type="button"
                      onClick={() => void onDeleteItem(section, row.id)}
                      aria-label={`Hapus ${title}`}
                      className="h-8 w-8 rounded-[8px] bg-surface-elevated hover:bg-error-bg/60 text-on-surface-muted hover:text-error inline-flex items-center justify-center cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
