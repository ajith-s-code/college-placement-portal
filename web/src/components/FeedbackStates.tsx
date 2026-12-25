import { AlertCircle, CheckCircle2, RefreshCw, X } from 'lucide-react';
import type { ReactNode } from 'react';

export function LoadingBoard({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" aria-live="polite" className="border border-rule bg-paper">
      <div className="border-b border-rule bg-surface-alt px-4 py-2.5 text-sm font-semibold text-ink">
        {label}
      </div>
      {[0, 1, 2].map((idx) => (
        <div
          key={idx}
          className="flex flex-col gap-3 border-b border-rule px-4 py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="h-7 w-28 bg-rule/70" />
          <div className="flex-1 space-y-2 sm:px-6">
            <div className="h-5 w-48 bg-rule/70" />
            <div className="h-4 w-64 bg-rule/50" />
          </div>
          <div className="h-10 w-32 bg-rule/70" />
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="border border-rule bg-paper px-5 py-8 text-left">
      <h3 className="text-2xl font-bold text-ink">{title}</h3>
      <p className="mt-1 max-w-xl text-base text-slate-muted">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex flex-col gap-3 border border-red/40 border-l-4 border-l-red bg-paper px-4 py-3 text-ink sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-red" aria-hidden="true" />
        <p className="text-sm font-semibold leading-snug">{message}</p>
      </div>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt"
        >
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          Try again
        </button>
      )}
    </div>
  );
}

export function SuccessBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss?: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex items-center justify-between gap-3 border border-green/40 border-l-4 border-l-green bg-paper px-4 py-2.5 text-ink"
    >
      <div className="flex items-center gap-2.5">
        <CheckCircle2 className="h-5 w-5 shrink-0 text-green" aria-hidden="true" />
        <p className="text-sm font-semibold leading-snug">{message}</p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss message"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] text-ink hover:bg-surface-alt"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
