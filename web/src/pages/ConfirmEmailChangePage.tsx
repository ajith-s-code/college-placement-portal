import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorBanner, SuccessBanner } from '../components/FeedbackStates';
import { ApiError, apiRequest } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function ConfirmEmailChangePage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleConfirm = async () => {
    setError(null);
    if (!token) {
      setError('This confirmation link is missing a token.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/confirm-email-change', {
        method: 'POST',
        body: JSON.stringify({ token }),
      });
      setSuccess(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to confirm email change.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Confirm new email"
      subtitle="Click below to finish updating the email address on your account."
    >
      <div className="space-y-4">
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
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleConfirm()}
            className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:opacity-60"
          >
            {submitting ? 'Confirming…' : 'Confirm email address'}
          </button>
        )}
      </div>
    </AuthLayout>
  );
}
