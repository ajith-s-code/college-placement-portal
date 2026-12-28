import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorBanner, SuccessBanner } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!token) {
      setError('This reset link is missing a token.');
      return;
    }
    if (newPassword.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiRequest<{ message: string }>('/api/auth/password-reset/confirm', {
        method: 'POST',
        body: JSON.stringify({ token, newPassword }),
      });
      setSuccess(data.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Set new password"
      subtitle="Choose a strong password of at least 12 characters. All existing sessions will end."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        {success ? (
          <div className="space-y-4">
            <SuccessBanner message={success} />
            <Link
              to="/login"
              className="font-board inline-flex min-h-[46px] w-full items-center justify-center rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink"
            >
              Sign in
            </Link>
          </div>
        ) : (
          <>
            <div>
              <label htmlFor="new-password" className="block text-sm font-semibold text-ink">
                New password
              </label>
              <input
                id="new-password"
                type="password"
                autoComplete="new-password"
                required
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
              />
            </div>

            <div>
              <label htmlFor="confirm-password" className="block text-sm font-semibold text-ink">
                Confirm password
              </label>
              <input
                id="confirm-password"
                type="password"
                autoComplete="new-password"
                required
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:opacity-60"
            >
              {submitting ? 'Saving…' : 'Update password'}
            </button>
          </>
        )}
      </form>
    </AuthLayout>
  );
}
