export interface RoundProgressItem {
  roundNo: number;
  name: string;
  isFinal: boolean;
  outcome: 'cleared' | 'not_cleared' | 'absent' | null;
}

export interface RoundProgressLineProps {
  rounds: RoundProgressItem[];
}

export function RoundProgressLine({ rounds }: RoundProgressLineProps) {
  if (rounds.length === 0) {
    return (
      <p className="text-sm text-slate-muted">No rounds published yet for this drive.</p>
    );
  }

  return (
    <ol
      aria-label="Round-by-round application progress"
      className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:gap-0"
    >
      {rounds.map((round, idx) => {
        const isLast = idx === rounds.length - 1;
        const markerClass =
          round.outcome === 'cleared'
            ? 'border-green bg-green text-paper'
            : round.outcome === 'not_cleared' || round.outcome === 'absent'
              ? 'border-red bg-red text-paper'
              : 'border-board bg-paper text-ink';

        const connectorClass =
          round.outcome === 'cleared'
            ? 'bg-green'
            : round.outcome === 'not_cleared' || round.outcome === 'absent'
              ? 'bg-red'
              : 'bg-rule';

        const outcomeText =
          round.outcome === 'cleared'
            ? 'Cleared'
            : round.outcome === 'not_cleared'
              ? 'Not cleared'
              : round.outcome === 'absent'
                ? 'Absent'
                : 'Awaiting result';

        const outcomeTextClass =
          round.outcome === 'cleared'
            ? 'text-green font-semibold'
            : round.outcome === 'not_cleared' || round.outcome === 'absent'
              ? 'text-red font-semibold'
              : 'text-slate-muted';

        return (
          <li
            key={round.roundNo}
            className="relative flex items-start gap-3 sm:min-w-[140px] sm:flex-1 sm:flex-col sm:gap-1.5 sm:pr-4"
          >
            <div className="flex items-center sm:w-full">
              <span
                aria-hidden="true"
                className={`font-board inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[2px] border-2 text-sm font-bold leading-none ${markerClass}`}
              >
                {round.roundNo}
              </span>
              {!isLast && (
                <span
                  aria-hidden="true"
                  className={`hidden h-[2px] flex-1 sm:block ${connectorClass}`}
                />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold leading-snug text-ink">
                  {round.name}
                </span>
                {round.isFinal && (
                  <span className="font-board inline-flex items-center rounded-[2px] bg-amber px-1.5 py-0.5 text-[13px] font-bold leading-none text-ink uppercase">
                    Final
                  </span>
                )}
              </div>
              <p className={`text-sm leading-snug ${outcomeTextClass}`}>{outcomeText}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
