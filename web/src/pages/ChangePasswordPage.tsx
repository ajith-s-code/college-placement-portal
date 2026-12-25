import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { getHomePathForRole, useAuth } from '../auth/AuthContext';
import { ErrorBanner } from '../components/FeedbackStates';
import { ApiError } from '../lib/api';
import { AuthLayout } from './AuthLayout';

export function ChangePasswordPage() {
  const { user, changePassword } = useAuth();
  const navigate = useNavigate();

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    if (newPassword.length < 10) {
      setError('New password must be at least 10 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await changePassword(currentPassword, newPassword);
      navigate(user ? getHomePathForRole(user.role) : '/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update password.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthLayout
      title="Change password"
      subtitle="Update your password before entering the placement board."
    >
      <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
        {error && <ErrorBanner message={error} />}

        <div>
          <label htmlFor="current-password" className="block text-sm font-semibold text-ink">
            Current password
          </label>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
          />
        </div>

        <div>
          <label htmlFor="change-new-password" className="block text-sm font-semibold text-ink">
            New password (10+ characters)
          </label>
          <input
            id="change-new-password"
            type="password"
            autoComplete="new-password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="mt-1 block min-h-[44px] w-full rounded-[2px] border border-ink/40 bg-paper px-3 py-2 text-base text-ink focus:border-board"
          />
        </div>

        <div>
          <label htmlFor="change-confirm-password" className="block text-sm font-semibold text-ink">
            Confirm new password
          </label>
          <input
            id="change-confirm-password"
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
          {submitting ? 'Saving…' : 'Save new password'}
        </button>
      </form>
    </AuthLayout>
  );
}
