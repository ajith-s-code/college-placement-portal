import { ImagePlus, X } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';

export interface ImagePickerPreviewProps {
  id: string;
  label: string;
  files: File[];
  maxFiles: number;
  existingCount?: number;
  uploadsEnabled: boolean;
  onChange: (nextFiles: File[]) => void;
  disabled?: boolean;
}

export function ImagePickerPreview({
  id,
  label,
  files,
  maxFiles,
  existingCount = 0,
  uploadsEnabled,
  onChange,
  disabled = false,
}: ImagePickerPreviewProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const remaining = Math.max(0, maxFiles - existingCount - files.length);

  const previews = useMemo(
    () => files.map((file) => ({ file, url: URL.createObjectURL(file) })),
    [files],
  );

  useEffect(() => {
    return () => {
      for (const p of previews) {
        URL.revokeObjectURL(p.url);
      }
    };
  }, [previews]);

  if (!uploadsEnabled) {
    return (
      <div className="space-y-1 border border-rule bg-surface-alt px-3 py-2.5">
        <p className="text-sm font-semibold text-ink">{label}</p>
        <p className="text-sm text-slate-muted">Image uploads are unavailable in this demo.</p>
      </div>
    );
  }

  const handleSelect = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const picked = Array.from(fileList).slice(0, remaining);
    if (picked.length > 0) {
      onChange([...files, ...picked]);
    }
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleRemove = (index: number) => {
    onChange(files.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-2.5">
      <label htmlFor={id} className="block text-sm font-semibold text-ink">
        {label}
      </label>
      <p className="text-xs text-slate-muted">
        Optional. PNG, JPEG, or WebP, max 4 MB each ({existingCount + files.length}/{maxFiles}{' '}
        used).
      </p>

      {remaining > 0 && (
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            id={id}
            type="file"
            multiple={remaining > 1}
            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
            disabled={disabled}
            onChange={(e) => handleSelect(e.target.files)}
            className="block min-h-[42px] w-full max-w-md rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm file:mr-3 file:rounded-[2px] file:border file:border-ink file:bg-surface-alt file:px-3 file:py-1 file:text-xs file:font-semibold file:text-ink"
          />
          <ImagePlus className="h-4 w-4 shrink-0 text-slate-muted" aria-hidden="true" />
        </div>
      )}

      {previews.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {previews.map((p, idx) => (
            <li key={`${p.file.name}-${idx}`} className="border border-rule bg-paper p-2">
              <img
                src={p.url}
                alt={`Preview of ${p.file.name}`}
                className="h-28 w-full object-contain bg-surface-alt"
              />
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="truncate text-xs text-slate-muted" title={p.file.name}>
                  {p.file.name}
                </span>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => handleRemove(idx)}
                  aria-label={`Remove ${p.file.name}`}
                  className="inline-flex min-h-[30px] shrink-0 items-center gap-0.5 rounded-[2px] border border-red px-2 text-xs font-semibold text-red hover:bg-surface-alt"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
