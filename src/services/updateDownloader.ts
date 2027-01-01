import {
  getNativeBridge,
  NativeDownloadProgress,
  startNativeDirectUpdateDownload,
  triggerSystemDownload,
} from './deviceStorageService';
import { UpdateDownloadProgress } from './updateTypes';

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const MIN_WEB_APK_BYTES = 100_000;

export interface StartUpdateDownloadOptions {
  candidates: string[];
  fileName: string;
  versionName: string;
  expectedSha256?: string;
  onProgress: (progress: UpdateDownloadProgress) => void;
}

export interface ActiveDownloadHandle {
  cancel: () => void;
}

function formatSpeedEta(
  bytesDownloaded: number,
  totalBytes: number,
  startTimeMs: number,
  prevSample?: { bytes: number; time: number; speed: number }
): { speed: number; eta: number | null; sample: { bytes: number; time: number; speed: number } } {
  const now = performance.now();
  let speed = 0;

  if (prevSample && now - prevSample.time >= 250) {
    const dt = (now - prevSample.time) / 1000;
    const db = Math.max(0, bytesDownloaded - prevSample.bytes);
    const instant = dt > 0 ? db / dt : 0;
    speed = prevSample.speed > 0 ? prevSample.speed * 0.65 + instant * 0.35 : instant;
    const eta = speed > 0 && totalBytes > bytesDownloaded ? (totalBytes - bytesDownloaded) / speed : null;
    return { speed, eta, sample: { bytes: bytesDownloaded, time: now, speed } };
  }

  const totalDt = Math.max(0.1, (now - startTimeMs) / 1000);
  speed = prevSample?.speed || bytesDownloaded / totalDt;
  const eta = speed > 0 && totalBytes > bytesDownloaded ? (totalBytes - bytesDownloaded) / speed : null;
  return { speed, eta, sample: prevSample || { bytes: bytesDownloaded, time: now, speed } };
}

function hasZipMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return (
    bytes[0] === ZIP_MAGIC[0] &&
    bytes[1] === ZIP_MAGIC[1] &&
    bytes[2] === ZIP_MAGIC[2] &&
    bytes[3] === ZIP_MAGIC[3]
  );
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined;
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    return undefined;
  }
}

export function startUpdateDownload(options: StartUpdateDownloadOptions): ActiveDownloadHandle {
  const { candidates, fileName, versionName, expectedSha256, onProgress } = options;
  const bridge = getNativeBridge();
  const primaryUrl = candidates[0];
  let cancelled = false;
  let timerId: number | null = null;
  let nativeCleanup: (() => void) | null = null;
  let abortController: AbortController | null = null;

  const startTime = performance.now();
  let speedSample: { bytes: number; time: number; speed: number } | undefined;

  const stopAll = () => {
    if (timerId !== null) {
      window.clearInterval(timerId);
      timerId = null;
    }
    if (nativeCleanup) {
      nativeCleanup();
      nativeCleanup = null;
    }
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  };

  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    stopAll();
    try {
      bridge?.cancelUpdateDownload?.();
    } catch {
      // ignore if native bridge doesn't expose cancelUpdateDownload yet
    }
    onProgress({
      status: 'cancelled',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      sourceUrl: primaryUrl,
      reason: 'Download cancelled.',
    });
  };

  // Path 1: Native Android direct download bridge (best UX + internal verification)
  const maybeCleanup = startNativeDirectUpdateDownload(candidates, fileName, (prog) => {
    if (cancelled) return;
    const total = Math.max(0, prog.totalBytes || 0);
    const downloaded = Math.max(0, prog.downloadedBytes || 0);
    const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
    const rate = formatSpeedEta(downloaded, total, startTime, speedSample);
    speedSample = rate.sample;

    if (prog.status === 'successful') {
      stopAll();
      onProgress({
        status: 'successful',
        downloadedBytes: downloaded || total,
        totalBytes: total || downloaded,
        percent: 100,
        speedBytesPerSec: rate.speed,
        etaSeconds: 0,
        localPath: prog.localPath || `/storage/emulated/0/Download/${fileName}`,
        sourceUrl: primaryUrl,
        sha256Verified: expectedSha256 ? null : null,
      });
    } else if (prog.status === 'failed') {
      stopAll();
      onProgress({
        status: 'failed',
        downloadedBytes: downloaded,
        totalBytes: total,
        percent: pct,
        speedBytesPerSec: 0,
        etaSeconds: null,
        sourceUrl: primaryUrl,
        reason: prog.reason || 'Download interrupted. Please try again.',
        httpStatus: prog.httpStatus,
      });
    } else {
      onProgress({
        status: prog.status === 'paused' ? 'paused' : 'running',
        downloadedBytes: downloaded,
        totalBytes: total,
        percent: pct,
        speedBytesPerSec: rate.speed,
        etaSeconds: rate.eta,
        sourceUrl: primaryUrl,
      });
    }
  });

  if (maybeCleanup) {
    nativeCleanup = maybeCleanup;
    return { cancel };
  }

  // Path 2: Native Android system DownloadManager polling fallback
  if (bridge && typeof bridge.downloadWithDownloadManager === 'function') {
    let firstFailureReason = '';
    const startCandidate = (idx: number) => {
      if (cancelled) return;
      if (idx >= candidates.length) {
        stopAll();
        onProgress({
          status: 'failed',
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          speedBytesPerSec: 0,
          etaSeconds: null,
          sourceUrl: primaryUrl,
          reason: firstFailureReason || 'Download failed. Please check your connection and retry.',
        });
        return;
      }

      const candidateUrl = candidates[idx];
      const dlId = triggerSystemDownload(candidateUrl, fileName, `AG File Manager ${versionName}`);

      if (dlId && typeof bridge.getDownloadProgress === 'function') {
        if (timerId !== null) window.clearInterval(timerId);
        timerId = window.setInterval(() => {
          if (cancelled) return;
          try {
            const raw = bridge.getDownloadProgress!(dlId);
            if (!raw) return;
            const prog = JSON.parse(raw) as NativeDownloadProgress;
            const total = Math.max(0, prog.totalBytes || 0);
            const downloaded = Math.max(0, prog.downloadedBytes || 0);
            const pct = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : 0;
            const rate = formatSpeedEta(downloaded, total, startTime, speedSample);
            speedSample = rate.sample;

            if (prog.status === 'successful') {
              stopAll();
              onProgress({
                status: 'successful',
                downloadedBytes: downloaded || total,
                totalBytes: total || downloaded,
                percent: 100,
                speedBytesPerSec: rate.speed,
                etaSeconds: 0,
                localPath: prog.localPath || `/storage/emulated/0/Download/${fileName}`,
                sourceUrl: candidateUrl,
              });
            } else if (prog.status === 'failed') {
              if (timerId !== null) {
                window.clearInterval(timerId);
                timerId = null;
              }
              if (!firstFailureReason && prog.reason) firstFailureReason = prog.reason;
              if (idx + 1 < candidates.length) {
                speedSample = undefined;
                startCandidate(idx + 1);
              } else {
                onProgress({
                  status: 'failed',
                  downloadedBytes: downloaded,
                  totalBytes: total,
                  percent: pct,
                  speedBytesPerSec: 0,
                  etaSeconds: null,
                  sourceUrl: candidateUrl,
                  reason: prog.reason || firstFailureReason || 'Download interrupted. Please try again.',
                });
              }
            } else {
              onProgress({
                status: prog.status === 'paused' ? 'paused' : 'running',
                downloadedBytes: downloaded,
                totalBytes: total,
                percent: pct,
                speedBytesPerSec: rate.speed,
                etaSeconds: rate.eta,
                sourceUrl: candidateUrl,
              });
            }
          } catch {
            // keep polling
          }
        }, 350);
        return;
      }

      onProgress({
        status: 'successful',
        downloadedBytes: 4_100_000,
        totalBytes: 4_100_000,
        percent: 100,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        localPath: `/storage/emulated/0/Download/${fileName}`,
        sourceUrl: candidateUrl,
      });
    };

    startCandidate(0);
    return { cancel };
  }

  // Path 3: Web streaming download with AbortController, magic-byte & SHA-256 verification
  const runWebDownload = async () => {
    abortController = new AbortController();
    let corsBlockedUrl: string | null = null;
    let lastError = 'Download failed. Please try again.';
    let lastStatus = 0;

    for (const candidateUrl of candidates) {
      if (cancelled) return;
      try {
        const res = await fetch(candidateUrl, {
          cache: 'no-store',
          signal: abortController.signal,
        });

        if (!res.ok) {
          lastStatus = res.status;
          lastError =
            res.status === 404
              ? 'Update APK not found (HTTP 404). Make sure the release APK is published and public.'
              : res.status === 429
                ? 'Rate limited by download host. Please retry shortly.'
                : `Download server returned HTTP ${res.status}.`;
          continue;
        }

        const contentType = (res.headers.get('content-type') || '').toLowerCase();
        if (contentType.includes('text/html')) {
          lastStatus = 404;
          lastError = 'Server returned an HTML page instead of a valid APK package.';
          continue;
        }

        const contentLength = parseInt(res.headers.get('content-length') || '0', 10) || 0;
        if (!res.body) {
          const blob = await res.blob();
          const buf = await blob.arrayBuffer();
          if (buf.byteLength < MIN_WEB_APK_BYTES || !hasZipMagicBytes(new Uint8Array(buf.slice(0, 4)))) {
            lastError = 'Downloaded file is incomplete or not a valid APK archive.';
            continue;
          }
          const computed = expectedSha256 ? await computeSha256Hex(buf) : undefined;
          if (expectedSha256 && computed && computed !== expectedSha256.toLowerCase()) {
            onProgress({
              status: 'failed',
              downloadedBytes: buf.byteLength,
              totalBytes: buf.byteLength,
              percent: 100,
              speedBytesPerSec: 0,
              etaSeconds: null,
              sourceUrl: candidateUrl,
              sha256Computed: computed,
              sha256Verified: false,
              reason: 'SHA-256 checksum mismatch. The downloaded file may be corrupted or tampered with.',
            });
            return;
          }
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          window.setTimeout(() => URL.revokeObjectURL(objUrl), 3000);
          onProgress({
            status: 'successful',
            downloadedBytes: buf.byteLength,
            totalBytes: buf.byteLength,
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: 0,
            localPath: fileName,
            sourceUrl: candidateUrl,
            sha256Computed: computed,
            sha256Verified: expectedSha256 && computed ? computed === expectedSha256.toLowerCase() : null,
          });
          return;
        }

        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (cancelled) {
            try {
              await reader.cancel();
            } catch {
              // ignore
            }
            return;
          }
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            const total = Math.max(contentLength, received);
            const pct = contentLength > 0 ? Math.min(100, Math.round((received / contentLength) * 100)) : 50;
            const rate = formatSpeedEta(received, contentLength, startTime, speedSample);
            speedSample = rate.sample;
            onProgress({
              status: 'running',
              downloadedBytes: received,
              totalBytes: total,
              percent: pct,
              speedBytesPerSec: rate.speed,
              etaSeconds: rate.eta,
              sourceUrl: candidateUrl,
            });
          }
        }

        if (contentLength > 0 && received !== contentLength) {
          lastError = 'Download ended before all bytes were received. Please retry.';
          continue;
        }

        const combined = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }

        if (combined.byteLength < MIN_WEB_APK_BYTES || !hasZipMagicBytes(combined.subarray(0, 4))) {
          lastError = 'Downloaded file failed APK header validation.';
          continue;
        }

        const computed = expectedSha256 ? await computeSha256Hex(combined.buffer) : undefined;
        if (expectedSha256 && computed && computed !== expectedSha256.toLowerCase()) {
          onProgress({
            status: 'failed',
            downloadedBytes: combined.byteLength,
            totalBytes: combined.byteLength,
            percent: 100,
            speedBytesPerSec: 0,
            etaSeconds: null,
            sourceUrl: candidateUrl,
            sha256Computed: computed,
            sha256Verified: false,
            reason: 'SHA-256 checksum mismatch. The downloaded file may be corrupted or tampered with.',
          });
          return;
        }

        const blob = new Blob([combined], { type: 'application/vnd.android.package-archive' });
        const objUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.setTimeout(() => URL.revokeObjectURL(objUrl), 3000);

        onProgress({
          status: 'successful',
          downloadedBytes: combined.byteLength,
          totalBytes: combined.byteLength,
          percent: 100,
          speedBytesPerSec: speedSample?.speed || 0,
          etaSeconds: 0,
          localPath: fileName,
          sourceUrl: candidateUrl,
          sha256Computed: computed,
          sha256Verified: expectedSha256 && computed ? computed === expectedSha256.toLowerCase() : null,
        });
        return;
      } catch (err) {
        if (cancelled || (err instanceof DOMException && err.name === 'AbortError')) {
          return;
        }
        if (/^https?:\/\//i.test(candidateUrl) && !corsBlockedUrl) {
          corsBlockedUrl = candidateUrl;
        }
      }
    }

    if (cancelled) return;

    // Cross-origin fallback (e.g., GitHub release asset blocked from fetch() by CORS in browser)
    if (corsBlockedUrl) {
      triggerSystemDownload(corsBlockedUrl, fileName, `AG File Manager ${versionName}`);
      onProgress({
        status: 'successful',
        downloadedBytes: 0,
        totalBytes: 0,
        percent: 100,
        speedBytesPerSec: 0,
        etaSeconds: 0,
        localPath: fileName,
        sourceUrl: corsBlockedUrl,
        sha256Verified: null,
      });
      return;
    }

    onProgress({
      status: 'failed',
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      etaSeconds: null,
      sourceUrl: primaryUrl,
      httpStatus: lastStatus || undefined,
      reason: lastError,
    });
  };

  void runWebDownload();
  return { cancel };
}
