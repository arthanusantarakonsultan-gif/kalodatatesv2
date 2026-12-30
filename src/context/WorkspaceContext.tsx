import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  DEFAULT_CATEGORY_TREE,
  loadFromStorage,
  saveToStorage,
} from '../data/store';
import { api, ApiError, getAuthToken, setAuthToken } from '../lib/api';
import { buildCategoryNodesFromTree, buildSubcategoriesMap, getRootCategories } from '../lib/categories';
import type {
  AppSettings,
  AuthSessionUser,
  CategoryNode,
  CollectionFolder,
  ContentItem,
  HistoryItem,
  KeywordItem,
  ProductItem,
  RouteId,
  SavedItem,
  ServiceRequestItem,
  SyncEventPayload,
  ThemeMode,
  ToastMessage,
} from '../types';

interface WorkspaceContextValue {
  route: RouteId;
  navigate: (r: RouteId) => void;
  theme: ThemeMode;
  toggleTheme: () => void;
  sessionUser: AuthSessionUser | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  syncStatus: 'idle' | 'live' | 'syncing';
  syncVersion: number;
  settings: AppSettings;
  // Live catalog from server (real-time)
  content: ContentItem[];
  products: ProductItem[];
  keywords: KeywordItem[];
  categories: CategoryNode[];
  rootCategoryNames: string[];
  subcategoriesMap: Record<string, string[]>;
  // User workspace data
  collections: CollectionFolder[];
  savedItems: SavedItem[];
  savedIds: Set<string>;
  history: HistoryItem[];
  requests: ServiceRequestItem[];
  // Cross-page selection
  selectedProduct: ProductItem | null;
  setSelectedProduct: (p: ProductItem | null) => void;
  // Save-to-collection modal
  saveModalTarget: SavedItem | null;
  openSaveModal: (item: SavedItem) => void;
  closeSaveModal: () => void;
  // Auth actions
  completeLogin: (token: string, user: AuthSessionUser, redirectTo?: RouteId) => Promise<void>;
  logout: () => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  // Data mutations
  toggleSaveQuick: (item: SavedItem) => Promise<void>;
  saveItemToFolder: (item: SavedItem, collectionId: string) => Promise<void>;
  createCollectionFolder: (name: string, description: string) => Promise<CollectionFolder | null>;
  deleteCollectionFolder: (id: string) => Promise<void>;
  removeSaved: (id: string) => Promise<void>;
  deleteHistoryEntry: (id: string) => Promise<void>;
  clearAllHistory: () => Promise<void>;
  logAnalysisHistory: (entry: Omit<HistoryItem, 'id' | 'time'>) => Promise<void>;
  submitServiceRequest: (payload: {
    title: string;
    service: string;
    priority: ServiceRequestItem['priority'];
    notes?: string;
  }) => Promise<boolean>;
  // Toasts
  toasts: ToastMessage[];
  notify: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: string) => void;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<RouteId>('beranda');
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = loadFromStorage<string>('larisdata_theme', 'dark');
    return saved === 'light' ? 'light' : 'dark';
  });

  const [sessionUser, setSessionUser] = useState<AuthSessionUser | null>(null);
  const [syncStatus, setSyncStatus] = useState<'idle' | 'live' | 'syncing'>('idle');
  const [syncVersion, setSyncVersion] = useState(1);

  const [settings, setSettings] = useState<AppSettings>({
    dailyRequestLimit: 10,
    announcement: '',
    maintenanceNote: '',
  });
  const [content, setContent] = useState<ContentItem[]>([]);
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [keywords, setKeywords] = useState<KeywordItem[]>([]);
  const [categories, setCategories] = useState<CategoryNode[]>(() =>
    buildCategoryNodesFromTree(DEFAULT_CATEGORY_TREE)
  );
  const [collections, setCollections] = useState<CollectionFolder[]>([]);
  const [savedItems, setSavedItems] = useState<SavedItem[]>([]);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [requests, setRequests] = useState<ServiceRequestItem[]>([]);

  const [selectedProduct, setSelectedProduct] = useState<ProductItem | null>(null);
  const [saveModalTarget, setSaveModalTarget] = useState<SavedItem | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'light') {
      root.classList.remove('dark');
      root.classList.add('light');
    } else {
      root.classList.remove('light');
      root.classList.add('dark');
    }
    saveToStorage('larisdata_theme', theme);
  }, [theme]);

  const notify = useCallback((text: string, tone: ToastMessage['tone'] = 'default') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, text, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  const closeSyncStream = useCallback(() => {
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }
    setSyncStatus('idle');
  }, []);

  const applySnapshot = useCallback((snap: Awaited<ReturnType<typeof api.getWorkspaceData>>) => {
    setSyncVersion(snap.syncVersion);
    setSettings(snap.settings);
    setContent(snap.content);
    setProducts(snap.products);
    setKeywords(snap.keywords);
    setCategories(snap.categories);
    setCollections(snap.collections);
    setSavedItems(snap.savedItems);
    setHistory(snap.history);
    setRequests(snap.requests);
  }, []);

  const refreshWorkspace = useCallback(async () => {
    if (!getAuthToken()) return;
    try {
      setSyncStatus('syncing');
      const snap = await api.getWorkspaceData();
      applySnapshot(snap);
      setSessionUser(snap.user);
      setSyncStatus('live');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        closeSyncStream();
        setAuthToken(null);
        setSessionUser(null);
        setRoute('login');
        notify('Sesi Anda telah berakhir atau dicabut oleh Admin.', 'warning');
      } else {
        setSyncStatus('idle');
      }
    }
  }, [applySnapshot, closeSyncStream, notify]);

  const openSyncStream = useCallback(
    (token: string) => {
      closeSyncStream();
      try {
        const es = new EventSource(`/api/sync/stream?token=${encodeURIComponent(token)}`);
        eventSourceRef.current = es;
        es.addEventListener('sync', (ev) => {
          try {
            const payload = JSON.parse((ev as MessageEvent).data) as SyncEventPayload;
            if (payload.type === 'connected') {
              setSyncStatus('live');
              return;
            }
            if (payload.type === 'session_invalidated') {
              closeSyncStream();
              setAuthToken(null);
              setSessionUser(null);
              setRoute('login');
              notify(payload.reason || 'Sesi dicabut oleh Admin.', 'warning');
              return;
            }
            void refreshWorkspace();
          } catch {
            // ignore malformed event
          }
        });
        es.onerror = () => {
          setSyncStatus('idle');
        };
      } catch {
        setSyncStatus('idle');
      }
    },
    [closeSyncStream, notify, refreshWorkspace]
  );

  useEffect(() => {
    const savedToken = getAuthToken();
    if (!savedToken) return;
    let active = true;
    (async () => {
      try {
        setSyncStatus('syncing');
        const snap = await api.getWorkspaceData();
        if (!active) return;
        applySnapshot(snap);
        setSessionUser(snap.user);
        openSyncStream(savedToken);
        setRoute((prev) =>
          prev === 'beranda' || prev === 'login'
            ? snap.user.role === 'admin'
              ? 'admin'
              : 'konten-trending'
            : prev
        );
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          setAuthToken(null);
          setSessionUser(null);
        }
        setSyncStatus('idle');
      }
    })();
    return () => {
      active = false;
    };
  }, [applySnapshot, openSyncStream]);

  useEffect(() => {
    return () => closeSyncStream();
  }, [closeSyncStream]);

  const completeLogin = useCallback(
    async (token: string, user: AuthSessionUser, redirectTo?: RouteId) => {
      setAuthToken(token);
      setSessionUser(user);
      try {
        const snap = await api.getWorkspaceData();
        applySnapshot(snap);
      } catch {
        notify('Gagal memuat data terbaru dari server. Coba muat ulang.', 'error');
      }
      openSyncStream(token);
      notify(
        user.role === 'admin'
          ? 'Berhasil masuk ke Admin Studio'
          : `Selamat datang, ${user.name}`,
        'success'
      );
      setRoute(redirectTo ?? (user.role === 'admin' ? 'admin' : 'konten-trending'));
    },
    [applySnapshot, notify, openSyncStream]
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    closeSyncStream();
    setAuthToken(null);
    setSessionUser(null);
    setContent([]);
    setProducts([]);
    setKeywords([]);
    setCollections([]);
    setSavedItems([]);
    setHistory([]);
    setRequests([]);
    setRoute('beranda');
    notify('Berhasil keluar dari workspace', 'default');
  }, [closeSyncStream, notify]);

  const navigate = useCallback(
    (next: RouteId) => {
      if (next === 'beranda' || next === 'login') {
        setRoute(next);
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        return;
      }
      if (!sessionUser) {
        setRoute('login');
        notify('Silakan masuk dengan Secret Key untuk mengakses workspace.', 'warning');
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        return;
      }
      if (next === 'admin' && sessionUser.role !== 'admin') {
        setRoute('login');
        notify('Masuk menggunakan Admin Secret Key untuk membuka Admin Studio.', 'warning');
        window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
        return;
      }
      setRoute(next);
      window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
    },
    [notify, sessionUser]
  );

  const savedIds = useMemo(() => new Set(savedItems.map((i) => i.id)), [savedItems]);
  const rootCategoryNames = useMemo(() => getRootCategories(categories).map((c) => c.name), [categories]);
  const subcategoriesMap = useMemo(() => buildSubcategoriesMap(categories), [categories]);

  const toggleSaveQuick = useCallback(
    async (item: SavedItem) => {
      const exists = savedItems.some((x) => x.id === item.id);
      if (exists) {
        setSavedItems((prev) => prev.filter((x) => x.id !== item.id));
        if (getAuthToken()) {
          try {
            const res = await api.removeSavedItem(item.id);
            setSavedItems(res.savedItems);
          } catch {
            void refreshWorkspace();
          }
        }
        notify('Dihapus dari Koleksi Tersimpan', 'default');
      } else {
        setSaveModalTarget(item);
      }
    },
    [notify, refreshWorkspace, savedItems]
  );

  const saveItemToFolder = useCallback(
    async (item: SavedItem, collectionId: string) => {
      const enriched: SavedItem = { ...item, collectionId };
      setSavedItems((prev) => {
        const filtered = prev.filter((x) => x.id !== enriched.id);
        return [enriched, ...filtered];
      });
      setSaveModalTarget(null);
      if (getAuthToken()) {
        try {
          const res = await api.saveItem(enriched);
          setSavedItems(res.savedItems);
        } catch {
          void refreshWorkspace();
        }
      }
      const folderName = collections.find((c) => c.id === collectionId)?.name || 'Koleksi';
      notify(`Disimpan ke folder "${folderName}"`, 'success');
    },
    [collections, notify, refreshWorkspace]
  );

  const createCollectionFolder = useCallback(
    async (name: string, description: string): Promise<CollectionFolder | null> => {
      if (!name.trim()) return null;
      if (getAuthToken()) {
        try {
          const res = await api.createCollection(name, description);
          setCollections((prev) => [res.folder, ...prev]);
          notify(`Folder "${res.folder.name}" dibuat`, 'success');
          return res.folder;
        } catch (err) {
          notify(err instanceof Error ? err.message : 'Gagal membuat folder', 'error');
          return null;
        }
      }
      const fallback: CollectionFolder = {
        id: `col_${Date.now()}`,
        name: name.trim(),
        description: description.trim(),
        createdAt: new Date().toISOString().slice(0, 10),
      };
      setCollections((prev) => [fallback, ...prev]);
      return fallback;
    },
    [notify]
  );

  const deleteCollectionFolder = useCallback(
    async (id: string) => {
      if (id === 'col_default') {
        notify('Folder default tidak dapat dihapus.', 'warning');
        return;
      }
      try {
        if (getAuthToken()) await api.deleteCollection(id);
        setCollections((prev) => prev.filter((c) => c.id !== id));
        setSavedItems((prev) =>
          prev.map((item) => (item.collectionId === id ? { ...item, collectionId: 'col_default' } : item))
        );
        notify('Folder dihapus, item dipindah ke Riset Utama', 'default');
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal menghapus folder', 'error');
      }
    },
    [notify]
  );

  const removeSaved = useCallback(
    async (id: string) => {
      setSavedItems((prev) => prev.filter((i) => i.id !== id));
      if (getAuthToken()) {
        try {
          const res = await api.removeSavedItem(id);
          setSavedItems(res.savedItems);
        } catch {
          void refreshWorkspace();
        }
      }
      notify('Item dihapus dari koleksi', 'default');
    },
    [notify, refreshWorkspace]
  );

  const deleteHistoryEntry = useCallback(
    async (id: string) => {
      setHistory((prev) => prev.filter((h) => h.id !== id));
      if (getAuthToken()) {
        try {
          const res = await api.deleteHistory(id);
          setHistory(res.history);
        } catch {
          void refreshWorkspace();
        }
      }
      notify('Entri riwayat dihapus', 'default');
    },
    [notify, refreshWorkspace]
  );

  const clearAllHistory = useCallback(async () => {
    setHistory([]);
    if (getAuthToken()) {
      try {
        await api.clearHistory();
      } catch {
        void refreshWorkspace();
      }
    }
    notify('Semua riwayat dibersihkan', 'default');
  }, [notify, refreshWorkspace]);

  const logAnalysisHistory = useCallback(async (entry: Omit<HistoryItem, 'id' | 'time'>) => {
    const full: HistoryItem = {
      ...entry,
      id: `hist_${Date.now()}`,
      time: 'Baru saja',
    };
    setHistory((prev) => [full, ...prev.slice(0, 99)]);
    if (getAuthToken()) {
      try {
        const res = await api.addHistory(full);
        setHistory(res.history);
      } catch {
        // non-blocking
      }
    }
  }, []);

  const submitServiceRequest = useCallback(
    async (payload: {
      title: string;
      service: string;
      priority: ServiceRequestItem['priority'];
      notes?: string;
    }): Promise<boolean> => {
      if (!getAuthToken()) {
        notify('Silakan login terlebih dahulu untuk mengirim request.', 'warning');
        return false;
      }
      try {
        const res = await api.createRequest(payload);
        notify(`Request ${res.request.id} berhasil dikirim`, 'success');
        await refreshWorkspace();
        return true;
      } catch (err) {
        notify(err instanceof Error ? err.message : 'Gagal mengirim request', 'error');
        return false;
      }
    },
    [notify, refreshWorkspace]
  );

  const value: WorkspaceContextValue = {
    route,
    navigate,
    theme,
    toggleTheme,
    sessionUser,
    isAuthenticated: Boolean(sessionUser),
    isAdmin: sessionUser?.role === 'admin',
    syncStatus,
    syncVersion,
    settings,
    content,
    products,
    keywords,
    categories,
    rootCategoryNames,
    subcategoriesMap,
    collections,
    savedItems,
    savedIds,
    history,
    requests,
    selectedProduct,
    setSelectedProduct,
    saveModalTarget,
    openSaveModal: setSaveModalTarget,
    closeSaveModal: () => setSaveModalTarget(null),
    completeLogin,
    logout,
    refreshWorkspace,
    toggleSaveQuick,
    saveItemToFolder,
    createCollectionFolder,
    deleteCollectionFolder,
    removeSaved,
    deleteHistoryEntry,
    clearAllHistory,
    logAnalysisHistory,
    submitServiceRequest,
    toasts,
    notify,
    dismissToast,
  };

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
