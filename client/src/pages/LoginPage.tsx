import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import type { User } from '../api/types';
import { Alert, Button, Field, Input } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import { homeFor, useAuth } from '../lib/auth';
import { PASSWORD_MAX } from '../lib/validate';
import { AuthLayout } from './AuthLayout';

export function LoginPage({ portal }: { portal: 'user' | 'admin' }) {
  const { t, errorMessage } = useI18n();
  const { setUser, ended } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<{ username?: string; password?: string }>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isAdmin = portal === 'admin';

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const next = {
      username: username.trim() ? undefined : t('validation.required'),
      password: password ? undefined : t('validation.required'),
    };
    setErrors(next);
    setFormError(null);
    if (next.username || next.password) return;

    setBusy(true);
    try {
      const { user } = await api.post<{ user: User }>('/auth/login', { username: username.trim(), password, portal });
      setUser(user);
      const from = (location.state as { from?: string } | null)?.from;
      // Only return to a page inside this role's own area.
      const allowed = user.role === 'ADMIN' ? ['/admin/dashboard', '/admin/exercises', '/admin/users', '/admin/profile'] : ['/dashboard', '/profile', '/settings'];
      const dest = from && allowed.includes(from) ? from : homeFor(user);
      navigate(dest, { replace: true });
    } catch (err) {
      setPassword('');
      if (err instanceof ApiError && err.code === 'WRONG_PORTAL') {
        setFormError(t(isAdmin ? 'error.WRONG_PORTAL_USER' : 'error.WRONG_PORTAL_ADMIN'));
      } else {
        setFormError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      eyebrow={t(isAdmin ? 'auth.adminLoginTitle' : 'auth.loginTitle')}
      title={t('auth.signInTitle')}
      subtitle={t(isAdmin ? 'auth.adminLoginSubtitle' : 'auth.loginSubtitle')}
      footer={
        isAdmin ? (
          <p>
            <Link to="/login" className="font-medium text-primary hover:underline">
              {t('auth.userLink')}
            </Link>
          </p>
        ) : (
          <>
            <p>
              {t('auth.noAccount')}{' '}
              <Link to="/register" className="font-medium text-primary hover:underline">
                {t('auth.createAccount')}
              </Link>
            </p>
            <p>
              <Link to="/admin/login" className="text-muted hover:text-ink hover:underline">
                {t('auth.adminLink')}
              </Link>
            </p>
          </>
        )
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        {formError && <Alert>{formError}</Alert>}
        {!formError && !isAdmin && (ended === 'SESSION_EXPIRED' || ended === 'SESSION_REVOKED') && (
          <Alert tone="warning">{t('sync.signInAgain')}</Alert>
        )}
        <Field label={t('auth.usernameOrEmail')} error={errors.username}>
          {(id, d) => (
            <Input
              id={id}
              aria-describedby={d}
              invalid={!!errors.username}
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              dir="auto"
              maxLength={1024}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoFocus
            />
          )}
        </Field>
        <Field label={t('auth.password')} error={errors.password}>
          {(id, d) => (
            <Input
              id={id}
              aria-describedby={d}
              invalid={!!errors.password}
              type="password"
              autoComplete="current-password"
              dir="ltr"
              maxLength={PASSWORD_MAX}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" className="w-full" loading={busy}>
          {busy ? t('auth.signingIn') : t('auth.signIn')}
        </Button>
      </form>
    </AuthLayout>
  );
}
