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
    label: 'OPEN',
    className: 'bg-board text-paper',
    darkGroove: true,
  },
  registered: {
    label: 'REGISTERED',
    className: 'bg-green text-paper',
    darkGroove: true,
  },
  shortlisted: {
    label: 'SHORTLISTED',
    // Amber is ALWAYS a fill with Ink text, never small text.
    className: 'bg-amber text-ink',
    darkGroove: false,
  },
  selected: {
    label: 'SELECTED',
    className: 'bg-green text-paper',
    darkGroove: true,
  },
  rejected: {
    label: 'NOT SELECTED',
    className: 'bg-red text-paper',
    darkGroove: true,
  },
  withdrawn: {
    label: 'WITHDRAWN',
    className: 'bg-rule text-ink',
    darkGroove: false,
  },
  closed: {
    label: 'CLOSED',
    className: 'bg-ink text-paper',
    darkGroove: true,
  },
  cancelled: {
    label: 'CANCELLED',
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

  useEffect(() => {
    if (prevRef.current !== status) {
      prevRef.current = status;
      setFlipCount((count) => count + 1);
    }
  }, [status]);

  const style = STATUS_STYLES[status];

  return (
    <span
      key={flipCount}
      data-testid="status-flap"
      data-status={status}
      data-flipped={flipCount > 0 ? 'true' : 'false'}
      className={`font-board flap-tile inline-flex min-w-[7.5rem] items-center justify-center rounded-[2px] px-3 py-1.5 text-[15px] font-bold leading-none tracking-[0.06em] uppercase ${style.className} ${style.darkGroove ? 'flap-tile-dark' : ''} ${flipCount > 0 ? 'flap-animate' : ''} ${className}`}
    >
      {style.label}
    </span>
  );
}
