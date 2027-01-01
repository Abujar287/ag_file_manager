import React, { useCallback, useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { UpdateScenario } from '../types/fileManager';
import {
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
  | 'updating'
  | 'installed'
  | 'error';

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

  const timerRef = useRef<number | null>(null);
  const downloadHandleRef = useRef<ActiveDownloadHandle | null>(null);
  const phaseRef = useRef<ModalPhase>(phase);
  phaseRef.current = phase;

  const runningVersion = getRunningAppVersion();
  const effectiveCurrentCode = currentVersionCode ?? runningVersion.versionCode;
  const effectiveCurrentName = currentVersion || runningVersion.versionName;

  const clearTimers = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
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
  const canDismiss =
    !isMandatory && phase !== 'downloading' && phase !== 'updating';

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
        setPhase('updating');
        const launched = bridge.installApk(pathToInstall);
        if (!launched) {
          clearPendingInstallRecord();
          setErrorMessage(
            `Could not launch installer. Open Download/${targetFilename} to install.`
          );
          setPhase('error');
        }
        return;
      }

      // Browser/preview fallback: keep popup open in Updating... state briefly before Done/Open
      setPhase('updating');
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = window.setInterval(() => {
        if (timerRef.current !== null) {
          window.clearInterval(timerRef.current);
          timerRef.current = null;
        }
        clearPendingInstallRecord();
        syncInstalledReleaseState(targetVersionName, targetVersionCode, remoteManifest);
        setPhase('installed');
      }, 900);
    },
    [downloadedApkPath, remoteManifest, targetFilename, targetVersionCode, targetVersionName]
  );

  // Listen for native Android unknown-sources permission result and package installer resume result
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

    const onInstallResumeResult = (ev: Event) => {
      if (phaseRef.current !== 'updating') return;
      const detail = (ev as CustomEvent).detail as
        | {
            upgraded?: boolean;
            launchFailed?: boolean;
            versionCode?: number;
            versionName?: string;
          }
        | undefined;

      clearPendingInstallRecord();

      if (detail?.upgraded) {
        const installedName = detail.versionName || targetVersionName;
        const installedCode = Number(detail.versionCode) || targetVersionCode;
        syncInstalledReleaseState(installedName, installedCode, remoteManifest);
        onInstallCompleted(installedName, installedCode);
        setPhase('installed');
      } else if (detail?.launchFailed) {
        setErrorMessage(
          `Could not launch installer. Open Download/${targetFilename} to install.`
        );
        setPhase('error');
      } else {
        // User dismissed/cancelled the system installer sheet; return cleanly to "Update Now"
        setPhase('ready');
      }
    };

    window.addEventListener('android_install_permission_result', onInstallPermissionResult);
    window.addEventListener('android_install_resume_result', onInstallResumeResult);

    return () => {
      window.removeEventListener('android_install_permission_result', onInstallPermissionResult);
      window.removeEventListener('android_install_resume_result', onInstallResumeResult);
    };
  }, [
    open,
    launchNativeOrSimulatedInstall,
    onInstallCompleted,
    remoteManifest,
    targetFilename,
    targetVersionCode,
    targetVersionName,
  ]);

  if (!open) return null;

  const handleDismiss = () => {
    if (!canDismiss) return;
    if (remoteManifest && (phase === 'prompt' || phase === 'ready')) {
      saveDismissedRelease(remoteManifest);
    }
    clearTimers();
    onClose();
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

  const handleDoneInstalled = () => {
    syncInstalledReleaseState(targetVersionName, targetVersionCode, remoteManifest);
    onInstallCompleted(targetVersionName, targetVersionCode);
    onClose();
  };

  const handleOpenUpdatedApp = () => {
    syncInstalledReleaseState(targetVersionName, targetVersionCode, remoteManifest);
    onInstallCompleted(targetVersionName, targetVersionCode);
    onClose();
    const bridge = getNativeBridge();
    if (bridge && typeof bridge.relaunchApp === 'function') {
      bridge.relaunchApp();
    }
  };

  const isUnifiedUpdateFlow =
    phase === 'prompt' ||
    phase === 'downloading' ||
    phase === 'ready' ||
    phase === 'updating';

  const downloadedMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
  const totalMb = totalBytes > 0 ? (totalBytes / (1024 * 1024)).toFixed(1) : '';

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
                  Current: v{effectiveCurrentName}
                </p>
              </div>
            </div>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              You are using the latest version.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                OK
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
                  Current: v{effectiveCurrentName}
                </p>
              </div>
            </div>
            <p className="text-sm text-slate-700 dark:text-slate-300">
              An update is still being prepared. Please check again shortly.
            </p>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
              >
                OK
              </button>
            </div>
          </div>
        )}

        {isUnifiedUpdateFlow && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0">
                <AppLogo size={38} />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-medium text-slate-500 dark:text-slate-400 truncate">
                  AG File Manager
                </p>
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  New Update Available
                </h2>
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

            <div className="rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 px-3.5 py-3 space-y-2 text-sm">
              <div className="flex items-center justify-between gap-2 text-slate-600 dark:text-slate-400">
                <span className="text-xs font-medium">Current</span>
                <span className="tabular-nums font-medium text-slate-800 dark:text-slate-200">
                  v{effectiveCurrentName}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-slate-200/70 dark:border-slate-700/60 pt-2">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  New
                </span>
                <span className="font-semibold text-blue-600 dark:text-blue-400 tabular-nums">
                  v{targetVersionName}
                </span>
              </div>
            </div>

            {phase === 'downloading' && (
              <div className="space-y-2 pt-0.5">
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div
                    className="h-full bg-blue-600 transition-all duration-150"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                  <span>{percent}%</span>
                  <span>
                    {downloadedMb} MB{totalMb ? ` / ${totalMb} MB` : ''}
                  </span>
                </div>
              </div>
            )}

            {phase === 'updating' && (
              <div className="space-y-2 pt-0.5">
                <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                  <div className="h-full w-2/3 bg-blue-600 animate-pulse rounded-full" />
                </div>
                <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                  <div className="w-3.5 h-3.5 rounded-full border-2 border-blue-600 border-t-transparent animate-spin shrink-0" />
                  <span>Updating...</span>
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              {phase === 'prompt' && (
                <button
                  type="button"
                  onClick={startDownload}
                  className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                >
                  Download Now
                </button>
              )}

              {phase === 'downloading' && (
                <button
                  type="button"
                  onClick={handleCancelDownload}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                >
                  Cancel
                </button>
              )}

              {phase === 'ready' && (
                <button
                  type="button"
                  onClick={() => launchNativeOrSimulatedInstall()}
                  className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                >
                  Update Now
                </button>
              )}

              {phase === 'updating' && (
                <button
                  type="button"
                  disabled
                  className="w-full min-h-[42px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600/80 text-white opacity-90 cursor-not-allowed"
                >
                  Updating...
                </button>
              )}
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

        {phase === 'installed' && (
          <div className="p-5 sm:p-6 space-y-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="shrink-0 pt-0.5">
                <AppLogo size={38} />
              </div>
              <div className="min-w-0 flex-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 leading-snug">
                  AG File Manager
                </h2>
                <p className="text-xs text-emerald-600 dark:text-emerald-400 font-medium mt-0.5">
                  Updated · v{targetVersionName}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={handleDoneInstalled}
                className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Done
              </button>
              <button
                type="button"
                onClick={handleOpenUpdatedApp}
                className="min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
              >
                Open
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
