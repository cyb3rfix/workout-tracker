import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiError, fieldErrors } from '../api/client';
import type { User } from '../api/types';
import { Alert, Button, Field, Input } from '../components/ui';
import { useToast } from '../components/Toast';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';
import { browserTimezone, checkEmail, checkPassword, checkUsername, isolate, PASSWORD_MAX, USERNAME_MAX_LENGTH } from '../lib/validate';
import { AuthLayout } from './AuthLayout';

type Form = { username: string; email: string; password: string; confirmPassword: string };
type Errors = Partial<Record<keyof Form, string>>;

export function RegisterPage() {
  const { t, errorMessage } = useI18n();
  const { setUser } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [form, setForm] = useState<Form>({ username: '', email: '', password: '', confirmPassword: '' });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const validate = (f: Form): Errors => {
    const e: Errors = {};
    const u = checkUsername(f.username);
    if (u) e.username = t(u);
    const m = checkEmail(f.email);
    if (m) e.email = t(m);
    const p = checkPassword(f.password);
    if (p) e.password = t(p);
    if (!f.confirmPassword) e.confirmPassword = t('validation.required');
    else if (f.confirmPassword !== f.password) e.confirmPassword = t('validation.passwordMatch');
    return e;
  };

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = { ...form, [k]: e.target.value };
    setForm(next);
    // Once a field has shown an error, re-check it live so the message clears as soon as it's fixed.
    if (errors[k]) setErrors((prev) => ({ ...prev, [k]: validate(next)[k] }));
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const v = validate(form);
    setErrors(v);
    if (Object.keys(v).length) return;

    setBusy(true);
    try {
      const { user } = await api.post<{ user: User }>('/auth/register', {
        username: form.username.trim(),
        email: form.email.trim().toLowerCase(),
        password: form.password,
        confirmPassword: form.confirmPassword,
        timezone: browserTimezone(),
      });
      setUser(user);
      toast.success(t('dash.greeting', { name: isolate(user.username) }));
      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'USERNAME_TAKEN') setErrors({ username: t('error.USERNAME_TAKEN') });
      else if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') setErrors({ email: t('error.EMAIL_TAKEN') });
      else {
        const fe = fieldErrors(err);
        if (Object.keys(fe).length) setErrors(fe as Errors);
        else setFormError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const input = (k: keyof Form, label: string, props: React.InputHTMLAttributes<HTMLInputElement>, hint?: string) => (
    <Field label={label} error={errors[k]} hint={hint}>
      {(id, d) => (
        <Input id={id} aria-describedby={d} invalid={!!errors[k]} dir="ltr" value={form[k]} onChange={set(k)} {...props} />
      )}
    </Field>
  );

  return (
    <AuthLayout
      eyebrow={t('auth.registerTitle')}
      title={t('auth.signUpTitle')}
      subtitle={t('auth.registerSubtitle')}
      footer={
        <p>
          {t('auth.haveAccount')}{' '}
          <Link to="/login" className="font-medium text-primary hover:underline">
            {t('auth.signIn')}
          </Link>
        </p>
      }
    >
      <form onSubmit={onSubmit} noValidate className="space-y-4">
        {formError && <Alert>{formError}</Alert>}
        {input('username', t('auth.username'), { dir: 'auto', autoComplete: 'username', spellCheck: false, maxLength: USERNAME_MAX_LENGTH, autoFocus: true }, t('auth.usernameHint'))}
        {input('email', t('auth.email'), { type: 'email', autoComplete: 'email', maxLength: 254 })}
        {input('password', t('auth.password'), { type: 'password', autoComplete: 'new-password', maxLength: PASSWORD_MAX }, t('auth.passwordHint'))}
        {input('confirmPassword', t('auth.confirmPassword'), { type: 'password', autoComplete: 'new-password', maxLength: PASSWORD_MAX })}
        <Button type="submit" className="w-full" loading={busy}>
          {busy ? t('auth.creating') : t('auth.createAccount')}
        </Button>
      </form>
    </AuthLayout>
  );
}
