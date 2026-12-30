import { useEffect, useState, type FormEvent } from 'react';
import {
  KeyRound,
  Eye,
  EyeOff,
  ArrowRight,
  ChevronLeft,
  Sun,
  Moon,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { BrandMark } from '../components/ui/BrandMark';
import { api } from '../lib/api';
import type { AuthSessionUser, RouteId, SessionConfigResponse, ThemeMode } from '../types';

interface LoginPageProps {
  theme: ThemeMode;
  onToggleTheme: () => void;
  onNavigate: (r: RouteId) => void;
  onAuthenticated: (token: string, user: AuthSessionUser, redirectTo?: RouteId) => Promise<void>;
}

const SAVED_KEY_STORAGE = {
  member: 'larisdata_saved_key_member',
  admin: 'larisdata_saved_key_admin',
} as const;

function readSavedKey(mode: 'member' | 'admin'): string {
  try {
    return window.localStorage.getItem(SAVED_KEY_STORAGE[mode]) || '';
  } catch {
    return '';
  }
}

export function LoginPage({ theme, onToggleTheme, onNavigate, onAuthenticated }: LoginPageProps) {
  const [mode, setMode] = useState<'member' | 'admin'>(() => {
    try {
      return window.localStorage.getItem('larisdata_login_mode') === 'admin' ? 'admin' : 'member';
    } catch {
      return 'member';
    }
  });
  const [value, setValue] = useState(() => readSavedKey(
    (() => {
      try {
        return window.localStorage.getItem('larisdata_login_mode') === 'admin' ? 'admin' : 'member';
      } catch {
        return 'member';
      }
    })()
  ));
  const [rememberKey, setRememberKey] = useState(true);
  const [hasSavedKey, setHasSavedKey] = useState(() => Boolean(readSavedKey(
    (() => {
      try {
        return window.localStorage.getItem('larisdata_login_mode') === 'admin' ? 'admin' : 'member';
      } catch {
        return 'member';
      }
    })()
  )));
  const [confirmKey, setConfirmKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [config, setConfig] = useState<SessionConfigResponse | null>(null);

  useEffect(() => {
    let active = true;
    api
      .getSessionConfig()
      .then((res) => {
        if (active) setConfig(res);
      })
      .catch(() => {
        // leave config null if offline
      });
    return () => {
      active = false;
    };
  }, []);

  const isAdminFirstRun = mode === 'admin' && Boolean(config?.needsAdminSetup);

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text.trim()) {
        setValue(text.trim());
        setError('');
      }
    } catch {
      setError('Tempel manual menggunakan Ctrl+V atau Cmd+V.');
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = value.trim();
    if (!trimmed) {
      setError('Secret Key tidak boleh kosong.');
      return;
    }
    if (trimmed.length < 6) {
      setError('Minimal 6 karakter.');
      return;
    }
    if (isAdminFirstRun && trimmed !== confirmKey.trim()) {
      setError('Konfirmasi Admin Secret Key tidak cocok.');
      return;
    }

    const persistKeyChoice = (targetMode: 'member' | 'admin', keyVal: string) => {
      try {
        if (rememberKey) {
          window.localStorage.setItem(SAVED_KEY_STORAGE[targetMode], keyVal);
          setHasSavedKey(true);
        } else {
          window.localStorage.removeItem(SAVED_KEY_STORAGE[targetMode]);
          setHasSavedKey(false);
        }
      } catch {
        // ignore storage errors
      }
    };

    setError('');
    setSubmitting(true);
    try {
      if (isAdminFirstRun) {
        const res = await api.bootstrapAdmin(trimmed);
        persistKeyChoice('admin', trimmed);
        await onAuthenticated(res.token, res.user, 'admin');
        return;
      }
      const res = await api.login(trimmed, mode);
      persistKeyChoice(mode, trimmed);
      await onAuthenticated(res.token, res.user, mode === 'admin' ? 'admin' : 'konten-trending');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal masuk ke workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas text-on-canvas flex flex-col relative overflow-hidden">
      <div
        className="fixed inset-0 pointer-events-none"
        aria-hidden="true"
        style={{
          background:
            theme === 'dark'
              ? 'radial-gradient(circle at 50% 25%, rgba(244,162,97,0.08), transparent 55%)'
              : 'radial-gradient(circle at 50% 25%, rgba(194,65,12,0.06), transparent 55%)',
        }}
      />

      <header className="relative z-10 px-4 sm:px-8 h-16 flex items-center justify-between max-w-[1200px] w-full mx-auto">
        <button type="button" onClick={() => onNavigate('beranda')} className="cursor-pointer">
          <BrandMark />
        </button>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Ganti mode warna"
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[8px] bg-surface-elevated border border-border-subtle text-on-surface hover:bg-surface-hover text-[12px] font-medium cursor-pointer"
          >
            {theme === 'dark' ? (
              <Sun className="w-3.5 h-3.5 text-promo" />
            ) : (
              <Moon className="w-3.5 h-3.5 text-promo" />
            )}
            <span className="hidden sm:inline">{theme === 'dark' ? 'Mode Terang' : 'Mode Gelap'}</span>
          </button>
          <button
            type="button"
            onClick={() => onNavigate('beranda')}
            className="text-[12px] text-on-surface-muted hover:text-on-surface inline-flex items-center gap-1 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>Kembali ke Halaman Depan</span>
          </button>
        </div>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-8">
        <section className="w-full max-w-[440px] flex flex-col items-center gap-5">
          <div className="key-emblem-3d" aria-hidden="true">
            <div className="key-card-spin w-16 h-16 rounded-[10px] bg-promo-container border border-promo/40 flex items-center justify-center text-promo shadow-2xl">
              {mode === 'admin' ? <ShieldCheck className="w-7 h-7" /> : <KeyRound className="w-7 h-7" />}
            </div>
          </div>

          <div className="w-full bg-surface border border-border-subtle rounded-[10px] p-6 flex flex-col gap-5 shadow-2xl">
            <div className="text-center flex flex-col gap-1">
              <h1 className="font-headline text-[28px] leading-[36px] tracking-[-0.5px] font-bold text-on-surface">
                {mode === 'admin'
                  ? isAdminFirstRun
                    ? 'Setup Admin Studio'
                    : 'Masuk Admin Studio'
                  : 'Akses Workspace'}
              </h1>
              <p className="text-[13px] text-on-surface-muted leading-relaxed">
                {mode === 'admin'
                  ? isAdminFirstRun
                    ? 'Tentukan Admin Secret Key pertama kali untuk mengunci Pusat Kendali LarisData.'
                    : 'Masukkan Admin Secret Key untuk mengelola katalog, kategori, dan client key.'
                  : 'Masukkan Secret Key Anda untuk membuka seluruh tools riset LarisData.'}
              </p>
            </div>

            {/* Mode switcher */}
            <div className="grid grid-cols-2 p-1 rounded-[8px] bg-canvas border border-border-subtle gap-1">
              <button
                type="button"
                onClick={() => {
                  setMode('member');
                  try { window.localStorage.setItem('larisdata_login_mode', 'member'); } catch {}
                  const saved = readSavedKey('member');
                  setError('');
                  setValue(saved);
                  setHasSavedKey(Boolean(saved));
                  setConfirmKey('');
                }}
                className={`h-9 rounded-[6px] text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  mode === 'member'
                    ? 'bg-surface text-on-surface shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                <UserCheck className="w-3.5 h-3.5" />
                <span>Member</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('admin');
                  try { window.localStorage.setItem('larisdata_login_mode', 'admin'); } catch {}
                  const saved = readSavedKey('admin');
                  setError('');
                  setValue(saved);
                  setHasSavedKey(Boolean(saved));
                  setConfirmKey('');
                }}
                className={`h-9 rounded-[6px] text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                  mode === 'admin'
                    ? 'bg-surface text-promo shadow-sm'
                    : 'text-on-surface-muted hover:text-on-surface'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>Admin Studio</span>
              </button>
            </div>

            <form onSubmit={handleSubmit} className="flex flex-col gap-4" noValidate>
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="secret-key-input" className="text-[12px] font-medium text-on-surface">
                    {mode === 'admin' ? 'Admin Secret Key' : 'Secret Key Member'}
                  </label>
                  <button
                    type="button"
                    onClick={() => void handlePaste()}
                    className="text-[11px] font-medium text-promo hover:underline cursor-pointer"
                  >
                    Tempel clipboard
                  </button>
                </div>
                <div className="relative">
                  <input
                    id="secret-key-input"
                    type={showKey ? 'text' : 'password'}
                    value={value}
                    onChange={(e) => {
                      setValue(e.target.value);
                      if (error) setError('');
                    }}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={mode === 'admin' ? 'Minimal 6 karakter...' : 'LD-PRO-XXXX-XXXX'}
                    className="w-full h-11 pl-3.5 pr-11 rounded-[8px] bg-canvas border border-border-subtle font-mono text-[13px] text-on-surface placeholder:text-on-surface-muted/60 focus:outline-none focus:border-promo transition-colors"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((s) => !s)}
                    aria-label="Tampilkan atau sembunyikan Secret Key"
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-[6px] text-on-surface-muted hover:text-on-surface flex items-center justify-center cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {isAdminFirstRun && (
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="admin-confirm-key" className="text-[12px] font-medium text-on-surface">
                    Ulangi Admin Secret Key
                  </label>
                  <input
                    id="admin-confirm-key"
                    type={showKey ? 'text' : 'password'}
                    value={confirmKey}
                    onChange={(e) => {
                      setConfirmKey(e.target.value);
                      if (error) setError('');
                    }}
                    autoComplete="off"
                    placeholder="Ketik ulang key admin..."
                    className="w-full h-11 px-3.5 rounded-[8px] bg-canvas border border-border-subtle font-mono text-[13px] text-on-surface focus:outline-none focus:border-promo"
                  />
                </div>
              )}

              <div className="flex items-center justify-between gap-2 text-[11px]">
                <label className="inline-flex items-center gap-2 text-on-surface-muted cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberKey}
                    onChange={(e) => setRememberKey(e.target.checked)}
                    className="rounded border-border-subtle bg-canvas text-promo focus:ring-promo"
                  />
                  <span>Ingat sesi &amp; autofill key</span>
                </label>
                {hasSavedKey && (
                  <button
                    type="button"
                    onClick={() => {
                      try { window.localStorage.removeItem(SAVED_KEY_STORAGE[mode]); } catch {}
                      setValue('');
                      setHasSavedKey(false);
                    }}
                    className="text-on-surface-muted hover:text-error cursor-pointer"
                  >
                    Hapus key tersimpan
                  </button>
                )}
              </div>

              {error && <p className="text-[12px] text-error">{error}</p>}

              <button
                type="submit"
                disabled={submitting}
                className={`w-full h-11 px-4 rounded-[8px] text-[13px] font-semibold hover:opacity-90 transition-opacity flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 ${
                  mode === 'admin'
                    ? 'bg-promo-solid text-on-promo-solid'
                    : 'bg-primary text-on-primary'
                }`}
              >
                <span>
                  {submitting
                    ? 'Memverifikasi...'
                    : isAdminFirstRun
                    ? 'Simpan & Masuk Admin Studio'
                    : mode === 'admin'
                    ? 'Masuk ke Admin Studio'
                    : 'Masuk ke Workspace'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            {mode === 'member' && (
              <div className="pt-4 border-t border-border-subtle text-[11px] text-on-surface-muted leading-relaxed text-center">
                Secret Key member diterbitkan secara real-time oleh Administrator melalui tab <strong className="text-on-surface">Admin Studio</strong>.
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
