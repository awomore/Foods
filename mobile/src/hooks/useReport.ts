import { useCallback } from 'react';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useFeedback } from '../components/feedback';
import { useAuth } from '../context/AuthContext';
import { reportsApi, REPORT_REASONS, type ReportTarget } from '../api/reports';

/**
 * Report a kitchen, person, post, reply, review or story: a sheet of reasons,
 * then a thank-you. Signed-out people are sent to sign in first.
 *
 * Pass { afterSheet: true } when calling from inside another action sheet's
 * onPress: iOS won't present a second sheet until the first has closed.
 */
export function useReport() {
  const { t } = useTranslation();
  const feedback = useFeedback();
  const { isAuthenticated } = useAuth();

  return useCallback((type: ReportTarget, id: string, opts?: { afterSheet?: boolean }) => {
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    const open = () => feedback.actionSheet({
      title: t('report.title'),
      message: t('report.subtitle'),
      actions: REPORT_REASONS.map((reason) => ({
        label: t(`report.reason_${reason}`),
        onPress: async () => {
          try {
            await reportsApi.send(type, id, reason);
            feedback.success(t('report.sent_title'), t('report.sent_body'));
          } catch {
            feedback.error(t('report.failed'));
          }
        },
      })),
    });
    if (opts?.afterSheet) setTimeout(open, 350); else open();
  }, [isAuthenticated, feedback, t]);
}
