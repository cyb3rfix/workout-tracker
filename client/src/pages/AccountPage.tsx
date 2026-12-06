import { AccountSettings } from '../components/AccountSettings';
import { PageHeader } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';

/** Admin account settings: the same §8 settings template as the user Settings page. */
export function AccountPage() {
  const { t, formatDay } = useI18n();
  const { user } = useAuth();
  return (
    <div className="space-y-9">
      <PageHeader
        eyebrow={t('settings.eyebrow')}
        title={t('settings.title')}
        subtitle={user && t('profile.memberSince', { date: formatDay(user.createdAt.slice(0, 10)) })}
      />
      <div className="max-w-[720px] space-y-6">
        <AccountSettings />
      </div>
    </div>
  );
}
