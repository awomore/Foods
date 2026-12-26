import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, Share, Linking,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useBottomSpace } from '../../src/hooks/useBottomSpace';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { privateChefApi, type PrivateChefBooking } from '../../src/api/privateChef';
import { useFeedback } from '../../src/components/feedback';
import { Bone } from '../../src/components/ui/Skeleton';
import { Fonts, Spacing, Radius, Shadow, FontSize } from '../../src/constants/theme';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import Avatar from '../../src/components/ui/Avatar';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../../src/i18n/locale';
import { eventTypeLabel } from '../../src/utils/eventTypes';
import { fmtMoney } from '../../src/utils/fx';

function useStatusConfig() {
  const { t } = useTranslation();
  return useMemo((): Record<string, { label: string; color: string; bgColor: string; icon: string }> => ({
    enquiry:      { label: t('booking_detail.status_enquiry'),      color: '#1A3A6C', bgColor: '#EBF0FB', icon: 'mail-outline' },
    quoted:       { label: t('booking_detail.status_quoted'),       color: '#FF6B35', bgColor: '#FFF1EB', icon: 'receipt-outline' },
    deposit_paid: { label: t('booking_detail.status_deposit_paid'), color: '#2D6A4F', bgColor: '#EBF7F0', icon: 'card-outline' },
    confirmed:    { label: t('booking_detail.status_confirmed'),    color: '#2D6A4F', bgColor: '#EBF7F0', icon: 'checkmark-circle-outline' },
    completed:    { label: t('booking_detail.status_completed'),    color: '#5E3A9C', bgColor: '#F3EDF9', icon: 'star-outline' },
    cancelled:    { label: t('booking_detail.status_cancelled'),    color: '#6B7280', bgColor: '#F5F5F5', icon: 'close-circle-outline' },
  }), [t]);
}

function StatusBadge({ status, C }: { status: string; C: any }) {
  const STATUS_CONFIG = useStatusConfig();
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.enquiry;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: cfg.bgColor, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, alignSelf: 'flex-start' }}>
      <Ionicons name={cfg.icon as any} size={14} color={cfg.color} />
      <Text style={{ fontFamily: Fonts.sansMedium, fontSize: 12, color: cfg.color }}>{cfg.label}</Text>
    </View>
  );
}

function InfoRow({ icon, label, value }: { icon: string; label: string; value: string }) {
  const C = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 10 }}>
      <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: '#FFF1EB', alignItems: 'center', justifyContent: 'center', marginTop: 1 }}>
        <Ionicons name={icon as any} size={16} color={C.spice} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 2 }}>{label}</Text>
        <Text style={{ fontFamily: Fonts.sansMedium, fontSize: 14, color: C.ink }}>{value}</Text>
      </View>
    </View>
  );
}

export default function BookingDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  // Bottom bar clears the system nav bar / home indicator; the scroll ends above the bar.
  const barBottom = useBottomSpace(0, 16);
  const feedback = useFeedback();
  const { t } = useTranslation();
  const STATUS_CONFIG = useStatusConfig();

  const [booking, setBooking] = useState<PrivateChefBooking | null>(null);
  const [loading, setLoading] = useState(true);
  const [accepting, setAccepting] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await privateChefApi.get(id!);
      setBooking(res.booking);
    } catch {
      feedback.error(t('booking_detail.load_error'));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const handleAcceptQuote = async () => {
    if (!booking) return;
    setAccepting(true);
    try {
      const res = await privateChefApi.accept(booking.id);
      setBooking(res.booking);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      feedback.success(t('booking_detail.accept_success_title'), t('booking_detail.accept_success_body'));
    } catch (e: any) {
      feedback.error(t('common.error'), e.error ?? t('booking_detail.accept_error'));
    } finally {
      setAccepting(false);
    }
  };

  // Decline had no onPress: tapping it did nothing, so a customer could not turn a quote down.
  const handleDeclineQuote = () => {
    if (!booking) return;
    feedback.confirm({
      title: t('booking_detail.decline_confirm_title'),
      message: t('booking_detail.decline_confirm_body'),
      confirmLabel: t('booking_detail.decline'),
      danger: true,
      onConfirm: async () => {
        try {
          const res = await privateChefApi.cancel(booking.id);
          setBooking(res.booking);
        } catch (e: any) {
          feedback.error(t('booking_detail.decline_failed'), e?.error);
        }
      },
    });
  };

  const handlePayDeposit = () => {
    if (!booking || !booking.deposit_amount) return;
    router.push({
      pathname: '/checkout',
      params: {
        mode: 'booking_deposit',
        booking_id: booking.id,
        amount: booking.deposit_amount,
        currency: booking.currency_code,
        title: `${t('booking_detail.deposit_title_prefix')} — ${eventTypeLabel(booking.event_type) || t('booking_detail.private_chef_fallback')}`,
      },
    } as any);
  };

  const handleCallChef = () => {
    feedback.info(t('booking_detail.contact_after_confirm'));
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={{ flex: 1, padding: Spacing.lg, gap: 14 }}>
          <Bone width="55%" height={22} radius={6} />
          <Bone width="100%" height={100} radius={14} />
          <Bone width="100%" height={80} radius={14} />
          <Bone width="100%" height={56} radius={12} />
          <Bone width="100%" height={56} radius={12} />
        </View>
      </SafeAreaView>
    );
  }

  if (!booking) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.center}>
          <Text style={styles.notFoundText}>{t('booking_detail.not_found')}</Text>
          <TouchableOpacity onPress={() => router.back()} style={styles.goBackBtn}>
            <Text style={styles.goBackText}>{t('common.back')}</Text>
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  const cfg = STATUS_CONFIG[booking.status] ?? STATUS_CONFIG.enquiry;
  const eventDate = booking.event_date
    ? new Date(booking.event_date).toLocaleDateString(uiLocale(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    : '—';

  return (
    <SafeAreaView style={styles.container} edges={['top']}>
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={() => router.back()} style={styles.headerBtn}>
          <Ionicons name="arrow-back" size={22} color={C.ink} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>{t('booking_detail.title')}</Text>
        <View style={{ width: 40 }} />
      </View>

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ padding: Spacing.lg, paddingBottom: 100 + barBottom, gap: Spacing.lg }}>
        {/* Status card */}
        <View style={styles.statusCard}>
          <StatusBadge status={booking.status} C={C} />
          <Text style={styles.bookingRef}>{t('booking_detail.ref', { ref: booking.id.slice(0, 8).toUpperCase() })}</Text>
          <Text style={styles.bookingDate}>
            {t('booking_detail.submitted', { date: new Date(booking.created_at).toLocaleDateString(uiLocale()) })}
          </Text>
        </View>

        {/* Chef info */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('booking_detail.chef')}</Text>
          <TouchableOpacity
            style={styles.chefRow}
            onPress={() => router.push(`/cook/${booking.cook_id}` as any)}
          >
            <Avatar name={booking.cook_name ?? t('booking_detail.chef')} size={44} />
            <View style={{ flex: 1 }}>
              <Text style={styles.chefName}>{booking.cook_name ?? t('booking_detail.chef')}</Text>
              <Text style={styles.chefSub}>{t('booking_detail.tap_to_view_profile')}</Text>
            </View>
            <Ionicons name="chevron-forward" size={16} color={C.bodySoft} />
          </TouchableOpacity>
        </View>

        {/* Event details */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('booking_detail.event_details')}</Text>
          <InfoRow icon="calendar-outline"    label={t('booking_detail.date')}        value={eventDate} />
          <View style={styles.divider} />
          {booking.event_time && <><InfoRow icon="time-outline"      label={t('booking_detail.time')}        value={booking.event_time} /><View style={styles.divider} /></>}
          <InfoRow icon="people-outline"      label={t('booking_detail.guests')}      value={t('booking_detail.guests_count', { count: booking.guest_count })} />
          <View style={styles.divider} />
          <InfoRow icon="location-outline"    label={t('booking_detail.venue')}       value={booking.venue_address} />
          {booking.event_type && <><View style={styles.divider} /><InfoRow icon="star-outline" label={t('booking_detail.event_type')} value={eventTypeLabel(booking.event_type)} /></>}
          {booking.dietary_requirements && <><View style={styles.divider} /><InfoRow icon="leaf-outline" label={t('booking_detail.dietary_requirements')} value={booking.dietary_requirements} /></>}
        </View>

        {/* Notes */}
        {booking.description && (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>{t('booking_detail.your_notes')}</Text>
            <Text style={styles.noteText}>{booking.description}</Text>
          </View>
        )}

        {/* Quote */}
        {booking.quote_amount != null && (
          <View style={styles.quoteCard}>
            <View style={styles.quoteHeader}>
              <Ionicons name="receipt-outline" size={18} color={C.spice} />
              <Text style={styles.quoteTitle}>{t('booking_detail.chefs_quote')}</Text>
            </View>
            <Text style={styles.quoteAmount}>{fmtMoney(booking.quote_amount, booking.currency_code)}</Text>
            {booking.quote_message && (
              <Text style={styles.quoteMessage}>"{booking.quote_message}"</Text>
            )}
            {booking.deposit_amount && (
              <View style={styles.quoteBreakdown}>
                <View style={styles.quoteRow}>
                  <Text style={styles.quoteRowLabel}>{t('booking_detail.deposit_required')}</Text>
                  <Text style={styles.quoteRowValue}>{fmtMoney(booking.deposit_amount, booking.currency_code)}</Text>
                </View>
                {booking.balance_amount && (
                  <View style={styles.quoteRow}>
                    <Text style={styles.quoteRowLabel}>{t('booking_detail.balance_on_day')}</Text>
                    <Text style={styles.quoteRowValue}>{fmtMoney(booking.balance_amount, booking.currency_code)}</Text>
                  </View>
                )}
              </View>
            )}
          </View>
        )}

        {/* Timeline */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>{t('booking_detail.whats_next')}</Text>
          {[
            { step: t('booking_detail.step_enquiry_sent'),  done: true },
            { step: t('booking_detail.step_chef_quote'),    done: !!booking.quote_amount },
            { step: t('booking_detail.step_accept_quote'),  done: ['deposit_paid','confirmed','completed'].includes(booking.status) },
            { step: t('booking_detail.step_pay_deposit'),   done: ['deposit_paid','confirmed','completed'].includes(booking.status) },
            { step: t('booking_detail.step_event_day'),     done: booking.status === 'completed' },
          ].map((item, i) => (
            <View key={i} style={styles.timelineRow}>
              <View style={[styles.timelineDot, item.done && styles.timelineDotDone]}>
                {item.done && <Ionicons name="checkmark" size={12} color={C.canvas} />}
              </View>
              <Text style={[styles.timelineText, item.done && styles.timelineTextDone]}>{item.step}</Text>
            </View>
          ))}
        </View>
      </ScrollView>

      {/* Sticky action bar */}
      {(booking.status === 'quoted' || booking.status === 'deposit_paid') && (
        <View style={[styles.footer, { paddingBottom: barBottom }]}>
          {booking.status === 'quoted' && (
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity style={styles.declineBtn} onPress={handleDeclineQuote} disabled={accepting}>
                <Text style={styles.declineBtnText}>{t('booking_detail.decline')}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.acceptBtn, accepting && { opacity: 0.6 }]}
                onPress={handleAcceptQuote}
                disabled={accepting}
              >
                {accepting ? <ActivityIndicator color={C.canvas} size="small" /> : (
                  <Text style={styles.acceptBtnText}>{t('booking_detail.accept_quote')}</Text>
                )}
              </TouchableOpacity>
            </View>
          )}
          {booking.status === 'deposit_paid' && booking.deposit_amount && (
            <TouchableOpacity style={styles.depositBtn} onPress={handlePayDeposit}>
              <Ionicons name="card-outline" size={18} color={C.canvas} />
              <Text style={styles.depositBtnText}>{t('booking_detail.pay_deposit_amount', { amount: fmtMoney(booking.deposit_amount, booking.currency_code) })}</Text>
            </TouchableOpacity>
          )}
        </View>
      )}
    </SafeAreaView>
  );
}

function makeStyles(C: AppColors) {
  return StyleSheet.create({
    container: { flex: 1, backgroundColor: C.bg },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16 },
    notFoundText: { fontFamily: Fonts.sans, fontSize: FontSize.lg, color: C.body },
    goBackBtn: { backgroundColor: C.spice, borderRadius: Radius.full, paddingHorizontal: 20, paddingVertical: 10 },
    goBackText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.canvas },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.lg, paddingVertical: 12, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    headerBtn: { width: 44, height: 44, borderRadius: 22, backgroundColor: C.bgCard, alignItems: 'center', justifyContent: 'center' },
    headerTitle: { fontFamily: Fonts.serif, fontSize: 18, color: C.ink },
    statusCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card, gap: 8 },
    bookingRef: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.bodySoft },
    bookingDate: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    card: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: Spacing.md, ...Shadow.card },
    cardTitle: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.ink, marginBottom: 10 },
    chefRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    chefName: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.ink },
    chefSub: { fontFamily: Fonts.sans, fontSize: FontSize.xs, color: C.bodySoft },
    divider: { height: 0.5, backgroundColor: C.borderWarm },
    noteText: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, lineHeight: 22 },
    quoteCard: { backgroundColor: C.honey, borderRadius: Radius.lg, padding: Spacing.md, gap: 10 },
    quoteHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    quoteTitle: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.spiceText },
    quoteAmount: { fontFamily: Fonts.serif, fontSize: 32, color: C.ink },
    quoteMessage: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.body, fontStyle: 'italic', lineHeight: 22 },
    quoteBreakdown: { backgroundColor: 'rgba(255,255,255,0.5)', borderRadius: Radius.md, padding: 12, gap: 8 },
    quoteRow: { flexDirection: 'row', justifyContent: 'space-between' },
    quoteRowLabel: { fontFamily: Fonts.sans, fontSize: FontSize.sm, color: C.body },
    quoteRowValue: { fontFamily: Fonts.sansMedium, fontSize: FontSize.sm, color: C.ink },
    timelineRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8 },
    timelineDot: { width: 22, height: 22, borderRadius: 11, backgroundColor: C.bgCook, borderWidth: 1.5, borderColor: C.borderWarm, alignItems: 'center', justifyContent: 'center' },
    timelineDotDone: { backgroundColor: C.leaf, borderColor: C.leaf },
    timelineText: { fontFamily: Fonts.sans, fontSize: FontSize.body, color: C.bodySoft },
    timelineTextDone: { color: C.ink, fontFamily: Fonts.sansMedium },
    footer: { position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: C.bg, borderTopWidth: 0.5, borderTopColor: C.borderWarm, padding: Spacing.lg, paddingBottom: 34 },
    declineBtn: { flex: 1, alignItems: 'center', paddingVertical: 14, borderRadius: Radius.lg, borderWidth: 1.5, borderColor: C.borderWarm },
    declineBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.bodySoft },
    acceptBtn: { flex: 2, alignItems: 'center', paddingVertical: 14, borderRadius: Radius.lg, backgroundColor: C.leaf },
    acceptBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.canvas },
    depositBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: C.spice, borderRadius: Radius.lg, paddingVertical: 16 },
    depositBtnText: { fontFamily: Fonts.sansMedium, fontSize: FontSize.body, color: C.canvas },
  });
}
