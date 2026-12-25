import { useCallback, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBanner, SuccessBanner } from '../components/FeedbackStates';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { ApiError, apiRequest } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [resetSignal, setResetSignal] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleToken = useCallback((token: string) => {
    setTurnstileToken(token);
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSuccess(null);

    if (!turnstileToken) {
      setError('Please complete the verification check first.');
      return;
    }

    setSubmitting(true);
    try {
      const data = await apiRequest<{ message: string }>('/api/auth/password-reset/request', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), turnstileToken }),
      });
      setSuccess(data.message);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to send reset request right now.',
      );
      setResetSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Reset password"
      subtitle="We'll send a single-use reset link if your email matches an active account."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}
        {success && <SuccessBanner message={success} />}

        <div>
          <label htmlFor="reset-email" className="block text-sm font-semibold text-ink">
            Email address
          </label>
          <input
            id="reset-email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
          />
        </div>

        <TurnstileWidget onToken={handleToken} resetSignal={resetSignal} />

        <button
          type="submit"
          disabled={submitting}
          className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:opacity-60"
        >
          {submitting ? 'Sending…' : 'Send reset link'}
        </button>

        <div className="border-t border-rule pt-4 text-sm">
          <Link to="/login" className="font-semibold text-board underline underline-offset-2 hover:text-ink">
            Back to sign in
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
