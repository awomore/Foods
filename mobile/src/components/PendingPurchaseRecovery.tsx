import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../context/CartContext';
import { useFeedback } from './feedback';
import { recoverPending } from '../utils/pendingPurchases';
import { SUPPORT_WHATSAPP } from '../constants/contact';

/** After this many failed tries the customer is told who to contact. */
const TELL_SUPPORT_AFTER = 3;

/**
 * Finishes purchases that were paid for but never recorded (see
 * utils/pendingPurchases). Runs once signed in, and each time the app comes
 * back to the foreground, e.g. after the customer left for their bank app.
 * Renders nothing.
 */
export default function PendingPurchaseRecovery() {
  const { isAuthenticated, isLoading } = useAuth();
  const { items, clear } = useCart();
  const feedback = useFeedback();
  const router = useRouter();
  const { t } = useTranslation();
  const running = useRef(false);
  const cartIds = useRef<string[]>([]);
  cartIds.current = items.map(i => i.menuItemId);

  const run = useCallback(async () => {
    if (running.current || !isAuthenticated) return;
    running.current = true;
    try {
      // Builds before 2026-11 kept only a bare reference for a failed food
      // order; it can't be finished automatically, so point to support once.
      const legacy = await AsyncStorage.getItem('@pending_tx_ref').catch(() => null);
      if (legacy) {
        await AsyncStorage.removeItem('@pending_tx_ref').catch(() => {});
        feedback.warn(t('purchase_recovery.legacy_title'), t('purchase_recovery.contact_support', { phone: SUPPORT_WHATSAPP, ref: legacy }));
      }

      const outcomes = await recoverPending();
      for (const o of outcomes) {
        if (o.status === 'completed') {
          const ids = o.result.menuItemIds;
          if (ids?.length && ids.length === cartIds.current.length && ids.every(id => cartIds.current.includes(id))) {
            clear();
          }
          feedback.success(t('purchase_recovery.done_title'), t(`purchase_recovery.done_${o.purchase.kind}`));
          if (o.result.route && o.purchase.kind === 'food') router.push(o.result.route as any);
        } else if (o.status === 'failing' && o.attempts === TELL_SUPPORT_AFTER) {
          feedback.warn(t('purchase_recovery.stuck_title'), t('purchase_recovery.contact_support', { phone: SUPPORT_WHATSAPP, ref: o.purchase.ref }));
        }
      }
    } finally {
      running.current = false;
    }
  }, [isAuthenticated, clear, feedback, router, t]);

  useEffect(() => {
    if (isLoading || !isAuthenticated) return;
    run();
    const sub = AppState.addEventListener('change', s => { if (s === 'active') run(); });
    return () => sub.remove();
  }, [isLoading, isAuthenticated, run]);

  return null;
}
