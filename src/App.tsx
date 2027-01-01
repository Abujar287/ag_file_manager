import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActiveScreen,
  AnalyzerToolType,
  AppSettings,
  CategoryType,
  ClipboardState,
  FileNode,
  FolderSizeStats,
  InstalledApp,
  SelectionHeaderState,
  SortBy,
  SortOrder,
  TabWindow,
  ViewMode,
} from './types/fileManager';
import { INITIAL_FILES } from './data/initialFileSystem';
import { computeMultiSelectionStats, getBaseName, getNodePath, inferFileKind } from './utils/formatters';
import { buildZipBlob, triggerBlobDownload } from './utils/zipExport';
import { SelectionHeaderBar, TopBar } from './components/TopBar';
import { NavigationDrawer } from './components/NavigationDrawer';
import { HomeDashboard } from './components/HomeDashboard';
import { FileBrowser } from './components/FileBrowser';
import { AnalyzerView } from './components/AnalyzerView';
import { InstalledAppsView } from './components/InstalledAppsView';
import { WindowsManagerView } from './components/WindowsManagerView';
import { MoveTargetModal } from './components/MoveTargetModal';
import { BatchRenameDialog } from './components/BatchRenameDialog';
import { UpdateModal } from './components/UpdateModal';
import { ViewSortModal } from './components/ViewSortModal';
import { SettingsView } from './components/SettingsView';
import { AboutView } from './components/AboutView';
import {
  DeleteConfirmDialog,
  FileViewerDialog,
  NewItemDialog,
  PropertiesDialog,
} from './components/Dialogs';
import { ExitConfirmDialog } from './components/ExitConfirmDialog';
import { StoragePermissionModal } from './components/StoragePermissionModal';
import {
  DeviceStorageStats,
  checkStoragePermissionGranted,
  exitApplication,
  getLiveStorageStats,
  getNativeBridge,
  getRunningAppVersion,
  invalidateNativeFolderSizeCache,
  isRunningInAndroidApp,
  requestNativeFolderSizes,
  requestStoragePermission,
} from './services/deviceStorageService';
import { APP_VERSION_NAME } from './versionInfo';
import type { RemoteUpdateManifest } from './services/updateTypes';

const LATEST_VERSION_NAME = APP_VERSION_NAME;
const MAX_WINDOWS = 6;

function screensEqual(a: ActiveScreen, b: ActiveScreen): boolean {
  if (a.type !== b.type) return false;
  switch (a.type) {
    case 'home':
    case 'windows':
    case 'settings':
    case 'about':
      return true;
    case 'folder':
      return b.type === 'folder' && a.folderId === b.folderId;
    case 'category':
      return b.type === 'category' && a.category === b.category;
    case 'analyzer':
      return b.type === 'analyzer' && a.tool === b.tool;
  }
}

function getScreenTitle(screen: ActiveScreen, files: FileNode[]): string {
  switch (screen.type) {
    case 'home':
      return 'Home';
    case 'windows':
      return 'Windows';
    case 'folder': {
      const node = files.find((f) => f.id === screen.folderId);
      return node?.name || 'Folder';
    }
    case 'category': {
      const labels: Record<string, string> = {
        images: 'Images',
        videos: 'Videos',
        audio: 'Audio',
        apps: 'Apps',
        apk_files: 'APK Files',
        new_files: 'New Files',
        compressed: 'Compressed',
        documents: 'Documents',
        recycle_bin: 'Recycle Bin',
        cleaner: 'Cleaner',
        disguised_videos: 'Disguised videos',
        disguised_images: 'Disguised images',
        view_on_pc: 'View on PC',
        cloud_drive: 'Cloud Drive',
        lan: 'LAN',
        ftp: 'FTP',
        all_tools: 'All Tools',
      };
      return labels[screen.category] || 'Category';
    }
    case 'analyzer': {
      const labels: Record<AnalyzerToolType, string> = {
        file_analyzer: 'File Analyzer',
        large_files: 'Large Files',
        recent_files: 'Recent Files',
        empty_folders: 'Empty Folders',
        app_cache: 'Apps Cache',
        duplicate_files: 'Duplicate Files',
      };
      return labels[screen.tool];
    }
    case 'settings':
      return 'Settings';
    case 'about':
      return 'About';
  }
}

const FILES_STORAGE_KEY = 'ag_fm_files_v2';
const SETTINGS_STORAGE_KEY = 'ag_fm_settings_v2';

const runningVersion = getRunningAppVersion();

const DEFAULT_SETTINGS: AppSettings = {
  showHiddenFiles: false,
  showThumbnails: true,
  theme: 'system',
  viewMode: 'list',
  sortBy: 'name',
  sortOrder: 'asc',
  sdCardMounted: true,
  updateScenario: 'available',
  currentVersionCode: runningVersion.versionCode,
  currentVersionName: runningVersion.versionName,
};

function createNativeRootNodes(internalPath = '/storage/emulated/0', sdPath?: string): FileNode[] {
  const now = Date.now();
  const roots: FileNode[] = [
    {
      id: 'internal_root',
      name: 'Internal',
      parentId: null,
      kind: 'folder',
      size: 0,
      modifiedAt: now,
      realPath: internalPath,
    },
    {
      id: 'sd_root',
      name: 'External',
      parentId: null,
      kind: 'folder',
      size: 0,
      modifiedAt: now,
      realPath: sdPath || '/storage/sdcard1',
    },
  ];
  return roots;
}

export default function App() {
  const [files, setFiles] = useState<FileNode[]>(() => {
    if (isRunningInAndroidApp()) {
      return createNativeRootNodes();
    }
    try {
      const raw = localStorage.getItem(FILES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as FileNode[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed.map((n) =>
            n.id === 'internal_root'
              ? { ...n, name: 'Internal' }
              : n.id === 'sd_root'
                ? { ...n, name: 'External' }
                : n
          );
        }
      }
    } catch {
      // ignore storage read errors
    }
    return INITIAL_FILES;
  });

  const [settings, setSettings] = useState<AppSettings>(() => {
    const liveVer = getRunningAppVersion();
    try {
      const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<AppSettings>;
        return {
          ...DEFAULT_SETTINGS,
          ...parsed,
          currentVersionCode: liveVer.versionCode,
          currentVersionName: liveVer.versionName,
        };
      }
    } catch {
      // ignore storage read errors
    }
    return {
      ...DEFAULT_SETTINGS,
      currentVersionCode: liveVer.versionCode,
      currentVersionName: liveVer.versionName,
    };
  });

  const fileUploadInputRef = useRef<HTMLInputElement>(null);

  const [windows, setWindows] = useState<TabWindow[]>([]);
  const [activeWindowId, setActiveWindowId] = useState<string | null>(null);
  const [utilityScreen, setUtilityScreen] = useState<ActiveScreen | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [rightMenuOpen, setRightMenuOpen] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [pullStartY, setPullStartY] = useState<number | null>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [clipboard, setClipboard] = useState<ClipboardState | null>(null);
  const [newItemType, setNewItemType] = useState<'folder' | 'text' | 'file' | null>(null);
  const [renameTargetIds, setRenameTargetIds] = useState<string[] | null>(null);
  const [moveTargetIds, setMoveTargetIds] = useState<string[] | null>(null);
  const [propertiesNodes, setPropertiesNodes] = useState<FileNode[] | null>(null);
  const [viewingFile, setViewingFile] = useState<FileNode | null>(null);
  const [viewingContextFiles, setViewingContextFiles] = useState<FileNode[]>([]);
  const [updateModalOpen, setUpdateModalOpen] = useState(false);
  const [detectedUpdateManifest, setDetectedUpdateManifest] = useState<RemoteUpdateManifest | null>(null);
  const [selectionHeader, setSelectionHeader] = useState<SelectionHeaderState | null>(null);
  const [selectionResetToken, setSelectionResetToken] = useState(0);
  const [nativeFolderSizes, setNativeFolderSizes] = useState<Record<string, FolderSizeStats>>({});
  const [viewSortModalOpen, setViewSortModalOpen] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [installedApps, setInstalledApps] = useState<InstalledApp[]>([]);
  const [installedAppsLoading, setInstalledAppsLoading] = useState(false);
  const [nativeEmptyFolders, setNativeEmptyFolders] = useState<FileNode[]>([]);
  const [emptyFoldersLoading, setEmptyFoldersLoading] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    ids: string[];
    permanentOnly: boolean;
    isEmptyBin?: boolean;
  } | null>(null);
  const [apkConflictPrompt, setApkConflictPrompt] = useState<{
    fileName: string;
    reason: string;
  } | null>(null);
  const [playProtectFile, setPlayProtectFile] = useState<FileNode | null>(null);
  const [playProtectScanning, setPlayProtectScanning] = useState(true);

  // Swipe & edge-drag navigation state (DOM-driven to avoid 60fps full-tree re-renders)
  const leftWrapperRef = useRef<HTMLDivElement>(null);
  const leftPanelRef = useRef<HTMLDivElement>(null);
  const leftBackdropRef = useRef<HTMLDivElement>(null);
  const edgeSwipeRef = useRef<{
    active: boolean;
    mode: 'left_drawer' | 'window_swipe';
    startX: number;
    startY: number;
    lastDx: number;
  } | null>(null);

  // Exit dialog & storage permission states (Points 1, 2, 6)
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [storagePermissionOpen, setStoragePermissionOpen] = useState(false);
  const [hasStoragePermission, setHasStoragePermission] = useState(true);
  const [storageStats, setStorageStats] = useState<DeviceStorageStats | null>(null);
  const folderScanInputRef = useRef<HTMLInputElement>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
  }, []);

  const clearSelectionImmediately = useCallback(() => {
    setSelectionHeader(null);
    setSelectionResetToken((n) => n + 1);
  }, []);

  useEffect(() => {
    if (isRunningInAndroidApp()) return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(FILES_STORAGE_KEY, JSON.stringify(files));
      } catch {
        // ignore quota errors
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [files]);

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore quota errors
    }
  }, [settings]);

  useEffect(() => {
    if (!toastMessage) return;
    const t = window.setTimeout(() => setToastMessage(null), 2600);
    return () => window.clearTimeout(t);
  }, [toastMessage]);

  // Single Fixed Theme (Charcoal / Slate Grey) across the entire app
  useEffect(() => {
    document.documentElement.classList.add('dark');
  }, []);

  // Refs keep latest version & toast helper without re-triggering the startup effect on re-renders
  const updateVersionRef = useRef({
    versionName: settings.currentVersionName,
    versionCode: settings.currentVersionCode,
  });
  updateVersionRef.current = {
    versionName: settings.currentVersionName,
    versionCode: settings.currentVersionCode,
  };
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const startupCheckInitializedRef = useRef(false);

  // Lazy-loaded background update check (runs once 2.5s after boot, then every 15 min with dedupe guard)
  useEffect(() => {
    if (startupCheckInitializedRef.current) return;
    startupCheckInitializedRef.current = true;
    let active = true;

    const runSilentUpdateCheck = async () => {
      try {
        const mod = await import('./services/updateChecker');
        if (!active) return;

        const reconciled = mod.reconcilePendingInstallOnStartup();
        if (reconciled.upgraded && reconciled.versionName && reconciled.versionCode) {
          setSettings((prev) => ({
            ...prev,
            currentVersionName: reconciled.versionName!,
            currentVersionCode: reconciled.versionCode!,
            updateScenario: 'up_to_date',
          }));
          showToastRef.current(`Updated to AG File Manager v${reconciled.versionName}`);
          return;
        }

        if (!mod.shouldRunAutoCheck()) return;

        const { versionName, versionCode } = updateVersionRef.current;
        const result = await mod.checkForUpdates({
          currentVersionName: versionName,
          currentVersionCode: versionCode,
          fallbackTargetVersion: LATEST_VERSION_NAME,
        });
        mod.markAutoCheckCompleted();
        if (!active) return;

        if (
          result.status === 'update_available' &&
          result.manifest &&
          !mod.isReleaseDismissed(result.manifest)
        ) {
          setDetectedUpdateManifest(result.manifest);
          setUpdateModalOpen(true);
        }
      } catch {
        // Automatic background checks never block or interrupt startup
      }
    };

    const bootTimer = window.setTimeout(() => {
      void runSilentUpdateCheck();
    }, 2500);
    const intervalTimer = window.setInterval(() => {
      void runSilentUpdateCheck();
    }, 15 * 60 * 1000);

    return () => {
      active = false;
      window.clearTimeout(bootTimer);
      window.clearInterval(intervalTimer);
    };
  }, []);

  // If SD card gets unmounted while viewing an SD folder, safely close SD windows or return Home
  useEffect(() => {
    if (!settings.sdCardMounted) {
      setWindows((prev) => {
        const filtered = prev.filter((win) => {
          if (win.screen.type === 'folder') {
            const path = getNodePath(win.screen.folderId, files);
            return !path.startsWith('/storage/sdcard1');
          }
          return true;
        });
        if (filtered.length !== prev.length && activeWindowId && !filtered.some((w) => w.id === activeWindowId)) {
          setActiveWindowId(null);
        }
        return filtered.length === prev.length ? prev : filtered;
      });
    }
  }, [settings.sdCardMounted, files, activeWindowId]);

  const activeWindow = activeWindowId
    ? windows.find((w) => w.id === activeWindowId) || null
    : null;
  const isHomeActive = !utilityScreen && !activeWindow;
  const activeScreen: ActiveScreen = utilityScreen
    ? utilityScreen
    : activeWindow
      ? activeWindow.screen
      : { type: 'home' };

  const filesRef = useRef(files);
  filesRef.current = files;
  const nativeEmptyFoldersRef = useRef(nativeEmptyFolders);
  nativeEmptyFoldersRef.current = nativeEmptyFolders;
  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  const activeWindowIdRef = useRef(activeWindow?.id ?? null);
  activeWindowIdRef.current = activeWindow?.id ?? null;
  const utilityScreenRef = useRef(utilityScreen);
  utilityScreenRef.current = utilityScreen;
  const activeScreenRef = useRef(activeScreen);
  activeScreenRef.current = activeScreen;
  const storageStatsRef = useRef(storageStats);
  storageStatsRef.current = storageStats;

  const mergeNativeNodes = useCallback((parentId: string | null, incoming: FileNode[], replaceSameParent = false) => {
    setFiles((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]));
      if (replaceSameParent && parentId) {
        for (const [id, node] of byId.entries()) {
          if (node.parentId === parentId && !node.trashed && id !== 'internal_root' && id !== 'sd_root') {
            byId.delete(id);
          }
        }
      }
      for (const item of incoming) {
        const existing = byId.get(item.id);
        byId.set(
          item.id,
          existing
            ? {
                ...item,
                directItemCount: item.directItemCount ?? existing.directItemCount,
                directVisibleItemCount:
                  item.directVisibleItemCount ?? existing.directVisibleItemCount,
              }
            : item
        );
      }
      return Array.from(byId.values());
    });
  }, []);

  const pendingDirRequestsRef = useRef<Map<string, string>>(new Map());
  const pendingCategoryReqRef = useRef<string | null>(null);
  const lastCategoryScanAtRef = useRef<number>(0);
  const pendingAppsReqRef = useRef<string | null>(null);
  const lastAppsScanAtRef = useRef<number>(0);
  const pendingEmptyFoldersReqRef = useRef<string | null>(null);
  const pendingTrashReqRef = useRef<string | null>(null);
  const pendingFolderSizeReqRef = useRef<string | null>(null);

  const invalidateFolderCaches = useCallback((paths?: string[]) => {
    if (!paths || paths.length === 0) {
      setNativeFolderSizes({});
    } else {
      setNativeFolderSizes((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const rawPath of paths) {
          if (!rawPath) continue;
          const normalized = rawPath.replace(/\/+$/, '');
          for (const key of Object.keys(next)) {
            if (
              key === normalized ||
              key.startsWith(`${normalized}/`) ||
              normalized.startsWith(`${key}/`)
            ) {
              delete next[key];
              changed = true;
            }
          }
        }
        return changed ? next : prev;
      });
    }
    invalidateNativeFolderSizeCache(paths);
  }, []);

  const requestSubfolderSizes = useCallback((childNodes: FileNode[]) => {
    if (!isRunningInAndroidApp()) return;
    const paths = childNodes
      .filter((n) => n.kind === 'folder' && !n.trashed && Boolean(n.realPath))
      .map((n) => n.realPath as string);
    if (paths.length === 0) return;
    const reqId = `fsize_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    pendingFolderSizeReqRef.current = reqId;
    requestNativeFolderSizes(reqId, paths);
  }, []);

  const loadNativeFolder = useCallback((folderId: string, explicitPath?: string) => {
    const bridge = getNativeBridge();
    if (!bridge) return;

    const currentFiles = filesRef.current;
    const stats = storageStatsRef.current;
    const targetNode = currentFiles.find((n) => n.id === folderId);
    const targetPath =
      explicitPath ||
      targetNode?.realPath ||
      (folderId === 'internal_root'
        ? stats?.internal?.rootPath || '/storage/emulated/0'
        : folderId === 'sd_root'
          ? stats?.external?.rootPath || ''
          : getNodePath(folderId, currentFiles));

    if (!targetPath) return;

    if (typeof bridge.listDirectoryAsync === 'function') {
      const reqId = `dir_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      pendingDirRequestsRef.current.set(reqId, folderId);
      try {
        bridge.listDirectoryAsync(reqId, targetPath);
        return;
      } catch {
        pendingDirRequestsRef.current.delete(reqId);
      }
    }

    if (typeof bridge.listDirectory === 'function') {
      try {
        const jsonStr = bridge.listDirectory(targetPath);
        if (jsonStr) {
          const parsed = JSON.parse(jsonStr) as FileNode[];
          if (Array.isArray(parsed)) {
            const normalized = parsed.map((item) => ({
              ...item,
              parentId: folderId,
            }));
            mergeNativeNodes(folderId, normalized, true);
            requestSubfolderSizes(normalized);
          }
        }
      } catch (e) {
        console.warn('Native directory reading failed:', e);
      }
    }
  }, [mergeNativeNodes, requestSubfolderSizes]);

  const triggerAsyncCategoryScan = useCallback((force = false) => {
    const bridge = getNativeBridge();
    if (!bridge) return;
    const now = Date.now();
    if (!force && lastCategoryScanAtRef.current > 0 && now - lastCategoryScanAtRef.current < 30000) {
      return;
    }
    lastCategoryScanAtRef.current = now;
    if (typeof bridge.scanAllCategoriesAsync === 'function') {
      const reqId = `cat_${now}`;
      pendingCategoryReqRef.current = reqId;
      try {
        bridge.scanAllCategoriesAsync(reqId);
        return;
      } catch {
        // fall through
      }
    }
    if (typeof bridge.scanAllCategories === 'function') {
      window.setTimeout(() => {
        try {
          const raw = bridge.scanAllCategories!();
          if (raw) {
            const scanned = JSON.parse(raw) as FileNode[];
            if (Array.isArray(scanned) && scanned.length > 0) {
              mergeNativeNodes(null, scanned, false);
            }
          }
        } catch (err) {
          console.warn('Category scan skipped:', err);
        }
      }, 40);
    }
  }, [mergeNativeNodes]);

  const loadInstalledApps = useCallback((force = false) => {
    const bridge = getNativeBridge();
    if (!bridge) return;
    const now = Date.now();
    if (!force && lastAppsScanAtRef.current > 0 && now - lastAppsScanAtRef.current < 30000) {
      return;
    }
    lastAppsScanAtRef.current = now;

    if (typeof bridge.getInstalledAppsAsync === 'function') {
      const reqId = `apps_${now}`;
      pendingAppsReqRef.current = reqId;
      setInstalledAppsLoading(true);
      try {
        bridge.getInstalledAppsAsync(reqId);
        return;
      } catch {
        setInstalledAppsLoading(false);
      }
    }
    if (typeof bridge.getInstalledApps === 'function') {
      setInstalledAppsLoading(true);
      window.setTimeout(() => {
        try {
          const raw = bridge.getInstalledApps!();
          const parsed = raw ? (JSON.parse(raw) as InstalledApp[]) : [];
          if (Array.isArray(parsed)) {
            setInstalledApps(parsed);
          }
        } catch {
          // ignore
        } finally {
          setInstalledAppsLoading(false);
        }
      }, 30);
    }
  }, []);

  const loadNativeEmptyFolders = useCallback(() => {
    const bridge = getNativeBridge();
    if (!bridge) return;
    if (typeof bridge.findEmptyFoldersAsync === 'function') {
      const reqId = `empty_${Date.now()}`;
      pendingEmptyFoldersReqRef.current = reqId;
      setEmptyFoldersLoading(true);
      try {
        bridge.findEmptyFoldersAsync(reqId);
        return;
      } catch {
        setEmptyFoldersLoading(false);
      }
    }
    if (typeof bridge.findEmptyFolders === 'function') {
      setEmptyFoldersLoading(true);
      window.setTimeout(() => {
        try {
          const raw = bridge.findEmptyFolders!();
          const parsed = raw ? (JSON.parse(raw) as FileNode[]) : [];
          if (Array.isArray(parsed)) {
            setNativeEmptyFolders(parsed);
          }
        } catch {
          // ignore
        } finally {
          setEmptyFoldersLoading(false);
        }
      }, 20);
    }
  }, []);

  const loadNativeTrashItems = useCallback(() => {
    const bridge = getNativeBridge();
    if (!bridge) return;
    if (typeof bridge.getTrashItemsAsync === 'function') {
      const reqId = `trash_${Date.now()}`;
      pendingTrashReqRef.current = reqId;
      try {
        bridge.getTrashItemsAsync(reqId);
        return;
      } catch {
        // fall through
      }
    }
    if (typeof bridge.getTrashItems === 'function') {
      try {
        const raw = bridge.getTrashItems();
        const parsed = raw ? (JSON.parse(raw) as FileNode[]) : [];
        if (Array.isArray(parsed)) {
          setFiles((prev) => [
            ...parsed.map((item) => ({ ...item, trashed: true })),
            ...prev.filter((n) => !n.trashed),
          ]);
        }
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshNativeDeviceState = async () => {
    const granted = await checkStoragePermissionGranted();
    setHasStoragePermission(granted);

    const totalFilesBytes = files.reduce(
      (acc, f) => acc + (f.kind === 'folder' ? 0 : f.size),
      0
    );
    const stats = await getLiveStorageStats(totalFilesBytes);
    setStorageStats(stats);

    if (isRunningInAndroidApp()) {
      setSettings((prev) => ({
        ...prev,
        sdCardMounted: Boolean(stats.external?.isMounted),
      }));
    }

    const bridge = getNativeBridge();
    if (!bridge) return;

    // Ensure root nodes reflect true device paths
    const internalRootPath = stats.internal?.rootPath || '/storage/emulated/0';
    const sdRootPath = stats.external?.isMounted ? stats.external.rootPath : undefined;
    mergeNativeNodes(null, createNativeRootNodes(internalRootPath, sdRootPath), false);

    loadNativeFolder('internal_root', internalRootPath);
    if (sdRootPath) {
      loadNativeFolder('sd_root', sdRootPath);
    }

    window.setTimeout(() => {
      loadInstalledApps(true);
      loadNativeTrashItems();
      if (granted) {
        triggerAsyncCategoryScan(true);
        loadNativeEmptyFolders();
      }
    }, 120);
  };

  // Initialize live device storage stats & async native event listeners
  useEffect(() => {
    refreshNativeDeviceState();

    const onPermissionEvent = () => {
      refreshNativeDeviceState();
    };
    const onDirResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        items?: FileNode[];
      };
      if (!detail?.requestId || !Array.isArray(detail.items)) return;
      const folderId = pendingDirRequestsRef.current.get(detail.requestId);
      if (!folderId) return;
      pendingDirRequestsRef.current.delete(detail.requestId);
      const normalized = detail.items.map((item) => ({
        ...item,
        parentId: folderId,
      }));
      mergeNativeNodes(folderId, normalized, true);
      requestSubfolderSizes(normalized);
    };
    const onFolderSizesResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        results?: Array<{
          path?: string;
          totalBytes?: number;
          fileCount?: number;
          folderCount?: number;
        }>;
      };
      if (!detail?.results || !Array.isArray(detail.results) || detail.results.length === 0) return;
      setNativeFolderSizes((prev) => {
        const next = { ...prev };
        let changed = false;
        for (const r of detail.results!) {
          if (!r?.path) continue;
          const entry: FolderSizeStats = {
            totalBytes: Number(r.totalBytes) || 0,
            fileCount: Number(r.fileCount) || 0,
            folderCount: Number(r.folderCount) || 0,
          };
          const prevHit = next[r.path];
          if (
            !prevHit ||
            prevHit.totalBytes !== entry.totalBytes ||
            prevHit.fileCount !== entry.fileCount ||
            prevHit.folderCount !== entry.folderCount
          ) {
            next[r.path] = entry;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };
    const onCategoriesResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        items?: FileNode[];
      };
      if (!detail?.requestId || detail.requestId !== pendingCategoryReqRef.current) return;
      if (Array.isArray(detail.items) && detail.items.length > 0) {
        mergeNativeNodes(null, detail.items, false);
      }
    };
    const onInstalledAppsResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        apps?: InstalledApp[];
      };
      if (!detail?.requestId || detail.requestId !== pendingAppsReqRef.current) return;
      setInstalledAppsLoading(false);
      if (Array.isArray(detail.apps)) {
        setInstalledApps(detail.apps);
      }
    };
    const onAppsChanged = () => {
      loadInstalledApps(true);
    };
    const onEmptyFoldersResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        folders?: FileNode[];
      };
      if (!detail?.requestId || detail.requestId !== pendingEmptyFoldersReqRef.current) return;
      setEmptyFoldersLoading(false);
      if (Array.isArray(detail.folders)) {
        setNativeEmptyFolders(detail.folders);
      }
    };
    const onTrashItemsResult = (ev: Event) => {
      const detail = (ev as CustomEvent).detail as {
        requestId?: string;
        items?: FileNode[];
      };
      if (!detail?.requestId || detail.requestId !== pendingTrashReqRef.current) return;
      if (Array.isArray(detail.items)) {
        setFiles((prev) => [
          ...detail.items!.map((item) => ({ ...item, trashed: true })),
          ...prev.filter((n) => !n.trashed),
        ]);
      }
    };

    const onWindowFocus = () => {
      const screen = activeScreenRef.current;
      if (isRunningInAndroidApp() && screen.type === 'category' && screen.category === 'apps') {
        loadInstalledApps(true);
      }
    };

    window.addEventListener('android_permission_result', onPermissionEvent);
    window.addEventListener('android_dir_result', onDirResult);
    window.addEventListener('android_folder_sizes_result', onFolderSizesResult);
    window.addEventListener('android_categories_result', onCategoriesResult);
    window.addEventListener('android_installed_apps_result', onInstalledAppsResult);
    window.addEventListener('android_apps_changed', onAppsChanged);
    window.addEventListener('android_empty_folders_result', onEmptyFoldersResult);
    window.addEventListener('android_trash_items_result', onTrashItemsResult);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('android_permission_result', onPermissionEvent);
      window.removeEventListener('android_dir_result', onDirResult);
      window.removeEventListener('android_folder_sizes_result', onFolderSizesResult);
      window.removeEventListener('android_categories_result', onCategoriesResult);
      window.removeEventListener('android_installed_apps_result', onInstalledAppsResult);
      window.removeEventListener('android_apps_changed', onAppsChanged);
      window.removeEventListener('android_empty_folders_result', onEmptyFoldersResult);
      window.removeEventListener('android_trash_items_result', onTrashItemsResult);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [loadInstalledApps, mergeNativeNodes, requestSubfolderSizes]);

  const syncScreenSideEffects = useCallback((screen: ActiveScreen) => {
    if (screen.type === 'folder') {
      if (isRunningInAndroidApp()) {
        loadNativeFolder(screen.folderId);
      }
    } else if (screen.type === 'category' && isRunningInAndroidApp()) {
      if (screen.category === 'apps') {
        loadInstalledApps(false);
        triggerAsyncCategoryScan(false);
      } else if (screen.category === 'recycle_bin') {
        loadNativeTrashItems();
      } else {
        triggerAsyncCategoryScan(false);
      }
    } else if (screen.type === 'analyzer' && isRunningInAndroidApp()) {
      if (screen.tool === 'empty_folders') {
        loadNativeEmptyFolders();
      } else {
        triggerAsyncCategoryScan(false);
      }
    }
  }, [loadNativeFolder, loadInstalledApps, loadNativeTrashItems, loadNativeEmptyFolders, triggerAsyncCategoryScan]);

  const navigateInActiveTab = useCallback((screen: ActiveScreen) => {
    setSearchOpen(false);
    setSearchQuery('');
    clearSelectionImmediately();

    if (screen.type === 'home') {
      setUtilityScreen(null);
      setActiveWindowId(null);
      return;
    }

    // Windows, Settings, and About open as dedicated pages/overlays without consuming a browsing tab.
    // Folders, Categories (including Apps), and Analyzer tools open as windows (up to MAX_WINDOWS = 6).
    if (screen.type === 'windows' || screen.type === 'settings' || screen.type === 'about') {
      setUtilityScreen(screen);
      syncScreenSideEffects(screen);
      return;
    }

    const currentFiles = filesRef.current;
    const currentWinId = activeWindowIdRef.current;
    const isCurrentlyOnHome = !currentWinId || utilityScreenRef.current !== null;

    if (isCurrentlyOnHome) {
      if (windowsRef.current.length >= MAX_WINDOWS) {
        setUtilityScreen(null);
        setActiveWindowId(null);
        showToast(`Maximum ${MAX_WINDOWS} windows limit reached. Close a window to open another.`);
        return;
      }

      const id = `win_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const newWin: TabWindow = {
        id,
        title: getScreenTitle(screen, currentFiles),
        screen,
        backStack: [],
      };
      setUtilityScreen(null);
      setWindows((prev) => (prev.length >= MAX_WINDOWS ? prev : [...prev, newWin]));
      setActiveWindowId(id);
      syncScreenSideEffects(screen);
      return;
    }

    const title = getScreenTitle(screen, currentFiles);
    setWindows((prev) =>
      prev.map((w) => {
        if (w.id !== currentWinId) return w;
        if (screensEqual(w.screen, screen)) {
          return { ...w, title, screen };
        }
        return {
          ...w,
          title,
          screen,
          backStack: [...w.backStack, w.screen],
        };
      })
    );
    syncScreenSideEffects(screen);
  }, [syncScreenSideEffects, showToast]);

  // Step-by-step Back Navigation Stack:
  // Any non-home segment returns to the previous screen in backStack until reaching Home
  // (leaving the window open); On Home screen, pressing Back shows Exit Confirmation Dialog!
  const handleBackAction = () => {
    if (exitConfirmOpen) {
      setExitConfirmOpen(false);
      return;
    }
    if (storagePermissionOpen) {
      setStoragePermissionOpen(false);
      return;
    }
    if (viewingFile) {
      setViewingFile(null);
      return;
    }
    if (deleteConfirm) {
      setDeleteConfirm(null);
      return;
    }
    if (propertiesNodes) {
      setPropertiesNodes(null);
      return;
    }
    if (moveTargetIds) {
      setMoveTargetIds(null);
      return;
    }
    if (viewSortModalOpen) {
      setViewSortModalOpen(false);
      return;
    }
    if (renameTargetIds) {
      setRenameTargetIds(null);
      return;
    }
    if (newItemType) {
      setNewItemType(null);
      return;
    }
    if (updateModalOpen) {
      setUpdateModalOpen(false);
      return;
    }
    if (rightMenuOpen) {
      setRightMenuOpen(false);
      return;
    }
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (searchOpen) {
      setSearchOpen(false);
      setSearchQuery('');
      return;
    }

    if (utilityScreen !== null) {
      setUtilityScreen(null);
      return;
    }

    if (activeWindow) {
      if (activeWindow.backStack.length > 0) {
        const prevScreen = activeWindow.backStack[activeWindow.backStack.length - 1];
        const nextStack = activeWindow.backStack.slice(0, -1);
        syncScreenSideEffects(prevScreen);
        const title = getScreenTitle(prevScreen, filesRef.current);
        const targetId = activeWindow.id;
        setWindows((prev) =>
          prev.map((w) =>
            w.id === targetId
              ? {
                  ...w,
                  title,
                  screen: prevScreen,
                  backStack: nextStack,
                }
              : w
          )
        );
        return;
      }

      if (activeWindow.screen.type === 'folder') {
        const currentFolderId = activeWindow.screen.folderId;
        const currentFolder = files.find((f) => f.id === currentFolderId);
        if (currentFolder && currentFolder.parentId && currentFolder.parentId !== null) {
          const parentScreen: ActiveScreen = { type: 'folder', folderId: currentFolder.parentId };
          syncScreenSideEffects(parentScreen);
          const title = getScreenTitle(parentScreen, filesRef.current);
          const targetId = activeWindow.id;
          setWindows((prev) =>
            prev.map((w) =>
              w.id === targetId ? { ...w, title, screen: parentScreen, backStack: [] } : w
            )
          );
          return;
        }
      }

      // Return to Home screen while keeping this window open
      setActiveWindowId(null);
      return;
    }

    // Already on Home: show Exit confirmation dialog!
    setExitConfirmOpen(true);
  };

  // Wire to Android native onBackPressed via window.handleSystemBackButton
  useEffect(() => {
    window.handleSystemBackButton = () => {
      handleBackAction();
    };
    return () => {
      delete window.handleSystemBackButton;
    };
  });

  // Wire to browser back button (popstate)
  useEffect(() => {
    window.history.replaceState({ screen: 'home' }, '');
    window.history.pushState({ screen: 'active' }, '');

    const onPopState = () => {
      window.history.pushState({ screen: 'active' }, '');
      handleBackAction();
    };

    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  });

  const handleRequestStoragePermission = async () => {
    await requestStoragePermission();
    setStoragePermissionOpen(false);
    await refreshNativeDeviceState();

    if (!isRunningInAndroidApp()) {
      setHasStoragePermission(true);
      showToast('Storage permission granted');
      folderScanInputRef.current?.click();
    }
  };

  const handleScanFolder = (eventFileList: FileList | null) => {
    if (!eventFileList || eventFileList.length === 0) return;
    const now = Date.now();
    const createdFolderPaths = new Map<string, string>();
    createdFolderPaths.set('', 'internal_root');

    const newNodes: FileNode[] = [];
    const scannedFiles = Array.from(eventFileList);

    scannedFiles.forEach((f) => {
      const relPath = (f as any).webkitRelativePath || f.name;
      const parts = relPath.split('/');
      const fileName = parts.pop() || f.name;

      let currentPath = '';
      let parentNodeId = 'internal_root';

      parts.forEach((part: string) => {
        const nextPath = currentPath ? `${currentPath}/${part}` : part;
        if (!createdFolderPaths.has(nextPath)) {
          const folderId = `dir_${Math.random().toString(36).slice(2, 8)}_${now}`;
          createdFolderPaths.set(nextPath, folderId);
          newNodes.push({
            id: folderId,
            name: part,
            parentId: parentNodeId,
            kind: 'folder',
            size: 0,
            modifiedAt: now,
          });
        }
        parentNodeId = createdFolderPaths.get(nextPath)!;
        currentPath = nextPath;
      });

      const kind = inferFileKind(fileName);
      newNodes.push({
        id: `scanned_${Math.random().toString(36).slice(2, 8)}_${now}`,
        name: fileName,
        parentId: parentNodeId,
        kind,
        size: f.size,
        modifiedAt: f.lastModified || now,
        hidden: fileName.startsWith('.'),
      });
    });

    setFiles((prev) => {
      const roots = prev.filter((n) => n.id === 'internal_root' || n.id === 'sd_root');
      return [...roots, ...newNodes];
    });

    setHasStoragePermission(true);
    try {
      localStorage.setItem('ag_fm_permission_granted', 'true');
    } catch {
      // ignore
    }
    showToast(`Scanned ${scannedFiles.length} item(s) from phone storage`);
  };

  const handleSelectWindow = useCallback((windowId: string) => {
    const target = windowsRef.current.find((w) => w.id === windowId);
    if (!target) return;
    setSearchOpen(false);
    setSearchQuery('');
    setUtilityScreen(null);
    setActiveWindowId(windowId);
    syncScreenSideEffects(target.screen);
  }, [syncScreenSideEffects]);

  const handleNewWindow = useCallback(() => {
    if (windowsRef.current.length >= MAX_WINDOWS) {
      showToast(`Maximum ${MAX_WINDOWS} windows limit reached`);
      return;
    }
    const id = `win_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
    const screen: ActiveScreen = { type: 'folder', folderId: 'internal_root' };
    const newWin: TabWindow = {
      id,
      title: 'Internal',
      screen,
      backStack: [],
    };
    setUtilityScreen(null);
    setSearchOpen(false);
    setSearchQuery('');
    setWindows((prev) => (prev.length >= MAX_WINDOWS ? prev : [...prev, newWin]));
    setActiveWindowId(id);
    syncScreenSideEffects(screen);
  }, [syncScreenSideEffects, showToast]);

  const handleCloseWindow = useCallback((windowId: string) => {
    setWindows((prev) => {
      const idx = prev.findIndex((w) => w.id === windowId);
      if (idx === -1) return prev;
      const remaining = prev.filter((w) => w.id !== windowId);
      if (activeWindowIdRef.current === windowId) {
        if (remaining.length === 0) {
          setActiveWindowId(null);
        } else {
          const nextWin = remaining[Math.min(idx, remaining.length - 1)];
          setActiveWindowId(nextWin.id);
          syncScreenSideEffects(nextWin.screen);
        }
      }
      return remaining;
    });
  }, [syncScreenSideEffects]);

  const handleCloseOtherWindows = useCallback(() => {
    const currId = activeWindowIdRef.current || activeWindowId;
    setWindows((prev) => {
      if (currId) {
        const target = prev.find((w) => w.id === currId);
        return target ? [target] : (prev.length > 0 ? [prev[0]] : []);
      }
      return prev.length > 0 ? [prev[0]] : [];
    });
    showToast('Closed other tabs');
  }, [activeWindowId, showToast]);

  const handleCloseAllWindows = useCallback(() => {
    setWindows([]);
    setActiveWindowId(null);
    showToast('Closed all windows');
  }, [showToast]);

  const handleChangeSort = (sortBy: SortBy, explicitOrder?: SortOrder) => {
    setSettings((prev) => ({
      ...prev,
      sortBy,
      sortOrder:
        explicitOrder ||
        (prev.sortBy === sortBy && prev.sortOrder === 'asc' ? 'desc' : 'asc'),
    }));
  };

  const handleOpenExternal = (file: FileNode) => {
    const bridge = getNativeBridge();
    if (bridge && file.realPath && typeof bridge.openFile === 'function') {
      const ok = bridge.openFile(file.realPath, '');
      if (ok) return;
    }
    handleDownloadFileCopy(file);
  };

  const handleOpenFile = useCallback((file: FileNode, contextList?: FileNode[]) => {
    const applyContext = () => {
      if (contextList && contextList.length > 0) {
        setViewingContextFiles(contextList);
        return;
      }
      const allFiles = filesRef.current;
      const sameParentMedia = allFiles.filter(
        (n) => !n.trashed && n.parentId === file.parentId && (n.kind === 'image' || n.kind === 'video')
      );
      if (file.kind === 'video') {
        const sameParentVideos = sameParentMedia.filter((n) => n.kind === 'video');
        if (sameParentVideos.length > 1) {
          setViewingContextFiles(sameParentVideos);
          return;
        }
        const allVideos = allFiles.filter((n) => !n.trashed && n.kind === 'video');
        setViewingContextFiles(allVideos.length > 1 ? allVideos : sameParentMedia);
        return;
      }
      setViewingContextFiles(sameParentMedia);
    };
    const bridge = getNativeBridge();
    if (bridge && file.realPath) {
      if (file.kind === 'apk') {
        if (bridge && typeof bridge.checkApkInstallCompatibility === 'function') {
          try {
            const raw = bridge.checkApkInstallCompatibility(file.realPath);
            const compat = JSON.parse(raw) as {
              compatible?: boolean;
              code?: string;
              reason?: string;
            };
            if (compat?.code === 'signature_mismatch') {
              setApkConflictPrompt({
                fileName: file.name,
                reason:
                  compat.reason ||
                  `This APK uses a different signing key than the installed AG File Manager. Uninstall the old app once, then install ${file.name} cleanly.`,
              });
              return;
            }
            if (compat?.code === 'downgrade') {
              showToast(compat.reason || 'Selected APK is older than the installed version.');
              return;
            }
          } catch {
            // continue
          }
        }
        setPlayProtectFile(file);
        setPlayProtectScanning(true);
        window.setTimeout(() => {
          setPlayProtectScanning(false);
        }, 1200);
        return;
      }

      const isPdf = file.name.toLowerCase().endsWith('.pdf');
      if (
        file.kind === 'image' ||
        file.kind === 'video' ||
        file.kind === 'audio' ||
        isPdf
      ) {
        const fileUri =
          file.mediaUrl ||
          `file://${encodeURI(file.realPath).replace(/#/g, '%23')}`;
        applyContext();
        setViewingFile({ ...file, mediaUrl: fileUri });
        return;
      }

      if (file.kind === 'text') {
        if (typeof bridge.readTextFileAsync === 'function') {
          const reqId = `txt_${Date.now()}`;
          const onTextResult = (ev: Event) => {
            const detail = (ev as CustomEvent).detail as {
              requestId?: string;
              content?: string;
            };
            if (!detail || detail.requestId !== reqId) return;
            window.removeEventListener('android_text_result', onTextResult);
            applyContext();
            setViewingFile({ ...file, content: detail.content ?? '' });
          };
          window.addEventListener('android_text_result', onTextResult);
          try {
            bridge.readTextFileAsync(reqId, file.realPath);
            return;
          } catch {
            window.removeEventListener('android_text_result', onTextResult);
          }
        }
        if (typeof bridge.readTextFile === 'function') {
          try {
            const text = bridge.readTextFile(file.realPath);
            applyContext();
            setViewingFile({ ...file, content: text });
            return;
          } catch {
            // fall through to viewer
          }
        }
      }
    }
    applyContext();
    setViewingFile(file);
  }, [showToast]);

  const handleCreateNewItem = (
    name: string,
    type: 'folder' | 'text' | 'file',
    explicitParentId?: string
  ) => {
    const targetParentId =
      explicitParentId ||
      (activeScreen.type === 'folder' ? activeScreen.folderId : 'internal_root');
    const bridge = getNativeBridge();
    if (bridge) {
      const parentPath = getNodePath(targetParentId, files);
      const ok =
        type === 'folder'
          ? bridge.createFolder?.(parentPath, name)
          : bridge.createTextFile?.(parentPath, name, '');
      setNewItemType(null);
      if (ok) {
        invalidateFolderCaches([parentPath]);
        loadNativeFolder(targetParentId, parentPath);
        showToast(`Created ${name} in ${parentPath}`);
      } else {
        showToast(`Failed to create ${name}`);
      }
      return;
    }

    const now = Date.now();
    const newNode: FileNode = {
      id: `node_${now}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      parentId: targetParentId,
      kind: type === 'folder' ? 'folder' : type === 'text' ? 'text' : inferFileKind(name),
      size: type === 'folder' ? 0 : type === 'text' ? 0 : 1024,
      modifiedAt: now,
      hidden: name.startsWith('.'),
      content: type === 'text' ? '' : undefined,
    };

    setFiles((prev) => [newNode, ...prev]);
    setNewItemType(null);
    showToast(`Created ${name} in ${getNodePath(targetParentId, files)}`);
  };

  const handleMoveFilesToFolder = useCallback((ids: string[], targetFolderId: string) => {
    const currentFiles = filesRef.current;
    const targetDir = getNodePath(targetFolderId, currentFiles);
    const targetFolderNode = currentFiles.find((n) => n.id === targetFolderId);
    const bridge = getNativeBridge();

    if (bridge && typeof bridge.copyOrMovePaths === 'function') {
      const lookupPool = [...currentFiles, ...nativeEmptyFoldersRef.current];
      const sourcePaths = ids
        .map((id) => lookupPool.find((n) => n.id === id)?.realPath)
        .filter((p): p is string => Boolean(p));

      if (sourcePaths.length > 0 && targetDir) {
        const ok = bridge.copyOrMovePaths(JSON.stringify(sourcePaths), targetDir, true);
        setMoveTargetIds(null);
        clearSelectionImmediately();
        if (ok) {
          invalidateFolderCaches([...sourcePaths, targetDir]);
          const now = Date.now();
          setFiles((prev) =>
            prev.map((n) => {
              if (!ids.includes(n.id) || n.id === targetFolderId) return n;
              const nextRealPath = `${targetDir.replace(/\/$/, '')}/${n.name}`;
              return {
                ...n,
                parentId: targetFolderId,
                realPath: nextRealPath,
                modifiedAt: now,
              };
            })
          );
          setNativeEmptyFolders((prev) => prev.filter((n) => !ids.includes(n.id)));
          loadNativeFolder(targetFolderId, targetDir);
          showToast(
            `Moved ${sourcePaths.length} item(s) to ${targetFolderNode?.name || 'folder'}`
          );
        } else {
          showToast('Move failed');
        }
        return;
      }
    }

    const now = Date.now();
    setFiles((prev) =>
      prev.map((n) =>
        ids.includes(n.id) && n.id !== targetFolderId
          ? { ...n, parentId: targetFolderId, modifiedAt: now }
          : n
      )
    );
    setMoveTargetIds(null);
    clearSelectionImmediately();
    showToast(`Moved ${ids.length} item(s) to ${targetFolderNode?.name || 'folder'}`);
  }, [clearSelectionImmediately, invalidateFolderCaches, loadNativeFolder, showToast]);

  const handlePaste = (targetFolderId: string) => {
    if (!clipboard) return;
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.copyOrMovePaths === 'function') {
      const sourcePaths = clipboard.itemIds
        .map((id) => files.find((n) => n.id === id)?.realPath)
        .filter((p): p is string => Boolean(p));
      const targetDir = getNodePath(targetFolderId, files);
      if (sourcePaths.length > 0 && targetDir) {
        const isCut = clipboard.mode === 'cut';
        const movedIds = clipboard.itemIds;
        const ok = bridge.copyOrMovePaths(
          JSON.stringify(sourcePaths),
          targetDir,
          isCut
        );
        setClipboard(null);
        if (ok) {
          invalidateFolderCaches([...sourcePaths, targetDir]);
          if (isCut) {
            const now = Date.now();
            setFiles((prev) =>
              prev.map((n) =>
                movedIds.includes(n.id) && n.id !== targetFolderId
                  ? {
                      ...n,
                      parentId: targetFolderId,
                      realPath: `${targetDir.replace(/\/$/, '')}/${n.name}`,
                      modifiedAt: now,
                    }
                  : n
              )
            );
          }
          loadNativeFolder(targetFolderId, targetDir);
          showToast(
            `${isCut ? 'Moved' : 'Copied'} ${sourcePaths.length} item(s)`
          );
        } else {
          showToast('Operation failed');
        }
        return;
      }
    }

    const now = Date.now();

    if (clipboard.mode === 'cut') {
      setFiles((prev) =>
        prev.map((n) =>
          clipboard.itemIds.includes(n.id) && n.id !== targetFolderId
            ? { ...n, parentId: targetFolderId, modifiedAt: now }
            : n
        )
      );
      showToast(`Moved ${clipboard.itemIds.length} item(s)`);
    } else {
      setFiles((prev) => {
        const clones: FileNode[] = [];
        const cloneSubtree = (nodeId: string, newParentId: string, isRootItem: boolean) => {
          const orig = prev.find((f) => f.id === nodeId);
          if (!orig) return;
          const newId = `copy_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const baseName = isRootItem ? `Copy of ${orig.name}` : orig.name;
          clones.push({
            ...orig,
            id: newId,
            name: baseName,
            parentId: newParentId,
            modifiedAt: now,
          });
          if (orig.kind === 'folder') {
            prev
              .filter((child) => child.parentId === orig.id && !child.trashed)
              .forEach((child) => cloneSubtree(child.id, newId, false));
          }
        };

        clipboard.itemIds.forEach((id) => cloneSubtree(id, targetFolderId, true));
        return [...clones, ...prev];
      });
      showToast(`Copied ${clipboard.itemIds.length} item(s)`);
    }
    setClipboard(null);
  };

  const collectSubtreeIds = useCallback((rootIds: string[], allFiles: FileNode[]): Set<string> => {
    const result = new Set<string>(rootIds);
    let added = true;
    while (added) {
      added = false;
      for (let i = 0; i < allFiles.length; i++) {
        const n = allFiles[i];
        if (n.parentId && result.has(n.parentId) && !result.has(n.id)) {
          result.add(n.id);
          added = true;
        }
      }
    }
    return result;
  }, []);

  const handleDelete = useCallback((ids: string[], permanent = false) => {
    clearSelectionImmediately();
    const currentFiles = filesRef.current;
    const subtreeIds = collectSubtreeIds(ids, currentFiles);
    const affectedPaths = ids
      .map((id) => currentFiles.find((n) => n.id === id)?.realPath)
      .filter((p): p is string => Boolean(p));
    const bridge = getNativeBridge();

    if (bridge) {
      if (!permanent && typeof bridge.moveToTrash === 'function') {
        const payload = ids
          .map((id) => currentFiles.find((n) => n.id === id))
          .filter((n): n is FileNode => Boolean(n && n.realPath))
          .map((n) => ({
            id: n.id,
            realPath: n.realPath,
            parentId: n.parentId || 'internal_root',
          }));

        if (payload.length > 0) {
          try {
            const raw = bridge.moveToTrash(JSON.stringify(payload));
            const trashedNodes = raw ? (JSON.parse(raw) as FileNode[]) : [];
            if (Array.isArray(trashedNodes) && trashedNodes.length > 0) {
              invalidateFolderCaches(affectedPaths);
              const normalized = trashedNodes.map((t) => ({
                ...t,
                trashed: true,
              }));
              setFiles((prev) => [
                ...normalized,
                ...prev.filter((n) => !subtreeIds.has(n.id)),
              ]);
              setNativeEmptyFolders((prev) => prev.filter((n) => !subtreeIds.has(n.id)));
              showToast(`Moved ${normalized.length} item(s) to Recycle Bin`);
              return;
            }
          } catch {
            // fall through
          }
        }
      }

      if (permanent && typeof bridge.deletePaths === 'function') {
        const paths = affectedPaths;
        if (paths.length > 0) {
          const ok = bridge.deletePaths(JSON.stringify(paths), false);
          if (ok) {
            invalidateFolderCaches(paths);
            setFiles((prev) => prev.filter((n) => !subtreeIds.has(n.id)));
            setNativeEmptyFolders((prev) => prev.filter((n) => !subtreeIds.has(n.id)));
            showToast(`Permanently deleted ${paths.length} item(s) from phone`);
            return;
          }
        }
      }
    }

    if (permanent) {
      setFiles((prev) => prev.filter((n) => !subtreeIds.has(n.id)));
      showToast(`Permanently deleted ${ids.length} item(s)`);
    } else {
      setFiles((prev) =>
        prev.map((n) =>
          subtreeIds.has(n.id)
            ? {
                ...n,
                trashed: true,
                originalParentId: ids.includes(n.id) ? n.parentId : n.originalParentId ?? n.parentId,
              }
            : n
        )
      );
      showToast(`Moved ${ids.length} item(s) to Recycle Bin`);
    }
  }, [clearSelectionImmediately, collectSubtreeIds, invalidateFolderCaches, showToast]);

  const handleRestore = useCallback((ids: string[]) => {
    clearSelectionImmediately();
    const currentFiles = filesRef.current;
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.restoreFromTrash === 'function') {
      const payload = ids
        .map((id) => currentFiles.find((n) => n.id === id))
        .filter((n): n is FileNode => Boolean(n && n.realPath))
        .map((n) => ({
          id: n.id,
          realPath: n.realPath,
          originalPath: n.originalPath || '',
        }));
      if (payload.length > 0) {
        try {
          const raw = bridge.restoreFromTrash(JSON.stringify(payload));
          const restored = raw ? (JSON.parse(raw) as { id: string; restoredPath: string; success: boolean }[]) : [];
          const restoredOk = restored.filter((r) => r.success);
          const restoredIds = new Set(restoredOk.map((r) => r.id));
          if (restoredIds.size > 0) {
            invalidateFolderCaches(restoredOk.map((r) => r.restoredPath));
            setFiles((prev) => prev.filter((n) => !restoredIds.has(n.id)));
            triggerAsyncCategoryScan(true);
            loadNativeFolder('internal_root');
            showToast(`Restored ${restoredIds.size} item(s)`);
            return;
          }
        } catch {
          // fall through
        }
      }
    }

    const subtreeIds = collectSubtreeIds(ids, currentFiles);
    setFiles((prev) =>
      prev.map((n) =>
        subtreeIds.has(n.id)
          ? {
              ...n,
              trashed: false,
              parentId: ids.includes(n.id)
                ? n.originalParentId || 'internal_root'
                : n.parentId || n.originalParentId || 'internal_root',
            }
          : n
      )
    );
    showToast(`Restored ${ids.length} item(s)`);
  }, [clearSelectionImmediately, collectSubtreeIds, invalidateFolderCaches, loadNativeFolder, showToast, triggerAsyncCategoryScan]);

  const handleEmptyRecycleBin = useCallback(() => {
    clearSelectionImmediately();
    const currentFiles = filesRef.current;
    const bridge = getNativeBridge();
    if (bridge) {
      if (typeof bridge.emptyTrash === 'function') {
        bridge.emptyTrash();
      } else if (typeof bridge.deletePaths === 'function') {
        const trashedPaths = currentFiles
          .filter((n) => n.trashed && n.realPath)
          .map((n) => n.realPath as string);
        if (trashedPaths.length > 0) {
          bridge.deletePaths(JSON.stringify(trashedPaths), false);
        }
      }
    }
    invalidateFolderCaches();
    setFiles((prev) => prev.filter((n) => !n.trashed));
    showToast('Recycle Bin emptied');
  }, [clearSelectionImmediately, invalidateFolderCaches, showToast]);

  const requestDeleteConfirm = useCallback((ids: string[], permanent = false) => {
    if (ids.length === 0) return;
    setDeleteConfirm({ ids, permanentOnly: permanent });
  }, []);

  const requestEmptyRecycleBinConfirm = useCallback(() => {
    setDeleteConfirm({ ids: [], permanentOnly: true, isEmptyBin: true });
  }, []);

  const handleBatchRenameConfirm = (renames: { id: string; newName: string }[]) => {
    const effectiveRenames = renames.filter((r) => {
      const target = files.find((f) => f.id === r.id);
      return target && target.name !== r.newName;
    });

    if (effectiveRenames.length === 0) {
      setRenameTargetIds(null);
      clearSelectionImmediately();
      return;
    }

    const bridge = getNativeBridge();
    if (bridge && typeof bridge.renamePath === 'function') {
      const targetNamesLower = new Set(effectiveRenames.map((r) => r.newName.toLowerCase()));
      const stagedPaths = new Map<string, string>();
      const stamp = Date.now();
      const affectedPaths: string[] = [];

      // Phase 1: Stage items whose existing name collides with any destination name in this batch
      effectiveRenames.forEach((r, idx) => {
        const target = files.find((f) => f.id === r.id);
        if (!target?.realPath) return;
        affectedPaths.push(target.realPath);
        if (targetNamesLower.has(target.name.toLowerCase())) {
          const tempName = `.__ag_ren_${stamp}_${idx}_${target.name}`;
          const ok = bridge.renamePath!(target.realPath, tempName);
          if (ok) {
            const parentPath = target.realPath.replace(/\/[^/]+$/, '');
            stagedPaths.set(r.id, parentPath ? `${parentPath}/${tempName}` : tempName);
          }
        }
      });

      // Phase 2: Rename all items to final names
      let renamedCount = 0;
      const succeededMap = new Map<string, string>();
      for (const r of effectiveRenames) {
        const target = files.find((f) => f.id === r.id);
        const srcPath = stagedPaths.get(r.id) || target?.realPath;
        if (srcPath) {
          const ok = bridge.renamePath(srcPath, r.newName);
          if (ok) {
            renamedCount++;
            succeededMap.set(r.id, r.newName);
          }
        }
      }

      const failedCount = effectiveRenames.length - renamedCount;
      const now = Date.now();
      setFiles((prev) =>
        prev.map((n) => {
          const nextName = succeededMap.get(n.id);
          if (!nextName) return n;
          const parentPath = n.realPath ? n.realPath.replace(/\/[^/]+$/, '') : '';
          return {
            ...n,
            name: nextName,
            kind: n.kind === 'folder' ? 'folder' : inferFileKind(nextName),
            realPath: parentPath ? `${parentPath}/${nextName}` : n.realPath,
            modifiedAt: now,
          };
        })
      );
      setRenameTargetIds(null);
      clearSelectionImmediately();
      invalidateFolderCaches(affectedPaths);
      if (activeScreen.type === 'folder') {
        loadNativeFolder(activeScreen.folderId);
      } else {
        triggerAsyncCategoryScan(true);
      }
      if (renamedCount === 0) {
        showToast('Rename failed (file conflict or permission denied)');
      } else if (failedCount > 0) {
        showToast(`Renamed ${renamedCount} item(s), ${failedCount} failed`);
      } else {
        showToast(`Renamed ${renamedCount} item(s)`);
      }
      return;
    }

    const map = new Map(effectiveRenames.map((r) => [r.id, r.newName]));
    const now = Date.now();
    setFiles((prev) =>
      prev.map((n) => {
        const nextName = map.get(n.id);
        if (!nextName) return n;
        return {
          ...n,
          name: nextName,
          kind: n.kind === 'folder' ? 'folder' : inferFileKind(nextName),
          modifiedAt: now,
        };
      })
    );
    setRenameTargetIds(null);
    clearSelectionImmediately();
    showToast(`Renamed ${effectiveRenames.length} item(s)`);
  };

  const handleShare = useCallback(async (ids: string[]) => {
    const currentFiles = filesRef.current;
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.shareFiles === 'function') {
      const paths = ids
        .map((id) => currentFiles.find((f) => f.id === id)?.realPath)
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        bridge.shareFiles(JSON.stringify(paths));
        return;
      }
    }

    const names = currentFiles
      .filter((f) => ids.includes(f.id))
      .map((f) => f.name)
      .join(', ');

    if (navigator.share) {
      try {
        await navigator.share({
          title: 'AG File Manager',
          text: `Sharing from AG File Manager: ${names}`,
        });
        return;
      } catch {
        // user cancelled share sheet
      }
    }
    showToast(`Ready to share: ${names}`);
  }, [showToast]);

  const handleBackupAppApk = useCallback((app: InstalledApp) => {
    const bridge = getNativeBridge();
    if (!bridge || !app.apkPath || typeof bridge.copyOrMovePaths !== 'function') {
      showToast('APK export is available inside Android app');
      return;
    }
    const internalRoot =
      storageStatsRef.current?.internal?.rootPath || '/storage/emulated/0';
    const downloadDir = `${internalRoot.replace(/\/$/, '')}/Download`;
    const ok = bridge.copyOrMovePaths(JSON.stringify([app.apkPath]), downloadDir, false);
    if (!ok) {
      showToast(`Failed to backup ${app.name}`);
      return;
    }
    const srcName = app.apkPath.split('/').pop() || 'base.apk';
    const safeBase = app.name.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || app.packageName;
    const safeVer = (app.versionName || '1.0').replace(/[^a-zA-Z0-9._-]+/g, '_');
    const targetName = `${safeBase}_v${safeVer}.apk`;
    if (srcName !== targetName && typeof bridge.renamePath === 'function') {
      bridge.renamePath(`${downloadDir}/${srcName}`, targetName);
    }
    invalidateFolderCaches([downloadDir]);
    triggerAsyncCategoryScan(true);
    showToast(`Backed up ${targetName} to Download`);
  }, [invalidateFolderCaches, showToast, triggerAsyncCategoryScan]);

  const handleShareAppApk = useCallback((app: InstalledApp) => {
    const bridge = getNativeBridge();
    if (bridge && app.apkPath && typeof bridge.shareFiles === 'function') {
      bridge.shareFiles(JSON.stringify([app.apkPath]));
    } else {
      showToast('Share APK is available on Android device');
    }
  }, [showToast]);

  const handleToggleFavourite = useCallback((ids: string[]) => {
    setFiles((prev) =>
      prev.map((n) => (ids.includes(n.id) ? { ...n, favourite: !n.favourite } : n))
    );
    showToast('Updated favourites');
  }, [showToast]);

  const handleCompressZip = (ids: string[]) => {
    const targets = files.filter((n) => ids.includes(n.id));
    if (targets.length === 0) return;

    const parentId =
      activeScreen.type === 'folder'
        ? activeScreen.folderId
        : targets[0].parentId || 'internal_root';
    const zipName =
      targets.length === 1
        ? `${targets[0].name.replace(/\.[^.]+$/, '')}.zip`
        : `Archive_${new Date().toISOString().slice(0, 10)}.zip`;

    const totalSize = targets.reduce((acc, t) => acc + Math.max(t.size, 1024), 0);
    const compressedSize = Math.max(512, Math.round(totalSize * 0.65));

    const zipNode: FileNode = {
      id: `zip_${Date.now()}`,
      name: zipName,
      parentId,
      kind: 'archive',
      size: compressedSize,
      modifiedAt: Date.now(),
      content: `ZIP Archive containing: ${targets.map((t) => t.name).join(', ')}`,
    };

    setFiles((prev) => [zipNode, ...prev]);
    showToast(`Compressed into ${zipName}`);
  };

  const handleCleanEmptyFolders = useCallback((ids: string[]) => {
    const currentFiles = filesRef.current;
    const lookupPool = [...nativeEmptyFoldersRef.current, ...currentFiles];
    const bridge = getNativeBridge();
    if (bridge) {
      const paths = ids
        .map((id) => lookupPool.find((n) => n.id === id)?.realPath)
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        if (typeof bridge.deleteEmptyFolders === 'function') {
          bridge.deleteEmptyFolders(JSON.stringify(paths));
        } else if (typeof bridge.deletePaths === 'function') {
          bridge.deletePaths(JSON.stringify(paths), false);
        }
        invalidateFolderCaches(paths);
      }
    }
    setNativeEmptyFolders((prev) => prev.filter((n) => !ids.includes(n.id)));
    setFiles((prev) => prev.filter((n) => !ids.includes(n.id)));
    showToast(`Removed ${ids.length} empty folder(s)`);
    if (isRunningInAndroidApp()) {
      window.setTimeout(() => loadNativeEmptyFolders(), 250);
    }
  }, [invalidateFolderCaches, loadNativeEmptyFolders, showToast]);

  const handleClearAppCache = useCallback((ids: string[]) => {
    const currentFiles = filesRef.current;
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.deletePaths === 'function') {
      const paths = ids
        .map((id) => currentFiles.find((n) => n.id === id)?.realPath)
        .filter((p): p is string => Boolean(p));
      if (paths.length > 0) {
        bridge.deletePaths(JSON.stringify(paths), false);
        invalidateFolderCaches(paths);
      }
    }
    setFiles((prev) => prev.filter((n) => !ids.includes(n.id)));
    showToast('App cache cleared');
  }, [invalidateFolderCaches, showToast]);

  const handleSaveTextFile = (id: string, content: string) => {
    const bridge = getNativeBridge();
    const target = files.find((n) => n.id === id);
    if (bridge && target?.realPath && typeof bridge.writeTextFile === 'function') {
      bridge.writeTextFile(target.realPath, content);
      invalidateFolderCaches([target.realPath]);
    }
    const byteLen = new TextEncoder().encode(content).length;
    setFiles((prev) =>
      prev.map((n) =>
        n.id === id ? { ...n, content, size: byteLen, modifiedAt: Date.now() } : n
      )
    );
    showToast('File saved');
  };

  const handleDownloadFileCopy = (file: FileNode) => {
    if (file.kind === 'archive') {
      const blob = buildZipBlob([
        {
          path: 'README.txt',
          content: file.content || `Exported archive: ${file.name}`,
        },
      ]);
      triggerBlobDownload(blob, file.name);
    } else {
      const blob = new Blob(
        [file.content || `AG File Manager export\nFile: ${file.name}\nSize: ${file.size} bytes`],
        { type: 'text/plain;charset=utf-8' }
      );
      triggerBlobDownload(blob, file.name);
    }
  };

  const handleExtractArchive = useCallback(
    (
      archiveFile: FileNode,
      entries: { name: string; size: number; isFolder: boolean; content?: string }[],
      targetFolderId?: string
    ) => {
      const destParentId =
        targetFolderId ||
        archiveFile.parentId ||
        (activeScreen.type === 'folder' ? activeScreen.folderId : 'internal_root');
      const baseName = getBaseName(archiveFile.name);
      const now = Date.now();

      const folderId = `extracted_${now}_${Math.random().toString(36).slice(2, 6)}`;
      const folderNode: FileNode = {
        id: folderId,
        name: baseName,
        parentId: destParentId,
        kind: 'folder',
        size: 0,
        modifiedAt: now,
      };

      const newNodes: FileNode[] = [folderNode];

      for (const entry of entries) {
        if (entry.isFolder) {
          newNodes.push({
            id: `node_${now}_${Math.random().toString(36).slice(2, 7)}`,
            name: entry.name,
            parentId: folderId,
            kind: 'folder',
            size: 0,
            modifiedAt: now,
          });
        } else {
          newNodes.push({
            id: `node_${now}_${Math.random().toString(36).slice(2, 7)}`,
            name: entry.name,
            parentId: folderId,
            kind: inferFileKind(entry.name),
            size: entry.size || 1024,
            modifiedAt: now,
            content: entry.content,
          });
        }
      }

      setFiles((prev) => [...newNodes, ...prev]);
      showToast(`Extracted ${entries.length} items to "${baseName}"`);

      // If Android bridge is present, sync on device
      const bridge = getNativeBridge();
      if (bridge && typeof bridge.createFolder === 'function') {
        const parentPath = getNodePath(destParentId, filesRef.current);
        if (parentPath) {
          bridge.createFolder(parentPath, baseName);
          const extractedPath = `${parentPath.replace(/\/$/, '')}/${baseName}`;
          for (const entry of entries) {
            if (!entry.isFolder && bridge.createTextFile) {
              bridge.createTextFile(extractedPath, entry.name, entry.content || '');
            }
          }
          invalidateFolderCaches([parentPath, extractedPath]);
        }
      }
    },
    [activeScreen, invalidateFolderCaches, showToast]
  );

  const handleSaveApkToPublicDownloads = (filename: string, sizeBytes: number) => {
    const now = Date.now();
    setFiles((prev) => {
      const hasDownloadDir = prev.some((n) => n.id === 'dir_download' && !n.trashed);
      const baseList = hasDownloadDir
        ? prev.map((n) => (n.id === 'dir_download' ? { ...n, modifiedAt: now } : n))
        : [
            ...prev.filter((n) => n.id !== 'dir_download'),
            {
              id: 'dir_download',
              name: 'Download',
              parentId: 'internal_root',
              kind: 'folder' as const,
              size: 0,
              modifiedAt: now,
            },
          ];

      const filtered = baseList.filter(
        (n) => !(n.parentId === 'dir_download' && n.name === filename)
      );
      const apkNode: FileNode = {
        id: `apk_dl_${now}`,
        name: filename,
        parentId: 'dir_download',
        kind: 'apk',
        size: sizeBytes,
        modifiedAt: now,
        hash: `sha_apk_${filename}`,
      };
      return [apkNode, ...filtered];
    });
    showToast(`Saved ${filename} to Download folder`);
  };

  const handleUploadDeviceFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const targetParentId =
      activeScreen.type === 'folder' ? activeScreen.folderId : 'dir_download';
    const now = Date.now();

    Array.from(fileList).forEach((file) => {
      const kind = inferFileKind(file.name);
      const baseNode: FileNode = {
        id: `up_${now}_${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        parentId: targetParentId,
        kind,
        size: file.size,
        modifiedAt: file.lastModified || now,
        hidden: file.name.startsWith('.'),
      };

      if (kind === 'image' && file.size <= 2 * 1024 * 1024) {
        const reader = new FileReader();
        reader.onload = () => {
          setFiles((prev) => [
            { ...baseNode, thumbnailUrl: reader.result as string },
            ...prev,
          ]);
        };
        reader.readAsDataURL(file);
      } else if (kind === 'text' && file.size <= 512 * 1024) {
        const reader = new FileReader();
        reader.onload = () => {
          setFiles((prev) => [
            { ...baseNode, content: reader.result as string },
            ...prev,
          ]);
        };
        reader.readAsText(file);
      } else {
        setFiles((prev) => [baseNode, ...prev]);
      }
    });

    showToast(`Imported ${fileList.length} file(s)`);
  };

  const handleInstallCompleted = (newVersionName: string, newVersionCode: number) => {
    setSettings((prev) => ({
      ...prev,
      currentVersionName: newVersionName,
      currentVersionCode: newVersionCode,
      updateScenario: 'up_to_date',
    }));
    showToast(`Updated to AG File Manager v${newVersionName}`);
  };

  const renameTargets = renameTargetIds
    ? (() => {
        const poolById = new Map(
          [...files, ...nativeEmptyFolders].map((f) => [f.id, f])
        );
        return renameTargetIds
          .map((id) => poolById.get(id))
          .filter((f): f is FileNode => Boolean(f));
      })()
    : [];

  const currentWindowIdx =
    !utilityScreen && !searchOpen && activeWindow
      ? windows.findIndex((w) => w.id === activeWindow.id)
      : -1;



  const resetLeftDrawerDragStyles = useCallback(() => {
    if (leftWrapperRef.current) {
      leftWrapperRef.current.style.visibility = '';
      leftWrapperRef.current.style.pointerEvents = '';
    }
    if (leftPanelRef.current) {
      leftPanelRef.current.style.transition = '';
      leftPanelRef.current.style.transform = '';
    }
    if (leftBackdropRef.current) {
      leftBackdropRef.current.style.transition = '';
      leftBackdropRef.current.style.opacity = '';
    }
  }, []);

  const handleRootTouchStart = useCallback((e: React.TouchEvent) => {
    if (
      e.touches.length !== 1 ||
      viewingFile ||
      drawerOpen ||
      rightMenuOpen ||
      updateModalOpen ||
      viewSortModalOpen ||
      Boolean(moveTargetIds) ||
      Boolean(renameTargetIds) ||
      Boolean(deleteConfirm) ||
      Boolean(propertiesNodes) ||
      Boolean(newItemType) ||
      exitConfirmOpen ||
      storagePermissionOpen ||
      Boolean(apkConflictPrompt)
    ) {
      edgeSwipeRef.current = null;
      return;
    }

    const touch = e.touches[0];
    const EDGE_ZONE_PX = 30;
    const isLeftEdge = touch.clientX <= EDGE_ZONE_PX;
    const mode: 'left_drawer' | 'window_swipe' = isLeftEdge ? 'left_drawer' : 'window_swipe';

    let el = e.target as HTMLElement | null;
    while (el && el !== e.currentTarget) {
      if (isLeftEdge && el.tagName === 'HEADER') {
        edgeSwipeRef.current = null;
        return;
      }
      if (mode === 'window_swipe' && el.scrollWidth > el.clientWidth + 4) {
        const style = window.getComputedStyle(el);
        if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
          edgeSwipeRef.current = null;
          return;
        }
      }
      el = el.parentElement;
    }

    edgeSwipeRef.current = {
      active: true,
      mode,
      startX: touch.clientX,
      startY: touch.clientY,
      lastDx: 0,
    };
  }, [
    viewingFile,
    drawerOpen,
    rightMenuOpen,
    updateModalOpen,
    viewSortModalOpen,
    moveTargetIds,
    renameTargetIds,
    deleteConfirm,
    propertiesNodes,
    newItemType,
    exitConfirmOpen,
    storagePermissionOpen,
    apkConflictPrompt,
  ]);

  const handleRootTouchMove = useCallback((e: React.TouchEvent) => {
    const state = edgeSwipeRef.current;
    if (!state || !state.active || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - state.startX;
    const dy = e.touches[0].clientY - state.startY;
    if (Math.abs(dy) > 28 && Math.abs(dy) > Math.abs(dx) * 0.9) {
      edgeSwipeRef.current = null;
      resetLeftDrawerDragStyles();
      return;
    }

    if (state.mode === 'left_drawer') {
      if (dx > 4 && dx > Math.abs(dy)) {
        const panelW = leftPanelRef.current?.offsetWidth || 280;
        const clamped = Math.min(panelW, Math.max(0, dx));
        state.lastDx = clamped;
        if (leftWrapperRef.current) {
          leftWrapperRef.current.style.visibility = 'visible';
          leftWrapperRef.current.style.pointerEvents = 'auto';
        }
        if (leftPanelRef.current) {
          leftPanelRef.current.style.transition = 'none';
          leftPanelRef.current.style.transform = `translate3d(${-panelW + clamped}px, 0, 0)`;
        }
        if (leftBackdropRef.current) {
          leftBackdropRef.current.style.transition = 'none';
          leftBackdropRef.current.style.opacity = String(Math.min(1, clamped / panelW));
        }
      }
      return;
    }

    if (state.mode === 'window_swipe') {
      if (Math.abs(dx) > 6 && Math.abs(dx) > Math.abs(dy) * 1.05) {
        state.lastDx = Math.max(-120, Math.min(120, dx));
      }
    }
  }, [
    resetLeftDrawerDragStyles,
  ]);

  const handleRootTouchEnd = useCallback((e?: React.TouchEvent) => {
    const state = edgeSwipeRef.current;
    edgeSwipeRef.current = null;
    if (!state || !state.active) return;

    let finalDx = state.lastDx;
    if (e?.changedTouches && e.changedTouches.length > 0) {
      const touch = e.changedTouches[0];
      const realDx = touch.clientX - state.startX;
      const realDy = touch.clientY - state.startY;
      if (Math.abs(realDx) > Math.abs(realDy)) {
        finalDx = realDx;
      }
    }

    if (state.mode === 'left_drawer') {
      resetLeftDrawerDragStyles();
      if (finalDx >= 42) {
        setDrawerOpen(true);
      }
      return;
    }

    if (state.mode === 'window_swipe') {
      const SWIPE_THRESHOLD = 38;

      if (finalDx >= SWIPE_THRESHOLD && (windows.length > 0 || searchOpen || utilityScreen !== null)) {
        // Swiping Left-to-Right (Previous window / loop to last window)
        if (searchOpen) {
          setSearchOpen(false);
          setSearchQuery('');
        } else if (utilityScreen !== null) {
          setUtilityScreen(null);
        } else if (windows.length > 0) {
          const totalSlots = 1 + windows.length;
          const currSlot = activeWindow
            ? Math.max(0, windows.findIndex((w) => w.id === activeWindow.id) + 1)
            : 0;
          const prevSlot = (currSlot - 1 + totalSlots) % totalSlots;
          if (prevSlot === 0) {
            setActiveWindowId(null);
          } else {
            const targetWin = windows[prevSlot - 1];
            if (targetWin) {
              syncScreenSideEffects(targetWin.screen);
              setActiveWindowId(targetWin.id);
            }
          }
        }
      } else if (finalDx <= -SWIPE_THRESHOLD && windows.length > 0) {
        // Swiping Right-to-Left (Next window / loop from last window back to Home!)
        setSearchOpen(false);
        setSearchQuery('');
        setUtilityScreen(null);

        const totalSlots = 1 + windows.length;
        const currSlot = activeWindow
          ? Math.max(0, windows.findIndex((w) => w.id === activeWindow.id) + 1)
          : 0;
        const nextSlot = (currSlot + 1) % totalSlots;
        if (nextSlot === 0) {
          // Loop back to 1st window (Home)!
          setActiveWindowId(null);
        } else {
          const targetWin = windows[nextSlot - 1];
          if (targetWin) {
            syncScreenSideEffects(targetWin.screen);
            setActiveWindowId(targetWin.id);
          }
        }
      }
    }
  }, [
    windows,
    activeWindow,
    searchOpen,
    utilityScreen,
    syncScreenSideEffects,
    resetLeftDrawerDragStyles,
  ]);

  const handleBackActionRef = useRef(handleBackAction);
  handleBackActionRef.current = handleBackAction;

  const handleOpenFolderMemo = useCallback(
    (folderId: string) => navigateInActiveTab({ type: 'folder', folderId }),
    [navigateInActiveTab]
  );
  const handleBackStepMemo = useCallback(
    () => handleBackActionRef.current(),
    []
  );
  const handleBackSearchMemo = useCallback(() => {
    setSearchOpen(false);
    setSearchQuery('');
  }, []);
  const handleOpenToolMemo = useCallback(
    (tool: AnalyzerToolType) => navigateInActiveTab({ type: 'analyzer', tool }),
    [navigateInActiveTab]
  );
  const handleSelectAnalyzerTabMemo = useCallback(
    (tool: AnalyzerToolType) => {
      const nextScreen: ActiveScreen = { type: 'analyzer', tool };
      if (utilityScreenRef.current?.type === 'analyzer') {
        setUtilityScreen(nextScreen);
        syncScreenSideEffects(nextScreen);
        return;
      }
      const targetWinId = activeWindowIdRef.current;
      if (!targetWinId) return;
      const title = getScreenTitle(nextScreen, filesRef.current);
      setWindows((prev) =>
        prev.map((w) =>
          w.id === targetWinId
            ? { ...w, title, screen: nextScreen }
            : w
        )
      );
      syncScreenSideEffects(nextScreen);
    },
    [syncScreenSideEffects]
  );
  const handleOpenCategoryMemo = useCallback(
    (category: CategoryType) => navigateInActiveTab({ type: 'category', category }),
    [navigateInActiveTab]
  );
  const handleRequestPermissionMemo = useCallback(() => setStoragePermissionOpen(true), []);
  const handleCopyMemo = useCallback(
    (ids: string[]) => {
      setClipboard({ mode: 'copy', itemIds: ids });
      showToast(`${ids.length} item(s) copied`);
    },
    [showToast]
  );
  const handleCutMemo = useCallback(
    (ids: string[]) => {
      setClipboard({ mode: 'cut', itemIds: ids });
      showToast(`${ids.length} item(s) ready to move`);
    },
    [showToast]
  );
  const handleCancelClipboardMemo = useCallback(() => setClipboard(null), []);
  const handleRenameRequestMemo = useCallback((ids: string[]) => setRenameTargetIds(ids), []);
  const handleMoveRequestMemo = useCallback((ids: string[]) => setMoveTargetIds(ids), []);
  const handleDeleteNonPermanentMemo = useCallback(
    (ids: string[]) => requestDeleteConfirm(ids, false),
    [requestDeleteConfirm]
  );
  const handleCloseViewerMemo = useCallback(() => {
    setViewingFile(null);
    setViewingContextFiles([]);
  }, []);
  const handleSelectViewerFileMemo = useCallback(
    (nextFile: FileNode) => handleOpenFile(nextFile, viewingContextFiles),
    [handleOpenFile, viewingContextFiles]
  );
  const handleShareViewerFileMemo = useCallback(
    (target: FileNode) => handleShare([target.id]),
    [handleShare]
  );
  const handleDeleteViewerFileMemo = useCallback(
    (target: FileNode) => {
      const list = viewingContextFiles.length > 0 ? viewingContextFiles : files;
      const idx = list.findIndex((n) => n.id === target.id);
      let nextFile: FileNode | null = null;
      let nextContext = viewingContextFiles;
      if (idx !== -1) {
        const remaining = list.filter((n) => n.id !== target.id);
        nextContext = viewingContextFiles.length > 0 ? viewingContextFiles.filter((n) => n.id !== target.id) : [];
        if (remaining.length > 0) {
          nextFile = remaining[Math.min(idx, remaining.length - 1)];
        }
      }
      setViewingFile(nextFile);
      setViewingContextFiles(nextContext);
      requestDeleteConfirm([target.id], false);
    },
    [viewingContextFiles, files, requestDeleteConfirm]
  );

  const deleteDialogSummary = useMemo(() => {
    if (!deleteConfirm) return { itemCount: 0, totalBytes: 0 };
    if (deleteConfirm.isEmptyBin) {
      const trashedNodes = files.filter((f) => f.trashed);
      const trashedBytes = trashedNodes.reduce(
        (acc, f) => acc + (f.kind === 'folder' ? 0 : f.size),
        0
      );
      return { itemCount: trashedNodes.length, totalBytes: trashedBytes };
    }
    const targetNodes = deleteConfirm.ids
      .map(
        (id) =>
          files.find((f) => f.id === id) ||
          nativeEmptyFolders.find((f) => f.id === id)
      )
      .filter((n): n is FileNode => Boolean(n));
    let totalBytes = computeMultiSelectionStats(targetNodes, files, true).totalBytes;
    for (const node of targetNodes) {
      if (node.kind === 'folder' && node.realPath) {
        const cached = nativeFolderSizes[node.realPath];
        if (cached && cached.totalBytes > 0) {
          const singleLocal = computeMultiSelectionStats([node], files, true).totalBytes;
          if (cached.totalBytes > singleLocal) {
            totalBytes += cached.totalBytes - singleLocal;
          }
        }
      }
    }
    return { itemCount: deleteConfirm.ids.length, totalBytes };
  }, [deleteConfirm, files, nativeEmptyFolders, nativeFolderSizes]);

  const handleRefreshCurrentView = useCallback(async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      invalidateFolderCaches();

      const totalFilesBytes = filesRef.current.reduce(
        (acc, f) => acc + (f.kind === 'folder' ? 0 : f.size),
        0
      );
      const stats = await getLiveStorageStats(totalFilesBytes);
      setStorageStats(stats);

      const bridge = getNativeBridge();
      const screen = activeScreenRef.current;

      if (bridge) {
        if (screen.type === 'folder') {
          loadNativeFolder(screen.folderId);
        } else if (screen.type === 'category') {
          if (screen.category === 'apps') {
            loadInstalledApps(true);
            triggerAsyncCategoryScan(true);
          } else if (screen.category === 'recycle_bin') {
            loadNativeTrashItems();
          } else {
            triggerAsyncCategoryScan(true);
          }
        } else if (screen.type === 'analyzer') {
          if (screen.tool === 'empty_folders') {
            loadNativeEmptyFolders();
          } else {
            triggerAsyncCategoryScan(true);
          }
        } else {
          const internalRootPath = stats.internal?.rootPath || '/storage/emulated/0';
          const sdRootPath = stats.external?.isMounted ? stats.external.rootPath : undefined;
          loadNativeFolder('internal_root', internalRootPath);
          if (sdRootPath) loadNativeFolder('sd_root', sdRootPath);
          loadInstalledApps(true);
          triggerAsyncCategoryScan(true);
        }
      } else {
        setFiles((prev) => [...prev]);
      }

      showToast('Refreshed');
    } finally {
      window.setTimeout(() => {
        setIsRefreshing(false);
        setPullDistance(0);
        setPullStartY(null);
      }, 260);
    }
  }, [
    isRefreshing,
    invalidateFolderCaches,
    loadNativeFolder,
    loadInstalledApps,
    loadNativeTrashItems,
    loadNativeEmptyFolders,
    triggerAsyncCategoryScan,
    showToast,
  ]);

  const handlePullTouchStart = (e: React.TouchEvent) => {
    if (window.scrollY <= 0) {
      setPullStartY(e.touches[0].clientY);
    }
  };
  const handlePullTouchMove = (e: React.TouchEvent) => {
    if (pullStartY !== null && window.scrollY <= 0) {
      const dy = e.touches[0].clientY - pullStartY;
      if (dy > 0) {
        setPullDistance(Math.min(dy * 0.45, 100));
      } else {
        setPullDistance(0);
      }
    }
  };
  const handlePullTouchEnd = () => {
    if (pullDistance > 55 && !isRefreshing) {
      void handleRefreshCurrentView();
    } else {
      setPullDistance(0);
      setPullStartY(null);
    }
  };

  return (
    <div
      className="min-h-screen flex flex-col bg-[#12161f] text-slate-100 overscroll-x-none"
      onTouchStart={(e) => {
        handlePullTouchStart(e);
        handleRootTouchStart(e);
      }}
      onTouchMove={(e) => {
        handlePullTouchMove(e);
        handleRootTouchMove(e);
      }}
      onTouchEnd={(e) => {
        handlePullTouchEnd();
        handleRootTouchEnd(e);
      }}
      onTouchCancel={(e) => {
        handlePullTouchEnd();
        handleRootTouchEnd(e);
      }}
    >
      {(pullDistance > 0 || isRefreshing) && (
        <div
          style={{ height: `${isRefreshing ? 48 : pullDistance}px` }}
          className="overflow-hidden flex items-center justify-center bg-[#1b2230] text-blue-400 text-xs font-semibold transition-all duration-150 select-none border-b border-slate-800 shrink-0"
        >
          <div className="flex items-center gap-2">
            <span className="animate-spin">⟳</span>
            <span>{isRefreshing ? 'Refreshing...' : 'Release to refresh'}</span>
          </div>
        </div>
      )}


      {/* Hidden file picker for importing individual real files from device */}
      <input
        ref={fileUploadInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleUploadDeviceFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Hidden folder scanner for reading whole directories from phone storage */}
      <input
        ref={folderScanInputRef}
        type="file"
        {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
        multiple
        className="hidden"
        onChange={(e) => {
          handleScanFolder(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Single Top Header Slot: Selection Mode COMPLETELY replaces the normal TopBar */}
      {selectionHeader && selectionHeader.selectedCount > 0 ? (
        <SelectionHeaderBar state={selectionHeader} />
      ) : (
        <TopBar
          onOpenDrawer={() => setDrawerOpen((prev) => !prev)}
          onGoHome={() => {
            clearSelectionImmediately();
            navigateInActiveTab({ type: 'home' });
          }}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          searchOpen={searchOpen}
          onToggleSearch={setSearchOpen}
          onNewItem={(type) => setNewItemType(type)}
          onUploadFiles={() => fileUploadInputRef.current?.click()}
          onRefresh={() => {
            void handleRefreshCurrentView();
          }}
          onOpenViewSort={() => setViewSortModalOpen(true)}
          onOpenWindowsPage={() => {
            clearSelectionImmediately();
            setUtilityScreen({ type: 'windows' });
          }}
          windows={windows}
          activeWindowId={activeWindow?.id ?? null}
          isHomeActive={isHomeActive}
          onSelectWindow={handleSelectWindow}
          onCloseWindow={handleCloseWindow}
          onCloseOtherWindows={handleCloseOtherWindows}
          rightMenuOpen={rightMenuOpen}
          onRightMenuOpenChange={setRightMenuOpen}
        />
      )}

      <div className="flex-1 flex">
        {/* Left Navigation Drawer (Docked on lg+, smooth slide-over on smaller screens) */}
        <NavigationDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          activeScreen={activeScreen}
          settings={settings}
          onNavigate={navigateInActiveTab}
          onToggleHidden={() =>
            setSettings((prev) => ({ ...prev, showHiddenFiles: !prev.showHiddenFiles }))
          }
          onToggleThumbnails={() =>
            setSettings((prev) => ({ ...prev, showThumbnails: !prev.showThumbnails }))
          }
          onCheckUpdate={() => setUpdateModalOpen(true)}
          wrapperRef={leftWrapperRef}
          panelRef={leftPanelRef}
          backdropRef={leftBackdropRef}
        />

        {/* Main Viewport */}
        <main className="flex-1 min-w-0">
          {searchOpen ? (
            <FileBrowser
              mode="search"
              searchQuery={searchQuery}
              files={files}
              nativeFolderSizes={nativeFolderSizes}
              selectionResetToken={selectionResetToken}
              storageStats={storageStats}
              showHidden={settings.showHiddenFiles}
              showThumbnails={settings.showThumbnails}
              viewMode={settings.viewMode}
              sortBy={settings.sortBy}
              sortOrder={settings.sortOrder}
              clipboard={clipboard}
              onBackHome={handleBackSearchMemo}
              onOpenFolder={handleOpenFolderMemo}
              onOpenFile={handleOpenFile}
              onCopy={handleCopyMemo}
              onCut={handleCutMemo}
              onPaste={handlePaste}
              onCancelClipboard={handleCancelClipboardMemo}
              onDelete={requestDeleteConfirm}
              onRestore={handleRestore}
              onEmptyRecycleBin={requestEmptyRecycleBinConfirm}
              onRenameRequest={handleRenameRequestMemo}
              onShare={handleShare}
              onToggleFavourite={handleToggleFavourite}
              onCompressZip={handleCompressZip}
              onShowProperties={setPropertiesNodes}
              onSelectionHeaderChange={setSelectionHeader}
            />
          ) : activeScreen.type === 'windows' ? (
            <WindowsManagerView
              windows={windows}
              activeWindowId={activeWindow?.id ?? null}
              maxWindows={MAX_WINDOWS}
              files={files}
              installedApps={installedApps}
              nativeFolderSizes={nativeFolderSizes}
              onBack={handleBackStepMemo}
              onSelectWindow={handleSelectWindow}
              onNewWindow={handleNewWindow}
              onCloseWindow={handleCloseWindow}
              onCloseAllWindows={handleCloseAllWindows}
            />
          ) : activeScreen.type === 'home' ? (
            <HomeDashboard
              files={files}
              installedAppsCount={installedApps.length}
              sdCardMounted={settings.sdCardMounted}
              storageStats={storageStats}
              hasPermission={hasStoragePermission}
              onRequestPermission={handleRequestPermissionMemo}
              onOpenFolder={handleOpenFolderMemo}
              onOpenTool={handleOpenToolMemo}
              onOpenCategory={handleOpenCategoryMemo}
            />
          ) : activeScreen.type === 'category' && activeScreen.category === 'apps' ? (
            <InstalledAppsView
              apps={installedApps}
              loading={installedAppsLoading}
              sortBy={settings.sortBy}
              sortOrder={settings.sortOrder}
              viewMode={settings.viewMode}
              selectionResetToken={selectionResetToken}
              onBackupApk={handleBackupAppApk}
              onShareApk={handleShareAppApk}
              onShowToast={showToast}
              onSelectionHeaderChange={setSelectionHeader}
            />
          ) : activeScreen.type === 'folder' || activeScreen.type === 'category' ? (
            <FileBrowser
              mode={activeScreen.type}
              folderId={activeScreen.type === 'folder' ? activeScreen.folderId : undefined}
              category={
                activeScreen.type === 'category' ? activeScreen.category : undefined
              }
              files={files}
              nativeFolderSizes={nativeFolderSizes}
              selectionResetToken={selectionResetToken}
              storageStats={storageStats}
              showHidden={settings.showHiddenFiles}
              showThumbnails={settings.showThumbnails}
              viewMode={settings.viewMode}
              sortBy={settings.sortBy}
              sortOrder={settings.sortOrder}
              clipboard={clipboard}
              onBackHome={handleBackStepMemo}
              onOpenFolder={handleOpenFolderMemo}
              onOpenFile={handleOpenFile}
              onCopy={handleCopyMemo}
              onCut={handleCutMemo}
              onPaste={handlePaste}
              onCancelClipboard={handleCancelClipboardMemo}
              onDelete={requestDeleteConfirm}
              onRestore={handleRestore}
              onEmptyRecycleBin={requestEmptyRecycleBinConfirm}
              onRenameRequest={handleRenameRequestMemo}
              onShare={handleShare}
              onToggleFavourite={handleToggleFavourite}
              onCompressZip={handleCompressZip}
              onShowProperties={setPropertiesNodes}
              onSelectionHeaderChange={setSelectionHeader}
            />
          ) : activeScreen.type === 'analyzer' ? (
            <AnalyzerView
              tool={activeScreen.tool}
              files={files}
              nativeEmptyFolders={isRunningInAndroidApp() ? nativeEmptyFolders : undefined}
              emptyFoldersLoading={emptyFoldersLoading}
              showThumbnails={settings.showThumbnails}
              sortBy={settings.sortBy}
              sortOrder={settings.sortOrder}
              selectionResetToken={selectionResetToken}
              onBackHome={handleBackStepMemo}
              onSelectTool={handleSelectAnalyzerTabMemo}
              onRefreshEmptyFolders={isRunningInAndroidApp() ? loadNativeEmptyFolders : undefined}
              onOpenFolder={handleOpenFolderMemo}
              onOpenFile={handleOpenFile}
              onDeleteFiles={handleDeleteNonPermanentMemo}
              onCopyFiles={handleCopyMemo}
              onCutFiles={handleCutMemo}
              onMoveFiles={handleMoveRequestMemo}
              onRenameRequest={handleRenameRequestMemo}
              onShare={handleShare}
              onShowProperties={setPropertiesNodes}
              onCleanEmptyFolders={handleCleanEmptyFolders}
              onClearAppCache={handleClearAppCache}
              onSelectionHeaderChange={setSelectionHeader}
            />
          ) : activeScreen.type === 'settings' ? (
            <SettingsView
              settings={settings}
              onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onBackHome={handleBackStepMemo}
            />
          ) : (
            <AboutView
              settings={settings}
              onBackHome={handleBackStepMemo}
              onCheckUpdate={() => setUpdateModalOpen(true)}
            />
          )}
        </main>
      </div>

      {/* Modals */}
      <ViewSortModal
        open={viewSortModalOpen}
        viewMode={settings.viewMode}
        sortBy={settings.sortBy}
        sortOrder={settings.sortOrder}
        onChangeViewMode={(viewMode: ViewMode) =>
          setSettings((prev) => ({ ...prev, viewMode }))
        }
        onChangeSort={handleChangeSort}
        onClose={() => setViewSortModalOpen(false)}
      />

      <NewItemDialog
        type={newItemType}
        files={files}
        defaultParentId={activeScreen.type === 'folder' ? activeScreen.folderId : 'internal_root'}
        sdCardMounted={settings.sdCardMounted}
        onBrowseFolder={(folderId) => {
          if (isRunningInAndroidApp()) {
            loadNativeFolder(folderId);
          }
        }}
        onCancel={() => setNewItemType(null)}
        onCreate={handleCreateNewItem}
      />

      {renameTargetIds && renameTargets.length > 0 && (
        <BatchRenameDialog
          items={renameTargets}
          existingFiles={files}
          onCancel={() => {
            setRenameTargetIds(null);
            clearSelectionImmediately();
          }}
          onConfirm={handleBatchRenameConfirm}
        />
      )}

      <MoveTargetModal
        open={Boolean(moveTargetIds && moveTargetIds.length > 0)}
        itemCount={moveTargetIds?.length || 0}
        files={files}
        sdCardMounted={settings.sdCardMounted}
        onBrowseFolder={(folderId) => {
          if (isRunningInAndroidApp()) {
            loadNativeFolder(folderId);
          }
        }}
        onCancel={() => setMoveTargetIds(null)}
        onConfirmMove={(targetFolderId) => {
          if (moveTargetIds && moveTargetIds.length > 0) {
            handleMoveFilesToFolder(moveTargetIds, targetFolderId);
          }
        }}
      />

      <PropertiesDialog
        nodes={propertiesNodes}
        allNodes={files}
        onClose={() => setPropertiesNodes(null)}
      />

      <DeleteConfirmDialog
        open={Boolean(deleteConfirm)}
        itemCount={deleteDialogSummary.itemCount}
        totalBytes={deleteDialogSummary.totalBytes}
        permanentOnly={Boolean(deleteConfirm?.permanentOnly)}
        isEmptyBin={Boolean(deleteConfirm?.isEmptyBin)}
        onCancel={() => setDeleteConfirm(null)}
        onMoveToBin={() => {
          if (deleteConfirm && !deleteConfirm.isEmptyBin) {
            handleDelete(deleteConfirm.ids, false);
          }
          setDeleteConfirm(null);
        }}
        onDeletePermanently={() => {
          if (deleteConfirm?.isEmptyBin) {
            handleEmptyRecycleBin();
          } else if (deleteConfirm) {
            handleDelete(deleteConfirm.ids, true);
          }
          setDeleteConfirm(null);
        }}
      />

      <FileViewerDialog
        file={viewingFile}
        galleryFiles={viewingContextFiles}
        onSelectFile={handleSelectViewerFileMemo}
        onClose={handleCloseViewerMemo}
        onSaveText={handleSaveTextFile}
        onDownloadFile={handleDownloadFileCopy}
        onOpenExternal={handleOpenExternal}
        onShareFile={handleShareViewerFileMemo}
        onDeleteFile={handleDeleteViewerFileMemo}
        onExtractArchive={handleExtractArchive}
      />

      <UpdateModal
        open={updateModalOpen}
        currentVersion={settings.currentVersionName}
        currentVersionCode={settings.currentVersionCode}
        newVersion={LATEST_VERSION_NAME}
        scenario={settings.updateScenario}
        initialManifest={detectedUpdateManifest}
        onClose={() => {
          setUpdateModalOpen(false);
          setDetectedUpdateManifest(null);
        }}
        onSaveApkToPublicDownloads={handleSaveApkToPublicDownloads}
        onInstallCompleted={handleInstallCompleted}
      />

      {apkConflictPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55">
          <div
            className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl p-6 space-y-4"
            role="dialog"
            aria-modal="true"
          >
            <h2 className="text-base font-semibold text-amber-600 dark:text-amber-400">
              Reinstall Required Once
            </h2>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              {apkConflictPrompt.reason}
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setApkConflictPrompt(null)}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  getNativeBridge()?.uninstallSelf?.();
                  setApkConflictPrompt(null);
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
              >
                Uninstall Old App
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Point 6: Exit Confirmation Popup */}
      <ExitConfirmDialog
        open={exitConfirmOpen}
        onCancel={() => setExitConfirmOpen(false)}
        onConfirmExit={() => exitApplication()}
      />

      {/* Point 1 & 2: Real Storage & Media Permission Request Modal */}
      <StoragePermissionModal
        open={storagePermissionOpen}
        onClose={() => setStoragePermissionOpen(false)}
        isAndroid={isRunningInAndroidApp()}
        onRequestPermission={handleRequestStoragePermission}
        onSelectFolder={() => {
          setStoragePermissionOpen(false);
          folderScanInputRef.current?.click();
        }}
      />

      {playProtectFile && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
          <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl shadow-2xl p-6 space-y-5 text-center">
            <div className="w-16 h-16 mx-auto rounded-full bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              {playProtectScanning ? (
                <div className="w-8 h-8 rounded-full border-3 border-emerald-600 border-t-transparent animate-spin" />
              ) : (
                <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
              )}
            </div>

            <div className="space-y-1.5">
              <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">
                Google Play Protect Scan
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
                {playProtectScanning
                  ? `Scanning ${playProtectFile.name} for malware and security threats...`
                  : `Google Play Protect scanned ${playProtectFile.name}. No harmful apps found. Safe to install.`}
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPlayProtectFile(null)}
                className="flex-1 min-h-[42px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              {!playProtectScanning && (
                <button
                  type="button"
                  onClick={() => {
                    const fileToInstall = playProtectFile;
                    setPlayProtectFile(null);
                    const bridge = getNativeBridge();
                    if (bridge && fileToInstall.realPath && typeof bridge.installApk === 'function') {
                      bridge.installApk(fileToInstall.realPath);
                    } else {
                      showToast(`Installed ${fileToInstall.name}`);
                    }
                  }}
                  className="flex-1 min-h-[42px] px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"
                >
                  Install
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Lightweight Toast */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 max-w-[90vw] px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium shadow-lg text-center break-words"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
