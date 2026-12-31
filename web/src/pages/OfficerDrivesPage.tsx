import { Plus } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import {
  DepartmentStreamPicker,
  type DepartmentOption,
} from '../components/DepartmentStreamPicker';
import {
  EmptyState,
  ErrorBanner,
  LoadingBoard,
  SuccessBanner,
} from '../components/FeedbackStates';
import { ImagePickerPreview } from '../components/ImagePickerPreview';
import { ApiError, apiRequest } from '../lib/api';
import { formatDateTime, formatDriveDate } from '../lib/time';

interface DriveSummary {
  id: string;
  companyId: string;
  companyName: string;
  title: string;
  location: string | null;
  packageDetails: string | null;
  driveDate: string;
  deadline: string;
  maxArrears: number | null;
  status: 'draft' | 'published' | 'closed' | 'cancelled';
  applicationCount: number;
}

interface CompanyOption {
  id: string;
  name: string;
}

const STATUS_BADGE: Record<DriveSummary['status'], { label: string; className: string }> = {
  draft: { label: 'Draft', className: 'bg-rule text-ink' },
  published: { label: 'Published', className: 'bg-green text-paper' },
  closed: { label: 'Closed', className: 'bg-ink text-paper' },
  cancelled: { label: 'Cancelled', className: 'bg-red text-paper' },
};

const FILTER_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'published', label: 'Published' },
  { value: 'closed', label: 'Closed' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function OfficerDrivesPage({
  basePath = '/officer',
  subNav,
  heading = 'Drives',
}: {
  basePath?: string;
  subNav?: ReactNode;
  heading?: string;
} = {}) {
  const navigate = useNavigate();
  const { config } = useAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [drives, setDrives] = useState<DriveSummary[]>([]);
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [departments, setDepartments] = useState<DepartmentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  // Create form state
  const [companyId, setCompanyId] = useState('');
  const [title, setTitle] = useState('');
  const [location, setLocation] = useState('');
  const [packageDetails, setPackageDetails] = useState('');
  const [cgpaNote, setCgpaNote] = useState('');
  const [driveEmail, setDriveEmail] = useState('');
  const [description, setDescription] = useState('');
  const [driveDate, setDriveDate] = useState('2027-02-15');
  const [deadlineLocal, setDeadlineLocal] = useState('2027-02-05T17:00');
  const [maxArrears, setMaxArrears] = useState('0');
  const [registrationType, setRegistrationType] = useState<'in_portal' | 'company_form'>('in_portal');
  const [registrationUrl, setRegistrationUrl] = useState('');
  const [companyLink, setCompanyLink] = useState('');
  const [noLinkProvided, setNoLinkProvided] = useState(false);
  const [imageFiles, setImageFiles] = useState<File[]>([]);
  const [batchYearsText, setBatchYearsText] = useState('2026');
  const [selectedDeptIds, setSelectedDeptIds] = useState<number[]>([]);
  const [creating, setCreating] = useState(false);

  const loadDrives = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    const params = new URLSearchParams({ limit: '50' });
    if (statusFilter) params.set('status', statusFilter);
    try {
      const [drivesRes, compRes, deptRes] = await Promise.all([
        apiRequest<{ items: DriveSummary[] }>(`/api/officer/drives?${params.toString()}`),
        apiRequest<{ items: CompanyOption[] }>('/api/officer/companies?limit=100'),
        apiRequest<{ items: DepartmentOption[] }>('/api/officer/departments'),
      ]);
      setDrives(drivesRes.items);
      setCompanies(compRes.items);
      setDepartments(deptRes.items);
      if (!companyId && compRes.items[0]) {
        setCompanyId(compRes.items[0].id);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load drives.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, companyId]);

  useEffect(() => {
    void loadDrives(true);
  }, [loadDrives]);

  const handleCreateDrive = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    const parsedBatches = batchYearsText
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n >= 2000 && n <= 2100);

    if (!companyId) {
      setError('Select a company first.');
      return;
    }

    const deadlineIso = new Date(deadlineLocal).toISOString();
    setCreating(true);
    try {
      const res = await apiRequest<{ drive: { id: string } }>('/api/officer/drives', {
        method: 'POST',
        body: JSON.stringify({
          companyId,
          title: title.trim(),
          location: location.trim() || null,
          packageDetails: packageDetails.trim() || null,
          cgpaNote: cgpaNote.trim() || null,
          driveEmail: driveEmail.trim() || null,
          description: description.trim() || null,
          driveDate,
          deadline: deadlineIso,
          maxArrears: maxArrears.trim() === '' ? null : Number(maxArrears),
          registrationType,
          registrationUrl: registrationType === 'company_form' ? registrationUrl.trim() : null,
          companyLink:
            registrationType === 'in_portal' && !noLinkProvided && companyLink.trim()
              ? companyLink.trim()
              : null,
          noLinkProvided: registrationType === 'in_portal' ? noLinkProvided : false,
          departmentIds: selectedDeptIds,
          batchYears: parsedBatches,
          rounds: [],
        }),
      });
      if (config.uploadsEnabled && imageFiles.length > 0) {
        for (const img of imageFiles) {
          const formData = new FormData();
          formData.append('file', img);
          await apiRequest(`/api/officer/drives/${res.drive.id}/images`, {
            method: 'POST',
            body: formData,
          });
        }
      }
      setImageFiles([]);
      setSuccess('Draft drive created.');
      setShowCreate(false);
      navigate(`${basePath}/drives/${res.drive.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not create drive.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-3 border-b-2 border-ink pb-3 sm:flex-row sm:items-end sm:justify-between">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">{heading}</h1>
          <div className="flex flex-wrap gap-2">
            {basePath === '/officer' && (
              <Link
                to="/officer/deleted"
                className="inline-flex min-h-[42px] shrink-0 items-center justify-center rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
              >
                Deleted items
              </Link>
            )}
            <button
              type="button"
              onClick={() => setShowCreate((v) => !v)}
              className="inline-flex min-h-[42px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-board px-4 py-2 text-sm font-semibold text-paper hover:bg-ink"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {showCreate ? 'Close form' : 'New draft drive'}
            </button>
          </div>
        </div>

        {subNav}

        {success && <SuccessBanner message={success} onDismiss={() => setSuccess(null)} />}
        {error && <ErrorBanner message={error} onRetry={() => void loadDrives(true)} />}

        {showCreate && (
          <section className="border border-ink bg-paper">
            <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-5">
              <h2 className="font-board text-lg font-bold text-paper">Create draft drive</h2>
            </div>
            <form onSubmit={(e) => void handleCreateDrive(e)} className="space-y-4 px-4 py-5 sm:px-5">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="drive-company" className="block text-sm font-semibold text-ink">
                    Company
                  </label>
                  <select
                    id="drive-company"
                    required
                    value={companyId}
                    onChange={(e) => setCompanyId(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  >
                    <option value="">Select company…</option>
                    {companies.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="drive-title" className="block text-sm font-semibold text-ink">
                    Role title
                  </label>
                  <input
                    id="drive-title"
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-location" className="block text-sm font-semibold text-ink">
                    Location (optional)
                  </label>
                  <input
                    id="drive-location"
                    type="text"
                    value={location}
                    onChange={(e) => setLocation(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-package" className="block text-sm font-semibold text-ink">
                    Package details (optional)
                  </label>
                  <input
                    id="drive-package"
                    type="text"
                    placeholder="e.g. 7.5 LPA"
                    value={packageDetails}
                    onChange={(e) => setPackageDetails(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-cgpa-note" className="block text-sm font-semibold text-ink">
                    CGPA note (optional, information only)
                  </label>
                  <input
                    id="drive-cgpa-note"
                    type="text"
                    placeholder="Does not block registration"
                    value={cgpaNote}
                    onChange={(e) => setCgpaNote(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-date" className="block text-sm font-semibold text-ink">
                    Drive date
                  </label>
                  <input
                    id="drive-date"
                    type="date"
                    required
                    value={driveDate}
                    onChange={(e) => setDriveDate(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-deadline" className="block text-sm font-semibold text-ink">
                    Registration deadline
                  </label>
                  <input
                    id="drive-deadline"
                    type="datetime-local"
                    required
                    value={deadlineLocal}
                    onChange={(e) => setDeadlineLocal(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-arrears" className="block text-sm font-semibold text-ink">
                    Max arrears (blank for no limit)
                  </label>
                  <input
                    id="drive-arrears"
                    type="number"
                    min="0"
                    value={maxArrears}
                    onChange={(e) => setMaxArrears(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-batches" className="block text-sm font-semibold text-ink">
                    Eligible batch years (comma-separated)
                  </label>
                  <input
                    id="drive-batches"
                    type="text"
                    value={batchYearsText}
                    onChange={(e) => setBatchYearsText(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
                <div>
                  <label htmlFor="drive-email" className="block text-sm font-semibold text-ink">
                    Contact email (optional)
                  </label>
                  <input
                    id="drive-email"
                    type="email"
                    value={driveEmail}
                    onChange={(e) => setDriveEmail(e.target.value)}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 border-t border-rule pt-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="drive-reg-type" className="block text-sm font-semibold text-ink">
                    Registration type
                  </label>
                  <select
                    id="drive-reg-type"
                    value={registrationType}
                    onChange={(e) => setRegistrationType(e.target.value as 'in_portal' | 'company_form')}
                    className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                  >
                    <option value="in_portal">In portal</option>
                    <option value="company_form">Company form</option>
                  </select>
                </div>
                {registrationType === 'company_form' ? (
                  <div>
                    <label htmlFor="drive-reg-url" className="block text-sm font-semibold text-ink">
                      Company form link (https://)
                    </label>
                    <input
                      id="drive-reg-url"
                      type="url"
                      required
                      placeholder="https://company.example/apply"
                      value={registrationUrl}
                      onChange={(e) => setRegistrationUrl(e.target.value)}
                      className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink"
                    />
                  </div>
                ) : (
                  <div className="space-y-2">
                    <label htmlFor="drive-company-link" className="block text-sm font-semibold text-ink">
                      Company link (https://)
                    </label>
                    <input
                      id="drive-company-link"
                      type="url"
                      disabled={noLinkProvided}
                      placeholder="https://company.example/careers"
                      value={noLinkProvided ? '' : companyLink}
                      onChange={(e) => setCompanyLink(e.target.value)}
                      className="mt-1 block min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-1.5 text-sm text-ink disabled:bg-surface-alt disabled:opacity-60"
                    />
                    <label className="inline-flex items-center gap-2 text-sm text-ink">
                      <input
                        type="checkbox"
                        checked={noLinkProvided}
                        onChange={(e) => setNoLinkProvided(e.target.checked)}
                      />
                      <span>No link provided</span>
                    </label>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor="drive-desc" className="block text-sm font-semibold text-ink">
                  Company / job details (required to publish)
                </label>
                <textarea
                  id="drive-desc"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 block w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-sm text-ink"
                />
              </div>

              <ImagePickerPreview
                id="create-drive-images"
                label="Drive images"
                files={imageFiles}
                maxFiles={5}
                uploadsEnabled={config.uploadsEnabled}
                onChange={setImageFiles}
                disabled={creating}
              />

              <DepartmentStreamPicker
                departments={departments}
                selectedIds={selectedDeptIds}
                onChange={setSelectedDeptIds}
              />

              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={creating}
                  className="min-h-[42px] rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                >
                  {creating ? 'Creating…' : 'Create draft'}
                </button>
                <button
                  type="button"
                  onClick={() => setShowCreate(false)}
                  className="min-h-[42px] rounded-[2px] border border-ink bg-paper px-4 py-2 text-sm font-semibold text-ink"
                >
                  Cancel
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Status Filter */}
        <div role="group" aria-label="Filter drives by status" className="flex flex-wrap border border-ink bg-paper">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              aria-pressed={statusFilter === opt.value}
              onClick={() => setStatusFilter(opt.value)}
              className={`min-h-[40px] flex-1 border-r border-ink px-3 py-1.5 text-sm font-semibold last:border-r-0 sm:flex-none ${
                statusFilter === opt.value
                  ? 'bg-board text-paper'
                  : 'bg-paper text-ink hover:bg-surface-alt'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {loading && <LoadingBoard label="Loading drives…" />}

        {!loading && drives.length === 0 && (
          <EmptyState
            title="No drives found"
            description="Create a draft drive to set eligibility, rounds, and attachments before publishing."
          />
        )}

        {!loading && drives.length > 0 && (
          <div className="border border-ink bg-paper">
            <div
              aria-hidden="true"
              className="font-board hidden grid-cols-[1fr_7.5rem_7rem_7.5rem] gap-4 border-b border-ink bg-board px-4 py-2.5 text-base font-bold text-paper md:grid"
            >
              <span>Company &amp; role</span>
              <span>Status</span>
              <span>Applicants</span>
              <span className="text-right">Manage</span>
            </div>
            <ul className="divide-y divide-rule">
              {drives.map((drive) => {
                const badge = STATUS_BADGE[drive.status];
                return (
                  <li
                    key={drive.id}
                    className="flex flex-col gap-3 px-4 py-4 md:grid md:grid-cols-[1fr_7.5rem_7rem_7.5rem] md:items-center md:gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-board">{drive.companyName}</p>
                      <h2 className="text-xl font-bold leading-snug text-ink">{drive.title}</h2>
                      <p className="mt-0.5 text-sm text-slate-muted">
                        {[
                          drive.location,
                          drive.packageDetails,
                          `Drive ${formatDriveDate(drive.driveDate)}`,
                          `Deadline ${formatDateTime(drive.deadline)}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <div>
                      <span
                        className={`font-board inline-flex min-w-[6rem] justify-center rounded-[2px] px-2.5 py-1 text-sm font-bold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <p className="text-sm font-semibold text-ink">{drive.applicationCount}</p>
                    <div className="md:flex md:justify-end">
                      <Link
                        to={`${basePath}/drives/${drive.id}`}
                        className="inline-flex min-h-[40px] w-full items-center justify-center rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt md:w-auto"
                      >
                        Manage
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </AppShell>
  );
}
