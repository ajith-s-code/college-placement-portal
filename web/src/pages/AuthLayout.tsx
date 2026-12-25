import type { ReactNode } from 'react';

export function AuthLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="border-b-2 border-ink bg-board text-paper">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-2.5 px-4 sm:px-6">
          <span
            aria-hidden="true"
            className="font-board inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[2px] bg-amber text-lg font-extrabold leading-none text-ink"
          >
            PB
          </span>
          <span className="font-board text-xl font-bold tracking-[0.05em] uppercase sm:text-2xl">
            Campus Placement Board
          </span>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center px-4 py-10 sm:px-6">
        <div className="border border-ink bg-paper">
          <div className="border-b border-ink bg-board px-5 py-4 text-paper">
            <h1 className="text-3xl font-bold leading-none uppercase">{title}</h1>
            <p className="mt-1.5 text-sm text-paper/85">{subtitle}</p>
          </div>
          <div className="px-5 py-6">{children}</div>
        </div>
      </main>
    </div>
  );
}
