import { useState, type FormEvent } from 'react';
import { api, ApiError, fieldErrors } from '../api/client';
import type { User } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';
import { checkPassword, PASSWORD_MAX } from '../lib/validate';
import { useToast } from './Toast';
import { Alert, Button, Field, Input } from './ui';

type Form = { currentPassword: string; newPassword: string; confirmPassword: string };
type Errors = Partial<Record<keyof Form, string>>;
const empty: Form = { currentPassword: '', newPassword: '', confirmPassword: '' };

export function PasswordForm({ onDone, rows }: { onDone?: (user: User) => void; rows?: boolean }) {
  const { t, errorMessage } = useI18n();
  const { setUser } = useAuth();
  const toast = useToast();
  const [form, setForm] = useState<Form>(empty);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const v: Errors = {};
    if (!form.currentPassword) v.currentPassword = t('validation.required');
    const p = checkPassword(form.newPassword);
    if (p) v.newPassword = t(p);
    else if (form.newPassword === form.currentPassword) v.newPassword = t('validation.passwordSame');
    if (!form.confirmPassword) v.confirmPassword = t('validation.required');
    else if (form.confirmPassword !== form.newPassword) v.confirmPassword = t('validation.passwordMatch');
    setErrors(v);
    if (Object.keys(v).length) return;

    setBusy(true);
    try {
      const { user } = await api.post<{ user: User }>('/auth/change-password', form);
      setForm(empty);
      toast.success(t('auth.passwordChanged'));
      setUser(user);
      onDone?.(user);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'INVALID_PASSWORD') setErrors({ currentPassword: t('error.INVALID_PASSWORD') });
      else {
        const fe = fieldErrors(err);
        if (Object.keys(fe).length) setErrors(fe as Errors);
        else setFormError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const field = (k: keyof Form, label: string, autoComplete: string, hint?: string) => (
    <Field row={rows} label={label} error={errors[k]} hint={hint}>
      {(id, d) => (
        <Input
          id={id}
          aria-describedby={d}
          invalid={!!errors[k]}
          type="password"
          dir="ltr"
          autoComplete={autoComplete}
          maxLength={PASSWORD_MAX}
          value={form[k]}
          onChange={(e) => setForm({ ...form, [k]: e.target.value })}
        />
      )}
    </Field>
  );

  return (
    <form onSubmit={onSubmit} noValidate className={rows ? undefined : 'space-y-4'}>
      {formError && <Alert className={rows ? 'mb-2' : undefined}>{formError}</Alert>}
      <div className={rows ? 'divide-y divide-border' : 'space-y-4'}>
        {field('currentPassword', t('auth.currentPassword'), 'current-password')}
        {field('newPassword', t('auth.newPassword'), 'new-password', t('auth.passwordHint'))}
        {field('confirmPassword', t('auth.confirmNewPassword'), 'new-password')}
      </div>
      <div className={rows ? 'flex justify-end border-t border-border pt-5' : undefined}>
        <Button type="submit" loading={busy}>
          {t('auth.changePassword')}
        </Button>
      </div>
    </form>
  );
}
