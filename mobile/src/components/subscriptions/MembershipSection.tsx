import React, { useCallback, useMemo, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useTranslation } from 'react-i18next';
import { subscriptionsApi, type SubscriptionTier, type CreatorSubscription } from '../../api/subscriptions';
import { useAuth } from '../../context/AuthContext';
import { useColors, type AppColors } from '../../context/ThemeContext';
import { useFeedback } from '../feedback';
import { Fonts, Spacing, Radius } from '../../constants/theme';
import { fmtCurrency } from '../../utils/format';
import { sellableDigital } from '../../utils/digitalSales';

/**
 * A creator's membership tiers on their storefront: what each includes, and a
 * button to join (paid tiers go through checkout). A member sees until when
 * they're covered and can add another period. Renders nothing when the creator
 * has no tiers, and nothing to the creator on their own profile.
 */
export default function MembershipSection({ cookId, cookName, ownerUserId }: {
  cookId: string;
  cookName: string;
  ownerUserId?: string;
}) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const feedback = useFeedback();
  const { user, isAuthenticated } = useAuth();
  const [tiers, setTiers] = useState<SubscriptionTier[]>([]);
  const [mine, setMine] = useState<CreatorSubscription[]>([]);
  const [joining, setJoining] = useState<string | null>(null);

  // Reload on focus: coming back from checkout shows the new membership.
  useFocusEffect(useCallback(() => {
    subscriptionsApi.tiers(cookId).then(r => setTiers(sellableDigital(r.tiers ?? []))).catch(() => {});
    if (isAuthenticated) {
      subscriptionsApi.mySubscriptions()
        .then(r => setMine((r.subscriptions ?? []).filter(s => s.cook_id === cookId)))
        .catch(() => {});
    }
  }, [cookId, isAuthenticated]));

  if (!tiers.length || (ownerUserId && user?.id === ownerUserId)) return null;

  const periodLabel = (p: string) => t(`membership.per_${p}`, { defaultValue: '' });
  const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', year: 'numeric' });

  async function join(tier: SubscriptionTier) {
    if (!isAuthenticated) { router.push('/(auth)/phone' as any); return; }
    const price = Number(tier.price ?? 0);
    const currency = tier.currency_code ?? '';
    if (price === 0) {
      setJoining(tier.id);
      try {
        await subscriptionsApi.subscribe({ tier_id: tier.id });
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        feedback.success(t('membership.joined_title'), t('membership.joined_body', { name: cookName }));
        const r = await subscriptionsApi.mySubscriptions();
        setMine((r.subscriptions ?? []).filter(s => s.cook_id === cookId));
      } catch (e: any) {
        feedback.error(t('common.error'), e?.message ?? t('membership.error'));
      } finally {
        setJoining(null);
      }
      return;
    }
    router.push({
      pathname: '/checkout',
      params: { mode: 'subscription', tier_id: tier.id, amount: price, title: `${cookName} · ${tier.name}`, currency },
    } as any);
  }

  return (
    <View style={styles.wrap}>
      <Text style={styles.heading}>{t('membership.title')}</Text>
      <Text style={styles.sub}>{t('membership.subtitle', { name: cookName })}</Text>
      {tiers.map(tier => {
        const sub = mine.find(s => s.tier_id === tier.id);
        const price = Number(tier.price ?? 0);
        const currency = tier.currency_code ?? '';
        return (
          <View key={tier.id} style={[styles.card, sub && styles.cardActive]}>
            <View style={styles.row}>
              <Text style={styles.tierName}>{tier.name}</Text>
              <Text style={styles.price}>
                {price === 0 ? t('course.detail.free') : `${fmtCurrency(price, currency)} ${periodLabel(tier.billing_period)}`}
              </Text>
            </View>
            {(tier.benefits ?? []).map((b, i) => (
              <View key={i} style={styles.benefit}>
                <Ionicons name="checkmark" size={14} color={C.successFg} style={{ marginTop: 2 }} />
                <Text style={styles.benefitText}>{b}</Text>
              </View>
            ))}
            {sub?.expires_at ? (
              <Text style={styles.until}>{t('membership.active_until', { date: fmtDate(sub.expires_at) })}</Text>
            ) : null}
            <TouchableOpacity
              style={[sub ? styles.btnSecondary : styles.btn, joining === tier.id && { opacity: 0.6 }]}
              onPress={() => join(tier)}
              disabled={joining === tier.id}
              accessibilityRole="button"
            >
              {joining === tier.id ? <ActivityIndicator color={sub ? C.spice : C.canvas} /> : (
                <Text style={sub ? styles.btnSecondaryText : styles.btnText}>
                  {sub ? t('membership.renew')
                    : price === 0 ? t('membership.join_free')
                    : t('membership.join', { price: fmtCurrency(price, currency) })}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        );
      })}
    </View>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    wrap: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, gap: 10 },
    heading: { fontFamily: Fonts.sansMedium, fontSize: 17, color: C.ink },
    sub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, marginTop: -4 },
    card: { borderWidth: 1, borderColor: C.borderWarm, borderRadius: Radius.lg, padding: Spacing.md, gap: 8, backgroundColor: C.bgCard },
    cardActive: { borderColor: C.successFg },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' },
    tierName: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.ink, flexShrink: 1 },
    price: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
    benefit: { flexDirection: 'row', gap: 8 },
    benefitText: { fontFamily: Fonts.sans, fontSize: 13, color: C.body, flex: 1, lineHeight: 19 },
    until: { fontFamily: Fonts.sans, fontSize: 12, color: C.successFg },
    btn: { backgroundColor: C.ink, borderRadius: Radius.md, paddingVertical: 12, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
    btnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.canvas },
    btnSecondary: { borderWidth: 1, borderColor: C.spice, borderRadius: Radius.md, paddingVertical: 12, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
    btnSecondaryText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.spiceText },
  });
}
