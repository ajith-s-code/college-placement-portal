import { Download, ExternalLink, FileText, KeyRound, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { ErrorBanner, LoadingBoard, SuccessBanner } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { formatCourseInGroup, formatCourseStandalone } from '../lib/courses';
import { formatCgpa } from '../lib/format';
import { formatDateTime } from '../lib/time';

interface StudentProfile {
  id: string;
  name: string;
  email: string;
  registerNo: string;
  batchYear: number;
  cgpa: number | null;
  resumeFileId: string | null;
  department: {
    id: number;
    name: string;
    stream?: 'aided' | 'unaided';
  };
}

interface CourseOption {
  id: number;
  name: string;
  stream: 'aided' | 'unaided';
}

interface ChangeRequestItem {
  id: string;
  status: 'pending' | 'approved' | 'rejected';
  currentCourseName: string;
  currentCourseStream: 'aided' | 'unaided';
  requestedRegisterNo: string | null;
  requestedDepartmentId: number | null;
  requestedCourseName: string | null;
  requestedCourseStream: 'aided' | 'unaided' | null;
  requestedBatchYear: number | null;
  reason: string | null;
  reviewNote: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

interface ChangeRequestsResponse {
  items: ChangeRequestItem[];
  pendingEmailChange: { newEmail: string; expiresAt: string } | null;
}

export function StudentProfilePage() {
  const { refresh, config } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [changeRequests, setChangeRequests] = useState<ChangeRequestItem[]>([]);
  const [pendingEmailChange, setPendingEmailChange] = useState<{
    newEmail: string;
    expiresAt: string;
  } | null>(null);

  const [nameInput, setNameInput] = useState('');
  const [cgpaInput, setCgpaInput] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  // Academic change request form (register number, course, batch year only — CGPA is edited directly)
  const [reqRegNo, setReqRegNo] = useState('');
  const [reqDeptId, setReqDeptId] = useState('');
  const [reqBatchYear, setReqBatchYear] = useState('');
  const [reqReason, setReqReason] = useState('');

  // Email change form
  const [newEmailInput, setNewEmailInput] = useState('');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nameFeedback, setNameFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [resumeFeedback, setResumeFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [reqFeedback, setReqFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [emailFeedback, setEmailFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [submittingReq, setSubmittingReq] = useState(false);
  const [submittingEmail, setSubmittingEmail] = useState(false);

  const loadProfile = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const [profileRes, reqsRes, deptsRes] = await Promise.all([
        apiRequest<{ profile: StudentProfile }>('/api/student/profile'),
        apiRequest<ChangeRequestsResponse>('/api/student/profile/change-requests'),
        apiRequest<{ items: CourseOption[] }>('/api/student/departments'),
      ]);
      setProfile(profileRes.profile);
      setNameInput(profileRes.profile.name);
      setCgpaInput(profileRes.profile.cgpa !== null ? profileRes.profile.cgpa.toFixed(2) : '');
      setChangeRequests(reqsRes.items);
      setPendingEmailChange(reqsRes.pendingEmailChange);
      setCourses(deptsRes.items);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load your profile.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfile(true);
  }, [loadProfile]);

  const handleSaveName = async (event: FormEvent) => {
    event.preventDefault();
    setNameFeedback(null);
    const trimmed = nameInput.trim();
    if (trimmed.length < 2) {
      setNameFeedback({ kind: 'error', message: 'Name must be at least 2 characters.' });
      return;
    }

    const trimmedCgpa = cgpaInput.trim();
    let parsedCgpa: number | null = null;
    if (trimmedCgpa !== '') {
      const n = Number(trimmedCgpa);
      if (!Number.isFinite(n) || n < 0 || n > 10) {
        setNameFeedback({ kind: 'error', message: 'CGPA must be between 0 and 10.' });
        return;
      }
      if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) {
        setNameFeedback({ kind: 'error', message: 'CGPA can have at most 2 decimal places.' });
        return;
      }
      parsedCgpa = Number(n.toFixed(2));
    }

    setSavingName(true);
    try {
      await apiRequest('/api/student/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed, cgpa: parsedCgpa }),
      });
      await loadProfile(false);
      await refresh();
      setNameFeedback({ kind: 'success', message: 'Profile updated.' });
    } catch (err) {
      setNameFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not update profile.',
      });
    } finally {
      setSavingName(false);
    }
  };

  const handleUploadResume = async (event: FormEvent) => {
    event.preventDefault();
    setResumeFeedback(null);
    if (!selectedFile) {
      setResumeFeedback({ kind: 'error', message: 'Choose a PDF file first.' });
      return;
    }

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      await apiRequest('/api/student/profile/resume', {
        method: 'POST',
        body: formData,
      });
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      await loadProfile(false);
      setResumeFeedback({ kind: 'success', message: 'Resume uploaded.' });
    } catch (err) {
      setResumeFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not upload resume.',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleRequestChange = async (event: FormEvent) => {
    event.preventDefault();
    setReqFeedback(null);

    const payload: Record<string, unknown> = {};
    if (reqRegNo.trim()) payload.requestedRegisterNo = reqRegNo.trim().toUpperCase();
    if (reqDeptId) payload.requestedDepartmentId = Number(reqDeptId);
    if (reqBatchYear.trim()) payload.requestedBatchYear = Number(reqBatchYear);
    if (reqReason.trim()) payload.reason = reqReason.trim();

    if (
      payload.requestedRegisterNo === undefined &&
      payload.requestedDepartmentId === undefined &&
      payload.requestedBatchYear === undefined
    ) {
      setReqFeedback({ kind: 'error', message: 'Enter at least one detail you want to change.' });
      return;
    }

    setSubmittingReq(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/student/profile/change-requests', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setReqRegNo('');
      setReqDeptId('');
      setReqBatchYear('');
      setReqReason('');
      await loadProfile(false);
      setReqFeedback({ kind: 'success', message: res.message });
    } catch (err) {
      setReqFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not submit change request.',
      });
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleRequestEmailChange = async (event: FormEvent) => {
    event.preventDefault();
    setEmailFeedback(null);
    if (!newEmailInput.trim()) {
      setEmailFeedback({ kind: 'error', message: 'Enter your new email address.' });
      return;
    }

    setSubmittingEmail(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/student/profile/email-change-request', {
        method: 'POST',
        body: JSON.stringify({ newEmail: newEmailInput.trim() }),
      });
      setNewEmailInput('');
      await loadProfile(false);
      setEmailFeedback({ kind: 'success', message: res.message });
    } catch (err) {
      setEmailFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not request email change.',
      });
    } finally {
      setSubmittingEmail(false);
    }
  };

  const hasPendingAcademicRequest = changeRequests.some((r) => r.status === 'pending');
  const aidedCourses = courses.filter((c) => c.stream === 'aided');
  const unaidedCourses = courses.filter((c) => c.stream === 'unaided');

  return (
    <AppShell>
      <div className="space-y-6">
        <div className="flex flex-col gap-2 border-b-2 border-ink pb-3 sm:flex-row sm:items-end sm:justify-between">
          <h1 className="text-4xl font-extrabold leading-none text-ink sm:text-5xl">Profile</h1>
          <Link
            to="/change-password"
            className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 self-start rounded-[2px] border border-ink bg-paper px-3.5 py-1.5 text-sm font-semibold text-ink hover:bg-surface-alt sm:self-auto"
          >
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            Change password
          </Link>
        </div>

        {loading && <LoadingBoard label="Loading profile…" />}
        {!loading && error && (
          <ErrorBanner message={error} onRetry={() => void loadProfile(true)} />
        )}

        {!loading && !error && profile && (
          <div className="space-y-6">
            {/* Academic record — shows only name, register number, email, course, batch year, CGPA */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Academic record</h2>
              </div>
              <dl className="grid grid-cols-1 divide-y divide-rule sm:grid-cols-2 sm:divide-y-0">
                <div className="px-4 py-3.5 sm:border-b sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Name</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">{profile.name}</dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Register number</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">{profile.registerNo}</dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Email</dt>
                  <dd className="mt-0.5 break-all text-base font-semibold text-ink">
                    {profile.email}
                  </dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Course</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {formatCourseStandalone(profile.department)}
                  </dd>
                </div>
                <div className="px-4 py-3.5 sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Batch year</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">{profile.batchYear}</dd>
                </div>
                <div className="px-4 py-3.5 sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">CGPA</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">
                    {formatCgpa(profile.cgpa)}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Resume PDF upload + open link */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Resume</h2>
              </div>
              <div className="space-y-4 px-4 py-5 sm:px-6">
                {resumeFeedback &&
                  (resumeFeedback.kind === 'success' ? (
                    <SuccessBanner
                      message={resumeFeedback.message}
                      onDismiss={() => setResumeFeedback(null)}
                    />
                  ) : (
                    <ErrorBanner message={resumeFeedback.message} />
                  ))}

                {profile.resumeFileId ? (
                  <div className="flex flex-col gap-3 border border-rule bg-surface-alt px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2.5">
                      <FileText className="h-5 w-5 shrink-0 text-green" aria-hidden="true" />
                      <span className="text-sm font-semibold text-ink">
                        Resume on file (visible only to you and placement officers)
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a
                        href={`/api/files/${profile.resumeFileId}?inline=1`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-board px-3 py-1.5 text-sm font-semibold text-paper hover:bg-ink"
                      >
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                        Open resume
                      </a>
                      <a
                        href={`/api/files/${profile.resumeFileId}`}
                        download
                        className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-paper"
                      >
                        <Download className="h-4 w-4" aria-hidden="true" />
                        Download PDF
                      </a>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-slate-muted">
                    No resume uploaded yet. Resumes are visible only to you and placement officers.
                  </p>
                )}

                {!config.uploadsEnabled ? (
                  <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                    Resume uploads are disabled in this demo.
                  </p>
                ) : (
                  <form
                    onSubmit={(e) => void handleUploadResume(e)}
                    className="flex flex-col gap-3 sm:flex-row sm:items-end"
                  >
                    <div className="flex-1">
                      <label htmlFor="resume-file" className="block text-sm font-semibold text-ink">
                        {profile.resumeFileId
                          ? 'Replace resume (PDF only, max 5 MB)'
                          : 'Upload resume (PDF only, max 5 MB)'}
                      </label>
                      <input
                        ref={fileInputRef}
                        id="resume-file"
                        type="file"
                        accept="application/pdf,.pdf"
                        onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                        className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-sm text-ink file:mr-3 file:rounded-[2px] file:border file:border-ink file:bg-surface-alt file:px-3 file:py-1 file:text-sm file:font-semibold file:text-ink"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={uploading || !selectedFile}
                      className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                    >
                      <Upload className="h-4 w-4" aria-hidden="true" />
                      {uploading ? 'Uploading…' : 'Upload resume'}
                    </button>
                  </form>
                )}
              </div>
            </section>

            {/* Editable display name and optional CGPA */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Display name and CGPA</h2>
              </div>
              <form
                onSubmit={(e) => void handleSaveName(e)}
                className="space-y-4 px-4 py-5 sm:px-6"
                noValidate
              >
                {nameFeedback &&
                  (nameFeedback.kind === 'success' ? (
                    <SuccessBanner
                      message={nameFeedback.message}
                      onDismiss={() => setNameFeedback(null)}
                    />
                  ) : (
                    <ErrorBanner message={nameFeedback.message} />
                  ))}

                <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                  <div className="flex-1">
                    <label htmlFor="profile-name" className="block text-sm font-semibold text-ink">
                      Full name
                    </label>
                    <input
                      id="profile-name"
                      type="text"
                      required
                      value={nameInput}
                      onChange={(e) => setNameInput(e.target.value)}
                      className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
                    />
                  </div>
                  <div className="sm:w-44">
                    <label htmlFor="profile-cgpa" className="block text-sm font-semibold text-ink">
                      CGPA (optional)
                    </label>
                    <input
                      id="profile-cgpa"
                      type="number"
                      min={0}
                      max={10}
                      step="0.01"
                      value={cgpaInput}
                      onChange={(e) => setCgpaInput(e.target.value)}
                      placeholder="Not provided"
                      className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={savingName}
                    className="min-h-[44px] shrink-0 rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                  >
                    {savingName ? 'Saving…' : 'Save details'}
                  </button>
                </div>
                <p className="text-xs text-slate-muted">
                  CGPA is optional and updates immediately without coordinator approval. Leave blank
                  to show &ldquo;Not provided&rdquo;.
                </p>
              </form>
            </section>

            {/* Email change (takes effect only after confirming link sent to new email) */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Change email address</h2>
              </div>
              <form
                onSubmit={(e) => void handleRequestEmailChange(e)}
                className="space-y-4 px-4 py-5 sm:px-6"
                noValidate
              >
                <p className="text-sm text-slate-muted">
                  We will send a confirmation link to your new email address. Your current email
                  stays active until you confirm it.
                </p>

                {pendingEmailChange && (
                  <p className="border border-amber bg-surface-alt px-3 py-2 text-sm text-ink">
                    Pending confirmation for <strong>{pendingEmailChange.newEmail}</strong> (expires{' '}
                    {formatDateTime(pendingEmailChange.expiresAt)}).
                  </p>
                )}

                {emailFeedback &&
                  (emailFeedback.kind === 'success' ? (
                    <SuccessBanner
                      message={emailFeedback.message}
                      onDismiss={() => setEmailFeedback(null)}
                    />
                  ) : (
                    <ErrorBanner message={emailFeedback.message} />
                  ))}

                {config.demoMode || !config.emailEnabled ? (
                  <p className="border border-rule bg-surface-alt px-3 py-2 text-sm text-slate-muted">
                    Email changes are disabled in this demo.
                  </p>
                ) : (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                    <div className="flex-1">
                      <label htmlFor="new-email" className="block text-sm font-semibold text-ink">
                        New email address
                      </label>
                      <input
                        id="new-email"
                        type="email"
                        required
                        value={newEmailInput}
                        onChange={(e) => setNewEmailInput(e.target.value)}
                        placeholder="newname@example.edu"
                        className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={submittingEmail}
                      className="min-h-[44px] shrink-0 rounded-[2px] border border-ink bg-paper px-5 py-2 text-sm font-semibold text-ink hover:bg-surface-alt disabled:opacity-60"
                    >
                      {submittingEmail ? 'Sending…' : 'Send confirmation link'}
                    </button>
                  </div>
                )}
              </form>
            </section>

            {/* Request changes to register number, course, batch year */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">
                  Request academic record change
                </h2>
              </div>
              <div className="space-y-5 px-4 py-5 sm:px-6">
                <p className="text-sm text-slate-muted">
                  Changes to register number, course, or batch year are reviewed by the Staff
                  Coordinator of your current course. Your current values apply until approved.
                </p>

                {reqFeedback &&
                  (reqFeedback.kind === 'success' ? (
                    <SuccessBanner
                      message={reqFeedback.message}
                      onDismiss={() => setReqFeedback(null)}
                    />
                  ) : (
                    <ErrorBanner message={reqFeedback.message} />
                  ))}

                {!hasPendingAcademicRequest && (
                  <form onSubmit={(e) => void handleRequestChange(e)} className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1">
                        <span className="text-sm font-semibold text-ink">New register number</span>
                        <input
                          type="text"
                          value={reqRegNo}
                          onChange={(e) => setReqRegNo(e.target.value)}
                          placeholder={profile.registerNo}
                          className="min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm text-ink uppercase"
                        />
                      </label>
                      <label className="block space-y-1">
                        <span className="text-sm font-semibold text-ink">New course</span>
                        <select
                          value={reqDeptId}
                          onChange={(e) => setReqDeptId(e.target.value)}
                          className="min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm text-ink"
                        >
                          <option value="">Keep current course</option>
                          {aidedCourses.length > 0 && (
                            <optgroup label="Aided">
                              {aidedCourses.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {formatCourseInGroup(c.name)}
                                </option>
                              ))}
                            </optgroup>
                          )}
                          {unaidedCourses.length > 0 && (
                            <optgroup label="Unaided">
                              {unaidedCourses.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {formatCourseInGroup(c.name)}
                                </option>
                              ))}
                            </optgroup>
                          )}
                        </select>
                      </label>
                      <label className="block space-y-1">
                        <span className="text-sm font-semibold text-ink">New batch year</span>
                        <input
                          type="number"
                          min={2000}
                          max={2100}
                          value={reqBatchYear}
                          onChange={(e) => setReqBatchYear(e.target.value)}
                          placeholder={String(profile.batchYear)}
                          className="min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm text-ink"
                        />
                      </label>
                    </div>
                    <label className="block space-y-1">
                      <span className="text-sm font-semibold text-ink">Reason (optional)</span>
                      <input
                        type="text"
                        maxLength={500}
                        value={reqReason}
                        onChange={(e) => setReqReason(e.target.value)}
                        placeholder="Short note for your Staff Coordinator"
                        className="min-h-[42px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 text-sm text-ink"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={submittingReq}
                      className="min-h-[42px] rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                    >
                      {submittingReq ? 'Sending…' : 'Submit change request'}
                    </button>
                  </form>
                )}

                {changeRequests.length > 0 && (
                  <div className="space-y-2 border-t border-rule pt-4">
                    <h3 className="text-sm font-bold text-ink">Your requests</h3>
                    <ul className="divide-y divide-rule border border-rule">
                      {changeRequests.map((r) => (
                        <li key={r.id} className="space-y-1 px-3 py-3 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`rounded-[2px] px-2 py-0.5 text-xs font-semibold ${
                                r.status === 'approved'
                                  ? 'bg-green text-paper'
                                  : r.status === 'rejected'
                                    ? 'bg-red text-paper'
                                    : 'bg-amber font-bold text-ink'
                              }`}
                            >
                              {r.status === 'approved'
                                ? 'Approved'
                                : r.status === 'rejected'
                                  ? 'Rejected'
                                  : 'Pending review'}
                            </span>
                            <span className="text-xs text-slate-muted">
                              {formatDateTime(r.createdAt)}
                            </span>
                          </div>
                          <ul className="list-disc pl-5 text-xs text-ink">
                            {r.requestedRegisterNo && (
                              <li>Register number: {r.requestedRegisterNo}</li>
                            )}
                            {r.requestedCourseName && (
                              <li>
                                Course:{' '}
                                {formatCourseStandalone({
                                  name: r.requestedCourseName,
                                  stream: r.requestedCourseStream ?? undefined,
                                })}
                              </li>
                            )}
                            {r.requestedBatchYear !== null && (
                              <li>Batch year: {r.requestedBatchYear}</li>
                            )}
                          </ul>
                          {r.reviewNote && (
                            <p className="text-xs text-slate-muted">Note: {r.reviewNote}</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}
