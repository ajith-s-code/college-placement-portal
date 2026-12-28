-- Track each user's last successful sign-in for coordinator follow-up.
-- Existing accounts remain NULL ("never signed in" or "not activated") until they sign in.

ALTER TABLE users
  ADD COLUMN last_login_at TIMESTAMPTZ;
