import { useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type FormEvent } from 'react';
import { api, ApiError, fieldErrors } from '../api/client';
import type { User } from '../api/types';
import { useI18n } from '../i18n/I18nProvider';
import { ME_KEY, useAuth } from '../lib/auth';
import { browserTimezone, checkEmail, checkUsername, USERNAME_MAX_LENGTH } from '../lib/validate';
import { PasswordForm } from './PasswordForm';
import { useToast } from './Toast';
import { Alert, Button, Card, CardTitle, Field, Input, Select } from './ui';

function timezones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone');
  } catch {
    /* older browsers */
  }
  return [...new Set(['UTC', current, browserTimezone(), ...list])].sort();
}

type Form = { username: string; email: string; timezone: string; currentPassword: string };
type Errors = Partial<Record<keyof Form, string>>;

export function AccountSettings() {
  const { t, errorMessage } = useI18n();
  const { user, setUser } = useAuth();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<Form>({
    username: user?.username ?? '',
    email: user?.email ?? '',
    timezone: user?.timezone ?? 'UTC',
    currentPassword: '',
  });
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const zones = useMemo(() => timezones(user?.timezone ?? 'UTC'), [user?.timezone]);

  if (!user) return null;
  const identityChanged = form.username.trim() !== user.username || form.email.trim().toLowerCase() !== user.email;
  const dirty = identityChanged || form.timezone !== user.timezone;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const v: Errors = {};
    const u = checkUsername(form.username);
    if (u) v.username = t(u);
    const m = checkEmail(form.email);
    if (m) v.email = t(m);
    if (identityChanged && !form.currentPassword) v.currentPassword = t('profile.passwordRequired');
    setErrors(v);
    if (Object.keys(v).length) return;

    const body: Record<string, string> = {};
    if (form.username.trim() !== user.username) body.username = form.username.trim();
    if (form.email.trim().toLowerCase() !== user.email) body.email = form.email.trim().toLowerCase();
    if (form.timezone !== user.timezone) body.timezone = form.timezone;
    if (identityChanged) body.currentPassword = form.currentPassword;

    setBusy(true);
    try {
      const { user: updated } = await api.patch<{ user: User }>('/profile', body);
      qc.setQueryData(ME_KEY, { user: updated, offline: false });
      // A timezone change moves "today"; refetch everything derived from it.
      if (body.timezone) setUser(updated);
      setForm((f) => ({ ...f, currentPassword: '' }));
      toast.success(t('profile.saved'));
    } catch (err) {
      if (err instanceof ApiError && err.code === 'USERNAME_TAKEN') setErrors({ username: t('error.USERNAME_TAKEN') });
      else if (err instanceof ApiError && err.code === 'EMAIL_TAKEN') setErrors({ email: t('error.EMAIL_TAKEN') });
      else if (err instanceof ApiError && err.code === 'INVALID_PASSWORD') setErrors({ currentPassword: t('error.INVALID_PASSWORD') });
      else {
        const fe = fieldErrors(err);
        if (Object.keys(fe).length) setErrors(fe as Errors);
        else setFormError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Card>
        <CardTitle>{t('profile.settings')}</CardTitle>
        <form onSubmit={onSubmit} noValidate className="mt-3">
          {formError && <Alert className="mb-2">{formError}</Alert>}
          <div className="divide-y divide-border">
          <Field row label={t('auth.username')} error={errors.username} hint={t('auth.usernameHint')}>
            {(id, d) => (
              <Input id={id} aria-describedby={d} invalid={!!errors.username} dir="auto" maxLength={USERNAME_MAX_LENGTH} autoComplete="username"
                value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} />
            )}
          </Field>
          <Field row label={t('auth.email')} error={errors.email}>
            {(id, d) => (
              <Input id={id} aria-describedby={d} invalid={!!errors.email} dir="ltr" type="email" maxLength={254} autoComplete="email"
                value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            )}
          </Field>
          <Field row label={t('profile.timezone')} hint={t('profile.timezoneHint')}>
            {(id, d) => (
              <Select id={id} aria-describedby={d} dir="ltr" value={form.timezone} onChange={(e) => setForm({ ...form, timezone: e.target.value })}>
                {zones.map((z) => (
                  <option key={z} value={z}>{z}</option>
                ))}
              </Select>
            )}
          </Field>
          {identityChanged && (
            <Field row label={t('auth.currentPassword')} error={errors.currentPassword} hint={t('profile.passwordRequired')}>
              {(id, d) => (
                <Input id={id} aria-describedby={d} invalid={!!errors.currentPassword} type="password" dir="ltr" autoComplete="current-password"
                  value={form.currentPassword} onChange={(e) => setForm({ ...form, currentPassword: e.target.value })} />
              )}
            </Field>
          )}
          </div>
          <div className="flex justify-end border-t border-border pt-5">
            <Button type="submit" loading={busy} disabled={!dirty}>
              {t('profile.saveProfile')}
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        <CardTitle>{t('auth.changePassword')}</CardTitle>
        <div className="mt-3">
          <PasswordForm rows />
        </div>
      </Card>
    </>
  );
}
