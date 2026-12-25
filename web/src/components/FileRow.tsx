import React from 'react';
import {
  File as FileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  Check,
  CheckCircle,
  WarningCircle,
  CircleNotch,
  X,
  Folder,
} from '@phosphor-icons/react';
import { FileProgressState, formatBytes, TransferFile } from '../lib/protocol';

function pickFileVisual(file: TransferFile) {
  const mime = file.mimeType.toLowerCase();
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  if (mime.startsWith('video/') || ['mp4', 'mkv', 'mov', 'webm', 'avi'].includes(ext)) {
    return { Icon: FileVideo, color: 'text-rose-600 bg-rose-500/12 dark:text-rose-400' };
  }
  if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'heic'].includes(ext)) {
    return { Icon: FileImage, color: 'text-violet-600 bg-violet-500/12 dark:text-violet-300' };
  }
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a'].includes(ext)) {
    return { Icon: FileAudio, color: 'text-amber-600 bg-amber-500/12 dark:text-amber-300' };
  }
  if (['zip', 'tar', 'gz', '7z', 'rar', 'iso', 'dmg', 'img', 'pkg'].includes(ext)) {
    return { Icon: FileArchive, color: 'text-orange-600 bg-orange-500/12 dark:text-orange-300' };
  }
  if (
    ['ts', 'tsx', 'js', 'jsx', 'rs', 'py', 'go', 'swift', 'json', 'yaml', 'toml', 'html', 'css'].includes(ext)
  ) {
    return { Icon: FileCode, color: 'text-sky-600 bg-sky-500/12 dark:text-sky-300' };
  }
  if (['pdf', 'doc', 'docx', 'txt', 'md', 'csv', 'pages', 'key'].includes(ext)) {
    return { Icon: FileText, color: 'text-cyan-700 bg-cyan-500/12 dark:text-cyan-300' };
  }
  return { Icon: FileIcon, color: 'text-slate-600 bg-slate-500/12 dark:text-slate-300' };
}

interface FileRowProps {
  file: TransferFile;
  progress?: FileProgressState;
  isNew?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onRemove?: () => void;
  onCancel?: () => void;
}

export const FileRow: React.FC<FileRowProps> = React.memo(({
  file,
  progress,
  isNew,
  selectable,
  selected,
  onToggleSelect,
  onRemove,
  onCancel,
}) => {
  const { Icon, color } = pickFileVisual(file);
  const folderPath = file.relativePath.includes('/')
    ? file.relativePath.slice(0, file.relativePath.lastIndexOf('/'))
    : null;

  const pct =
    progress && progress.totalBytes > 0
      ? Math.min(100, Math.round((progress.bytesTransferred / progress.totalBytes) * 100))
      : 0;

  return (
    <div
      className={`group jiggle-soft-hover animate-pop-in rounded-[16px] px-3 py-2.5 transition-colors ${
        selected
          ? 'bg-[#3b6ef5]/[0.08] dark:bg-[#4c7cf3]/[0.12]'
          : 'hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.05]'
      }`}
    >
      <div className="flex min-w-0 items-center gap-3">
        {selectable && (
          <label className="relative flex shrink-0 cursor-pointer items-center justify-center">
            <input
              type="checkbox"
              checked={Boolean(selected)}
              onChange={onToggleSelect}
              aria-label={`Select ${file.name}`}
              className="peer sr-only"
            />
            <span
              aria-hidden="true"
              className={`jiggle-tap flex h-[18px] w-[18px] items-center justify-center rounded-[6px] border transition-all duration-150 peer-focus-visible:ring-2 peer-focus-visible:ring-[#3b6ef5]/50 peer-focus-visible:ring-offset-1 dark:peer-focus-visible:ring-offset-[#121215] ${
                selected
                  ? 'border-[#3b6ef5] bg-[#3b6ef5] text-white shadow-[0_2px_8px_-2px_rgba(59,110,245,0.55)] dark:border-[#5584f7] dark:bg-[#4c7cf3]'
                  : 'border-slate-300 bg-white hover:border-[#3b6ef5]/60 dark:border-zinc-600 dark:bg-[#1e1e22] dark:hover:border-[#6b95ff]/70'
              }`}
            >
              {selected && <Check size={11} weight="bold" />}
            </span>
          </label>
        )}

        <div className={`jiggle-hover flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${color}`}>
          <Icon size={18} weight="duotone" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[14px] font-medium text-slate-900 dark:text-slate-100">
              {file.name}
            </span>
            {isNew && (
              <span className="rounded-full bg-[#3b6ef5]/15 px-2 py-0.5 text-[10px] font-semibold text-[#3b6ef5] dark:bg-[#4c7cf3]/20 dark:text-[#7da3ff]">
                New
              </span>
            )}
          </div>

          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[12px] text-slate-500 dark:text-slate-400">
            <span className="tabular-nums">{formatBytes(file.size)}</span>
            {folderPath && (
              <span className="inline-flex max-w-[240px] items-center gap-1 truncate rounded-md bg-slate-900/[0.05] px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-white/[0.08] dark:text-slate-300">
                <Folder size={12} className="shrink-0" />
                <span className="truncate">{folderPath}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {progress?.status === 'verified' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-400/18 dark:text-emerald-300">
              <CheckCircle size={14} weight="fill" />
              Verified
            </span>
          )}
          {progress?.status === 'verifying' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/15 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 dark:bg-indigo-400/20 dark:text-indigo-300">
              <CircleNotch size={14} className="animate-spin" />
              Verifying
            </span>
          )}
          {progress?.status === 'transferring' && (
            <span className="tabular-nums text-[12px] font-semibold text-[#3b6ef5] dark:text-[#7da3ff]">
              {pct}%
            </span>
          )}
          {(progress?.status === 'hash_mismatch' || progress?.status === 'failed') && (
            <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-700 dark:bg-rose-400/20 dark:text-rose-300">
              <WarningCircle size={14} weight="fill" />
              Failed
            </span>
          )}

          {onCancel && progress?.status === 'transferring' && (
            <button
              type="button"
              onClick={onCancel}
              aria-label={`Cancel ${file.name}`}
              title="Cancel this file"
              className="jiggle-tap cursor-pointer rounded-full p-1 text-slate-400 transition-colors hover:bg-rose-500/12 hover:text-rose-600"
            >
              <X size={15} weight="bold" />
            </button>
          )}

          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${file.name}`}
              title="Remove file"
              className="jiggle-tap cursor-pointer rounded-full p-1 text-slate-400 transition-colors hover:bg-slate-900/[0.08] hover:text-rose-600 dark:hover:bg-white/[0.12]"
            >
              <X size={15} weight="bold" />
            </button>
          )}
        </div>
      </div>

      {progress && (progress.status === 'transferring' || progress.status === 'verifying') && (
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/[0.08] dark:bg-white/[0.12]"
          role="progressbar"
          aria-valuenow={pct}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={`Progress for ${file.name}`}
        >
          <div
            className="ferry-progress-track h-full rounded-full transition-all duration-150"
            style={{ width: `${pct}%` }}
          />
        </div>
      )}
    </div>
  );
});
