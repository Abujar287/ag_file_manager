import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, FolderCheck, RefreshCw, X } from 'lucide-react';
import { UpdateScenario } from '../types/fileManager';
import {
  forceRefreshWebApp,
  getNativeBridge,
  getRunningAppVersion,
  isRunningInAndroidApp,
} from '../services/deviceStorageService';
import {
  checkForUpdates,
  clearPendingInstallRecord,
  isRemoteVersionNewer,
  saveDismissedRelease,
  savePendingInstallRecord,
  syncInstalledReleaseState,
} from '../services/updateChecker';
import { ActiveDownloadHandle, startUpdateDownload } from '../services/updateDownloader';
import { RemoteUpdateManifest } from '../services/updateTypes';
import { formatBytes, formatDateTime } from '../utils/formatters';
import { AppLogo } from './AppLogo';

interface UpdateModalProps {
  open: boolean;
  currentVersion: string;
  currentVersionCode?: number;
  newVersion: string;
  scenario: UpdateScenario;
  initialManifest?: RemoteUpdateManifest | null;
  onClose: () => void;
  onSaveApkToPublicDownloads: (filename: string, sizeBytes: number) => void;
  onInstallCompleted: (newVersionName: string, newVersionCode: number) => void;
}

type ModalPhase =
  | 'checking'
  | 'up_to_date'
  | 'apk_building'
  | 'prompt'
  | 'downloading'
  | 'ready'
  | 'permission_prompt'
  | 'signature_conflict'
  | 'error';

function parseTimestampMs(raw?: string | number | null): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const numeric = Number(raw);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

function getSyncedTimestampMs(currentCode: number, currentName: string): number | null {
  try {
    const raw = localStorage.getItem('ag_fm_update_synced_v1');
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      versionCode?: number;
      versionName?: string;
      publishedAt?: string;
      syncedAt?: number;
    };
    if (
      parsed.versionCode === currentCode ||
      (parsed.versionName && parsed.versionName === currentName)
    ) {
      return (
        parseTimestampMs(parsed.publishedAt) ||
        parseTimestampMs(parsed.syncedAt) ||
        null
      );
    }
  } catch {
    // ignore storage read error
  }
  return null;
}

function extractApkFileName(path: string | undefined, fallbackName: string): string {
  if (!path) return fallbackName;
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] || fallbackName;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  open,
  currentVersion,
  currentVersionCode,
  newVersion,
  scenario,
  initialManifest,
  onClose,
  onSaveApkToPublicDownloads,
  onInstallCompleted,
}) => {
  const [phase, setPhase] = useState<ModalPhase>('checking');
  const [downloadedBytes, setDownloadedBytes] = useState(0);
  const [totalBytes, setTotalBytes] = useState(0);
  const [percent, setPercent] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');
  const [remoteManifest, setRemoteManifest] = useState<RemoteUpdateManifest | null>(null);
  const [downloadedApkPath, setDownloadedApkPath] = useState<string>('');
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [refreshingCache, setRefreshingCache] = useState(false);

  const downloadHandleRef = useRef<ActiveDownloadHandle | null>(null);
  const phaseRef = useRef<ModalPhase>(phase);
  phaseRef.current = phase;

  const runningVersion = getRunningAppVersion();
  const effectiveCurrentCode = currentVersionCode ?? runningVersion.versionCode;
  const effectiveCurrentName = currentVersion || runningVersion.versionName;

  const clearTimers = useCallback(() => {
    if (downloadHandleRef.current) {
      downloadHandleRef.current.cancel();
      downloadHandleRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) {
      clearTimers();
      return;
    }

    setDownloadedBytes(0);
    setTotalBytes(0);
    setPercent(0);
    setErrorMessage('');
    setDownloadedApkPath('');
    setRefreshingCache(false);

    if (initialManifest && retryAttempt === 0) {
      setRemoteManifest(initialManifest);
      if (initialManifest.apkSizeBytes) {
        setTotalBytes(initialManifest.apkSizeBytes);
      }
      const comparison = isRemoteVersionNewer(
        initialManifest,
        effectiveCurrentName,
        effectiveCurrentCode
      );
      setPhase(comparison.newer ? 'prompt' : 'up_to_date');
      return;
    }

    setRemoteManifest(null);
    setPhase('checking');

    let mounted = true;
    const controller = new AbortController();

    const runCheck = async () => {
      if (scenario === 'offline_error' && !isRunningInAndroidApp()) {
        setErrorMessage('No internet connection. Please check your network and try again.');
        setPhase('error');
        return;
      }

      const result = await checkForUpdates({
        currentVersionName: effectiveCurrentName,
        currentVersionCode: effectiveCurrentCode,
        fallbackTargetVersion: newVersion,
        signal: controller.signal,
        forceRefresh: retryAttempt > 0,
      });

      if (!mounted) return;

      if (result.manifest) {
        setRemoteManifest(result.manifest);
        if (result.manifest.apkSizeBytes) {
          setTotalBytes(result.manifest.apkSizeBytes);
        }
      }

      if (result.status === 'error') {
        setErrorMessage(
          result.errorMessage || 'Unable to check for updates. Please check your internet connection.'
        );
        setPhase('error');
      } else if (result.status === 'apk_building') {
        setPhase('apk_building');
      } else if (result.status === 'update_available') {
        setPhase('prompt');
      } else {
        setPhase('up_to_date');
      }
    };

    void runCheck();

    return () => {
      mounted = false;
      controller.abort();
      clearTimers();
    };
  }, [
    open,
    scenario,
    effectiveCurrentCode,
    effectiveCurrentName,
    newVersion,
    retryAttempt,
    initialManifest,
    clearTimers,
  ]);

  const targetVersionName = remoteManifest?.versionName || newVersion || effectiveCurrentName;
  const targetVersionCode = remoteManifest?.versionCode || effectiveCurrentCode;
  const targetFilename = `AG_File_Manager_v${targetVersionName}.apk`;
  const isMandatory = Boolean(remoteManifest?.mandatory);
  const canDismiss = !isMandatory && phase !== 'downloading';

  const currentTimestampMs =
    parseTimestampMs(runningVersion.buildTimestampMs) ??
    getSyncedTimestampMs(effectiveCurrentCode, effectiveCurrentName);
  const currentTimestampLabel = currentTimestampMs
    ? formatDateTime(currentTimestampMs)
    : 'Installed build';

  const remoteTimestampMs = parseTimestampMs(
    remoteManifest?.buildTimestamp || remoteManifest?.publishedAt
  );
  const remoteTimestampLabel = remoteTimestampMs
    ? formatDateTime(remoteTimestampMs)
    : 'Latest release';

  const launchNativeOrSimulatedInstall = useCallback(
    (apkPathOverride?: string) => {
      if (remoteManifest) {
        savePendingInstallRecord(remoteManifest);
      }

      const bridge = getNativeBridge();
      if (bridge && typeof bridge.installApk === 'function') {
        if (
          typeof bridge.canRequestPackageInstalls === 'function' &&
          !bridge.canRequestPackageInstalls()
        ) {
          setPhase('permission_prompt');
          return;
        }

        const pathToInstall =
          apkPathOverride || downloadedApkPath || `/storage/emulated/0/Download/${targetFilename}`;
        const launched = bridge.installApk(pathToInstall);
        if (launched) {
          clearTimers();
          onClose();
        } else {
          clearPendingInstallRecord();
          setErrorMessage(
            `Could not launch installer. Open Download/${targetFilename} to install.`
          );
          setPhase('error');
        }
        return;
      }

      // Web preview fallback: sync installed release and dismiss cleanly without an "Updating..." overlay
      clearPendingInstallRecord();
      syncInstalledReleaseState(targetVersionName, targetVersionCode, remoteManifest);
      onInstallCompleted(targetVersionName, targetVersionCode);
      clearTimers();
      onClose();
    },
    [
      clearTimers,
      downloadedApkPath,
      onClose,
      onInstallCompleted,
      remoteManifest,
      targetFilename,
      targetVersionCode,
      targetVersionName,
    ]
  );

  // Listen for native Android unknown-sources permission result
  useEffect(() => {
    if (!open || typeof window === 'undefined') return;

    const onInstallPermissionResult = (ev: Event) => {
      if (phaseRef.current !== 'permission_prompt') return;
      const detail = (ev as CustomEvent).detail as { granted?: boolean } | undefined;
      if (detail?.granted) {
        launchNativeOrSimulatedInstall();
      } else {
        setPhase('ready');
      }
    };

    window.addEventListener('android_install_permission_result', onInstallPermissionResult);
    return () => {
      window.removeEventListener('android_install_permission_result', onInstallPermissionResult);
    };
  }, [open, launchNativeOrSimulatedInstall]);

  if (!open) return null;

  const handleDismiss = () => {
    if (!canDismiss) return;
    if (remoteManifest && (phase === 'prompt' || phase === 'ready')) {
      saveDismissedRelease(remoteManifest);
    }
    clearTimers();
    onClose();
  };

  const handleForceRefresh = async () => {
    if (refreshingCache) return;
    setRefreshingCache(true);
    clearTimers();
    await forceRefreshWebApp();
  };

  const proceedAfterDownload = (resolvedPath: string) => {
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.checkApkInstallCompatibility === 'function') {
      try {
        const raw = bridge.checkApkInstallCompatibility(resolvedPath);
        const compat = JSON.parse(raw) as {
          compatible?: boolean;
          code?: string;
          reason?: string;
        };
        if (compat && compat.compatible === false) {
          if (compat.code === 'signature_mismatch') {
            setErrorMessage(
              compat.reason ||
                `Package conflicts with the existing installation. Uninstall the older app once, then install Download/${targetFilename}.`
            );
            setPhase('signature_conflict');
            return;
          }
          setErrorMessage(compat.reason || 'Downloaded package cannot be installed.');
          setPhase('error');
          return;
        }
      } catch {
        // continue cleanly
      }
    }

    setPhase('ready');
  };

  const startDownload = () => {
    if (downloadHandleRef.current) {
      downloadHandleRef.current.cancel();
      downloadHandleRef.current = null;
    }

    setErrorMessage('');
    setDownloadedBytes(0);
    setPercent(0);
    setPhase('downloading');

    const candidates = Array.from(
      new Set([
        remoteManifest?.apkUrl || '',
        ...(remoteManifest?.fallbackUrls || []),
      ])
    ).filter(Boolean);

    downloadHandleRef.current = startUpdateDownload({
      candidates,
      fileName: targetFilename,
      versionName: targetVersionName,
      expectedSha256: remoteManifest?.sha256,
      onProgress: (prog) => {
        if (prog.totalBytes > 0) setTotalBytes(prog.totalBytes);
        if (prog.downloadedBytes >= 0) setDownloadedBytes(prog.downloadedBytes);
        setPercent(prog.percent);

        if (prog.status === 'successful') {
          downloadHandleRef.current = null;
          const resolvedPath = prog.localPath || `/storage/emulated/0/Download/${targetFilename}`;
          setDownloadedApkPath(resolvedPath);
          onSaveApkToPublicDownloads(
            targetFilename,
            prog.totalBytes || prog.downloadedBytes || 4_100_000
          );
          proceedAfterDownload(resolvedPath);
        } else if (prog.status === 'failed') {
          downloadHandleRef.current = null;
          setErrorMessage(prog.reason || 'Download interrupted. Please try again.');
          setPhase('error');
        } else if (prog.status === 'cancelled') {
          downloadHandleRef.current = null;
          setPhase('prompt');
        }
      },
    });
  };

  const handleCancelDownload = () => {
    if (downloadHandleRef.current) {
      downloadHandleRef.current.cancel();
      downloadHandleRef.current = null;
    } else {
      setPhase('prompt');
    }
  };

  const downloadedMb = (downloadedBytes / (1024 * 1024)).toFixed(2);
  const totalMb = totalBytes > 0 ? (totalBytes / (1024 * 1024)).toFixed(2) : '';
  const savedFileName = extractApkFileName(downloadedApkPath, targetFilename);
  const finalSizeBytes = totalBytes || downloadedBytes || remoteManifest?.apkSizeBytes || 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/55">
      <div
        className="w-full max-w-sm bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
      >
        {phase === 'checking' && (
          <div className="p-6 text-center space-y-3">
            <div className="w-7 h-7 mx-auto rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Checking for updates...
            </p>
          </div>
        )}

        {phase === 'up_to_date' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0 pt-0.5">
                <AppLogo size={38} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  AG File Manager
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  v{effectiveCurrentName} (Build #{effectiveCurrentCode})
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="p-1.5 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              You are already running the latest version.
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                OK
              </button>
              <button
                type="button"
                onClick={() => void handleForceRefresh()}
                disabled={refreshingCache}
                className="w-full min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw size={13} className={refreshingCache ? 'animate-spin' : ''} />
                <span>Force Refresh Web App (Clear Cache)</span>
              </button>
            </div>
          </div>
        )}

        {phase === 'apk_building' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0 pt-0.5">
                <AppLogo size={38} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  AG File Manager
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                  v{effectiveCurrentName} (Build #{effectiveCurrentCode})
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="p-1.5 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X size={18} />
              </button>
            </div>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              An update package is still being prepared. Please check again shortly.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                OK
              </button>
            </div>
          </div>
        )}

        {/* Step 1: Version Comparison Modal */}
        {phase === 'prompt' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0">
                <AppLogo size={40} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug truncate">
                  AG File Manager
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Software Update Available
                </p>
              </div>
              {canDismiss && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  aria-label="Close"
                  className="p-1.5 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X size={18} />
                </button>
              )}
            </div>

            <div className="space-y-2.5">
              {/* Current Version Row */}
              <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                    Current Version
                  </span>
                  <span className="text-xs font-mono font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                    Build #{effectiveCurrentCode}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                    AG File Manager v{effectiveCurrentName}
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400 shrink-0 tabular-nums">
                    {currentTimestampLabel}
                  </span>
                </div>
              </div>

              {/* New Version Row with subtle highlight/blink badge */}
              <div className="rounded-xl bg-blue-50/90 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-800/80 px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-blue-700 dark:text-blue-300">
                      New Version
                    </span>
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-600 text-white text-[10px] font-bold uppercase tracking-wider animate-pulse">
                      New
                    </span>
                  </div>
                  <span className="text-xs font-mono font-semibold text-blue-700 dark:text-blue-300 tabular-nums">
                    Build #{targetVersionCode}
                  </span>
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                    AG File Manager v{targetVersionName}
                  </span>
                  <span className="text-[11px] text-blue-700/80 dark:text-blue-300/80 shrink-0 tabular-nums">
                    {remoteTimestampLabel}
                  </span>
                </div>
              </div>
            </div>

            <div className="space-y-2 pt-0.5">
              <button
                type="button"
                onClick={startDownload}
                className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors inline-flex items-center justify-center gap-2"
              >
                <Download size={16} />
                <span>Update</span>
              </button>
              <button
                type="button"
                onClick={() => void handleForceRefresh()}
                disabled={refreshingCache}
                className="w-full min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <RefreshCw size={13} className={refreshingCache ? 'animate-spin' : ''} />
                <span>Force Refresh Web App (Clear Cache)</span>
              </button>
            </div>
          </div>
        )}

        {/* Step 2: In-App Download Progress Modal */}
        {phase === 'downloading' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0">
                <AppLogo size={38} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  Downloading Update APK
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                  {targetFilename}
                </p>
              </div>
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                <span>Saving to Downloads/{targetFilename}</span>
                <span className="font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                  {percent}%
                </span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all duration-150"
                  style={{ width: `${percent}%` }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                <span>
                  {downloadedMb} MB{totalMb ? ` / ${totalMb} MB` : ''}
                </span>
                <span>v{targetVersionName}</span>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleCancelDownload}
                className="w-full min-h-[40px] px-4 py-2 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Step 3: Downloaded Ready Modal */}
        {phase === 'ready' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0 w-10 h-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                <CheckCircle2 size={22} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  Update File Downloaded!
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                  AG File Manager v{targetVersionName} (Build #{targetVersionCode})
                </p>
              </div>
              {canDismiss && (
                <button
                  type="button"
                  onClick={handleDismiss}
                  aria-label="Close"
                  className="p-1.5 -mr-1 -mt-1 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  <X size={18} />
                </button>
              )}
            </div>

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200/80 dark:border-slate-700/70 p-3.5 space-y-1.5">
              <div className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 min-w-0">
                <FolderCheck size={15} className="text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span className="truncate font-mono">Downloads/{savedFileName}</span>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums pl-6">
                <span>Saved in device storage</span>
                <span>{finalSizeBytes > 0 ? formatBytes(finalSizeBytes, 2) : 'APK Ready'}</span>
              </div>
            </div>

            <div className="space-y-2 pt-0.5">
              <button
                type="button"
                onClick={() => launchNativeOrSimulatedInstall()}
                className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                Install Update
              </button>
              <button
                type="button"
                onClick={startDownload}
                className="w-full min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-semibold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/70 dark:hover:bg-slate-700/70 transition-colors"
              >
                Re-download APK
              </button>
            </div>
          </div>
        )}

        {phase === 'permission_prompt' && (
          <div className="p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
              Install Permission Required
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Allow AG File Manager to install updates from this source to continue.
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-1">
              {!isMandatory && (
                <button
                  type="button"
                  onClick={() => setPhase('ready')}
                  className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  const bridge = getNativeBridge();
                  bridge?.requestInstallPermission?.();
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
              >
                Allow &amp; Continue
              </button>
            </div>
          </div>
        )}

        {phase === 'signature_conflict' && (
          <div className="p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-semibold text-amber-600 dark:text-amber-400 leading-snug">
              Reinstall Required Once
            </h2>
            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              {errorMessage}
            </p>
            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleDismiss}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  getNativeBridge()?.uninstallSelf?.();
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
              >
                Replace Old &amp; Install
              </button>
            </div>
          </div>
        )}

        {phase === 'error' && (
          <div className="p-5 sm:p-6 space-y-4">
            <h2 className="text-base font-semibold text-rose-600 dark:text-rose-400 leading-snug">
              Update Failed
            </h2>
            <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
              {errorMessage}
            </p>
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleDismiss}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  if (remoteManifest) {
                    startDownload();
                  } else {
                    setRetryAttempt((n) => n + 1);
                  }
                }}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
              >
                Retry
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
