import { useCallback, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getHomePathForRole, useAuth } from '../auth/AuthContext';
import { ErrorBanner } from '../components/FeedbackStates';
import { TurnstileWidget } from '../components/TurnstileWidget';
import { ApiError } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [resetSignal, setResetSignal] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleToken = useCallback((token: string) => {
    setTurnstileToken(token);
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (!turnstileToken) {
      setError('Please complete the verification check before signing in.');
      return;
    }

    setSubmitting(true);
    try {
      const outcome = await login(email.trim(), password, turnstileToken);
      if (outcome.mfaRequired) {
        navigate(outcome.mfaEnrolled ? '/mfa-verify' : '/mfa-setup', { replace: true });
      } else if (outcome.user.mustChangePassword) {
        navigate('/change-password', { replace: true });
      } else {
        navigate(getHomePathForRole(outcome.user.role), { replace: true });
      }
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Unable to sign in right now. Please try again.',
      );
      setResetSignal((n) => n + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Sign in"
      subtitle="Use your campus email. Your account determines your workspace."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}

        <div>
          <label htmlFor="login-email" className="block text-sm font-semibold text-ink">
            Email address
          </label>
          <input
            id="login-email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
          />
        </div>

        <div>
          <label htmlFor="login-password" className="block text-sm font-semibold text-ink">
            Password
          </label>
          <input
            id="login-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
          />
        </div>

        <TurnstileWidget onToken={handleToken} resetSignal={resetSignal} />

        <button
          type="submit"
          disabled={submitting}
          className="font-board min-h-[46px] w-full rounded-[2px] bg-board px-4 py-2 text-lg font-bold tracking-[0.06em] text-paper uppercase hover:bg-ink disabled:cursor-not-allowed disabled:opacity-60"
        >
          {submitting ? 'Signing in…' : 'Sign in'}
        </button>

        <div className="border-t border-rule pt-4 text-sm">
          <Link to="/forgot-password" className="font-semibold text-board underline underline-offset-2 hover:text-ink">
            Forgot your password?
          </Link>
        </div>
      </form>
    </AuthLayout>
  );
}
