import {
  GITHUB_LATEST_RELEASE_VERSION_URL,
  GITHUB_RELEASE_DOWNLOAD_BASE,
  GITHUB_REPO,
  REMOTE_VERSION_JSON_URL,
} from '../versionInfo';
import {
  fetchNativeUpdateManifestDetailed,
  getRunningAppVersion,
  isRunningInAndroidApp,
} from './deviceStorageService';
import {
  DismissedReleaseRecord,
  PendingInstallRecord,
  RemoteUpdateManifest,
  UpdateCheckErrorCode,
  UpdateCheckResult,
} from './updateTypes';

const DISMISSED_RELEASE_KEY = 'ag_fm_update_dismissed_v1';
const PENDING_INSTALL_KEY = 'ag_fm_update_pending_install_v1';
const LAST_SYNCED_RELEASE_KEY = 'ag_fm_update_synced_v1';
const LAST_AUTO_CHECK_KEY = 'ag_fm_update_last_auto_check_v1';
const PENDING_STALE_MS = 2 * 60 * 1000;
const DISMISS_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 hours
const AUTO_CHECK_MIN_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes

let inFlightCheck: Promise<UpdateCheckResult> | null = null;
let lastCompletedAutoCheckAt = 0;

function logUpdateInfo(message: string, details?: Record<string, unknown>): void {
  if (details) {
    console.info(`[UpdateCheck] ${message}`, details);
  } else {
    console.info(`[UpdateCheck] ${message}`);
  }
}

export function shouldRunAutoCheck(now = Date.now()): boolean {
  if (inFlightCheck) {
    logUpdateInfo('Skipped duplicate auto-check (request already in flight)');
    return false;
  }
  if (lastCompletedAutoCheckAt > 0 && now - lastCompletedAutoCheckAt < AUTO_CHECK_MIN_INTERVAL_MS) {
    logUpdateInfo('Skipped duplicate auto-check (session interval not elapsed)', {
      secondsAgo: Math.round((now - lastCompletedAutoCheckAt) / 1000),
    });
    return false;
  }
  try {
    const raw = localStorage.getItem(LAST_AUTO_CHECK_KEY);
    if (raw) {
      const last = parseInt(raw, 10);
      if (Number.isFinite(last) && now - last < AUTO_CHECK_MIN_INTERVAL_MS) {
        logUpdateInfo('Skipped duplicate auto-check (recent check persisted)', {
          secondsAgo: Math.round((now - last) / 1000),
        });
        return false;
      }
    }
  } catch {
    // ignore storage read error
  }
  return true;
}

export function markAutoCheckCompleted(now = Date.now()): void {
  lastCompletedAutoCheckAt = now;
  try {
    localStorage.setItem(LAST_AUTO_CHECK_KEY, String(now));
  } catch {
    // ignore storage write error
  }
}

/**
 * Strictly determines whether a remote release is newer than the installed build.
 * Suppresses updates whenever installed >= remote, and never treats missing/synthetic
 * build numbers on the same semantic version as an upgrade.
 */
export function isRemoteVersionNewer(
  remote: RemoteUpdateManifest,
  installedVersionName: string,
  installedVersionCode: number
): { newer: boolean; reason: string } {
  const verDiff = compareVersionNames(remote.versionName, installedVersionName);
  const hasExplicitCode = remote.hasExplicitVersionCode !== false && remote.versionCode > 0;

  if (verDiff < 0) {
    return {
      newer: false,
      reason: `installed semantic version (${installedVersionName}) > remote (${remote.versionName})`,
    };
  }

  if (verDiff === 0) {
    if (hasExplicitCode && remote.versionCode > installedVersionCode) {
      return {
        newer: true,
        reason: `same version (${remote.versionName}) but remote build (${remote.versionCode}) > installed (${installedVersionCode})`,
      };
    }
    return {
      newer: false,
      reason: hasExplicitCode
        ? `installed (${installedVersionName} / build ${installedVersionCode}) >= remote (${remote.versionName} / build ${remote.versionCode})`
        : `same semantic version (${remote.versionName}) and remote release has no higher explicit build code`,
    };
  }

  // verDiff > 0 (remote semantic version is higher)
  if (hasExplicitCode && remote.versionCode <= installedVersionCode) {
    return {
      newer: false,
      reason: `remote versionName (${remote.versionName}) is higher but explicit build code (${remote.versionCode}) <= installed (${installedVersionCode})`,
    };
  }

  return {
    newer: true,
    reason: `remote (${remote.versionName}${hasExplicitCode ? ` / build ${remote.versionCode}` : ''}) > installed (${installedVersionName} / build ${installedVersionCode})`,
  };
}

interface RawVersionManifest {
  versionCode?: number;
  version_code?: number;
  versionName?: string;
  latest_version?: string;
  apkUrl?: string;
  apk_url?: string;
  apkSizeBytes?: number;
  apk_size?: number;
  sha256?: string;
  releaseNotes?: string;
  release_notes?: string;
  mandatory?: boolean;
  publishedAt?: string;
  published_at?: string;
  commitSha?: string;
  commit_sha?: string;
  buildTimestamp?: string;
  build_timestamp?: string;
}

interface GitHubReleaseAsset {
  name?: string;
  size?: number;
  browser_download_url?: string;
}

interface GitHubRelease {
  draft?: boolean;
  prerelease?: boolean;
  tag_name?: string;
  body?: string;
  published_at?: string;
  target_commitish?: string;
  assets?: GitHubReleaseAsset[];
}

export function compareVersionNames(a: string, b: string): number {
  const pa = (a || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = (b || '').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function extractSourceOrigin(url: string): {
  host: string;
  repo: string;
  label: string;
} {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'https://github.com');
    const host = parsed.host || 'github.com';
    const isGitHub = /(^|\.)github\.com$|githubusercontent\.com$/i.test(host);
    const repoMatch = parsed.pathname.match(/^\/([^/]+\/[^/]+)/);
    const repo =
      isGitHub && repoMatch && !repoMatch[1].startsWith('downloads')
        ? repoMatch[1]
        : GITHUB_REPO;
    const label = isGitHub
      ? 'GitHub Releases'
      : host === (typeof window !== 'undefined' ? window.location.host : '')
        ? 'App Server'
        : host;
    return { host, repo, label };
  } catch {
    return {
      host: 'github.com',
      repo: GITHUB_REPO,
      label: 'GitHub Releases',
    };
  }
}

export function maskDownloadUrl(url: string): string {
  try {
    const parsed = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'https://github.com');
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length <= 2) return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    const tail = segments[segments.length - 1];
    return `${parsed.protocol}//${parsed.host}/${segments[0]}/${segments[1]}/.../${tail}`;
  } catch {
    return url;
  }
}

function parseSha256FromText(text?: string): string | undefined {
  if (!text) return undefined;
  const labeled = text.match(/sha-?256\s*[:=]\s*`?([a-f0-9]{64})`?/i);
  if (labeled?.[1]) return labeled[1].toLowerCase();
  const bare = text.match(/\b([a-f0-9]{64})\b/i);
  return bare?.[1]?.toLowerCase();
}

function parseBuildNumberFromText(text?: string): number | undefined {
  if (!text) return undefined;
  const match = text.match(/(?:build|version[_\s-]?code)\s*[:=#]?\s*(\d{1,9})/i);
  if (match?.[1]) {
    const num = parseInt(match[1], 10);
    return Number.isFinite(num) && num > 0 ? num : undefined;
  }
  return undefined;
}

function parseMandatoryFromText(text?: string): boolean {
  if (!text) return false;
  return /\[mandatory\]|\[required\]|mandatory\s*[:=]\s*true/i.test(text);
}

function buildDownloadCandidates(versionName: string, manifestUrl?: string): string[] {
  const filename = `AG_File_Manager_v${versionName}.apk`;
  const githubReleaseUrl = `${GITHUB_RELEASE_DOWNLOAD_BASE}/v${versionName}/${filename}`;
  const githubLatestAssetUrl = `https://github.com/${GITHUB_REPO}/releases/latest/download/${filename}`;
  const localWebUrl = `./downloads/${filename}`;

  const isFileProtocol = typeof window !== 'undefined' && window.location.protocol === 'file:';
  if (isRunningInAndroidApp() || isFileProtocol) {
    return Array.from(
      new Set([
        manifestUrl && /^https?:\/\//i.test(manifestUrl) ? manifestUrl : githubReleaseUrl,
        githubReleaseUrl,
        githubLatestAssetUrl,
      ])
    );
  }

  return Array.from(
    new Set([
      manifestUrl && /^https?:\/\//i.test(manifestUrl) ? manifestUrl : githubReleaseUrl,
      githubReleaseUrl,
      githubLatestAssetUrl,
      localWebUrl,
    ])
  );
}

export function getDismissedRelease(): DismissedReleaseRecord | null {
  try {
    const raw = localStorage.getItem(DISMISSED_RELEASE_KEY);
    return raw ? (JSON.parse(raw) as DismissedReleaseRecord) : null;
  } catch {
    return null;
  }
}

export function saveDismissedRelease(manifest: RemoteUpdateManifest): void {
  try {
    const existing = getDismissedRelease();
    const now = Date.now();
    const skippedCodes = new Set<number>(existing?.skippedVersionCodes || []);
    const skippedNames = new Set<string>(existing?.skippedVersionNames || []);
    if (manifest.hasExplicitVersionCode !== false && manifest.versionCode > 0) {
      skippedCodes.add(manifest.versionCode);
    }
    if (manifest.versionName) {
      skippedNames.add(manifest.versionName.replace(/^v/i, '').trim());
    }
    const record: DismissedReleaseRecord = {
      versionCode: manifest.hasExplicitVersionCode !== false ? manifest.versionCode : existing?.versionCode,
      versionName: manifest.versionName,
      commitSha: manifest.commitSha,
      publishedAt: manifest.publishedAt,
      skippedVersionCodes: Array.from(skippedCodes).slice(-20),
      skippedVersionNames: Array.from(skippedNames).slice(-20),
      cooldownUntil: now + DISMISS_COOLDOWN_MS,
      dismissedAt: now,
    };
    localStorage.setItem(DISMISSED_RELEASE_KEY, JSON.stringify(record));
    logUpdateInfo('Saved dismissed release & 24h cooldown', {
      versionName: manifest.versionName,
      versionCode: manifest.versionCode,
      cooldownUntil: new Date(record.cooldownUntil!).toISOString(),
    });
  } catch {
    // ignore storage write failures
  }
}

export function isReleaseDismissed(manifest: RemoteUpdateManifest): boolean {
  if (manifest.mandatory) return false;
  const dismissed = getDismissedRelease();
  if (!dismissed) return false;
  const now = Date.now();
  const normalizedName = (manifest.versionName || '').replace(/^v/i, '').trim();

  if (dismissed.cooldownUntil && now < dismissed.cooldownUntil) {
    logUpdateInfo('Update popup suppressed by 24h dismissal cooldown', {
      remoteVersion: manifest.versionName,
      remoteCode: manifest.versionCode,
      cooldownRemainingMinutes: Math.round((dismissed.cooldownUntil - now) / 60000),
    });
    return true;
  }
  if (
    manifest.hasExplicitVersionCode !== false &&
    manifest.versionCode > 0 &&
    (dismissed.skippedVersionCodes?.includes(manifest.versionCode) ||
      (dismissed.versionCode === manifest.versionCode && dismissed.versionName === manifest.versionName))
  ) {
    logUpdateInfo('Update popup suppressed (versionCode already skipped)', {
      remoteVersion: manifest.versionName,
      remoteCode: manifest.versionCode,
    });
    return true;
  }
  if (normalizedName && dismissed.skippedVersionNames?.includes(normalizedName)) {
    logUpdateInfo('Update popup suppressed (versionName already skipped)', {
      remoteVersion: manifest.versionName,
    });
    return true;
  }
  if (manifest.commitSha && dismissed.commitSha === manifest.commitSha) return true;
  if (manifest.publishedAt && dismissed.publishedAt === manifest.publishedAt) return true;
  return false;
}

export function savePendingInstallRecord(manifest: RemoteUpdateManifest): void {
  const running = getRunningAppVersion();
  const record: PendingInstallRecord = {
    targetVersionCode: manifest.versionCode,
    targetVersionName: manifest.versionName,
    previousVersionCode: running.versionCode,
    previousVersionName: running.versionName,
    commitSha: manifest.commitSha,
    publishedAt: manifest.publishedAt,
    startedAt: Date.now(),
  };
  try {
    localStorage.setItem(PENDING_INSTALL_KEY, JSON.stringify(record));
  } catch {
    // ignore storage write failures
  }
}

export function clearPendingInstallRecord(): void {
  try {
    localStorage.removeItem(PENDING_INSTALL_KEY);
  } catch {
    // ignore
  }
}

export function syncInstalledReleaseState(versionName: string, versionCode: number, manifest?: RemoteUpdateManifest | null): void {
  try {
    localStorage.setItem(
      LAST_SYNCED_RELEASE_KEY,
      JSON.stringify({
        versionName,
        versionCode,
        commitSha: manifest?.commitSha,
        publishedAt: manifest?.publishedAt,
        syncedAt: Date.now(),
      })
    );
  } catch {
    // ignore
  }
}

export function reconcilePendingInstallOnStartup(): { upgraded: boolean; versionName?: string; versionCode?: number } {
  try {
    const raw = localStorage.getItem(PENDING_INSTALL_KEY);
    if (!raw) return { upgraded: false };
    const pending = JSON.parse(raw) as PendingInstallRecord;
    const ageMs = Date.now() - (pending.startedAt || 0);
    if (ageMs > PENDING_STALE_MS) {
      clearPendingInstallRecord();
      return { upgraded: false };
    }

    const running = getRunningAppVersion();
    const isUpgraded =
      running.versionCode > pending.previousVersionCode ||
      (pending.targetVersionCode > 0 && running.versionCode >= pending.targetVersionCode) ||
      compareVersionNames(running.versionName, pending.previousVersionName) > 0;

    if (isUpgraded) {
      syncInstalledReleaseState(running.versionName, running.versionCode, {
        versionCode: running.versionCode,
        versionName: running.versionName,
        apkUrl: '',
        fallbackUrls: [],
        commitSha: pending.commitSha,
        publishedAt: pending.publishedAt,
        sourceLabel: 'GitHub Releases',
        sourceHost: 'github.com',
        sourceRepo: GITHUB_REPO,
      });
      clearPendingInstallRecord();
      return {
        upgraded: true,
        versionName: running.versionName,
        versionCode: running.versionCode,
      };
    }
  } catch {
    clearPendingInstallRecord();
  }
  return { upgraded: false };
}

function classifyHttpError(status: number, remainingHeader?: string | null): UpdateCheckErrorCode | undefined {
  if (status === 429 || (status === 403 && remainingHeader === '0')) {
    return 'rate_limited';
  }
  if (status === 401 || status === 403 || status === 404) {
    return 'private_repo';
  }
  return undefined;
}

async function fetchJsonWithStatus<T>(
  url: string,
  headers?: Record<string, string>,
  timeoutMs = 3500,
  parentSignal?: AbortSignal
): Promise<{ ok: boolean; status: number; data: T | null; errorCode?: UpdateCheckErrorCode }> {
  const controller = new AbortController();
  const onParentAbort = () => controller.abort();
  parentSignal?.addEventListener('abort', onParentAbort);
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: null,
        errorCode: classifyHttpError(res.status, res.headers.get('x-ratelimit-remaining')),
      };
    }
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      return { ok: false, status: res.status, data: null, errorCode: 'not_found' };
    }
    const data = (await res.json()) as T;
    return { ok: true, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null, errorCode: 'network_error' };
  } finally {
    window.clearTimeout(timeoutId);
    parentSignal?.removeEventListener('abort', onParentAbort);
  }
}

export interface CheckForUpdatesOptions {
  currentVersionName?: string;
  currentVersionCode?: number;
  fallbackTargetVersion?: string;
  signal?: AbortSignal;
  forceRefresh?: boolean;
}

export async function checkForUpdates(options: CheckForUpdatesOptions = {}): Promise<UpdateCheckResult> {
  if (inFlightCheck && !options.forceRefresh) {
    return inFlightCheck;
  }

  const run = async (): Promise<UpdateCheckResult> => {
    const running = getRunningAppVersion();
    const currentVersionName = options.currentVersionName || running.versionName;
    const currentVersionCode = options.currentVersionCode ?? running.versionCode;
    const isFileProtocol = typeof window !== 'undefined' && window.location.protocol === 'file:';
    const cacheBust = `?t=${Date.now()}&r=${Math.random().toString(36).slice(2, 6)}`;
    const sourceChecked = `https://github.com/${GITHUB_REPO}/releases`;

    logUpdateInfo('Checking remote releases', {
      installedVersionName: currentVersionName,
      installedVersionCode: currentVersionCode,
      runtime: isRunningInAndroidApp() ? 'android_native' : 'web',
      forceRefresh: Boolean(options.forceRefresh),
    });

    let best: RemoteUpdateManifest | null = null;
    let detectedErrorCode: UpdateCheckErrorCode | undefined;
    let latestMainCommitSha: string | undefined;

    const considerCandidate = (candidate: RemoteUpdateManifest, sourceName: string) => {
      logUpdateInfo(`Candidate from ${sourceName}`, {
        versionName: candidate.versionName,
        versionCode: candidate.versionCode,
        hasExplicitVersionCode: candidate.hasExplicitVersionCode !== false,
      });

      if (!best) {
        best = candidate;
        return;
      }
      const verDiff = compareVersionNames(candidate.versionName, best.versionName);
      if (verDiff > 0) {
        best = {
          ...candidate,
          releaseNotes: candidate.releaseNotes || best.releaseNotes,
          sha256: candidate.sha256 || best.sha256,
          apkSizeBytes: candidate.apkSizeBytes || best.apkSizeBytes,
          mandatory: candidate.mandatory || best.mandatory,
          publishedAt: candidate.publishedAt || best.publishedAt,
          commitSha: candidate.commitSha || best.commitSha,
          buildTimestamp: candidate.buildTimestamp || best.buildTimestamp,
          fallbackUrls: Array.from(new Set([...candidate.fallbackUrls, ...best.fallbackUrls])),
        };
      } else if (verDiff === 0) {
        const candExplicit = candidate.hasExplicitVersionCode !== false && candidate.versionCode > 0;
        const bestExplicit = best.hasExplicitVersionCode !== false && best.versionCode > 0;
        const preferCandidate =
          (candExplicit && !bestExplicit) ||
          (candExplicit && bestExplicit && candidate.versionCode > best.versionCode);

        const merged: RemoteUpdateManifest = preferCandidate
          ? { ...best, ...candidate }
          : { ...candidate, ...best };
        merged.versionCode = candExplicit && !bestExplicit
          ? candidate.versionCode
          : !candExplicit && bestExplicit
            ? best.versionCode
            : Math.max(candidate.versionCode, best.versionCode);
        merged.hasExplicitVersionCode = candExplicit || bestExplicit;
        merged.releaseNotes = candidate.releaseNotes || best.releaseNotes;
        merged.sha256 = candidate.sha256 || best.sha256;
        merged.apkSizeBytes = candidate.apkSizeBytes || best.apkSizeBytes;
        merged.mandatory = candidate.mandatory || best.mandatory;
        merged.publishedAt = candidate.publishedAt || best.publishedAt;
        merged.commitSha = candidate.commitSha || best.commitSha;
        merged.buildTimestamp = candidate.buildTimestamp || best.buildTimestamp;
        merged.fallbackUrls = Array.from(new Set([...best.fallbackUrls, ...candidate.fallbackUrls]));
        best = merged;
      }
    };

    const tasks: Promise<void>[] = [];

    if (isRunningInAndroidApp()) {
      tasks.push(
        fetchNativeUpdateManifestDetailed(6500).then((res) => {
          if (res.errorCode === 'repo_private_or_not_found' || res.httpStatus === 404 || res.httpStatus === 401) {
            detectedErrorCode = 'private_repo';
          } else if (res.httpStatus === 429) {
            detectedErrorCode = 'rate_limited';
          }
          if (!res.manifest) return;
          const vName = res.manifest.versionName;
          const candidates = buildDownloadCandidates(vName, res.manifest.apkUrl);
          const origin = extractSourceOrigin(candidates[0]);
          const hasExplicitCode =
            res.manifest.hasExplicitVersionCode !== undefined
              ? res.manifest.hasExplicitVersionCode
              : res.manifest.versionCode > 0;
          considerCandidate(
            {
              versionCode: res.manifest.versionCode,
              versionName: vName,
              apkUrl: candidates[0],
              fallbackUrls: candidates.slice(1),
              apkSizeBytes: res.manifest.apkSizeBytes,
              sha256: res.manifest.sha256,
              releaseNotes: res.manifest.releaseNotes,
              mandatory: res.manifest.mandatory,
              publishedAt: res.manifest.publishedAt,
              commitSha: res.manifest.commitSha,
              sourceHost: origin.host,
              sourceRepo: origin.repo,
              sourceLabel: origin.label,
              hasExplicitVersionCode: hasExplicitCode,
            },
            'native_bridge'
          );
        })
      );
    } else {
      const githubRawMirror = `https://github.com/${GITHUB_REPO}/raw/main/version.json`;
      const manifestUrls = isFileProtocol
        ? [GITHUB_LATEST_RELEASE_VERSION_URL + cacheBust, REMOTE_VERSION_JSON_URL + cacheBust, githubRawMirror + cacheBust]
        : ['./version.json' + cacheBust, REMOTE_VERSION_JSON_URL + cacheBust];

      for (const url of manifestUrls) {
        tasks.push(
          fetchJsonWithStatus<RawVersionManifest>(url, undefined, 2800, options.signal).then((res) => {
            if (!res.ok) {
              if (!detectedErrorCode && res.errorCode && res.errorCode !== 'network_error') {
                detectedErrorCode = res.errorCode;
              }
              return;
            }
            const d = res.data;
            const versionName = d?.versionName || d?.latest_version;
            const versionCode = typeof d?.versionCode === 'number' ? d.versionCode : d?.version_code;
            if (!versionName || typeof versionCode !== 'number') return;

            const rawApkUrl = d?.apkUrl || d?.apk_url;
            const candidates = buildDownloadCandidates(versionName, rawApkUrl);
            const origin = extractSourceOrigin(candidates[0]);
            considerCandidate(
              {
                versionCode,
                versionName,
                apkUrl: candidates[0],
                fallbackUrls: candidates.slice(1),
                apkSizeBytes: d?.apkSizeBytes || d?.apk_size,
                sha256: d?.sha256?.toLowerCase(),
                releaseNotes: d?.releaseNotes || d?.release_notes,
                mandatory: Boolean(d?.mandatory),
                publishedAt: d?.publishedAt || d?.published_at,
                commitSha: d?.commitSha || d?.commit_sha,
                buildTimestamp: d?.buildTimestamp || d?.build_timestamp,
                sourceHost: origin.host,
                sourceRepo: origin.repo,
                sourceLabel: origin.label,
                hasExplicitVersionCode: true,
              },
              url.startsWith('./') ? 'local_version_json' : 'remote_version_json'
            );
          })
        );
      }

      tasks.push(
        fetchJsonWithStatus<GitHubRelease[]>(
          `https://api.github.com/repos/${GITHUB_REPO}/releases?per_page=8&t=${Date.now()}`,
          { Accept: 'application/vnd.github+json' },
          3200,
          options.signal
        ).then((res) => {
          if (!res.ok) {
            if (res.errorCode === 'rate_limited' || res.errorCode === 'private_repo') {
              detectedErrorCode = res.errorCode;
            }
            return;
          }
          if (!Array.isArray(res.data)) return;
          for (const rel of res.data) {
            if (rel.draft) continue;
            const relVersion = (rel.tag_name || '').replace(/^v/i, '').trim();
            const apkAsset = rel.assets?.find(
              (a) => a.name && /\.apk$/i.test(a.name) && a.browser_download_url
            );
            if (!relVersion || !apkAsset?.browser_download_url) continue;

            const body = rel.body || '';
            const explicitBuildCode = parseBuildNumberFromText(body);
            const candidates = buildDownloadCandidates(relVersion, apkAsset.browser_download_url);
            const origin = extractSourceOrigin(apkAsset.browser_download_url);
            considerCandidate(
              {
                versionCode: explicitBuildCode ?? 0,
                versionName: relVersion,
                apkUrl: apkAsset.browser_download_url,
                fallbackUrls: candidates.filter((u) => u !== apkAsset.browser_download_url),
                apkSizeBytes: apkAsset.size && apkAsset.size > 0 ? apkAsset.size : undefined,
                sha256: parseSha256FromText(body),
                releaseNotes: body.trim() || undefined,
                mandatory: parseMandatoryFromText(body),
                publishedAt: rel.published_at,
                commitSha:
                  rel.target_commitish && rel.target_commitish.length >= 7
                    ? rel.target_commitish
                    : undefined,
                sourceHost: origin.host,
                sourceRepo: origin.repo,
                sourceLabel: origin.label,
                hasExplicitVersionCode: explicitBuildCode !== undefined,
              },
              'github_releases_api'
            );
            break;
          }
        })
      );

      tasks.push(
        fetchJsonWithStatus<{ sha?: string }>(
          `https://api.github.com/repos/${GITHUB_REPO}/commits/main${cacheBust}`,
          { Accept: 'application/vnd.github+json' },
          2600,
          options.signal
        ).then((res) => {
          if (res.ok && res.data?.sha) {
            latestMainCommitSha = res.data.sha;
          }
        })
      );
    }

    await Promise.race([
      Promise.allSettled(tasks),
      new Promise<void>((resolve) =>
        window.setTimeout(resolve, isRunningInAndroidApp() ? 6600 : 3800)
      ),
    ]);

    if (!best) {
      if (isRunningInAndroidApp()) {
        const errorCode = detectedErrorCode || 'network_error';
        const errorMessage =
          errorCode === 'private_repo'
            ? 'Update server returned HTTP 404/401. No published release APK was found, or the GitHub repository is set to Private.'
            : errorCode === 'rate_limited'
              ? 'GitHub API rate limit reached. Please try again in a few minutes.'
              : 'Unable to check for updates. Please check your internet connection.';
        return {
          hasUpdate: false,
          status: 'error',
          manifest: null,
          currentVersionName,
          currentVersionCode,
          errorCode,
          errorMessage,
          sourceChecked,
          checkedAt: Date.now(),
        };
      }

      const fallbackVer = options.fallbackTargetVersion || currentVersionName;
      const candidates = buildDownloadCandidates(fallbackVer);
      const origin = extractSourceOrigin(candidates[0]);
      const fallbackManifest: RemoteUpdateManifest = {
        versionCode: currentVersionCode,
        versionName: fallbackVer,
        apkUrl: candidates[0],
        fallbackUrls: candidates.slice(1),
        sourceHost: origin.host,
        sourceRepo: origin.repo,
        sourceLabel: origin.label,
      };
      const hasFallbackUpdate = compareVersionNames(fallbackManifest.versionName, currentVersionName) > 0;
      return {
        hasUpdate: hasFallbackUpdate,
        status: hasFallbackUpdate ? 'update_available' : 'up_to_date',
        manifest: fallbackManifest,
        currentVersionName,
        currentVersionCode,
        sourceChecked,
        checkedAt: Date.now(),
      };
    }

    const resolvedBest: RemoteUpdateManifest = best;
    const comparison = isRemoteVersionNewer(resolvedBest, currentVersionName, currentVersionCode);
    const hasUpdate = comparison.newer;

    logUpdateInfo('Version comparison result', {
      installed: `${currentVersionName} (build ${currentVersionCode})`,
      remote: `${resolvedBest.versionName} (build ${resolvedBest.versionCode}, explicit=${resolvedBest.hasExplicitVersionCode !== false})`,
      hasUpdate,
      reason: comparison.reason,
    });

    if (!hasUpdate) {
      syncInstalledReleaseState(currentVersionName, currentVersionCode, resolvedBest);
      if (
        latestMainCommitSha &&
        resolvedBest.commitSha &&
        latestMainCommitSha.slice(0, 7) !== resolvedBest.commitSha.slice(0, 7) &&
        /^[a-f0-9]{7,40}$/i.test(resolvedBest.commitSha)
      ) {
        return {
          hasUpdate: false,
          status: 'apk_building',
          manifest: resolvedBest,
          currentVersionName,
          currentVersionCode,
          errorCode: 'apk_building',
          errorMessage: 'A newer commit was pushed to main and the signed APK is still building in CI.',
          sourceChecked,
          checkedAt: Date.now(),
        };
      }
    }

    return {
      hasUpdate,
      status: hasUpdate ? 'update_available' : 'up_to_date',
      manifest: resolvedBest,
      currentVersionName,
      currentVersionCode,
      sourceChecked,
      checkedAt: Date.now(),
    };
  };

  inFlightCheck = run().finally(() => {
    inFlightCheck = null;
  });

  return inFlightCheck;
}
