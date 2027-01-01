import React, { useMemo, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { FileNode } from '../types/fileManager';
import { getBaseName, getExtension } from '../utils/formatters';

interface BatchRenameDialogProps {
  items: FileNode[];
  existingFiles?: FileNode[];
  onCancel: () => void;
  onConfirm: (renames: { id: string; newName: string }[]) => void;
}

type RenameMode = 'name_and_type' | 'type_only';

const QUICK_EXTENSIONS = ['pdf', 'apk', 'jpg', 'png'];

export const BatchRenameDialog: React.FC<BatchRenameDialogProps> = ({
  items,
  existingFiles = [],
  onCancel,
  onConfirm,
}) => {
  const [mode, setMode] = useState<RenameMode>('name_and_type');
  const [baseName, setBaseName] = useState(() =>
    items.length === 1 ? getBaseName(items[0].name) : 'file'
  );
  const [startNumber, setStartNumber] = useState(() => (items.length === 1 ? '' : '1'));
  const [extensionInput, setExtensionInput] = useState(() => {
    if (items.length === 1 && items[0].kind !== 'folder') {
      return getExtension(items[0].name);
    }
    return '';
  });

  const hasNonFolderItems = useMemo(
    () => items.some((i) => i.kind !== 'folder'),
    [items]
  );

  const selectedIdSet = useMemo(() => new Set(items.map((i) => i.id)), [items]);

  const siblingNamesByParent = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const node of existingFiles) {
      if (node.trashed || selectedIdSet.has(node.id)) continue;
      const pKey = node.parentId ?? '';
      let set = map.get(pKey);
      if (!set) {
        set = new Set<string>();
        map.set(pKey, set);
      }
      set.add(node.name.toLowerCase());
    }
    return map;
  }, [existingFiles, selectedIdSet]);

  const cleanedExt = useMemo(
    () =>
      extensionInput
        .trim()
        .replace(/^\.+/, '')
        .replace(/[\\/:*?"<>|\0\s]/g, ''),
    [extensionInput]
  );

  const previewRows = useMemo(() => {
    const trimmedStart = startNumber.trim();
    const hasExplicitStart = trimmedStart.length > 0 && /^\d+$/.test(trimmedStart);
    const startNum = hasExplicitStart ? Number.parseInt(trimmedStart, 10) : 1;
    const padWidth = hasExplicitStart ? trimmedStart.length : 1;
    const sanitizedBase = baseName.replace(/[\\/:*?"<>|\0]/g, '').trim();

    const rows = items.map((item, idx) => {
      const origBase = item.kind === 'folder' ? item.name : getBaseName(item.name);
      const origExt = item.kind === 'folder' ? '' : getExtension(item.name);
      const targetExt = item.kind === 'folder' ? '' : cleanedExt || origExt;

      let computedBase = origBase;
      if (mode === 'name_and_type') {
        const stem = sanitizedBase || 'file';
        if (items.length === 1 && !hasExplicitStart) {
          computedBase = stem;
        } else {
          const seq = String(startNum + idx).padStart(padWidth, '0');
          computedBase = `${stem}${seq}`;
        }
      }

      const finalName = targetExt ? `${computedBase}.${targetExt}` : computedBase;
      return {
        id: item.id,
        parentId: item.parentId ?? '',
        oldName: item.name,
        newName: finalName,
        changed: finalName !== item.name,
        isFolder: item.kind === 'folder',
      };
    });

    // Collision detection: intra-batch duplicates + existing sibling conflicts
    const targetCounts = new Map<string, number>();
    for (const row of rows) {
      const key = `${row.parentId}::${row.newName.toLowerCase()}`;
      targetCounts.set(key, (targetCounts.get(key) || 0) + 1);
    }

    return rows.map((row) => {
      const key = `${row.parentId}::${row.newName.toLowerCase()}`;
      const isBatchDuplicate = (targetCounts.get(key) || 0) > 1;
      const siblingSet = siblingNamesByParent.get(row.parentId);
      const isSiblingConflict = Boolean(
        siblingSet && siblingSet.has(row.newName.toLowerCase())
      );
      return {
        ...row,
        hasCollision: isBatchDuplicate || isSiblingConflict,
        collisionReason: isBatchDuplicate
          ? 'Duplicate target'
          : isSiblingConflict
            ? 'Already exists'
            : '',
      };
    });
  }, [items, mode, baseName, startNumber, cleanedExt, siblingNamesByParent]);

  const collisionCount = useMemo(
    () => previewRows.filter((r) => r.hasCollision).length,
    [previewRows]
  );

  const hasChanges = useMemo(
    () => previewRows.some((r) => r.changed),
    [previewRows]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (collisionCount > 0 || !hasChanges) return;
    onConfirm(previewRows.map(({ id, newName }) => ({ id, newName })));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/55">
      <div
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="batch-rename-title"
      >
        <form onSubmit={handleSubmit}>
          <div className="px-5 pt-5 pb-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <h2
              id="batch-rename-title"
              className="text-base sm:text-lg font-semibold text-slate-900 dark:text-slate-100"
            >
              {items.length > 1 ? `Batch Rename (${items.length} items)` : 'Rename Item'}
            </h2>
            <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              {previewRows.filter((r) => r.changed).length} will change
            </span>
          </div>

          <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
            {/* Exactly Two Explicit Modes: Name & Type | Type Only */}
            <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
              <button
                type="button"
                onClick={() => setMode('name_and_type')}
                className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                  mode === 'name_and_type'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Name &amp; Type
              </button>
              <button
                type="button"
                onClick={() => setMode('type_only')}
                className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-colors ${
                  mode === 'type_only'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Type Only
              </button>
            </div>

            {mode === 'name_and_type' ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Name / Prefix
                  </label>
                  <input
                    type="text"
                    value={baseName}
                    onChange={(e) => setBaseName(e.target.value)}
                    placeholder="e.g., a (becomes a1, a2, a3)"
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                    Start Number
                  </label>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={startNumber}
                    onChange={(e) => setStartNumber(e.target.value.replace(/\D/g, ''))}
                    placeholder={items.length === 1 ? 'Optional' : '1'}
                    className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm text-slate-900 dark:text-slate-100 tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>
            ) : (
              <div className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
                Original file names stay untouched; only the file type extension changes.
              </div>
            )}

            {/* File Type / Extension Picker */}
            {hasNonFolderItems && (
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                  File Type / Extension
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setExtensionInput('')}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                      cleanedExt === ''
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-500'
                    }`}
                  >
                    Original
                  </button>
                  {QUICK_EXTENSIONS.map((ext) => {
                    const active = cleanedExt.toLowerCase() === ext;
                    return (
                      <button
                        key={ext}
                        type="button"
                        onClick={() => setExtensionInput(ext)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                          active
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:border-blue-500'
                        }`}
                      >
                        .{ext}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={extensionInput}
                  onChange={(e) => setExtensionInput(e.target.value)}
                  placeholder="Custom extension (e.g., .pdf, .apk, .jpg, .png)"
                  className="w-full px-3.5 py-2 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 text-sm font-mono text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-600"
                />
              </div>
            )}

            {/* Live Before / After Preview with Collision Warnings */}
            <div>
              <div className="flex items-center justify-between gap-2 text-xs font-medium text-slate-500 dark:text-slate-400 mb-2">
                <span>Live Preview</span>
                {collisionCount > 0 && (
                  <span className="inline-flex items-center gap-1 text-rose-500 font-semibold">
                    <AlertTriangle size={13} />
                    <span>
                      {collisionCount} name conflict{collisionCount === 1 ? '' : 's'} detected
                    </span>
                  </span>
                )}
              </div>
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 max-h-44 overflow-y-auto bg-slate-50/70 dark:bg-slate-950/60">
                {previewRows.map((row) => (
                  <div
                    key={row.id}
                    className={`px-3.5 py-2 text-xs flex items-center justify-between gap-2 ${
                      row.hasCollision ? 'bg-rose-50/80 dark:bg-rose-950/30' : ''
                    }`}
                  >
                    <span className="text-slate-500 dark:text-slate-400 truncate max-w-[40%]">
                      {row.oldName}
                    </span>
                    <span className="text-slate-400 shrink-0">→</span>
                    <div className="min-w-0 max-w-[52%] flex items-center justify-end gap-1.5">
                      <span
                        className={`truncate font-mono font-medium ${
                          row.hasCollision
                            ? 'text-rose-600 dark:text-rose-400'
                            : row.changed
                              ? 'text-blue-600 dark:text-blue-400'
                              : 'text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {row.newName}
                      </span>
                      {row.hasCollision && (
                        <span className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 shrink-0">
                          ({row.collisionReason})
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="px-5 py-3.5 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              className="min-h-[40px] px-4 py-2 rounded-xl text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={collisionCount > 0 || !hasChanges}
              className="min-h-[40px] px-5 py-2 rounded-xl text-sm font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-45 disabled:pointer-events-none text-white transition-colors"
            >
              Rename
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
