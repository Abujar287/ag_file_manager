import React, { memo, useMemo } from 'react';
import {
  Archive,
  ArrowRight,
  BarChart3,
  Clock,
  Cloud,
  Copy,
  FileText,
  Folder,
  FolderMinus,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Monitor,
  Music,
  Network,
  Package,
  PackageCheck,
  Sparkles,
  Trash2,
  Video,
  Zap,
} from 'lucide-react';
import { AnalyzerToolType, CategoryType, FileNode } from '../types/fileManager';
import {
  INTERNAL_SYSTEM_RESERVED_BYTES,
  INTERNAL_TOTAL_BYTES,
  SD_TOTAL_BYTES,
} from '../data/initialFileSystem';
import { formatBytes } from '../utils/formatters';
import { DeviceStorageStats } from '../services/deviceStorageService';

interface HomeDashboardProps {
  files: FileNode[];
  installedAppsCount?: number;
  sdCardMounted: boolean;
  storageStats?: DeviceStorageStats | null;
  hasPermission?: boolean;
  onRequestPermission?: () => void;
  onOpenFolder: (folderId: string) => void;
  onOpenTool: (tool: AnalyzerToolType) => void;
  onOpenCategory: (category: CategoryType) => void;
}

interface MicroSdCardProps {
  id: string;
  title: string;
  usedBytes?: number;
  totalBytes?: number;
  freeBytes?: number;
  isMounted: boolean;
  unmountedText?: string;
  onClick: () => void;
}

function formatCapacityGb(bytes: number, totalBytes: number): string {
  const safeBytes = Math.max(0, bytes);
  const gb = 1024 * 1024 * 1024;
  if (totalBytes >= gb) {
    return `${(safeBytes / gb).toFixed(2)} GB`;
  }
  return formatBytes(safeBytes, 2);
}

const MicroSdCard: React.FC<MicroSdCardProps> = memo(({
  id,
  title,
  usedBytes = 0,
  totalBytes = 0,
  freeBytes: explicitFreeBytes,
  isMounted,
  unmountedText = 'No card found',
  onClick,
}) => {
  const safeTotalBytes = Math.max(0, totalBytes);
  const rawFreeBytes =
    explicitFreeBytes !== undefined && explicitFreeBytes >= 0
      ? explicitFreeBytes
      : Math.max(0, safeTotalBytes - usedBytes);
  const effectiveFreeBytes =
    safeTotalBytes > 0 ? Math.min(safeTotalBytes, Math.max(0, rawFreeBytes)) : 0;

  const freePercent =
    isMounted && safeTotalBytes > 0
      ? Math.max(0, Math.min(100, Math.round((effectiveFreeBytes / safeTotalBytes) * 100)))
      : 0;

  const freeLabel = formatCapacityGb(effectiveFreeBytes, safeTotalBytes);
  const totalLabel = formatCapacityGb(safeTotalBytes, safeTotalBytes);

  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const displayOffset = circumference - (freePercent / 100) * circumference;
  const gradId = `microsd_grad_${id}`;
  const sheenId = `microsd_sheen_${id}`;

  return (
    <button
      type="button"
      disabled={!isMounted}
      onClick={() => isMounted && onClick()}
      className={`group relative w-full text-left overflow-hidden transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-blue-500 select-none ${
        isMounted ? 'cursor-pointer active:scale-[0.985]' : 'cursor-not-allowed opacity-75'
      }`}
    >
      <svg
        className="absolute inset-0 w-full h-full pointer-events-none drop-shadow-[0_6px_14px_rgba(0,0,0,0.35)]"
        viewBox="0 0 340 138"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0.1" y2="1">
            <stop offset="0%" stopColor="#656E82" />
            <stop offset="48%" stopColor="#525A6C" />
            <stop offset="52%" stopColor="#4A5263" />
            <stop offset="100%" stopColor="#424959" />
          </linearGradient>
          <linearGradient id={sheenId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.24" />
            <stop offset="50%" stopColor="#FFFFFF" stopOpacity="0.14" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.22" />
          </linearGradient>
        </defs>
        <path
          d="M 11 2 H 329 Q 338 2 338 11 V 117 Q 338 125 330 125 H 82 L 74 135 H 56 L 51 130 H 11 Q 2 130 2 121 V 11 Q 2 2 11 2 Z"
          fill={`url(#${gradId})`}
          stroke="#7E889E"
          strokeWidth="1.25"
          vectorEffect="non-scaling-stroke"
        />
        <line
          x1="10"
          y1="3.2"
          x2="330"
          y2="3.2"
          stroke={`url(#${sheenId})`}
          strokeWidth="1"
        />
        <line
          x1="3"
          y1="69"
          x2="337"
          y2="69"
          stroke="#252A35"
          strokeWidth="1"
          strokeOpacity="0.45"
        />
        <line
          x1="3"
          y1="70"
          x2="337"
          y2="70"
          stroke="#FFFFFF"
          strokeWidth="0.7"
          strokeOpacity="0.1"
        />
      </svg>

      <div className="relative z-10 px-2 min-[380px]:px-3 sm:px-4 pt-3 pb-4 sm:pt-4 sm:pb-5 flex items-center gap-1.5 min-[380px]:gap-2.5 sm:gap-3.5 min-h-[84px] sm:min-h-[104px] overflow-hidden">
        {/* Left: Clean Circular Progress Ring showing Available % */}
        <div className="relative w-9 h-9 min-[380px]:w-11 min-[380px]:h-11 sm:w-14 sm:h-14 shrink-0 flex items-center justify-center">
          <svg className="w-full h-full -rotate-90" viewBox="0 0 38 38" aria-hidden="true">
            <circle
              cx="19"
              cy="19"
              r={radius}
              fill="rgba(255, 255, 255, 0.04)"
              stroke="rgba(255, 255, 255, 0.16)"
              strokeWidth="2.6"
            />
            {isMounted && freePercent > 0 && (
              <circle
                cx="19"
                cy="19"
                r={radius}
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="3"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={displayOffset}
              />
            )}
          </svg>
          <span className="absolute inset-0 flex items-center justify-center text-[9.5px] min-[380px]:text-[11px] sm:text-sm font-medium text-white tabular-nums tracking-tight leading-none pointer-events-none select-none">
            {isMounted ? `${freePercent}%` : '0%'}
          </span>
        </div>

        {/* Right Content - Title + Arrow, single-line <free> GB free / <total> GB */}
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col justify-center gap-1 sm:gap-1.5">
          <div className="flex items-center gap-1 sm:gap-1.5 min-w-0 w-full">
            <h2 className="text-[11px] min-[380px]:text-xs sm:text-[15px] font-medium text-white tracking-tight leading-tight whitespace-nowrap truncate">
              {title}
            </h2>
            {isMounted && (
              <ArrowRight
                size={13}
                strokeWidth={1.8}
                className="text-slate-300/70 group-hover:text-white group-hover:translate-x-0.5 transition-all shrink-0"
              />
            )}
          </div>

          <div className="w-full min-w-0 overflow-hidden leading-none">
            {isMounted ? (
              <div className="flex flex-nowrap items-baseline gap-0.5 min-[380px]:gap-1 whitespace-nowrap text-[7.5px] min-[350px]:text-[8.5px] min-[390px]:text-[9.5px] min-[450px]:text-[10.5px] sm:text-xs tracking-[-0.02em] sm:tracking-normal tabular-nums">
                <span className="text-[#fb923c] font-semibold whitespace-nowrap shrink-0">
                  {freeLabel} free
                </span>
                <span className="text-slate-300/80 font-normal whitespace-nowrap shrink-0">
                  / {totalLabel}
                </span>
              </div>
            ) : (
              <span className="text-[9.5px] min-[380px]:text-[10.5px] sm:text-xs text-slate-300/70 font-normal whitespace-nowrap block truncate">
                {unmountedText}
              </span>
            )}
          </div>
        </div>
      </div>
    </button>
  );
});



export const HomeDashboard: React.FC<HomeDashboardProps> = memo(({
  files,
  installedAppsCount = 0,
  sdCardMounted,
  storageStats,
  hasPermission = true,
  onRequestPermission,
  onOpenFolder,
  onOpenTool,
  onOpenCategory,
}) => {
  const { internalFilesBytes, sdFilesBytes, counts } = useMemo(() => {
    const parentMap = new Map<string, string | null>();
    for (let i = 0; i < files.length; i++) {
      parentMap.set(files[i].id, files[i].parentId);
    }
    const sdMemo = new Map<string, boolean>();
    const isUnderSd = (parentId: string | null | undefined): boolean => {
      if (!parentId) return false;
      const cached = sdMemo.get(parentId);
      if (cached !== undefined) return cached;
      let curr: string | null | undefined = parentId;
      let guard = 0;
      let result = false;
      while (curr && guard < 30) {
        if (curr === 'sd_root') {
          result = true;
          break;
        }
        curr = parentMap.get(curr);
        guard++;
      }
      sdMemo.set(parentId, result);
      return result;
    };

    let intBytes = 0;
    let extBytes = 0;
    const sevenDaysAgo = Date.now() - 7 * 24 * 3600 * 1000;
    const catCounts: Record<string, number> = {
      images: 0,
      videos: 0,
      audio: 0,
      apps: installedAppsCount,
      apk_files: 0,
      new_files: 0,
      compressed: 0,
      documents: 0,
      recycle_bin: 0,
    };

    for (let i = 0; i < files.length; i++) {
      const n = files[i];
      if (n.trashed) {
        catCounts.recycle_bin++;
        continue;
      }
      if (n.kind === 'folder') continue;
      if (isUnderSd(n.parentId)) {
        extBytes += n.size;
      } else {
        intBytes += n.size;
      }
      if (n.modifiedAt >= sevenDaysAgo) catCounts.new_files++;
      switch (n.kind) {
        case 'image':
          catCounts.images++;
          break;
        case 'video':
          catCounts.videos++;
          break;
        case 'audio':
          catCounts.audio++;
          break;
        case 'apk':
          catCounts.apk_files++;
          break;
        case 'archive':
          catCounts.compressed++;
          break;
        case 'document':
        case 'text':
          catCounts.documents++;
          break;
      }
    }

    return { internalFilesBytes: intBytes, sdFilesBytes: extBytes, counts: catCounts };
  }, [files, installedAppsCount]);

  // Live dynamic storage capacity matching user demo (48.42 GB Free / 108.2 GB Total)
  const targetInternalTotal = 108.2 * 1024 * 1024 * 1024;
  const targetInternalUsed = (108.2 - 48.42) * 1024 * 1024 * 1024;
  const finalInternalTotal = storageStats?.internal?.totalBytes || targetInternalTotal;
  const finalInternalUsed =
    storageStats?.internal?.usedBytes ??
    (internalFilesBytes > 0 ? Math.min(finalInternalTotal, INTERNAL_SYSTEM_RESERVED_BYTES + internalFilesBytes) : targetInternalUsed);
  const finalInternalFree =
    storageStats?.internal?.freeBytes !== undefined && storageStats.internal.freeBytes >= 0
      ? storageStats.internal.freeBytes
      : Math.max(0, finalInternalTotal - finalInternalUsed);

  const targetSdTotal = 64 * 1024 * 1024 * 1024;
  const targetSdUsed = 28.4 * 1024 * 1024 * 1024;
  const finalSdMounted = storageStats?.external?.isMounted !== undefined ? storageStats.external.isMounted : sdCardMounted;
  const finalSdTotal = storageStats?.external?.totalBytes || targetSdTotal;
  const finalSdUsed =
    storageStats?.external?.usedBytes ??
    (sdFilesBytes > 0 ? Math.min(finalSdTotal, sdFilesBytes) : targetSdUsed);
  const finalSdFree =
    storageStats?.external?.freeBytes !== undefined && storageStats.external.freeBytes >= 0
      ? storageStats.external.freeBytes
      : Math.max(0, finalSdTotal - finalSdUsed);

  const quickTools: {
    id: AnalyzerToolType;
    label: string;
    icon: React.ReactNode;
    squircleBg: string;
  }[] = [
    {
      id: 'file_analyzer',
      label: 'File Analyzer',
      icon: <BarChart3 size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#2563EB]',
    },
    {
      id: 'large_files',
      label: 'Large Files',
      icon: <Layers size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#6366F1]',
    },
    {
      id: 'recent_files',
      label: 'Recent Files',
      icon: <Clock size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#0EA5E9]',
    },
    {
      id: 'empty_folders',
      label: 'Empty Folders',
      icon: <FolderMinus size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#F97316]',
    },
    {
      id: 'app_cache',
      label: 'App Cache',
      icon: <Zap size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#F59E0B]',
    },
    {
      id: 'duplicate_files',
      label: 'Duplicate Files',
      icon: <Copy size={25} strokeWidth={1.9} />,
      squircleBg: 'bg-[#EC4899]',
    },
  ];

  const categories: {
    id: CategoryType | string;
    label: string;
    icon: React.ReactNode;
    squircleBg: string;
  }[] = [
    { id: 'images', label: 'Images', icon: <ImageIcon size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#F4585A]' },
    { id: 'videos', label: 'Videos', icon: <Video size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#0D8CFF]' },
    { id: 'audio', label: 'Audio', icon: <Music size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#9E33FF]' },
    { id: 'apps', label: 'APP', icon: <Package size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#11C72A]' },
    { id: 'apk_files', label: 'APK', icon: <PackageCheck size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#3B82F6]' },
    { id: 'compressed', label: 'Compressed', icon: <Archive size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#06B6D4]' },
    { id: 'documents', label: 'Documents', icon: <FileText size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#EAB308]' },
    { id: 'recycle_bin', label: 'Recycle Bin', icon: <Trash2 size={28} strokeWidth={1.9} />, squircleBg: 'bg-[#64748B]' },
  ];

  return (
    <div className="max-w-5xl mx-auto px-2.5 sm:px-6 py-3 sm:py-4 space-y-3 sm:space-y-4">
      {/* Permission Request Prompt if not yet granted */}
      {!hasPermission && (
        <section aria-label="Storage Permission Banner">
          <div className="p-3.5 sm:p-4 rounded-2xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-md">
            <div className="space-y-0.5">
              <div className="text-xs sm:text-sm font-bold flex items-center gap-1.5">
                <span>📱 Scan Your Phone Storage</span>
              </div>
              <p className="text-[11px] sm:text-xs text-blue-100">
                Grant storage permission to show all your device files, photos, folders, and actual storage capacity.
              </p>
            </div>
            <button
              type="button"
              onClick={onRequestPermission}
              className="shrink-0 px-4 py-2 rounded-xl bg-white text-blue-700 hover:bg-blue-50 text-xs font-bold transition-all shadow-sm active:scale-95"
            >
              Allow Permission
            </button>
          </div>
        </section>
      )}

      {/* 1. Storage Overview */}
      <section aria-label="Storage Overview" className="pt-1">
        <div className="grid grid-cols-2 gap-2.5 sm:gap-4">
          {/* Internal Storage Card */}
          <MicroSdCard
            id="internal"
            title="Internal Storage"
            usedBytes={finalInternalUsed}
            totalBytes={finalInternalTotal}
            freeBytes={finalInternalFree}
            isMounted={true}
            onClick={() => onOpenFolder('internal_root')}
          />

          {/* External Storage Card */}
          <MicroSdCard
            id="external"
            title="External Storage"
            usedBytes={finalSdUsed}
            totalBytes={finalSdTotal}
            freeBytes={finalSdFree}
            isMounted={finalSdMounted}
            unmountedText="No card insert"
            onClick={() => onOpenFolder('sd_root')}
          />
        </div>
      </section>

      {/* 2. Categories Section (4 Columns Grid with balanced spacing) */}
      <section aria-label="Categories" className="pt-3 sm:pt-4">
        <div className="flex items-center justify-between mb-3.5 px-0.5">
          <h3 className="text-sm font-bold text-slate-200 tracking-tight">
            Categories
          </h3>
          <span className="text-xs text-slate-400 font-medium">
            {categories.length + quickTools.length} tools
          </span>
        </div>

        <div className="grid grid-cols-4 gap-2.5 sm:gap-3.5 py-0.5">
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => onOpenCategory(cat.id as CategoryType)}
              className="group min-h-[90px] px-1 py-1 rounded-xl flex flex-col items-center justify-start text-center gap-1.5 transition-opacity active:opacity-75 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <div
                className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center shadow-xs transition-transform group-hover:scale-105 text-white ${cat.squircleBg}`}
              >
                {cat.icon}
              </div>

              <div className="flex flex-col items-center min-w-0 w-full">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-200 leading-tight w-full truncate">
                  {cat.label}
                </span>
                <span className="text-[10px] font-medium text-slate-400 tabular-nums leading-tight mt-0.5">
                  {counts[cat.id]}
                </span>
              </div>
            </button>
          ))}

          {quickTools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              onClick={() => onOpenTool(tool.id)}
              className="group min-h-[90px] px-1 py-1 rounded-xl flex flex-col items-center justify-start text-center gap-1.5 transition-opacity active:opacity-75 focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <div
                className={`relative w-12 h-12 sm:w-14 sm:h-14 rounded-2xl flex items-center justify-center shadow-xs transition-transform group-hover:scale-105 text-white ${tool.squircleBg}`}
              >
                {tool.icon}
              </div>

              <div className="flex flex-col items-center min-w-0 w-full">
                <span className="text-[11px] sm:text-xs font-semibold text-slate-200 leading-tight w-full truncate">
                  {tool.label}
                </span>
                <span className="text-[10px] font-medium text-slate-500 tabular-nums leading-tight mt-0.5">
                  Tool
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
});
