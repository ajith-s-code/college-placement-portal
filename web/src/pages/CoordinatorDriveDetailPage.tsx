import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { CompanyFormCoordinatorPanel } from '../components/CompanyFormCoordinatorPanel';
import { EmptyState, ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { StatusFlap, type BoardStatus } from '../components/StatusFlap';
import { ApiError, apiRequest } from '../lib/api';
import { formatCgpa } from '../lib/format';
import { formatDateTime, formatDriveDate } from '../lib/time';

type DetailTab = 'not-registered' | 'registered' | 'results' | 'form-tracking';

interface CoordinatorDriveSummary {
  id: string;
  title: string;
  companyName: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  status: string;
  registrationType?: 'in_portal' | 'company_form';
  eligibleCount: number;
  registeredCount: number;
}

interface NotRegisteredStudent {
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  batchYear: number;
  cgpa: number | null;
  arrears: number;
  applicationStatus: string | null;
}

interface RegisteredStudent {
  applicationId: string;
  studentId: string;
  name: string;
  email: string;
  registerNo: string;
  batchYear: number;
  cgpa: number | null;
  arrears: number;
  status: BoardStatus;
  appliedAt: string;
}

interface StudentResultRow {
  applicationId: string;
  studentId: string;
  name: string;
  registerNo: string;
  status: BoardStatus;
  rounds: Array<{
    roundNo: number;
    roundName: string;
    isFinal: boolean;
    outcome: 'cleared' | 'not_cleared' | 'absent' | null;
  }>;
}

interface Paginated<T> {
  items: T[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

function formatOutcome(outcome: string | null): { text: string; className: string } {
  if (outcome === 'cleared') return { text: 'Cleared', className: 'text-green font-semibold' };
  if (outcome === 'not_cleared') return { text: 'Not cleared', className: 'text-red font-semibold' };
  if (outcome === 'absent') return { text: 'Absent', className: 'text-red font-semibold' };
  return { text: 'Pending', className: 'text-slate-muted' };
}

function getDriveBoardStatus(drive: CoordinatorDriveSummary): BoardStatus {
  if (drive.status === 'cancelled') return 'cancelled';
  if (drive.status === 'closed') return 'closed';
  const deadlineMs = new Date(drive.deadline).getTime();
  if (Number.isFinite(deadlineMs) && deadlineMs < Date.now()) return 'closed';
  return 'open';
}

interface DriveImage {
  id: string;
  fileId: string;
  url: string;
  fileName: string;
}

interface CoordinatorDriveExtra {
  description: string | null;
  location: string | null;
  packageDetails: string | null;
  companyLink: string | null;
  noLinkProvided: boolean;
  cgpaNote: string | null;
  rounds: Array<{ id: string; roundNo: number; name: string; isFinal: boolean }>;
  images: DriveImage[];
  nextSteps: {
    instructions: string;
    linkUrl: string | null;
    images: DriveImage[];
  } | null;
}

export function CoordinatorDriveDetailPage() {
  const { driveId = '' } = useParams();
  const [activeTab, setActiveTab] = useState<DetailTab>('not-registered');
  const [drive, setDrive] = useState<CoordinatorDriveSummary | null>(null);
  const [details, setDetails] = useState<CoordinatorDriveExtra | null>(null);
  const [notRegPage, setNotRegPage] = useState(1);
  const [regPage, setRegPage] = useState(1);
  const [resPage, setResPage] = useState(1);

  const [notRegistered, setNotRegistered] = useState<Paginated<NotRegisteredStudent> | null>(null);
  const [registered, setRegistered] = useState<Paginated<RegisteredStudent> | null>(null);
  const [results, setResults] = useState<Paginated<StudentResultRow> | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [drivesRes, detailsRes, notRegRes, regRes, resultsRes] = await Promise.all([
        apiRequest<Paginated<CoordinatorDriveSummary>>('/api/coordinator/drives?page=1&limit=100'),
        apiRequest<{ drive: CoordinatorDriveExtra }>(
          `/api/coordinator/drives/${driveId}/details`,
        ).catch(() => null),
        apiRequest<Paginated<NotRegisteredStudent>>(
          `/api/coordinator/drives/${driveId}/eligible-not-registered?page=${notRegPage}&limit=25`,
        ),
        apiRequest<Paginated<RegisteredStudent>>(
          `/api/coordinator/drives/${driveId}/registrations?page=${regPage}&limit=25`,
        ),
        apiRequest<Paginated<StudentResultRow>>(
          `/api/coordinator/drives/${driveId}/results?page=${resPage}&limit=25`,
        ),
      ]);
      const match = drivesRes.items.find((d) => d.id === driveId) ?? null;
      setDrive(match);
      setDetails(detailsRes?.drive ?? null);
      setNotRegistered(notRegRes);
      setRegistered(regRes);
      setResults(resultsRes);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Could not load follow-up details for this drive.',
      );
    } finally {
      setLoading(false);
    }
  }, [driveId, notRegPage, regPage, resPage]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const notRegTotal = notRegistered?.pagination.total ?? 0;
  const regTotal = registered?.pagination.total ?? 0;
  const resTotal = results?.pagination.total ?? 0;

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="space-y-3 border-b-2 border-ink pb-3">
          <Link
            to="/coordinator"
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-board hover:underline underline-offset-2"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to drives
          </Link>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                {drive && <StatusFlap status={getDriveBoardStatus(drive)} />}
                <h1 className="text-3xl font-extrabold leading-tight text-ink sm:text-4xl">
                  {drive ? `${drive.companyName} — ${drive.title}` : 'Drive follow-up'}
                </h1>
              </div>
              {drive && (
                <p className="mt-1 text-sm text-slate-muted">
                  Closes {formatDateTime(drive.deadline)} · Drive date{' '}
                  {formatDriveDate(drive.driveDate)}
                  {drive.location ? ` · ${drive.location}` : ''}
                  {drive.packageDetails ? ` · ${drive.packageDetails}` : ''}
                </p>
              )}
            </div>
            <span className="inline-flex w-fit shrink-0 items-center border border-rule bg-surface-alt px-2.5 py-1 text-xs font-semibold text-ink">
              Read-only view
            </span>
          </div>
        </div>

        {loading && <LoadingBoard label="Loading student lists…" />}
        {!loading && error && <ErrorBanner message={error} onRetry={() => void loadAll()} />}

        {!loading && !error && notRegistered && registered && results && (
          <>
            <div
              role="tablist"
              aria-label="Drive follow-up views"
              className="flex flex-wrap border-b border-ink"
            >
              {[
                { id: 'not-registered' as const, label: `Not registered (${notRegTotal})` },
                { id: 'registered' as const, label: `Registered (${regTotal})` },
                { id: 'results' as const, label: `Results (${resTotal})` },
                ...(drive?.registrationType === 'company_form'
                  ? [{ id: 'form-tracking' as const, label: 'Company form status' }]
                  : []),
              ].map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(tab.id)}
                    className={`min-h-[42px] border-b-4 px-4 py-2 text-sm font-semibold whitespace-nowrap ${
                      selected
                        ? 'border-board bg-surface-alt text-board'
                        : 'border-transparent text-slate-muted hover:text-ink'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            {activeTab === 'form-tracking' && driveId && (
              <CompanyFormCoordinatorPanel driveId={driveId} />
            )}

            {details && (
              <section className="space-y-3 border border-ink bg-paper p-4">
                <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
                  <div>
                    <dt className="text-xs font-semibold text-slate-muted">Location</dt>
                    <dd className="font-semibold text-ink">
                      {details.location || 'Not announced yet'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-slate-muted">Package</dt>
                    <dd className="font-semibold text-ink">
                      {details.packageDetails || 'Not announced yet'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-slate-muted">
                      CGPA note (info only)
                    </dt>
                    <dd className="font-semibold text-ink">
                      {details.cgpaNote || 'Not announced yet'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-semibold text-slate-muted">Rounds</dt>
                    <dd className="font-semibold text-ink">
                      {details.rounds.length === 0
                        ? 'Not announced yet'
                        : details.rounds.map((r) => r.name).join(' → ')}
                    </dd>
                  </div>
                </dl>

                {details.images.length > 0 && (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    {details.images.map((img) => (
                      <a
                        key={img.id}
                        href={img.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block border border-rule bg-surface-alt p-2"
                      >
                        <img
                          src={img.url}
                          alt={img.fileName}
                          className="h-32 w-full object-contain"
                        />
                      </a>
                    ))}
                  </div>
                )}

                {details.nextSteps && (
                  <div className="space-y-2 border-t border-rule pt-3">
                    <h2 className="font-board text-lg font-bold text-ink">Next steps (read-only)</h2>
                    <p className="whitespace-pre-line text-sm text-ink">
                      {details.nextSteps.instructions}
                    </p>
                    {details.nextSteps.linkUrl && (
                      <a
                        href={details.nextSteps.linkUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-block text-sm font-semibold text-board underline underline-offset-2"
                      >
                        Open link (opens another website)
                      </a>
                    )}
                    {details.nextSteps.images.length > 0 && (
                      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        {details.nextSteps.images.map((img) => (
                          <a
                            key={img.id}
                            href={img.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block border border-rule bg-surface-alt p-2"
                          >
                            <img
                              src={img.url}
                              alt={img.fileName}
                              className="h-32 w-full object-contain"
                            />
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>
            )}

            {activeTab === 'not-registered' && (
              <section aria-label="Eligible students who have not registered" className="space-y-3">
                {notRegistered.items.length === 0 ? (
                  <EmptyState
                    title="No pending students"
                    description="Every currently eligible student from your course has registered."
                  />
                ) : (
                  <ul className="divide-y divide-rule border border-ink bg-paper">
                    {notRegistered.items.map((student) => (
                      <li
                        key={student.studentId}
                        className="flex flex-col gap-1.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-base font-bold text-ink">{student.name}</p>
                            {student.applicationStatus === 'withdrawn' && (
                              <span className="rounded-[2px] bg-rule px-2 py-0.5 text-xs font-semibold text-ink">
                                Withdrawn
                              </span>
                            )}
                          </div>
                          <p className="text-sm text-slate-muted">
                            {student.registerNo} · {student.email}
                          </p>
                        </div>
                        <p className="shrink-0 text-sm font-semibold text-ink">
                          Batch {student.batchYear} · CGPA {formatCgpa(student.cgpa)} ·{' '}
                          {student.arrears} {student.arrears === 1 ? 'arrear' : 'arrears'}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
                <PaginationBar
                  page={notRegistered.pagination.page}
                  totalPages={notRegistered.pagination.totalPages}
                  onPageChange={setNotRegPage}
                />
              </section>
            )}

            {activeTab === 'registered' && (
              <section aria-label="Registered students" className="space-y-3">
                {registered.items.length === 0 ? (
                  <EmptyState
                    title="No registrations yet"
                    description="Students from your course who register for this drive will appear here."
                  />
                ) : (
                  <ul className="divide-y divide-rule border border-ink bg-paper">
                    {registered.items.map((student) => (
                      <li
                        key={student.applicationId}
                        className="flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <p className="text-base font-bold text-ink">{student.name}</p>
                          <p className="text-sm text-slate-muted">
                            {student.registerNo} · {student.email}
                          </p>
                          <p className="text-xs text-slate-muted">
                            Batch {student.batchYear} · CGPA {formatCgpa(student.cgpa)} ·{' '}
                            {student.arrears} {student.arrears === 1 ? 'arrear' : 'arrears'} ·
                            Applied {formatDateTime(student.appliedAt)}
                          </p>
                        </div>
                        <StatusFlap status={student.status} className="w-fit shrink-0" />
                      </li>
                    ))}
                  </ul>
                )}
                <PaginationBar
                  page={registered.pagination.page}
                  totalPages={registered.pagination.totalPages}
                  onPageChange={setRegPage}
                />
              </section>
            )}

            {activeTab === 'results' && (
              <section aria-label="Drive results" className="space-y-3">
                {results.items.length === 0 ? (
                  <EmptyState
                    title="No results yet"
                    description="Round-by-round results for your course will appear here once uploaded."
                  />
                ) : (
                  <ul className="divide-y divide-rule border border-ink bg-paper">
                    {results.items.map((row) => (
                      <li key={row.applicationId} className="space-y-2.5 px-4 py-4">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div className="min-w-0">
                            <p className="text-base font-bold text-ink">{row.name}</p>
                            <p className="text-sm text-slate-muted">{row.registerNo}</p>
                          </div>
                          <StatusFlap status={row.status} className="w-fit shrink-0" />
                        </div>

                        {row.rounds.length === 0 ? (
                          <p className="text-sm text-slate-muted">No rounds published yet.</p>
                        ) : (
                          <div className="grid gap-1.5 border-t border-rule pt-2.5 sm:grid-cols-2 lg:grid-cols-3">
                            {row.rounds.map((round) => {
                              const formatted = formatOutcome(round.outcome);
                              return (
                                <div
                                  key={round.roundNo}
                                  className="flex items-center justify-between gap-2 bg-surface-alt px-3 py-1.5 text-sm"
                                >
                                  <span className="truncate text-ink">
                                    R{round.roundNo}: {round.roundName}
                                    {round.isFinal ? ' (Final)' : ''}
                                  </span>
                                  <span className={`shrink-0 ${formatted.className}`}>
                                    {formatted.text}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <PaginationBar
                  page={results.pagination.page}
                  totalPages={results.pagination.totalPages}
                  onPageChange={setResPage}
                />
              </section>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}

function PaginationBar({
  page,
  totalPages,
  onPageChange,
}: {
  page: number;
  totalPages: number;
  onPageChange: (page: number) => void;
}) {
  if (totalPages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-3 pt-1">
      <p className="text-sm text-slate-muted">
        Page {page} of {totalPages}
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink disabled:opacity-50"
        >
          Previous
        </button>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="min-h-[40px] rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink disabled:opacity-50"
        >
          Next
        </button>
      </div>
    </div>
  );
}
