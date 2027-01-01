export interface RemoteUpdateManifest {
  versionCode: number;
  versionName: string;
  apkUrl: string;
  fallbackUrls: string[];
  apkSizeBytes?: number;
  sha256?: string;
  releaseNotes?: string;
  mandatory?: boolean;
  publishedAt?: string;
  commitSha?: string;
  buildTimestamp?: string;
  sourceLabel: string;
  sourceHost: string;
  sourceRepo: string;
  hasExplicitVersionCode?: boolean;
}

export type UpdateCheckErrorCode =
  | 'private_repo'
  | 'rate_limited'
  | 'network_error'
  | 'apk_building'
  | 'not_found';

export interface UpdateCheckResult {
  hasUpdate: boolean;
  status: 'update_available' | 'up_to_date' | 'apk_building' | 'error';
  manifest: RemoteUpdateManifest | null;
  currentVersionName: string;
  currentVersionCode: number;
  errorCode?: UpdateCheckErrorCode;
  errorMessage?: string;
  sourceChecked: string;
  checkedAt: number;
}

export type DownloadStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'successful'
  | 'failed'
  | 'cancelled';

export interface UpdateDownloadProgress {
  status: DownloadStatus;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  speedBytesPerSec: number;
  etaSeconds: number | null;
  localPath?: string;
  sourceUrl?: string;
  sha256Computed?: string;
  sha256Verified?: boolean | null;
  signatureMismatch?: boolean;
  reason?: string;
  httpStatus?: number;
}

export interface PendingInstallRecord {
  targetVersionCode: number;
  targetVersionName: string;
  previousVersionCode: number;
  previousVersionName: string;
  commitSha?: string;
  publishedAt?: string;
  startedAt: number;
}

export interface DismissedReleaseRecord {
  versionCode?: number;
  versionName?: string;
  commitSha?: string;
  publishedAt?: string;
  skippedVersionCodes?: number[];
  skippedVersionNames?: string[];
  cooldownUntil?: number;
  dismissedAt: number;
}
