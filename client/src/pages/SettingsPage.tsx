import { AccountSettings } from '../components/AccountSettings';
import { ResetStatistics } from '../components/ResetStatistics';
import { PageHeader } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';
import { useAuth } from '../lib/auth';
import { useQuery } from '@tanstack/react-query';
import { repo } from '../offline/repo';

/** Settings (§8 template): page header, then one 720px column of section cards; the danger card last. */
export function SettingsPage() {
  const { t, formatDay } = useI18n();
  const { user } = useAuth();
  const summary = useQuery({ queryKey: ['stats', 'summary'], queryFn: repo.summary });
  return (
    <div className="space-y-9">
      <PageHeader
        eyebrow={t('settings.eyebrow')}
        title={t('settings.title')}
        subtitle={user && t('profile.memberSince', { date: formatDay((summary.data?.accountCreatedAt ?? user.createdAt).slice(0, 10)) })}
      />
      <div className="max-w-[720px] space-y-6">
        <AccountSettings />
        <ResetStatistics hasData={!!summary.data && summary.data.totalLogs > 0} />
      </div>
    </div>
  );
}
