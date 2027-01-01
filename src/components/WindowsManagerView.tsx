import React from 'react';
import {
  Archive,
  ArrowLeft,
  BarChart3,
  Clock,
  Copy,
  FileText,
  Folder,
  FolderMinus,
  HardDrive,
  Home,
  Image as ImageIcon,
  Layers,
  MemoryStick,
  Music,
  Package,
  PackageCheck,
  Plus,
  Sparkles,
  Trash2,
  Video,
  X,
  Zap,
} from 'lucide-react';
import {
  ActiveScreen,
  FileNode,
  FolderSizeStats,
  InstalledApp,
  TabWindow,
} from '../types/fileManager';
import { formatAppSize, formatBytes } from '../utils/formatters';

interface WindowsManagerViewProps {
  windows: TabWindow[];
  activeWindowId: string | null;
  maxWindows: number;
  files: FileNode[];
  installedApps: InstalledApp[];
  nativeFolderSizes?: Record<string, FolderSizeStats>;
  onBack: () => void;
  onSelectWindow: (windowId: string) => void;
  onNewWindow: () => void;
  onCloseWindow: (windowId: string) => void;
  onCloseAllWindows: () => void;
}

function getWindowBadgeIcon(screen: ActiveScreen): React.ReactNode {
  switch (screen.type) {
    case 'folder':
      if (screen.folderId === 'internal_root') return <HardDrive size={14} />;
      if (screen.folderId === 'sd_root') return <MemoryStick size={14} />;
      return <Folder size={14} />;
    case 'category':
      switch (screen.category) {
        case 'images':
          return <ImageIcon size={14} />;
        case 'videos':
          return <Video size={14} />;
        case 'audio':
          return <Music size={14} />;
        case 'apps':
          return <Package size={14} />;
        case 'apk_files':
          return <PackageCheck size={14} />;
        case 'new_files':
          return <Sparkles size={14} />;
        case 'compressed':
          return <Archive size={14} />;
        case 'documents':
          return <FileText size={14} />;
        case 'recycle_bin':
          return <Trash2 size={14} />;
        default:
          return <Folder size={14} />;
      }
    case 'analyzer':
      switch (screen.tool) {
        case 'file_analyzer':
          return <BarChart3 size={14} />;
        case 'large_files':
          return <Layers size={14} />;
        case 'recent_files':
          return <Clock size={14} />;
        case 'empty_folders':
          return <FolderMinus size={14} />;
        case 'app_cache':
          return <Zap size={14} />;
        case 'duplicate_files':
          return <Copy size={14} />;
      }
      break;
    default:
      return <Home size={14} />;
  }
  return <Home size={14} />;
}

function renderFileMiniIcon(item: FileNode): React.ReactNode {
  if (item.kind === 'folder') {
    return <Folder size={13} className="text-amber-500 shrink-0" />;
  }
  if (item.thumbnailUrl) {
    return (
      <img
        src={item.thumbnailUrl}
        alt=""
        className="w-3.5 h-3.5 rounded object-cover shrink-0 bg-slate-200 dark:bg-slate-700"
      />
    );
  }
  switch (item.kind) {
    case 'image':
      return <ImageIcon size={13} className="text-rose-500 shrink-0" />;
    case 'video':
      return <Video size={13} className="text-blue-500 shrink-0" />;
    case 'audio':
      return <Music size={13} className="text-purple-500 shrink-0" />;
    case 'apk':
      return <PackageCheck size={13} className="text-emerald-500 shrink-0" />;
    case 'archive':
      return <Archive size={13} className="text-cyan-500 shrink-0" />;
    default:
      return <FileText size={13} className="text-amber-500 shrink-0" />;
  }
}

const WindowSnapshotPreview: React.FC<{
  win: TabWindow;
  files: FileNode[];
  installedApps: InstalledApp[];
  nativeFolderSizes?: Record<string, FolderSizeStats>;
}> = ({ win, files, installedApps, nativeFolderSizes }) => {
  const { screen } = win;

  if (screen.type === 'folder') {
    const folderNode = files.find((n) => n.id === screen.folderId);
    const children = files.filter((n) => !n.trashed && n.parentId === screen.folderId);
    const previewItems = children.slice(0, 5);
    const folderSizeHit = folderNode?.realPath
      ? nativeFolderSizes?.[folderNode.realPath]
      : undefined;

    return (
      <div className="h-full flex flex-col justify-between gap-2">
        <div className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-slate-100 dark:bg-slate-800/80 text-[10px] text-slate-500 dark:text-slate-400">
          <span className="truncate font-medium">
            {folderNode?.realPath || folderNode?.name || 'Folder'}
          </span>
          <span className="shrink-0 tabular-nums">
            {children.length} {children.length === 1 ? 'item' : 'items'}
          </span>
        </div>

        {previewItems.length === 0 ? (
          <div className="flex-1 flex flex-col items-center justify-center text-slate-400 dark:text-slate-500 gap-1">
            <Folder size={24} />
            <span className="text-[11px]">Empty folder</span>
          </div>
        ) : (
          <div className="flex-1 space-y-1.5 overflow-hidden">
            {previewItems.map((item) => {
              const subNative =
                item.kind === 'folder' && item.realPath
                  ? nativeFolderSizes?.[item.realPath]
                  : undefined;
              const itemSizeLabel =
                item.kind === 'folder'
                  ? subNative && subNative.totalBytes > 0
                    ? formatBytes(subNative.totalBytes, 1)
                    : item.directItemCount !== undefined
                      ? `${item.directItemCount} items`
                      : 'Folder'
                  : formatBytes(item.size, 1);

              return (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-slate-100/85 dark:bg-slate-800/70"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    {renderFileMiniIcon(item)}
                    <span className="text-[11px] text-slate-700 dark:text-slate-200 truncate">
                      {item.name}
                    </span>
                  </div>
                  <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                    {itemSizeLabel}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        <div className="text-[10px] text-slate-400 dark:text-slate-500 tabular-nums flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <span>{children.length > 5 ? `+${children.length - 5} more` : 'Folder view'}</span>
          {folderSizeHit && folderSizeHit.totalBytes > 0 && (
            <span>{formatBytes(folderSizeHit.totalBytes, 1)}</span>
          )}
        </div>
      </div>
    );
  }

  if (screen.type === 'category' && screen.category === 'apps') {
    const userApps = installedApps.filter((a) => !a.isSystemApp);
    const sampleApps = (userApps.length > 0 ? userApps : installedApps).slice(0, 4);
    if (sampleApps.length === 0) {
      return (
        <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-1.5">
          <Package size={26} />
          <span className="text-[11px]">Apps Manager</span>
        </div>
      );
    }
    return (
      <div className="h-full flex flex-col justify-between gap-2">
        <div className="flex-1 space-y-1.5 overflow-hidden">
          {sampleApps.map((app) => (
            <div
              key={app.packageName}
              className="flex items-center gap-2 px-2 py-1.5 rounded-md bg-slate-100/85 dark:bg-slate-800/70"
            >
              {app.iconUrl ? (
                <img src={app.iconUrl} alt="" className="w-4 h-4 rounded shrink-0" />
              ) : (
                <Package size={14} className="text-emerald-500 shrink-0" />
              )}
              <span className="text-[11px] text-slate-700 dark:text-slate-200 truncate flex-1 font-medium">
                {app.name}
              </span>
              <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                {formatAppSize(app.size)}
              </span>
            </div>
          ))}
        </div>
        <div className="text-[10px] text-slate-400 tabular-nums flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <span>User: {userApps.length}</span>
          <span>All: {installedApps.length}</span>
        </div>
      </div>
    );
  }

  if (screen.type === 'category') {
    const allMatched = files.filter((n) => {
      if (screen.category === 'recycle_bin') return n.trashed;
      if (n.trashed || n.kind === 'folder') return false;
      switch (screen.category) {
        case 'images':
          return n.kind === 'image';
        case 'videos':
          return n.kind === 'video';
        case 'audio':
          return n.kind === 'audio';
        case 'apk_files':
          return n.kind === 'apk';
        case 'compressed':
          return n.kind === 'archive';
        case 'documents':
          return n.kind === 'document' || n.kind === 'text';
        case 'new_files':
          return n.modifiedAt >= Date.now() - 7 * 24 * 3600 * 1000;
        default:
          return true;
      }
    });

    const totalSize = allMatched.reduce((acc, f) => acc + f.size, 0);

    if (screen.category === 'images' || screen.category === 'videos') {
      const thumbs = allMatched.slice(0, 6);
      return (
        <div className="h-full flex flex-col justify-between gap-2">
          {thumbs.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-slate-400 gap-1">
              {screen.category === 'videos' ? <Video size={24} /> : <ImageIcon size={24} />}
              <span className="text-[11px]">No items</span>
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-1.5 flex-1 content-start">
              {thumbs.map((item) => (
                <div
                  key={item.id}
                  className="aspect-square rounded-lg bg-slate-200 dark:bg-slate-800 overflow-hidden flex items-center justify-center relative"
                >
                  {item.thumbnailUrl ? (
                    <img src={item.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                  ) : screen.category === 'videos' ? (
                    <Video size={14} className="text-blue-400" />
                  ) : (
                    <ImageIcon size={14} className="text-rose-400" />
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="text-[10px] text-slate-400 tabular-nums flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
            <span>{allMatched.length} files</span>
            <span>{formatBytes(totalSize, 1)}</span>
          </div>
        </div>
      );
    }

    return (
      <div className="h-full flex flex-col justify-between gap-2">
        {allMatched.length === 0 ? (
          <div className="flex-1 flex items-center justify-center text-[11px] text-slate-400">
            No items yet
          </div>
        ) : (
          <div className="flex-1 space-y-1.5 overflow-hidden">
            {allMatched.slice(0, 5).map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-slate-100/85 dark:bg-slate-800/70"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  {renderFileMiniIcon(item)}
                  <span className="text-[11px] text-slate-700 dark:text-slate-200 truncate">
                    {item.name}
                  </span>
                </div>
                <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                  {formatBytes(item.size, 0)}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="text-[10px] text-slate-400 tabular-nums flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <span>{allMatched.length} items</span>
          <span>{formatBytes(totalSize, 1)}</span>
        </div>
      </div>
    );
  }

  if (screen.type === 'analyzer') {
    const activeFiles = files.filter((n) => !n.trashed && n.kind !== 'folder');
    let previewList = activeFiles;
    if (screen.tool === 'large_files') {
      previewList = [...activeFiles].sort((a, b) => b.size - a.size).slice(0, 4);
    } else if (screen.tool === 'recent_files') {
      previewList = [...activeFiles].sort((a, b) => b.modifiedAt - a.modifiedAt).slice(0, 4);
    } else {
      previewList = [...activeFiles].sort((a, b) => b.size - a.size).slice(0, 4);
    }
    const totalAnalyzedBytes = activeFiles.reduce((acc, f) => acc + f.size, 0);

    return (
      <div className="h-full flex flex-col justify-between gap-2">
        <div className="flex-1 space-y-1.5 overflow-hidden">
          {previewList.map((f) => (
            <div
              key={f.id}
              className="flex items-center justify-between gap-2 px-2 py-1 rounded-md bg-slate-100/85 dark:bg-slate-800/70"
            >
              <div className="flex items-center gap-1.5 min-w-0">
                {renderFileMiniIcon(f)}
                <span className="text-[11px] text-slate-700 dark:text-slate-200 truncate">
                  {f.name}
                </span>
              </div>
              <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                {formatBytes(f.size, 1)}
              </span>
            </div>
          ))}
        </div>
        <div className="text-[10px] text-slate-400 tabular-nums flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800/80">
          <span>{activeFiles.length} analyzed</span>
          <span>{formatBytes(totalAnalyzedBytes, 1)}</span>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col justify-center gap-2 px-2 text-center text-slate-400">
      <Home size={24} className="mx-auto text-blue-500" />
      <span className="text-[11px]">Workspace Overview</span>
    </div>
  );
};

export const WindowsManagerView: React.FC<WindowsManagerViewProps> = ({
  windows,
  activeWindowId,
  maxWindows,
  files,
  installedApps,
  nativeFolderSizes,
  onBack,
  onSelectWindow,
  onNewWindow,
  onCloseWindow,
  onCloseAllWindows,
}) => {
  return (
    <div className="max-w-4xl mx-auto px-3.5 sm:px-6 py-4 space-y-4 pb-20">
      {/* Page Header Bar */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="w-9 h-9 rounded-xl flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors shrink-0"
            aria-label="Back"
          >
            <ArrowLeft size={19} />
          </button>
          <div className="min-w-0">
            <h1 className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100 truncate">
              Windows
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {windows.length} of {maxWindows} open
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {windows.length > 0 && (
            <button
              type="button"
              onClick={onCloseAllWindows}
              className="px-3 py-2 rounded-xl text-xs font-semibold text-rose-600 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-950/60 transition-colors"
            >
              Close All
            </button>
          )}
          <button
            type="button"
            onClick={onNewWindow}
            disabled={windows.length >= maxWindows}
            className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:pointer-events-none text-white flex items-center gap-1.5 transition-colors"
          >
            <Plus size={14} />
            <span>New Window</span>
          </button>
        </div>
      </div>

      {/* Strictly 2-Column Visual Snapshot Grid */}
      {windows.length === 0 ? (
        <div className="py-16 px-4 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl space-y-3">
          <Layers size={36} className="mx-auto text-slate-300 dark:text-slate-600" />
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
            No open windows yet
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs mx-auto">
            Create a new window to browse multiple folders, categories, or tools side by side.
          </p>
          <button
            type="button"
            onClick={onNewWindow}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white inline-flex items-center gap-1.5"
          >
            <Plus size={14} />
            <span>Open New Window</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:gap-4">
          {windows.map((win) => {
            const isActive = win.id === activeWindowId;
            return (
              <div
                key={win.id}
                onClick={() => onSelectWindow(win.id)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectWindow(win.id);
                  }
                }}
                className={`group rounded-2xl border overflow-hidden cursor-pointer transition-all flex flex-col bg-white dark:bg-slate-900 ${
                  isActive
                    ? 'border-blue-600 ring-2 ring-blue-500/40 shadow-lg'
                    : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                {/* Card Title Bar with Icon, Title, Active Badge & Close */}
                <div
                  className={`px-3 py-2.5 flex items-center justify-between gap-1.5 border-b ${
                    isActive
                      ? 'bg-blue-600 text-white border-blue-600'
                      : 'bg-slate-50 dark:bg-slate-800/70 text-slate-800 dark:text-slate-100 border-slate-200/80 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="shrink-0">{getWindowBadgeIcon(win.screen)}</span>
                    <span className="text-xs font-semibold truncate">{win.title}</span>
                    {isActive && (
                      <span className="px-1.5 py-0.5 rounded bg-white/20 text-[9px] font-bold uppercase tracking-wide shrink-0">
                        Active
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseWindow(win.id);
                    }}
                    aria-label={`Close ${win.title}`}
                    className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                      isActive
                        ? 'text-white/90 hover:bg-white/20'
                        : 'text-slate-400 hover:text-rose-500 hover:bg-slate-200/70 dark:hover:bg-slate-700/70'
                    }`}
                  >
                    <X size={14} strokeWidth={2.5} />
                  </button>
                </div>

                {/* Large Content Visual Snapshot Preview */}
                <div className="p-3 h-48 sm:h-56 overflow-hidden bg-white dark:bg-slate-900">
                  <WindowSnapshotPreview
                    win={win}
                    files={files}
                    installedApps={installedApps}
                    nativeFolderSizes={nativeFolderSizes}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
