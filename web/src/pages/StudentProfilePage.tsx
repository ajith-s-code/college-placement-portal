import { Download, FileText, KeyRound, Upload } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { AppShell } from '../components/AppShell';
import { ErrorBanner, LoadingBoard, SuccessBanner } from '../components/FeedbackStates';
import { formatCourseStandalone } from '../lib/courses';
import { ApiError, apiRequest } from '../lib/api';

interface StudentProfile {
  id: string;
  name: string;
  email: string;
  registerNo: string;
  batchYear: number;
  cgpa: number;
  arrears: number;
  resumeFileId: string | null;
  department: {
    id: number;
    code: string;
    name: string;
    stream?: 'aided' | 'unaided';
  };
}

export function StudentProfilePage() {
  const { refresh } = useAuth();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nameFeedback, setNameFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [resumeFeedback, setResumeFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const [savingName, setSavingName] = useState(false);
  const [uploading, setUploading] = useState(false);

  const loadProfile = useCallback(async (showLoader = true) => {
    if (showLoader) setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ profile: StudentProfile }>('/api/student/profile');
      setProfile(res.profile);
      setNameInput(res.profile.name);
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

    setSavingName(true);
    try {
      await apiRequest('/api/student/profile', {
        method: 'PATCH',
        body: JSON.stringify({ name: trimmed }),
      });
      await loadProfile(false);
      await refresh();
      setNameFeedback({ kind: 'success', message: 'Name updated.' });
    } catch (err) {
      setNameFeedback({
        kind: 'error',
        message: err instanceof ApiError ? err.message : 'Could not update name.',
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
            {/* Read-only academic record */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Academic record</h2>
              </div>
              <p className="border-b border-rule bg-surface-alt px-4 py-2.5 text-sm text-slate-muted sm:px-6">
                These details are managed by the placement cell and cannot be edited here.
              </p>
              <dl className="grid grid-cols-1 divide-y divide-rule sm:grid-cols-2 sm:divide-y-0">
                <div className="px-4 py-3.5 sm:border-b sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Register number</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">{profile.registerNo}</dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Email</dt>
                  <dd className="mt-0.5 break-all text-base font-semibold text-ink">
                    {profile.email}
                  </dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Course</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">
                    {formatCourseStandalone(profile.department)}
                  </dd>
                </div>
                <div className="px-4 py-3.5 sm:border-b sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Batch year</dt>
                  <dd className="mt-0.5 text-base font-semibold text-ink">{profile.batchYear}</dd>
                </div>
                <div className="px-4 py-3.5 sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">CGPA</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">
                    {profile.cgpa.toFixed(2)}
                  </dd>
                </div>
                <div className="px-4 py-3.5 sm:border-l sm:border-rule sm:px-6">
                  <dt className="text-xs font-semibold text-slate-muted">Active arrears</dt>
                  <dd className="mt-0.5 text-base font-bold text-ink">{profile.arrears}</dd>
                </div>
              </dl>
            </section>

            {/* Editable display name */}
            <section className="border border-ink bg-paper">
              <div className="border-b border-ink bg-board px-4 py-2.5 sm:px-6">
                <h2 className="font-board text-lg font-bold text-paper">Display name</h2>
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
                  <button
                    type="submit"
                    disabled={savingName}
                    className="min-h-[44px] shrink-0 rounded-[2px] bg-board px-5 py-2 text-sm font-semibold text-paper hover:bg-ink disabled:opacity-60"
                  >
                    {savingName ? 'Saving…' : 'Save name'}
                  </button>
                </div>
              </form>
            </section>

            {/* Resume PDF upload */}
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
                    <a
                      href={`/api/files/${profile.resumeFileId}`}
                      download
                      className="inline-flex min-h-[40px] shrink-0 items-center justify-center gap-1.5 rounded-[2px] border border-ink bg-paper px-3 py-1.5 text-sm font-semibold text-ink hover:bg-paper"
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      Download PDF
                    </a>
                  </div>
                ) : (
                  <p className="text-sm text-slate-muted">
                    No resume uploaded yet. Resumes are visible only to you and placement officers.
                  </p>
                )}

                <form
                  onSubmit={(e) => void handleUploadResume(e)}
                  className="flex flex-col gap-3 sm:flex-row sm:items-end"
                >
                  <div className="flex-1">
                    <label htmlFor="resume-file" className="block text-sm font-semibold text-ink">
                      {profile.resumeFileId ? 'Replace resume (PDF only, max 5 MB)' : 'Upload resume (PDF only, max 5 MB)'}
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
              </div>
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}
