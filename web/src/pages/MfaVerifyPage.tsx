import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { getHomePathForRole, useAuth, type AuthUser } from '../auth/AuthContext';
import { ErrorBanner } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function MfaVerifyPage() {
  const { logout, setMfaCompleted } = useAuth();
  const navigate = useNavigate();

  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [recoveryCode, setRecoveryCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const payload = useRecovery
        ? { recoveryCode: recoveryCode.trim() }
        : { code: code.trim() };
      const res = await apiRequest<{
        user: AuthUser;
        csrfToken: string;
      }>('/api/auth/mfa/verify', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setMfaCompleted(res.user, res.csrfToken);
      if (res.user.mustChangePassword) {
        navigate('/change-password', { replace: true });
      } else {
        navigate(getHomePathForRole(res.user.role), { replace: true });
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Two-step verification"
      subtitle="Enter the code from your authenticator app to finish signing in."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && <ErrorBanner message={error} />}

        {!useRecovery ? (
          <div>
            <label htmlFor="mfa-code" className="block text-sm font-semibold text-ink">
              6-digit authenticator code
            </label>
            <input
              id="mfa-code"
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
        ) : (
          <div>
            <label htmlFor="mfa-recovery" className="block text-sm font-semibold text-ink">
              One-time recovery code
            </label>
            <input
              id="mfa-recovery"
              type="text"
              autoComplete="off"
              required
              value={recoveryCode}
              onChange={(e) => setRecoveryCode(e.target.value)}
              placeholder="XXXX-XXXX"
              className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base font-mono uppercase tracking-wider text-ink focus:border-board"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:opacity-60"
        >
          {submitting ? 'Verifying…' : 'Verify and sign in'}
        </button>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-rule pt-4 text-sm">
          <button
            type="button"
            onClick={() => {
              setError(null);
              setUseRecovery((v) => !v);
            }}
            className="font-semibold text-board underline underline-offset-2 hover:text-ink"
          >
            {useRecovery ? 'Use authenticator app code' : 'Use a recovery code instead'}
          </button>
          <button
            type="button"
            onClick={() => void logout()}
            className="font-semibold text-slate-muted underline underline-offset-2 hover:text-ink"
          >
            Sign out
          </button>
        </div>
      </form>
    </AuthLayout>
  );
}
