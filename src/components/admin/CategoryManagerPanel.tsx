import { useMemo, useState, type FormEvent } from 'react';
import { Plus, Trash2, Eye, EyeOff, Search } from 'lucide-react';
import { getChildCategories, getRootCategories } from '../../lib/categories';
import type { CategoryNode } from '../../types';

interface CategoryManagerPanelProps {
  categories: CategoryNode[];
  onCreate: (payload: { name: string; parentId: string | null }) => Promise<void>;
  onToggleActive: (id: string, isActive: boolean) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function CategoryManagerPanel({
  categories,
  onCreate,
  onToggleActive,
  onDelete,
}: CategoryManagerPanelProps) {
  const [query, setQuery] = useState('');
  const [newName, setNewName] = useState('');
  const [parentId, setParentId] = useState<string>('');

  const roots = useMemo(() => getRootCategories(categories, true), [categories]);
  const level2Options = useMemo(
    () => categories.filter((c) => c.level === 2).sort((a, b) => a.name.localeCompare(b.name, 'id')),
    [categories]
  );

  const visibleRoots = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return roots;
    return roots.filter((r) => {
      if (r.name.toLowerCase().includes(q)) return true;
      const lv2 = getChildCategories(categories, r.id, true);
      return lv2.some((s) => {
        if (s.name.toLowerCase().includes(q)) return true;
        return getChildCategories(categories, s.id, true).some((t) => t.name.toLowerCase().includes(q));
      });
    });
  }, [categories, query, roots]);

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    await onCreate({ name: newName.trim(), parentId: parentId || null });
    setNewName('');
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Add Category Bar */}
      <form
        onSubmit={handleAdd}
        className="bg-surface border border-border-subtle rounded-[10px] p-4 grid grid-cols-1 md:grid-cols-12 gap-2.5"
      >
        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="Nama kategori / subkategori baru..."
          className="md:col-span-5 h-10 px-3 rounded-[8px] bg-canvas border border-border-subtle text-[13px] text-on-surface focus:outline-none focus:border-promo"
        />
        <select
          aria-label="Pilih parent kategori"
          value={parentId}
          onChange={(e) => setParentId(e.target.value)}
          className="md:col-span-4 h-10 px-3 rounded-[8px] bg-canvas border border-border-subtle text-[12px] text-on-surface"
        >
          <option value="">Level 1 — Kategori Utama (Root)</option>
          {roots.map((r) => (
            <option key={r.id} value={r.id}>
              Level 2 di dalam: {r.name}
            </option>
          ))}
          {level2Options.map((s) => {
            const parentName = roots.find((r) => r.id === s.parentId)?.name || '';
            return (
              <option key={s.id} value={s.id}>
                Level 3 di dalam: {parentName} / {s.name}
              </option>
            );
          })}
        </select>
        <button
          type="submit"
          className="md:col-span-3 h-10 px-4 rounded-[8px] bg-primary text-on-primary text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>Tambah Kategori</span>
        </button>
      </form>

      {/* Search */}
      <div className="flex items-center justify-between gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="w-4 h-4 text-on-surface-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari kategori 3 level..."
            className="w-full h-9 pl-9 pr-3 rounded-[8px] bg-surface border border-border-subtle text-[12px] text-on-surface focus:outline-none focus:border-promo"
          />
        </div>
        <span className="text-[12px] font-mono text-on-surface-muted tabular-nums">
          {categories.length} node total
        </span>
      </div>

      {/* Tree Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {visibleRoots.map((lv1) => {
          const lv2List = getChildCategories(categories, lv1.id, true);
          return (
            <div
              key={lv1.id}
              className={`bg-surface border rounded-[10px] p-4 flex flex-col gap-3 ${
                lv1.isActive ? 'border-border-subtle' : 'border-border-subtle/50 opacity-65'
              }`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle pb-2.5">
                <h3 className="font-headline text-[14px] font-bold text-on-surface truncate">
                  {lv1.name}
                </h3>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onToggleActive(lv1.id, !lv1.isActive)}
                    aria-label={lv1.isActive ? `Sembunyikan ${lv1.name}` : `Aktifkan ${lv1.name}`}
                    className="p-1.5 rounded-[6px] text-on-surface-muted hover:text-on-surface hover:bg-surface-elevated cursor-pointer"
                  >
                    {lv1.isActive ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDelete(lv1.id)}
                    aria-label={`Hapus ${lv1.name}`}
                    className="p-1.5 rounded-[6px] text-on-surface-muted hover:text-error hover:bg-error-bg/40 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="flex flex-col gap-2">
                {lv2List.length === 0 ? (
                  <p className="text-[11px] text-on-surface-muted">Belum ada subkategori.</p>
                ) : (
                  lv2List.map((lv2) => {
                    const lv3List = getChildCategories(categories, lv2.id, true);
                    return (
                      <div key={lv2.id} className="p-3 rounded-[8px] bg-canvas border border-border-subtle">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12px] font-semibold text-promo truncate">
                            {lv2.name}
                          </span>
                          <button
                            type="button"
                            onClick={() => void onDelete(lv2.id)}
                            aria-label={`Hapus ${lv2.name}`}
                            className="p-1 text-on-surface-muted hover:text-error cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                        {lv3List.length > 0 && (
                          <div className="text-[11px] text-on-surface-muted mt-1 leading-relaxed">
                            {lv3List.map((t) => t.name).join(' · ')}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
