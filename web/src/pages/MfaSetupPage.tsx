import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { getHomePathForRole, useAuth, type AuthUser } from '../auth/AuthContext';
import { ErrorBanner, LoadingBoard } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function MfaSetupPage() {
  const { user, logout, setMfaCompleted } = useAuth();
  const navigate = useNavigate();

  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [manualKey, setManualKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [code, setCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);
  const [pendingUser, setPendingUser] = useState<AuthUser | null>(null);
  const [pendingCsrf, setPendingCsrf] = useState<string | undefined>(undefined);
  const [savedConfirmed, setSavedConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const startSetup = async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await apiRequest<{
          otpauthUri: string;
          manualKey: string;
          qrDataUrl: string;
        }>('/api/auth/mfa/setup/start', { method: 'POST' });
        if (!active) return;
        setQrDataUrl(res.qrDataUrl);
        setManualKey(res.manualKey);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof ApiError
            ? err.message
            : 'Could not start two-step login setup. Please try again.',
        );
      } finally {
        if (active) setLoading(false);
      }
    };
    void startSetup();
    return () => {
      active = false;
    };
  }, []);

  const handleConfirm = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{
        user: AuthUser;
        csrfToken: string;
        recoveryCodes: string[];
      }>('/api/auth/mfa/setup/confirm', {
        method: 'POST',
        body: JSON.stringify({ code: code.trim() }),
      });
      setPendingUser(res.user);
      setPendingCsrf(res.csrfToken);
      setRecoveryCodes(res.recoveryCodes);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyCodes = async () => {
    if (!recoveryCodes) return;
    try {
      await navigator.clipboard.writeText(recoveryCodes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const handleContinue = () => {
    const nextUser = pendingUser ?? user;
    if (!nextUser) return;
    setMfaCompleted(nextUser, pendingCsrf);
    if (nextUser.mustChangePassword) {
      navigate('/change-password', { replace: true });
    } else {
      navigate(getHomePathForRole(nextUser.role), { replace: true });
    }
  };

  return (
    <AuthLayout
      title="Set up two-step login"
      subtitle="Placement Officer and Super Admin accounts require an authenticator app."
    >
      {error && <div className="mb-4"><ErrorBanner message={error} /></div>}

      {loading && <LoadingBoard label="Generating setup code…" />}

      {!loading && recoveryCodes && (
        <div className="space-y-4">
          <div className="border-2 border-amber bg-surface-alt px-4 py-3 text-sm text-ink">
            <p className="font-bold">Save these one-time recovery codes now</p>
            <p className="mt-1">
              Each code works once if you lose your phone. They will not be shown again.
            </p>
          </div>

          <ul
            aria-label="Recovery codes"
            className="grid grid-cols-2 gap-2 border border-ink bg-paper p-3 font-mono text-sm font-semibold text-ink"
          >
            {recoveryCodes.map((rc) => (
              <li key={rc} className="rounded-[2px] border border-rule bg-surface-alt px-2 py-1 text-center">
                {rc}
              </li>
            ))}
          </ul>

          <button
            type="button"
            onClick={() => void handleCopyCodes()}
            className="min-h-[40px] w-full rounded-[2px] border border-ink bg-paper px-3 py-2 text-sm font-semibold text-ink hover:bg-surface-alt"
          >
            {copied ? 'Recovery codes copied' : 'Copy all recovery codes'}
          </button>

          <label className="flex items-start gap-2 text-sm font-semibold text-ink">
            <input
              type="checkbox"
              checked={savedConfirmed}
              onChange={(e) => setSavedConfirmed(e.target.checked)}
              className="mt-1"
            />
            <span>I have saved these recovery codes in a safe place.</span>
          </label>

          <button
            type="button"
            disabled={!savedConfirmed}
            onClick={handleContinue}
            className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:cursor-not-allowed disabled:opacity-50"
          >
            Continue to workspace
          </button>
        </div>
      )}

      {!loading && !recoveryCodes && qrDataUrl && (
        <form onSubmit={(e) => void handleConfirm(e)} className="space-y-4">
          <p className="text-sm text-ink">
            1. Scan this QR code with an authenticator app (such as Google Authenticator, Microsoft
            Authenticator, or Authy).
          </p>
          <div className="flex justify-center border border-rule bg-paper p-3">
            <img src={qrDataUrl} alt="Authenticator app QR code" className="h-[220px] w-[220px]" />
          </div>

          {manualKey && (
            <div className="border border-rule bg-surface-alt px-3 py-2 text-xs text-ink">
              <p className="font-semibold">Can&apos;t scan? Enter this key manually:</p>
              <p className="mt-1 break-all font-mono text-sm font-bold">{manualKey}</p>
            </div>
          )}

          <div>
            <label htmlFor="mfa-setup-code" className="block text-sm font-semibold text-ink">
              2. Enter the 6-digit code from your app
            </label>
            <input
              id="mfa-setup-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              required
              maxLength={8}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base font-mono tracking-widest text-ink focus:border-board"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || code.replace(/\s+/g, '').length < 6}
            className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:opacity-60"
          >
            {submitting ? 'Verifying…' : 'Verify and enable'}
          </button>

          <div className="border-t border-rule pt-3 text-sm">
            <button
              type="button"
              onClick={() => void logout()}
              className="font-semibold text-board underline underline-offset-2 hover:text-ink"
            >
              Sign out
            </button>
          </div>
        </form>
      )}

      {!loading && !recoveryCodes && !qrDataUrl && (
        <div className="border-t border-rule pt-3 text-sm">
          <button
            type="button"
            onClick={() => void logout()}
            className="font-semibold text-board underline underline-offset-2 hover:text-ink"
          >
            Sign out
          </button>
        </div>
      )}
    </AuthLayout>
  );
}
