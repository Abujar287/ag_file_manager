import React, { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ExternalLink,
  FolderDown,
  Info,
  Package,
  Search,
  Share2,
  Smartphone,
  Trash2,
  X,
} from 'lucide-react';
import {
  InstalledApp,
  SelectionHeaderState,
  SortBy,
  SortOrder,
  ViewMode,
} from '../types/fileManager';
import { formatAppSize, formatDateTime } from '../utils/formatters';
import {
  cancelNativeBatchUninstall,
  hasNativeMultiUninstall,
  isRunningInAndroidApp,
  launchInstalledApp,
  openInstalledAppDetails,
  uninstallInstalledApp,
  uninstallInstalledApps,
} from '../services/deviceStorageService';

interface InstalledAppsViewProps {
  apps: InstalledApp[];
  loading: boolean;
  sortBy?: SortBy;
  sortOrder?: SortOrder;
  viewMode?: ViewMode;
  selectionResetToken?: number;
  onBackupApk: (app: InstalledApp) => void;
  onShareApk: (app: InstalledApp) => void;
  onShowToast: (msg: string) => void;
  onSelectionHeaderChange?: (state: SelectionHeaderState | null) => void;
}

type AppsTabMode = 'user' | 'system' | 'all';

interface QueueItemState {
  packageName: string;
  name: string;
  status: 'pending' | 'active' | 'done' | 'skipped';
}

interface UninstallBatchState {
  active: boolean;
  items: QueueItemState[];
  currentIndex: number;
  cancelled: boolean;
  mode: 'native' | 'preview';
}

export const InstalledAppsView: React.FC<InstalledAppsViewProps> = memo(({
  apps,
  loading,
  sortBy = 'name',
  sortOrder = 'asc',
  viewMode = 'list',
  selectionResetToken = 0,
  onBackupApk,
  onShareApk,
  onShowToast,
  onSelectionHeaderChange,
}) => {
  // Default tab is strictly User Apps (non-system apps only)
  const [filterMode, setFilterMode] = useState<AppsTabMode>('user');
  const [query, setQuery] = useState('');
  const [selectedApp, setSelectedApp] = useState<InstalledApp | null>(null);
  const [selectedPackages, setSelectedPackages] = useState<string[]>([]);
  const [visibleLimit, setVisibleLimit] = useState(40);
  const [batchQueue, setBatchQueue] = useState<UninstallBatchState | null>(null);
  const [previewRemovedPkgs, setPreviewRemovedPkgs] = useState<Set<string>>(() => new Set());

  const selectedPackagesRef = useRef<string[]>(selectedPackages);
  selectedPackagesRef.current = selectedPackages;

  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const pointerStartRef = useRef<{ x: number; y: number } | null>(null);
  const fallbackUninstallQueueRef = useRef<string[]>([]);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const inAndroid = isRunningInAndroidApp();

  useEffect(() => {
    setVisibleLimit(40);
  }, [filterMode, query, sortBy, sortOrder]);

  useEffect(() => {
    if (selectionResetToken > 0) {
      setSelectedPackages([]);
    }
  }, [selectionResetToken]);

  const effectiveApps = useMemo(
    () =>
      previewRemovedPkgs.size > 0
        ? apps.filter((a) => !previewRemovedPkgs.has(a.packageName))
        : apps,
    [apps, previewRemovedPkgs]
  );

  // Listen for native Android sequential uninstall progress events
  useEffect(() => {
    const onNativeQueueState = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        active?: boolean;
        currentPackage?: string;
        completed?: number;
        total?: number;
        cancelled?: boolean;
        lastPackage?: string;
        lastUninstalled?: boolean;
      };
      if (!detail) return;
      setBatchQueue((prev) => {
        if (!prev || prev.mode !== 'native') return prev;
        const nextItems = prev.items.map((item) => {
          if (detail.lastPackage && item.packageName === detail.lastPackage) {
            return {
              ...item,
              status: detail.lastUninstalled ? ('done' as const) : ('skipped' as const),
            };
          }
          if (detail.active && detail.currentPackage && item.packageName === detail.currentPackage) {
            return { ...item, status: 'active' as const };
          }
          return item;
        });

        const nextIdx =
          detail.currentPackage
            ? Math.max(
                0,
                nextItems.findIndex((i) => i.packageName === detail.currentPackage)
              )
            : Math.min(prev.items.length - 1, detail.completed ?? prev.currentIndex);

        if (!detail.active) {
          const cancelled = Boolean(detail.cancelled);
          const cleaned = nextItems.map((it) =>
            it.status === 'active' || (cancelled && it.status === 'pending')
              ? { ...it, status: 'skipped' as const }
              : it
          );
          if (cancelled) {
            onShowToast('Remaining uninstalls cancelled');
          }
          return {
            ...prev,
            active: false,
            cancelled,
            currentIndex: nextIdx,
            items: cleaned,
          };
        }

        return {
          ...prev,
          active: true,
          currentIndex: nextIdx,
          items: nextItems,
        };
      });
    };

    window.addEventListener('android_uninstall_queue_state', onNativeQueueState);
    return () => {
      window.removeEventListener('android_uninstall_queue_state', onNativeQueueState);
    };
  }, [onShowToast]);

  // JS-side sequential uninstall fallback for older native bridges without uninstallApps()
  useEffect(() => {
    const advanceFallbackQueue = () => {
      if (fallbackUninstallQueueRef.current.length === 0) return;
      const nextPkg = fallbackUninstallQueueRef.current.shift();
      if (nextPkg) {
        window.setTimeout(() => {
          uninstallInstalledApp(nextPkg);
        }, 180);
      }
    };

    window.addEventListener('focus', advanceFallbackQueue);
    window.addEventListener('android_apps_changed', advanceFallbackQueue);
    return () => {
      window.removeEventListener('focus', advanceFallbackQueue);
      window.removeEventListener('android_apps_changed', advanceFallbackQueue);
    };
  }, []);

  // Prune packages that were uninstalled
  useEffect(() => {
    setSelectedPackages((prev) => {
      if (prev.length === 0) return prev;
      const existing = new Set(effectiveApps.map((a) => a.packageName));
      const next = prev.filter((pkg) => existing.has(pkg));
      return next.length === prev.length ? prev : next;
    });
  }, [effectiveApps]);

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = effectiveApps.filter((app) => {
      if (filterMode === 'user' && app.isSystemApp) return false;
      if (filterMode === 'system' && !app.isSystemApp) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.packageName.toLowerCase().includes(q)
      );
    });

    const dir = sortOrder === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      } else if (sortBy === 'size') {
        cmp = a.size - b.size;
      } else if (sortBy === 'date') {
        cmp = a.modifiedAt - b.modifiedAt;
      } else if (sortBy === 'type') {
        const typeCmp = Number(a.isSystemApp) - Number(b.isSystemApp);
        cmp =
          typeCmp !== 0
            ? typeCmp
            : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (cmp === 0) {
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
      }
      return cmp * dir;
    });
  }, [effectiveApps, filterMode, query, sortBy, sortOrder]);

  const userCount = useMemo(
    () => effectiveApps.filter((a) => !a.isSystemApp).length,
    [effectiveApps]
  );
  const systemCount = useMemo(
    () => effectiveApps.filter((a) => a.isSystemApp).length,
    [effectiveApps]
  );

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || visibleLimit >= filteredApps.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisibleLimit((prev) => Math.min(filteredApps.length, prev + 60));
        }
      },
      { rootMargin: '400px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visibleLimit, filteredApps.length]);

  const renderedApps = useMemo(
    () => filteredApps.slice(0, visibleLimit),
    [filteredApps, visibleLimit]
  );

  const isSelecting = selectedPackages.length > 0;
  const selectedSet = useMemo(() => new Set(selectedPackages), [selectedPackages]);

  const allFilteredSelected =
    filteredApps.length > 0 && filteredApps.every((a) => selectedSet.has(a.packageName));

  const { canRangeSelect, hasRangeGap } = useMemo(() => {
    const orderedIds = filteredApps.map((a) => a.packageName);
    if (selectedPackages.length < 2) return { canRangeSelect: false, hasRangeGap: false };
    let first = -1;
    let last = -1;
    for (let i = 0; i < orderedIds.length; i++) {
      if (selectedSet.has(orderedIds[i])) {
        if (first === -1) first = i;
        last = i;
      }
    }
    if (first === -1 || last <= first) return { canRangeSelect: false, hasRangeGap: false };
    let gap = false;
    for (let i = first + 1; i < last; i++) {
      if (!selectedSet.has(orderedIds[i])) {
        gap = true;
        break;
      }
    }
    return { canRangeSelect: true, hasRangeGap: gap };
  }, [filteredApps, selectedSet, selectedPackages.length]);

  const handleSelectRange = useCallback(() => {
    const orderedIds = filteredApps.map((a) => a.packageName);
    let first = -1;
    let last = -1;
    for (let i = 0; i < orderedIds.length; i++) {
      if (selectedSet.has(orderedIds[i])) {
        if (first === -1) first = i;
        last = i;
      }
    }
    if (first === -1 || last <= first) return;
    const rangeIds = orderedIds.slice(first, last + 1);
    setSelectedPackages((prev) => Array.from(new Set([...prev, ...rangeIds])));
  }, [filteredApps, selectedSet]);

  const toggleSelect = useCallback((packageName: string) => {
    setSelectedPackages((prev) =>
      prev.includes(packageName) ? prev.filter((p) => p !== packageName) : [...prev, packageName]
    );
  }, []);

  const cancelLongPress = useCallback(() => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pointerStartRef.current = null;
  }, []);

  const handlePointerDown = useCallback((packageName: string, e: React.PointerEvent) => {
    longPressTriggeredRef.current = false;
    pointerStartRef.current = { x: e.clientX, y: e.clientY };
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
    }
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      setSelectedPackages((prev) => (prev.includes(packageName) ? prev : [...prev, packageName]));
    }, 420);
  }, []);

  const handlePointerMove = useCallback(
    (e: React.PointerEvent) => {
      if (!pointerStartRef.current || longPressTimerRef.current === null) return;
      const dx = Math.abs(e.clientX - pointerStartRef.current.x);
      const dy = Math.abs(e.clientY - pointerStartRef.current.y);
      if (dx > 10 || dy > 10) {
        cancelLongPress();
      }
    },
    [cancelLongPress]
  );

  const handleRowClick = useCallback(
    (app: InstalledApp) => {
      if (longPressTriggeredRef.current) {
        longPressTriggeredRef.current = false;
        return;
      }
      if (selectedPackagesRef.current.length > 0) {
        toggleSelect(app.packageName);
        return;
      }
      setSelectedApp(app);
    },
    [toggleSelect]
  );

  const handleUninstallSelected = () => {
    if (selectedPackages.length === 0) return;

    const orderedSelected = filteredApps
      .filter((a) => selectedSet.has(a.packageName))
      .concat(
        effectiveApps.filter(
          (a) =>
            selectedSet.has(a.packageName) &&
            !filteredApps.some((f) => f.packageName === a.packageName)
        )
      );

    const queueItems: QueueItemState[] = orderedSelected.map((a, idx) => ({
      packageName: a.packageName,
      name: a.name,
      status: idx === 0 ? 'active' : 'pending',
    }));
    const targets = queueItems.map((q) => q.packageName);

    setSelectedPackages([]);
    onSelectionHeaderChange?.(null);

    if (!inAndroid) {
      setBatchQueue({
        active: true,
        items: queueItems,
        currentIndex: 0,
        cancelled: false,
        mode: 'preview',
      });
      return;
    }

    setBatchQueue({
      active: true,
      items: queueItems,
      currentIndex: 0,
      cancelled: false,
      mode: 'native',
    });

    if (targets.length === 1 || hasNativeMultiUninstall()) {
      const ok = uninstallInstalledApps(targets);
      if (!ok) {
        setBatchQueue(null);
        onShowToast('Unable to start app uninstall');
      }
      return;
    }

    const [firstPkg, ...restPkgs] = targets;
    fallbackUninstallQueueRef.current = restPkgs;
    const ok = uninstallInstalledApp(firstPkg);
    if (!ok) {
      fallbackUninstallQueueRef.current = [];
      setBatchQueue(null);
      onShowToast('Unable to start app uninstall');
    }
  };

  const handleCancelRemainingUninstalls = () => {
    if (!batchQueue) return;
    if (batchQueue.mode === 'native') {
      cancelNativeBatchUninstall();
      fallbackUninstallQueueRef.current = [];
    }
    setBatchQueue((prev) =>
      prev
        ? {
            ...prev,
            active: false,
            cancelled: true,
            items: prev.items.map((it) =>
              it.status === 'pending' || (prev.mode === 'preview' && it.status === 'active')
                ? { ...it, status: 'skipped' }
                : it
            ),
          }
        : null
    );
    onShowToast('Cancelled remaining uninstalls');
  };

  const handlePreviewStepAction = (confirmUninstall: boolean) => {
    if (!batchQueue || batchQueue.mode !== 'preview') return;
    const curr = batchQueue.items[batchQueue.currentIndex];
    if (!curr) {
      setBatchQueue((prev) => (prev ? { ...prev, active: false } : null));
      return;
    }
    if (confirmUninstall) {
      setPreviewRemovedPkgs((prev) => {
        const next = new Set(prev);
        next.add(curr.packageName);
        return next;
      });
    }
    const nextIdx = batchQueue.currentIndex + 1;
    const hasMore = nextIdx < batchQueue.items.length;
    setBatchQueue((prev) => {
      if (!prev) return null;
      const updated = prev.items.map((it, i) => {
        if (i === prev.currentIndex) {
          return { ...it, status: confirmUninstall ? ('done' as const) : ('skipped' as const) };
        }
        if (hasMore && i === nextIdx) {
          return { ...it, status: 'active' as const };
        }
        return it;
      });
      return {
        ...prev,
        active: hasMore,
        currentIndex: hasMore ? nextIdx : prev.currentIndex,
        items: updated,
      };
    });
  };

  const singleSelectedApp = useMemo(
    () =>
      selectedPackages.length === 1
        ? effectiveApps.find((a) => a.packageName === selectedPackages[0]) || null
        : null,
    [effectiveApps, selectedPackages]
  );

  const selectedBytes = useMemo(
    () =>
      effectiveApps
        .filter((a) => selectedSet.has(a.packageName))
        .reduce((acc, a) => acc + (a.size || 0), 0),
    [effectiveApps, selectedSet]
  );

  useEffect(() => {
    if (!onSelectionHeaderChange) return;
    if (!isSelecting) {
      onSelectionHeaderChange(null);
      return;
    }
    onSelectionHeaderChange({
      selectedCount: selectedPackages.length,
      totalCount: filteredApps.length,
      totalBytes: selectedBytes,
      allSelected: allFilteredSelected,
      canRangeSelect,
      hasRangeGap,
      onClear: () => {
        setSelectedPackages([]);
      },
      onToggleSelectAll: () => {
        setSelectedPackages(
          allFilteredSelected ? [] : filteredApps.map((a) => a.packageName)
        );
      },
      onSelectRange: handleSelectRange,
    });
  }, [
    onSelectionHeaderChange,
    isSelecting,
    selectedPackages.length,
    filteredApps,
    selectedBytes,
    allFilteredSelected,
    canRangeSelect,
    hasRangeGap,
    handleSelectRange,
  ]);

  useEffect(() => {
    return () => {
      onSelectionHeaderChange?.(null);
    };
  }, [onSelectionHeaderChange]);

  return (
    <div className="max-w-5xl mx-auto pb-24">
      {/* Search Bar & Strictly 3 Filter Tabs */}
      <div className="px-4 sm:px-6 py-3 space-y-2.5">
        <div className="relative">
          <Search
            size={16}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search installed apps or package name..."
            className="w-full pl-9 pr-9 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:border-blue-600"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600"
              aria-label="Clear app search"
            >
              <X size={15} />
            </button>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {[
              { id: 'user' as const, label: `User Apps (${userCount})` },
              { id: 'system' as const, label: `System Apps (${systemCount})` },
              { id: 'all' as const, label: `All Apps (${effectiveApps.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setFilterMode(tab.id);
                  setSelectedPackages([]);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                  filterMode === tab.id
                    ? 'bg-blue-600 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {filteredApps.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setSelectedPackages(
                  allFilteredSelected ? [] : filteredApps.map((a) => a.packageName)
                );
              }}
              className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 shrink-0"
            >
              {allFilteredSelected ? 'Deselect All' : 'Select All'}
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      {loading && apps.length === 0 ? (
        <div className="mx-4 sm:mx-6 py-16 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl">
          <div className="w-7 h-7 mx-auto mb-3 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            Loading installed apps...
          </p>
        </div>
      ) : filteredApps.length === 0 ? (
        <div className="mx-4 sm:mx-6 py-14 px-4 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-2.5">
          <Smartphone size={36} className="mx-auto text-slate-300 dark:text-slate-600" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
            {inAndroid
              ? 'No matching installed apps found'
              : 'Installed device apps appear inside the Android APK'}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {inAndroid
              ? 'Try clearing your search or switching between User Apps, System Apps, and All Apps.'
              : 'Use the APK category from Home to inspect standalone installer packages.'}
          </p>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="px-4 sm:px-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 sm:gap-3">
          {renderedApps.map((app) => {
            const isSelected = selectedSet.has(app.packageName);
            const versionLabel = app.versionName ? `v${app.versionName}` : 'v1.0';
            const dateLabel = app.modifiedAt ? formatDateTime(app.modifiedAt) : 'Unknown';
            return (
              <div
                key={app.packageName}
                onPointerDown={(e) => handlePointerDown(app.packageName, e)}
                onPointerMove={handlePointerMove}
                onPointerUp={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onClick={() => handleRowClick(app)}
                className={`cv-tile relative p-3 rounded-2xl border cursor-pointer select-none flex flex-col gap-2.5 ${
                  isSelected
                    ? 'bg-blue-50/90 dark:bg-blue-950/40 border-blue-500 ring-1 ring-blue-500/40'
                    : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {app.iconUrl ? (
                    <img
                      src={app.iconUrl}
                      alt={app.name}
                      loading="lazy"
                      decoding="async"
                      className="w-10 h-10 rounded-xl shrink-0 object-cover bg-slate-100 dark:bg-slate-800"
                    />
                  ) : (
                    <div className="w-10 h-10 rounded-xl shrink-0 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                      <Package size={18} />
                    </div>
                  )}
                  <div className="flex-1 min-w-0 space-y-0.5">
                    <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {app.name}
                    </div>
                    <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums overflow-hidden">
                      <span className="shrink-0">{versionLabel}</span>
                      <span className="shrink-0">{formatAppSize(app.size)}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums truncate">
                      {dateLabel}
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-0.5">
                  {!isSelecting ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!launchInstalledApp(app.packageName)) {
                          setSelectedApp(app);
                        }
                      }}
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-950/70"
                    >
                      Open
                    </button>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(app.packageName);
                    }}
                    aria-label={`Select ${app.name}`}
                    className="min-w-[24px] min-h-[24px] flex items-center justify-center"
                  >
                    {isSelected ? (
                      <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                        <Check size={12} strokeWidth={3} />
                      </span>
                    ) : (
                      <span className="w-4 h-4 rounded-full border-2 border-slate-300 dark:border-slate-600" />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
          {visibleLimit < filteredApps.length && (
            <div ref={sentinelRef} className="col-span-full py-4 text-center text-xs text-slate-400">
              Loading more apps...
            </div>
          )}
        </div>
      ) : (
        /* App Row Layout: Left Icon | 2 Stacked Lines (Name / Version, Size MB/GB, Install Date) | Right Open & Select */
        <div className="divide-y divide-slate-200/70 dark:divide-slate-800/80 bg-white dark:bg-slate-900 sm:mx-6 sm:rounded-2xl sm:border sm:border-slate-200 sm:dark:border-slate-800 overflow-hidden">
          {renderedApps.map((app) => {
            const isSelected = selectedSet.has(app.packageName);
            const versionLabel = app.versionName ? `v${app.versionName}` : 'v1.0';
            const sizeLabel = formatAppSize(app.size);
            const dateLabel = app.modifiedAt ? formatDateTime(app.modifiedAt) : 'Unknown';
            return (
              <div
                key={app.packageName}
                onPointerDown={(e) => handlePointerDown(app.packageName, e)}
                onPointerMove={handlePointerMove}
                onPointerUp={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onClick={() => handleRowClick(app)}
                className={`cv-row px-4 py-3 flex items-center gap-3 cursor-pointer select-none ${
                  isSelected
                    ? 'bg-blue-50/90 dark:bg-blue-950/40'
                    : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                {/* Left: App Logo/Icon */}
                {app.iconUrl ? (
                  <img
                    src={app.iconUrl}
                    alt={app.name}
                    loading="lazy"
                    decoding="async"
                    className="w-10 h-10 rounded-xl shrink-0 object-cover bg-slate-100 dark:bg-slate-800"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl shrink-0 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                    <Package size={19} />
                  </div>
                )}

                {/* Beside Icon: Two Stacked Lines */}
                <div className="flex-1 min-w-0 space-y-1">
                  {/* Top Line: App Name */}
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    {app.name}
                  </div>

                  {/* Bottom Line: Version, Size (MB/GB), and Install/Update Date cleanly separated */}
                  <div className="flex items-center gap-2.5 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums min-w-0 overflow-hidden">
                    <span className="shrink-0 whitespace-nowrap">{versionLabel}</span>
                    <span className="shrink-0 whitespace-nowrap">{sizeLabel}</span>
                    <span className="truncate">{dateLabel}</span>
                  </div>
                </div>

                {/* Right: Compact Open and Select controls */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {!isSelecting && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!launchInstalledApp(app.packageName)) {
                          setSelectedApp(app);
                        }
                      }}
                      className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-950/70 shrink-0"
                    >
                      Open
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(app.packageName);
                    }}
                    aria-label={`Select ${app.name}`}
                    className="min-w-[30px] min-h-[30px] flex items-center justify-center shrink-0"
                  >
                    {isSelected ? (
                      <span className="w-5 h-5 rounded-full bg-blue-600 text-white flex items-center justify-center">
                        <Check size={12} strokeWidth={3} />
                      </span>
                    ) : (
                      <span className="w-4 h-4 rounded-full border-2 border-slate-300 dark:border-slate-600 hover:border-blue-500 transition-colors" />
                    )}
                  </button>
                </div>
              </div>
            );
          })}
          {visibleLimit < filteredApps.length && (
            <div ref={sentinelRef} className="py-4 text-center text-xs text-slate-400">
              Loading more apps...
            </div>
          )}
        </div>
      )}

      {/* Multi-Select Bottom Action Bar */}
      {isSelecting && (
        <div className="fixed bottom-0 left-0 right-0 z-40 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 shadow-lg">
          <div className="max-w-3xl mx-auto px-3 py-2 flex items-center justify-around gap-2">
            <button
              type="button"
              onClick={handleUninstallSelected}
              className="min-h-[48px] flex-1 flex flex-col items-center justify-center gap-1 rounded-xl text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold"
            >
              <Trash2 size={18} />
              <span>Uninstall ({selectedPackages.length})</span>
            </button>

            {singleSelectedApp && (
              <>
                {singleSelectedApp.apkPath && (
                  <button
                    type="button"
                    onClick={() => {
                      onBackupApk(singleSelectedApp);
                      setSelectedPackages([]);
                    }}
                    className="min-h-[48px] flex-1 flex flex-col items-center justify-center gap-1 rounded-xl text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 text-xs font-medium"
                  >
                    <FolderDown size={18} />
                    <span>Backup APK</span>
                  </button>
                )}

                {singleSelectedApp.apkPath && (
                  <button
                    type="button"
                    onClick={() => {
                      onShareApk(singleSelectedApp);
                      setSelectedPackages([]);
                    }}
                    className="min-h-[48px] flex-1 flex flex-col items-center justify-center gap-1 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
                  >
                    <Share2 size={18} />
                    <span>Share APK</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    openInstalledAppDetails(singleSelectedApp.packageName);
                    setSelectedPackages([]);
                  }}
                  className="min-h-[48px] flex-1 flex flex-col items-center justify-center gap-1 rounded-xl text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium"
                >
                  <Info size={18} />
                  <span>App Info</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Sequential Batch Uninstall Queue Modal */}
      {batchQueue && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55">
          <div
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
            role="dialog"
            aria-modal="true"
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Sequential Uninstall
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  {batchQueue.active
                    ? `Processing app ${Math.min(batchQueue.currentIndex + 1, batchQueue.items.length)} of ${batchQueue.items.length}`
                    : batchQueue.cancelled
                      ? 'Remaining uninstalls cancelled'
                      : 'Uninstall queue finished'}
                </p>
              </div>
              {!batchQueue.active && (
                <button
                  type="button"
                  onClick={() => setBatchQueue(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              )}
            </div>

            <div className="p-4 max-h-64 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {batchQueue.items.map((item, idx) => (
                <div
                  key={item.packageName}
                  className="py-2.5 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-5 h-5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold flex items-center justify-center shrink-0 tabular-nums">
                      {idx + 1}
                    </span>
                    <span className="font-medium text-slate-800 dark:text-slate-100 truncate">
                      {item.name}
                    </span>
                  </div>
                  <span
                    className={`font-semibold shrink-0 ${
                      item.status === 'active'
                        ? 'text-blue-600 dark:text-blue-400'
                        : item.status === 'done'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : item.status === 'skipped'
                            ? 'text-slate-400'
                            : 'text-slate-500 dark:text-slate-400'
                    }`}
                  >
                    {item.status === 'active'
                      ? 'Uninstalling...'
                      : item.status === 'done'
                        ? 'Removed'
                        : item.status === 'skipped'
                          ? 'Skipped'
                          : 'Queued'}
                  </span>
                </div>
              ))}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
              {batchQueue.active && (
                <button
                  type="button"
                  onClick={handleCancelRemainingUninstalls}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                >
                  Cancel Remaining
                </button>
              )}

              {batchQueue.active && batchQueue.mode === 'preview' && (
                <>
                  <button
                    type="button"
                    onClick={() => handlePreviewStepAction(false)}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Skip App
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePreviewStepAction(true)}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold bg-rose-600 hover:bg-rose-700 text-white"
                  >
                    Confirm Uninstall
                  </button>
                </>
              )}

              {!batchQueue.active && (
                <button
                  type="button"
                  onClick={() => setBatchQueue(null)}
                  className="min-h-[38px] px-5 py-1.5 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                >
                  Done
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* App Action Modal */}
      {selectedApp && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/50"
          onClick={() => setSelectedApp(null)}
        >
          <div
            className="w-full sm:max-w-sm bg-white dark:bg-slate-900 border-t sm:border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3 min-w-0">
                {selectedApp.iconUrl ? (
                  <img
                    src={selectedApp.iconUrl}
                    alt={selectedApp.name}
                    className="w-10 h-10 rounded-xl shrink-0"
                  />
                ) : (
                  <div className="w-10 h-10 rounded-xl shrink-0 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 flex items-center justify-center">
                    <Package size={20} />
                  </div>
                )}
                <div className="min-w-0">
                  <div className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                    {selectedApp.name}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate tabular-nums">
                    v{selectedApp.versionName || '1.0'} · {formatAppSize(selectedApp.size)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedApp(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-2 divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              <button
                type="button"
                onClick={() => {
                  const ok = launchInstalledApp(selectedApp.packageName);
                  setSelectedApp(null);
                  if (!ok) onShowToast('Unable to launch this app');
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl"
              >
                <ExternalLink size={17} className="text-blue-600" />
                <span>Open App</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  openInstalledAppDetails(selectedApp.packageName);
                  setSelectedApp(null);
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl"
              >
                <Info size={17} className="text-slate-500" />
                <span>App Info</span>
              </button>

              {selectedApp.apkPath && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      onBackupApk(selectedApp);
                      setSelectedApp(null);
                    }}
                    className="w-full px-4 py-3 flex items-center gap-3 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl"
                  >
                    <FolderDown size={17} className="text-emerald-600" />
                    <span>Backup APK to Download</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onShareApk(selectedApp);
                      setSelectedApp(null);
                    }}
                    className="w-full px-4 py-3 flex items-center gap-3 text-left text-slate-800 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl"
                  >
                    <Share2 size={17} className="text-indigo-600" />
                    <span>Share APK</span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  uninstallInstalledApp(selectedApp.packageName);
                  setSelectedApp(null);
                }}
                className="w-full px-4 py-3 flex items-center gap-3 text-left text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-xl"
              >
                <Trash2 size={17} />
                <span>{selectedApp.isSystemApp ? 'Uninstall / Updates' : 'Uninstall'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
