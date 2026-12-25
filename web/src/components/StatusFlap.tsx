import { useEffect, useRef, useState } from 'react';

export type BoardStatus =
  | 'open'
  | 'registered'
  | 'shortlisted'
  | 'selected'
  | 'rejected'
  | 'withdrawn'
  | 'closed'
  | 'cancelled';

const STATUS_STYLES: Record<
  BoardStatus,
  { label: string; className: string; darkGroove: boolean }
> = {
  open: {
    label: 'Open',
    className: 'bg-board text-paper',
    darkGroove: true,
  },
  registered: {
    label: 'Registered',
    className: 'bg-green text-paper',
    darkGroove: true,
  },
  shortlisted: {
    label: 'Shortlisted',
    // Amber is ALWAYS a fill with Ink text, never small text.
    className: 'bg-amber text-ink',
    darkGroove: false,
  },
  selected: {
    label: 'Selected',
    className: 'bg-green text-paper',
    darkGroove: true,
  },
  rejected: {
    label: 'Not selected',
    className: 'bg-red text-paper',
    darkGroove: true,
  },
  withdrawn: {
    label: 'Withdrawn',
    className: 'bg-rule text-ink',
    darkGroove: false,
  },
  closed: {
    label: 'Closed',
    className: 'bg-ink text-paper',
    darkGroove: true,
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-ink text-paper',
    darkGroove: true,
  },
};

export interface StatusFlapProps {
  status: BoardStatus;
  className?: string;
}

export function StatusFlap({ status, className = '' }: StatusFlapProps) {
  const prevRef = useRef<BoardStatus>(status);
  const [flipCount, setFlipCount] = useState(0);
  const [isFlipping, setIsFlipping] = useState(false);

  useEffect(() => {
    if (prevRef.current !== status) {
      prevRef.current = status;
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      setFlipCount((count) => count + 1);
      if (prefersReducedMotion) {
        setIsFlipping(false);
        return;
      }

      setIsFlipping(true);
      const timer = window.setTimeout(() => setIsFlipping(false), 450);
      return () => window.clearTimeout(timer);
    }
  }, [status]);

  const style = STATUS_STYLES[status];

  return (
    <span
      key={flipCount}
      data-testid="status-flap"
      data-status={status}
      data-flipped={flipCount > 0 ? 'true' : 'false'}
      onAnimationEnd={() => setIsFlipping(false)}
      className={`font-board inline-flex min-w-[7.25rem] items-center justify-center rounded-[2px] px-3 py-1.5 text-[16px] font-bold leading-none tracking-[0.02em] ${style.className} ${
        isFlipping ? `flap-tile flap-animate ${style.darkGroove ? 'flap-tile-dark' : ''}` : ''
      } ${className}`}
    >
      {style.label}
    </span>
  );
}
