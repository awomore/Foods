import i18n from 'i18next';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet, ActivityIndicator,
  RefreshControl, Modal, TextInput, Linking, Animated,
} from 'react-native';
import SheetOverlay from '../../src/components/ui/SheetOverlay';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { Platform } from 'react-native';

const APP_STORE_URL = 'https://apps.apple.com/app/foodsbyme/id6742742898';
const PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.foodsbyme.app';

function promptAppReview(feedback: FeedbackAPI) {
  feedback.confirm({
    title: i18n.t('orders.review_prompt_title'),
    message: i18n.t('orders.review_prompt_body'),
    confirmLabel: i18n.t('orders.rate_the_app'),
    cancelLabel: i18n.t('common.not_now'),
    onConfirm: () => Linking.openURL(Platform.OS === 'ios' ? APP_STORE_URL : PLAY_STORE_URL),
  });
}
import { ordersApi, type Order, type OrderStatus } from '../../src/api/orders';
import { reviewsApi } from '../../src/api/reviews';
import { walletApi } from '../../src/api/wallet';
import { connectionsApi } from '../../src/api/connections';
import { useAuth } from '../../src/context/AuthContext';
import { useColors } from '../../src/context/ThemeContext';
import { useFeedback, type FeedbackAPI } from '../../src/components/feedback';
import { Fonts, Spacing, Radius, Shadow } from '../../src/constants/theme';
import { SUPPORT_WHATSAPP_URL } from '../../src/constants/contact';
import { fmtDate, shortOrderRef } from '../../src/utils/format';
import { SkeletonOrderCard } from '../../src/components/ui/Skeleton';
import { useTranslation } from 'react-i18next';
import GuestWall from '../../src/components/ui/GuestWall';
import { fmtMoney } from '../../src/utils/fx';

const TIP_PRESETS = [200, 500, 1000, 2000];

// ─── Tip modal ────────────────────────────────────────────────────────────────

function TipModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const { t } = useTranslation();
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);
  const feedback = useFeedback();
  const [selected, setSelected] = useState<number | null>(null);
  const [custom, setCustom] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const cookName = (order as any).cook_name ?? 'the cook';
  const currencyCode = order.currency_code;
  const tipAmount = custom ? parseInt(custom, 10) : selected;

  async function submit() {
    if (!tipAmount || isNaN(tipAmount) || tipAmount < 50) {
      feedback.warn(i18n.t('orders.tip_amount_invalid'), i18n.t('orders.tip_minimum', { amount: fmtMoney(50, currencyCode) }));
      return;
    }
    setSubmitting(true);
    // Tips are paid from the wallet: debit first, then hand the server that debit.
    let walletRef: string | null = null;
    try {
      const { wallet_tx_ref } = await walletApi.pay({ amount: tipAmount, currency: currencyCode });
      walletRef = wallet_tx_ref;
      await ordersApi.addTip(order.id, tipAmount, { tx_ref: wallet_tx_ref, payment_method: 'wallet' });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      feedback.success(i18n.t('orders.tip_sent', { amount: fmtMoney(tipAmount, currencyCode) }), i18n.t('orders.tip_sent_body', { name: cookName }));
      onDone();
    } catch (e: any) {
      if (walletRef) {
        feedback.error(i18n.t('orders.tip_failed'), i18n.t('orders.tip_charged_not_recorded', { ref: walletRef }));
      } else {
        feedback.error(i18n.t('orders.tip_failed'), e.error ?? e.message ?? i18n.t('orders.tip_failed_body'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <SheetOverlay style={S.modalOverlay} sheetColor={C.bgCard} sheetPadding={40}>
        <View style={S.modalSheet}>
          <View style={S.modalHandle} />
          <Text style={S.modalTitle}>{t('orders.tip_title')}</Text>
          <Text style={S.modalSub}>{t('orders.tip_sub')} {cookName}</Text>

          <View style={S.tipGrid}>
            {TIP_PRESETS.map(amt => (
              <TouchableOpacity
                key={amt}
                style={[S.tipChip, selected === amt && !custom && { backgroundColor: C.spice, borderColor: C.spice }]}
                onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setSelected(amt); setCustom(''); }}
              >
                <Text style={[S.tipChipText, selected === amt && !custom && { color: C.canvas }]}>
                  {fmtMoney(amt, currencyCode)}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <TextInput
            style={S.tipInput}
            placeholder={t('orders.tip_other')}
            placeholderTextColor={C.stone}
            keyboardType="numeric"
            value={custom}
            onChangeText={v => { setCustom(v.replace(/[^0-9]/g, '')); setSelected(null); }}
          />

          <TouchableOpacity
            style={[S.primaryBtn, (!tipAmount || submitting) && { opacity: 0.5 }]}
            onPress={submit}
            disabled={!tipAmount || submitting}
          >
            {submitting
              ? <ActivityIndicator color={C.white} />
              : <Text style={S.primaryBtnText}>{t('orders.tip_send')}{tipAmount ? ` · ${fmtMoney(tipAmount, currencyCode)}` : ''}</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={S.ghostBtn} onPress={onDone}>
            <Text style={S.ghostBtnText}>{t('orders.tip_skip')}</Text>
          </TouchableOpacity>
        </View>
      </SheetOverlay>
    </Modal>
  );
}

const ACTIVE_STATUSES: OrderStatus[] = [
  'pending_payment', 'payment_confirmed', 'payment_failed', 'accepted', 'preparing', 'ready',
  'out_for_delivery', 'in_transit',
];

// Report reasons - map i18n keys to display text
const getReportReasons = (t: any) => [
  { key: 'wrong_item', label: t('orders.report_wrong_item') },
  { key: 'missing', label: t('orders.report_missing') },
  { key: 'quality', label: t('orders.report_quality') },
  { key: 'delivery', label: t('orders.report_delivery') },
  { key: 'not_arrived', label: t('orders.report_not_arrived') },
  { key: 'other', label: t('orders.report_other') },
];

const TABS = ['Active', 'Past'];

// ─── Review modal ─────────────────────────────────────────────────────────────

function ReviewModal({ order, onClose, onSubmitted }: { order: Order; onClose: () => void; onSubmitted: () => void }) {
  const { t } = useTranslation();
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState('');
  const feedback = useFeedback();
  const [submitting, setSubmitting] = useState(false);

  async function submit() {
    if (rating === 0) { feedback.warn(i18n.t('orders.select_rating')); return; }
    setSubmitting(true);
    try {
      await reviewsApi.submit({ order_id: order.id, rating, body: body.trim() || undefined, photos: [] });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      onSubmitted();
      if (rating >= 4) {
        setTimeout(() => promptAppReview(feedback), 1200);
      } else {
        feedback.success(i18n.t('orders.review_thanks'), i18n.t('orders.review_thanks_body'));
      }
    } catch (e: any) {
      feedback.error(i18n.t('common.error_title'), e.message ?? i18n.t('orders.review_failed'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <SheetOverlay style={S.modalOverlay} sheetColor={C.bgCard} sheetPadding={40}>
        <View style={S.modalSheet}>
          <View style={S.modalHandle} />
          <Text style={S.modalTitle}>{t('orders.review_title')}</Text>
          <Text style={S.modalSub}>{(order as any).item_title ?? t('orders.your_order')}</Text>

          <View style={S.starsRow}>
            {[1, 2, 3, 4, 5].map(s => (
              <TouchableOpacity
                key={s}
                onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setRating(s); }}
                style={S.starBtn}
                accessibilityLabel={`Rate ${s} star${s !== 1 ? 's' : ''}`}
                accessibilityRole="button"
              >
                <Ionicons name={s <= rating ? 'star' : 'star-outline'} size={32} color={s <= rating ? C.spice : C.stone} />
              </TouchableOpacity>
            ))}
          </View>

          <Text style={S.inputLabel}>{t('orders.review_hint')}</Text>
          <TextInput
            style={S.reviewTextInput}
            multiline
            placeholder={t('orders.food_was')}
            placeholderTextColor={C.stone}
            value={body}
            onChangeText={setBody}
          />

          <TouchableOpacity style={[S.primaryBtn, submitting && { opacity: 0.6 }]} onPress={submit} disabled={submitting}>
            {submitting ? <ActivityIndicator color={C.white} /> : <Text style={S.primaryBtnText}>{t('orders.review_submit')}</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={S.ghostBtn} onPress={onClose}>
            <Text style={S.ghostBtnText}>{t('home.not_now')}</Text>
          </TouchableOpacity>
        </View>
      </SheetOverlay>
    </Modal>
  );
}

// ─── Report issue modal ───────────────────────────────────────────────────────

function ReportIssueModal({ order, onClose, onSubmitted }: { order: Order; onClose: () => void; onSubmitted: () => void }) {
  const { t } = useTranslation();
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);
  const [reason, setReason] = useState('');
  const [detail, setDetail] = useState('');
  const feedback = useFeedback();
  const [loading, setLoading] = useState(false);
  const reportReasons = useMemo(() => getReportReasons(t), [t]);

  async function submit() {
    if (!reason) { feedback.warn(i18n.t('orders.select_reason')); return; }
    setLoading(true);
    try {
      await ordersApi.reportIssue(order.id, { reason, detail: detail.trim() || undefined });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      feedback.success(i18n.t('orders.report_submitted'), i18n.t('orders.report_submitted_body'));
      onSubmitted();
    } catch (e: any) {
      feedback.error(i18n.t('common.error_title'), e.message ?? i18n.t('orders.report_failed'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <SheetOverlay style={S.modalOverlay} sheetColor={C.bgCard} sheetPadding={40}>
        <View style={S.modalSheet}>
          <View style={S.modalHandle} />
          <Text style={S.modalTitle}>{t('orders.report_title')}</Text>
          <Text style={S.modalSub}>{shortOrderRef(order.id)}</Text>

          <Text style={S.inputLabel}>{t('orders.report_what')}</Text>
          <View style={S.reasonList}>
            {reportReasons.map(r => (
              <TouchableOpacity
                key={r.key}
                style={[S.reasonChip, reason === r.label && { backgroundColor: C.bgCook, borderColor: C.spice }]}
                onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setReason(r.label); }}
              >
                <Text style={[S.reasonChipText, reason === r.label && { color: C.spiceText }]}>{r.label}</Text>
              </TouchableOpacity>
            ))}
          </View>

          <Text style={[S.inputLabel, { marginTop: 8 }]}>{t('orders.report_details')}</Text>
          <TextInput
            style={S.reviewTextInput}
            multiline
            placeholder={t('orders.report_placeholder')}
            placeholderTextColor={C.stone}
            value={detail}
            onChangeText={setDetail}
          />

          <TouchableOpacity
            style={[S.primaryBtn, (!reason || loading) && { opacity: 0.5 }]}
            onPress={submit}
            disabled={!reason || loading}
          >
            {loading ? <ActivityIndicator color={C.white} /> : <Text style={S.primaryBtnText}>{t('orders.report_submit')}</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={S.ghostBtn} onPress={onClose}>
            <Text style={S.ghostBtnText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
        </View>
      </SheetOverlay>
    </Modal>
  );
}

// ─── Dispute window countdown ─────────────────────────────────────────────────

function DisputeWindowBanner({ closesAt, onDispute }: { closesAt: string; onDispute: () => void }) {
  const { t } = useTranslation();
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);

  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.round((new Date(closesAt).getTime() - Date.now()) / 1000))
  );

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const timer = setInterval(() =>
      setSecondsLeft(s => Math.max(0, s - 1)), 1000
    );
    return () => clearInterval(timer);
  }, []);

  if (secondsLeft <= 0) return null;

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const isUrgent = secondsLeft < 5 * 60; // last 5 minutes

  return (
    <TouchableOpacity
      style={[S.disputeBanner, { backgroundColor: isUrgent ? C.errorBg : C.warnBg }]}
      onPress={onDispute}
      activeOpacity={0.8}
      accessibilityLabel={`Dispute window closes in ${mins} minutes ${secs} seconds. Tap to report an issue.`}
      accessibilityRole="button"
    >
      <Ionicons name="timer-outline" size={14} color={isUrgent ? C.errorFg : C.warnFg} />
      <Text style={[S.disputeText, { color: isUrgent ? C.errorFg : C.warnFg }]}>
        {t('orders.dispute_closes')}{' '}
        <Text style={{ fontFamily: Fonts.sansMedium }}>
          {mins}:{String(secs).padStart(2, '0')}
        </Text>
      </Text>
      <View style={[S.disputeCta, { backgroundColor: isUrgent ? C.errorFg : C.warnFg }]}>
        <Text style={S.disputeCtaText}>{t('orders.report')}</Text>
      </View>
    </TouchableOpacity>
  );
}

// ─── Active order hero banner ─────────────────────────────────────────────────

function ActiveOrderBanner({ top, moreCount, onPress }: { top: Order; moreCount: number; onPress: (id: string) => void }) {
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);
  const pulse = React.useRef(new Animated.Value(1)).current;

  const isLive = top.status === 'in_transit' || top.status === 'out_for_delivery';
  const cookName = (top as any).items?.[0]?.cook_name ?? (top as any).cook_name ?? i18n.t('orders.your_cook');

  React.useEffect(() => {
    if (!isLive) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.25, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1,    duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [isLive]);

  const statusLabel: Record<string, string> = {
    pending_payment:   'Awaiting payment',
    payment_confirmed: 'Payment confirmed — waiting for cook',
    accepted:          'Cook accepted your order',
    preparing:         'Being prepared',
    ready:             'Ready — awaiting pickup',
    out_for_delivery:  'Out for delivery',
    in_transit:        'On its way to you',
    payment_failed:    'Payment failed',
  };

  return (
    <TouchableOpacity
      style={[S.activeBanner, { backgroundColor: isLive ? C.ink : C.bgCard }]}
      onPress={() => onPress(top.id)}
      activeOpacity={0.85}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {isLive && (
            <Animated.View style={[S.liveDot, { transform: [{ scale: pulse }] }]} />
          )}
          <Text style={[S.bannerStatus, { color: isLive ? C.canvas : C.spice }]}>
            {statusLabel[top.status] ?? top.status}
          </Text>
        </View>
        <Text style={[S.bannerCook, { color: isLive ? 'rgba(255, 255, 255,0.7)' : C.bodySoft }]}>
          {cookName} · {(top as any).items?.map((i: any) => i.dish_title ?? i.menu_item_title ?? '').filter(Boolean).join(', ') || (top as any).item_title}
        </Text>
        {moreCount > 0 && (
          <Text style={[S.bannerMore, { color: isLive ? 'rgba(255, 255, 255,0.5)' : C.caps }]}>
            +{moreCount} more active order{moreCount > 1 ? 's' : ''}
          </Text>
        )}
      </View>
      <View style={[S.bannerTrackBtn, { backgroundColor: isLive ? C.spice : C.ink }]}>
        <Ionicons name={isLive ? 'navigate' : 'eye-outline'} size={16} color={C.canvas} />
        <Text style={S.bannerTrackText}>{isLive ? 'Track' : 'View'}</Text>
      </View>
    </TouchableOpacity>
  );
}

// ─── Main screen ──────────────────────────────────────────────────────────────

export default function OrdersScreen() {
  const router = useRouter();
  const C = useColors();
  const S = useMemo(() => makeStyles(C), [C]);
  const { isAuthenticated } = useAuth();

  const { t: tl } = useTranslation();
  const [tab, setTab] = useState('Active');
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [tipOrder, setTipOrder]         = useState<Order | null>(null);
  const [reviewOrder, setReviewOrder]   = useState<Order | null>(null);
  const [reportOrder, setReportOrder]   = useState<Order | null>(null);
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set());
  const [reportedIds, setReportedIds] = useState<Set<string>>(new Set());
  const feedback = useFeedback();
  const [befriendingId, setBefriendingId] = useState<string | null>(null);
  const [connectedOrderIds, setConnectedOrderIds] = useState<Set<string>>(new Set());

  const statusConfig = useMemo(() => ({
    pending_payment:   { label: tl('orders.status_pending'),   color: C.bodySoft },
    payment_failed:    { label: tl('orders.status_cancelled'), color: C.errorFg },
    payment_confirmed: { label: tl('orders.status_confirmed'), color: C.ember },
    accepted:          { label: tl('orders.status_accepted'),  color: C.ember },
    preparing:         { label: tl('orders.status_preparing'), color: C.warnFg },
    ready:             { label: tl('orders.status_ready'),     color: C.warnFg },
    out_for_delivery:  { label: tl('orders.status_out'),       color: C.spiceText },
    in_transit:        { label: tl('orders.status_transit'),   color: C.spiceText },
    delivered:         { label: tl('orders.status_delivered'), color: C.successFg },
    completed:         { label: tl('orders.status_delivered'), color: C.successFg },
    cancelled:         { label: tl('orders.status_cancelled'), color: C.errorFg },
    refunded:          { label: tl('orders.status_refunded'),  color: C.infoFg },
  } as Record<string, { label: string; color: string }>), [C, tl]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const data = await ordersApi.list();
      setOrders(data.orders ?? []);
    } catch (e) {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const activeOrders = orders.filter(o => ACTIVE_STATUSES.includes(o.status as OrderStatus));
  const pastOrders   = orders.filter(o => !ACTIVE_STATUSES.includes(o.status as OrderStatus));

  // The banner above the list already shows one order — the live one, else the
  // most recent — and taps through to the same tracking screen. Leave it out of
  // the list so the same order is not offered twice, one above the other.
  // payment_failed is deliberately never the banner order: the retry CTA only
  // exists on the card, so promoting one into the banner would hide the single
  // control that can rescue the order.
  const bannerOrder =
    activeOrders.find(o => o.status === 'in_transit' || o.status === 'out_for_delivery') ??
    activeOrders.find(o => o.status !== 'payment_failed');
  const shown = tab === 'Active'
    ? activeOrders.filter(o => o.id !== bannerOrder?.id)
    : pastOrders;

  async function handleBefriend(order: Order) {
    const cookUserId = (order as any).cook_user_id;
    if (!cookUserId) { feedback.warn(i18n.t('orders.not_available'), i18n.t('orders.cook_not_found')); return; }
    const cookName = (order as any).cook_name ?? i18n.t('orders.this_cook');
    feedback.confirm({
      title: i18n.t('orders.connect_title'),
      message: i18n.t('orders.connect_body', { name: cookName }),
      confirmLabel: i18n.t('orders.connect'),
      onConfirm: async () => {
        setBefriendingId(order.id);
        try {
          await connectionsApi.request(cookUserId, order.id);
          setConnectedOrderIds(prev => new Set([...prev, order.id]));
          feedback.success(i18n.t('orders.request_sent'), i18n.t('orders.request_sent_body', { name: cookName }));
        } catch (e: any) {
          const msg = e.error ?? e.message ?? i18n.t('orders.request_failed');
          if (msg.includes('already')) {
            setConnectedOrderIds(prev => new Set([...prev, order.id]));
            feedback.info(i18n.t('orders.already_connected'), msg);
          } else {
            feedback.error(i18n.t('common.error_title'), msg);
          }
        } finally {
          setBefriendingId(null);
        }
      },
    });
  }

  if (!isAuthenticated) {
    return (
      <GuestWall
        icon="bag-outline"
        title={tl('orders.guest_title')}
        subtitle={tl('orders.guest_subtitle')}
      />
    );
  }

  return (
    <View style={S.root}>
      <SafeAreaView>
        <View style={S.topBar}>
          <Text style={S.pageTitle}>{tl('orders.title')}</Text>
        </View>
        <View style={S.tabRow}>
          {TABS.map(t => (
            <TouchableOpacity
              key={t}
              onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setTab(t); }}
              style={[S.tab, tab === t && S.tabActive]}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === t }}
            >
              <Text style={[S.tabLabel, tab === t && S.tabLabelActive]}>
                {t === 'Active'
                  ? (activeOrders.length > 0 ? `${tl('orders.active')} (${activeOrders.length})` : tl('orders.active'))
                  : tl('orders.past')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </SafeAreaView>

      {!loading && bannerOrder && (
        <View style={{ paddingHorizontal: Spacing.lg, paddingTop: 12 }}>
          <ActiveOrderBanner
            top={bannerOrder}
            moreCount={activeOrders.length - 1}
            onPress={id => router.push(`/tracking/${id}` as any)}
          />
        </View>
      )}

      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ padding: Spacing.lg, gap: 12, paddingTop: 12 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={C.spice} />
        }
      >
        {loading ? (
          <>
            <SkeletonOrderCard />
            <SkeletonOrderCard />
            <SkeletonOrderCard />
          </>
        ) : (tab === 'Active' ? activeOrders.length === 0 : shown.length === 0) ? (
          <View style={S.emptyState}>
            <Ionicons name="bag-outline" size={40} color={C.stone} />
            <Text style={S.emptyText}>{tab === 'Active' ? tl('orders.no_active') : tl('orders.no_past')}</Text>
            <Text style={S.emptySub}>
              {tab === 'Active' ? tl('orders.active_hint') : tl('orders.past_hint')}
            </Text>
            <TouchableOpacity onPress={() => router.replace('/(customer)')} style={S.browseBtn}>
              <Text style={S.browseBtnText}>{tl('orders.browse')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          shown.map(order => {
            const cfg         = statusConfig[order.status] ?? { label: order.status, color: C.bodySoft };
            const isTraceable = ACTIVE_STATUSES.includes(order.status as OrderStatus);
            const isCompleted = order.status === 'delivered' || order.status === 'completed';
            const isCancelled = order.status === 'cancelled' || order.status === 'refunded';
            const items       = (order as any).items ?? [];
            const dishSummary = items.map((i: any) => i.dish_title ?? i.menu_item_title ?? '').filter(Boolean).join(', ') || order.item_title;
            const cookName    = items[0]?.cook_name ?? (order as any).cook_name ?? i18n.t('orders.your_cook');
            const hasCookUser = !!(order as any).cook_user_id;
            const alreadyConnected = connectedOrderIds.has(order.id);

            return (
              <TouchableOpacity
                key={order.id}
                onPress={() => isTraceable && router.push(`/tracking/${order.id}`)}
                activeOpacity={isTraceable ? 0.8 : 1}
                style={S.card}
                accessibilityLabel={`Order from ${cookName}, ${cfg.label}`}
              >
                {/* Card top row */}
                <View style={S.cardTop}>
                  <View style={[S.statusDot, { backgroundColor: cfg.color }]} />
                  <Text style={[S.statusLabel, { color: cfg.color }]}>{cfg.label}</Text>
                  <Text style={S.dateText}>{fmtDate(order.created_at)}</Text>
                </View>

                <Text style={S.cookName}>{cookName}</Text>
                {dishSummary ? <Text style={S.dishName} numberOfLines={2}>{dishSummary}</Text> : null}

                {/* Ref + amount row */}
                <View style={S.cardBottom}>
                  <Text style={S.refText}>{shortOrderRef(order.id)}</Text>
                  <Text style={S.totalText}>{fmtMoney(order.total_amount, order.currency_code)}</Text>
                </View>

                {/* Track CTA */}
                {isTraceable && (
                  <View style={S.trackCta}>
                    <Ionicons name="navigate-outline" size={14} color={C.spice} />
                    <Text style={S.trackCtaText}>
                      {order.status === 'in_transit' || order.status === 'out_for_delivery'
                        ? 'Track live'
                        : 'View order status'}
                    </Text>
                    <Ionicons name="chevron-forward" size={14} color={C.spice} />
                  </View>
                )}

                {/* Payment failed — retry CTA */}
                {order.status === 'payment_failed' && (
                  <View style={S.actionRow}>
                    <TouchableOpacity
                      style={[S.actionBtn, { borderColor: C.errorFg + '60' }]}
                      onPress={() => {
                        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                        const cookId = (order as any).cook_id;
                        if (cookId) {
                          router.push(`/cook/${cookId}` as any);
                        } else {
                          router.replace('/(customer)' as any);
                        }
                      }}
                      accessibilityLabel={i18n.t('orders.retry_a11y')}
                      accessibilityRole="button"
                    >
                      <Ionicons name="refresh-circle-outline" size={14} color={C.errorFg} />
                      <Text style={[S.actionBtnText, { color: C.errorFg }]}>{tl('orders.retry')}</Text>
                    </TouchableOpacity>
                  </View>
                )}

                {/* Dispute countdown — delivered orders within the 30-min window */}
                {order.status === 'delivered' && !!(order as any).dispute_window_closes_at && (
                  <DisputeWindowBanner
                    closesAt={(order as any).dispute_window_closes_at}
                    onDispute={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                      setReportOrder(order);
                    }}
                  />
                )}

                {/* Past order actions */}
                {isCompleted && (
                  <View style={S.actionRow}>
                    {/* Reorder — goes to cook profile */}
                    <TouchableOpacity
                      style={[S.actionBtn, { borderColor: C.spice + '60' }]}
                      onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); router.push(`/cook/${order.cook_id}` as any); }}
                      accessibilityLabel={i18n.t('orders.order_again_a11y')}
                      accessibilityRole="button"
                    >
                      <Ionicons name="repeat-outline" size={14} color={C.spice} />
                      <Text style={[S.actionBtnText, { color: C.spiceText }]}>{tl('orders.order_again')}</Text>
                    </TouchableOpacity>

                    <View style={S.actionRight}>
                      {/* Connect with cook */}
                      {hasCookUser && !alreadyConnected && (
                        <TouchableOpacity
                          style={[S.iconBtn, befriendingId === order.id && { opacity: 0.5 }]}
                          onPress={() => handleBefriend(order)}
                          disabled={befriendingId === order.id}
                          accessibilityLabel={i18n.t('orders.connect_title')}
                          accessibilityRole="button"
                        >
                          {befriendingId === order.id
                            ? <ActivityIndicator size={12} color={C.spice} />
                            : <Ionicons name="person-add-outline" size={13} color={C.spice} />}
                          <Text style={S.iconBtnText}>{tl('orders.connect')}</Text>
                        </TouchableOpacity>
                      )}
                      {alreadyConnected && (
                        <View style={S.connectedBadge}>
                          <Ionicons name="checkmark-circle" size={13} color={C.successFg} />
                          <Text style={[S.iconBtnText, { color: C.successFg }]}>{tl('orders.connected')}</Text>
                        </View>
                      )}
                      {/* Tip + Rate */}
                      {!reviewedIds.has(order.id) && (
                        <TouchableOpacity
                          style={S.iconBtn}
                          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setTipOrder(order); }}
                          accessibilityLabel={i18n.t('orders.rate_a11y')}
                          accessibilityRole="button"
                        >
                          <Ionicons name="star-outline" size={13} color={C.spice} />
                          <Text style={S.iconBtnText}>{tl('orders.rate')}</Text>
                        </TouchableOpacity>
                      )}
                      {/* Report issue */}
                      {!reportedIds.has(order.id) && (
                        <TouchableOpacity
                          style={S.iconBtn}
                          onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setReportOrder(order); }}
                          accessibilityLabel={i18n.t('orders.report_a11y')}
                          accessibilityRole="button"
                        >
                          <Ionicons name="flag-outline" size={13} color={C.bodySoft} />
                          <Text style={[S.iconBtnText, { color: C.bodySoft }]}>{tl('orders.issue')}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                )}

                {/* Support prompt for cancelled/refunded */}
                {isCancelled && (
                  <TouchableOpacity
                    style={[S.cancelledNote, { backgroundColor: C.errorBg }]}
                    onPress={() => order.status !== 'refunded' && Linking.openURL(SUPPORT_WHATSAPP_URL)}
                    activeOpacity={order.status === 'refunded' ? 1 : 0.7}
                  >
                    <Ionicons name="information-circle-outline" size={14} color={C.errorFg} />
                    <Text style={[S.cancelledNoteText, { color: C.errorFg }]}>
                      {order.status === 'refunded'
                        ? 'Refund initiated — allow 3–5 business days.'
                        : 'Order cancelled. Tap to contact us on WhatsApp.'}
                    </Text>
                  </TouchableOpacity>
                )}
              </TouchableOpacity>
            );
          })
        )}
      </ScrollView>

      {/* Modals */}
      {tipOrder && (
        <TipModal
          order={tipOrder}
          onClose={() => setTipOrder(null)}
          onDone={() => { const o = tipOrder; setTipOrder(null); setReviewOrder(o); }}
        />
      )}
      {reviewOrder && (
        <ReviewModal
          order={reviewOrder}
          onClose={() => setReviewOrder(null)}
          onSubmitted={() => { setReviewedIds(prev => new Set([...prev, reviewOrder.id])); setReviewOrder(null); }}
        />
      )}
      {reportOrder && (
        <ReportIssueModal
          order={reportOrder}
          onClose={() => setReportOrder(null)}
          onSubmitted={() => { setReportedIds(prev => new Set([...prev, reportOrder.id])); setReportOrder(null); }}
        />
      )}
    </View>
  );
}

function makeStyles(C: ReturnType<typeof useColors>) {
  return StyleSheet.create({
    root:     { flex: 1, backgroundColor: C.bg },
    topBar:   { paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 12 },
    pageTitle:{ fontFamily: Fonts.serif, fontSize: 26, color: C.textInk },

    activeBanner: { flexDirection: 'row', alignItems: 'center', gap: 14, borderRadius: Radius.lg,
      padding: 16, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card, marginBottom: 4 },
    liveDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.spice },
    bannerStatus: { fontFamily: Fonts.sansMedium, fontSize: 13 },
    bannerCook: { fontFamily: Fonts.sans, fontSize: 12, lineHeight: 17 },
    bannerMore: { fontFamily: Fonts.sans, fontSize: 11, textTransform: 'uppercase', letterSpacing: 0.4 },
    bannerTrackBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 14, paddingVertical: 9, borderRadius: Radius.md },
    bannerTrackText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: '#FFFFFF' },

    tabRow: { flexDirection: 'row', paddingHorizontal: Spacing.lg, gap: 4, paddingBottom: 4, borderBottomWidth: 0.5, borderBottomColor: C.borderWarm },
    tab:    { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 40 },
    tabActive: { backgroundColor: C.bgCard, borderWidth: 0.5, borderColor: C.borderWarm },
    tabLabel:  { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.bodySoft },
    tabLabelActive: { color: C.textInk },

    card: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: 16, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card, gap: 6 },
    cardTop: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 },
    statusDot: { width: 8, height: 8, borderRadius: 4 },
    statusLabel: { fontFamily: Fonts.sansMedium, fontSize: 12, flex: 1 },
    dateText: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft },
    cookName: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    dishName: { fontFamily: Fonts.sans, fontSize: 13, color: C.body, lineHeight: 18 },
    cardBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 4 },
    refText: { fontFamily: Fonts.sans, fontSize: 11, color: C.caps, letterSpacing: 0.3 },
    totalText: { fontFamily: Fonts.serif, fontSize: 16, color: C.spiceText },

    trackCta: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingTop: 10, borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 4 },
    trackCtaText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.spiceText, flex: 1 },

    actionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingTop: 10, borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 4 },
    actionRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    actionBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 40, borderWidth: 1 },
    actionBtnText: { fontFamily: Fonts.sansMedium, fontSize: 13 },
    iconBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 40, backgroundColor: C.bgCook, borderWidth: 1, borderColor: C.borderWarm },
    iconBtnText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.spiceText },
    connectedBadge: { flexDirection: 'row', alignItems: 'center', gap: 4 },

    cancelledNote: { flexDirection: 'row', alignItems: 'flex-start', gap: 7, borderRadius: Radius.md, padding: 10, marginTop: 4 },
    cancelledNoteText: { fontFamily: Fonts.sans, fontSize: 12, flex: 1, lineHeight: 17 },

    disputeBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: Radius.md, padding: 10, marginTop: 4 },
    disputeText: { fontFamily: Fonts.sans, fontSize: 12, flex: 1, lineHeight: 17 },
    disputeCta: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 40 },
    disputeCtaText: { fontFamily: Fonts.sansMedium, fontSize: 11, color: '#fff' },

    emptyState: { alignItems: 'center', paddingTop: 60, gap: 10 },
    emptyText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk },
    emptySub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center', lineHeight: 20, paddingHorizontal: Spacing.lg },
    browseBtn: { marginTop: 10, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 40, borderWidth: 1, borderColor: C.spice },
    browseBtnText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.spiceText },

    // Shared modal styles
    modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    modalSheet: { backgroundColor: C.bgCard, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: Spacing.lg, gap: 14, paddingBottom: 40 },
    modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderWarm, alignSelf: 'center', marginBottom: 4 },
    modalTitle: { fontFamily: Fonts.serif, fontSize: 22, color: C.textInk },
    modalSub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, marginTop: -6 },

    tipGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    tipChip: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 40, borderWidth: 1.5, borderColor: C.borderWarm, backgroundColor: C.bg },
    tipChipText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    tipInput: { backgroundColor: C.bg, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, padding: 12, fontFamily: Fonts.sans, fontSize: 14, color: C.textInk },

    starsRow: { flexDirection: 'row', justifyContent: 'center', gap: 8, paddingVertical: 8 },
    starBtn: { padding: 4 },
    inputLabel: { fontFamily: Fonts.sansMedium, fontSize: 11, color: C.caps, textTransform: 'uppercase', letterSpacing: 0.5 },
    reviewTextInput: { backgroundColor: C.bg, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, padding: 12, fontFamily: Fonts.sans, fontSize: 14, color: C.textInk, minHeight: 80, textAlignVertical: 'top' },

    reasonList: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    reasonChip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 40, borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bg },
    reasonChipText: { fontFamily: Fonts.sans, fontSize: 13, color: C.body },

    infoBanner: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, borderRadius: Radius.md, padding: 12 },
    infoBannerText: { fontFamily: Fonts.sans, fontSize: 13, flex: 1, lineHeight: 18 },

    primaryBtn: { backgroundColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    primaryBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.white },
    destructiveBtn: { backgroundColor: C.errorFg, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
    ghostBtn: { alignItems: 'center', paddingVertical: 10 },
    ghostBtnText: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft },
  });
}
