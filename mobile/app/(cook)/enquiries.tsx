import React, { useState, useCallback, useEffect, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  ActivityIndicator, RefreshControl, TextInput, Modal, Share,
} from 'react-native';
import SheetOverlay from '../../src/components/ui/SheetOverlay';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../src/context/AuthContext';
import { privateChefApi, type PrivateChefBooking } from '../../src/api/privateChef';
import { customRequestsApi, type CustomRequest } from '../../src/api/customRequests';
import { bulkRequestsApi, type BulkRequest } from '../../src/api/bulkRequests';
import { Fonts, Spacing, Radius, Shadow } from '../../src/constants/theme';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { useFeedback } from '../../src/components/feedback';
import { Bone } from '../../src/components/ui/Skeleton';
import { useCookCurrency } from '../../src/context/CurrencyContext';
import { fmtCurrency, currencySymbol } from '../../src/utils/format';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../../src/i18n/locale';
import { eventTypeLabel } from '../../src/utils/eventTypes';

type Tab = 'Private Chef' | 'Custom' | 'Bulk';
const TABS: Tab[] = ['Private Chef', 'Custom', 'Bulk'];

function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString(uiLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
}

function StatusPill({ status }: { status: string }) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();
  const STATUS_CFG = useMemo(() => ({
    enquiry:      { label: t('cook_enquiries.status_enquiry'),      bg: C.warnBg,    fg: C.warnFg },
    pending:      { label: t('cook_enquiries.status_pending'),      bg: C.warnBg,    fg: C.warnFg },
    quoted:       { label: t('cook_enquiries.status_quoted'),       bg: C.infoBg,    fg: C.infoFg },
    accepted:     { label: t('cook_enquiries.status_accepted'),     bg: C.successBg, fg: C.successFg },
    declined:     { label: t('cook_enquiries.status_declined'),     bg: C.errorBg,   fg: C.errorFg },
    deposit_paid: { label: t('cook_enquiries.status_deposit_paid'), bg: C.successBg, fg: C.successFg },
    confirmed:    { label: t('cook_enquiries.status_confirmed'),    bg: C.successBg, fg: C.successFg },
    completed:    { label: t('cook_enquiries.status_completed'),    bg: C.cream,     fg: C.bodySoft },
    cancelled:    { label: t('cook_enquiries.status_cancelled'),    bg: C.errorBg,   fg: C.errorFg },
  }), [C, t]);
  const cfg = (STATUS_CFG as any)[status] ?? { label: status, bg: C.cream, fg: C.bodySoft };
  return (
    <View style={[styles.statusPill, { backgroundColor: cfg.bg }]}>
      <Text style={[styles.statusText, { color: cfg.fg }]}>{cfg.label}</Text>
    </View>
  );
}

function QuoteModal({
  visible, onClose, onSubmit, title,
}: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (amount: number, message: string, deposit?: number) => void;
  title: string;
}) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [message, setMessage] = useState('');
  const [deposit, setDeposit] = useState('50');
  const feedback = useFeedback();
  const symbol = currencySymbol(useCookCurrency());
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit() {
    const amountNum = parseFloat(amount.replace(/,/g, ''));
    if (!amountNum || amountNum <= 0) { feedback.warn(t('cook_enquiries.required'), t('cook_enquiries.enter_valid_amount')); return; }
    setSubmitting(true);
    try { await onSubmit(amountNum, message, parseFloat(deposit) || 50); }
    finally { setSubmitting(false); }
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <SheetOverlay style={styles.modalOverlay} sheetColor={C.bgCard} sheetPadding={36}>
        <View style={styles.modalSheet}>
          <View style={styles.modalHandle} />
          <Text style={styles.modalTitle}>{t('cook_enquiries.for')} {title}</Text>

          <Text style={styles.inputLabel}>{t('cook_enquiries.amount')} ({symbol})</Text>
          <TextInput
            style={styles.input}
            keyboardType="numeric"
            placeholder={t('cook_enquiries.amount_placeholder')}
            value={amount}
            onChangeText={setAmount}
            placeholderTextColor={C.stone}
          />

          <Text style={styles.inputLabel}>{t('cook_enquiries.deposit_pct')}</Text>
          <TextInput
            style={styles.input}
            keyboardType="numeric"
            placeholder="50"
            value={deposit}
            onChangeText={setDeposit}
            placeholderTextColor={C.stone}
          />

          <Text style={styles.inputLabel}>{t('cook_enquiries.message')}</Text>
          <TextInput
            style={[styles.input, styles.inputMulti]}
            multiline
            placeholder={t('cook_enquiries.message_hint')}
            value={message}
            onChangeText={setMessage}
            placeholderTextColor={C.stone}
          />

          <TouchableOpacity style={[styles.submitBtn, submitting && { opacity: 0.6 }]} onPress={handleSubmit} disabled={submitting}>
            {submitting
              ? <ActivityIndicator color={C.canvas} />
              : <Text style={styles.submitText}>{t('cook_enquiries.send_quote')}</Text>}
          </TouchableOpacity>
          <TouchableOpacity style={styles.cancelBtn} onPress={onClose}>
            <Text style={styles.cancelText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
        </View>
      </SheetOverlay>
    </Modal>
  );
}

function EmptyState({ type }: { type: string }) {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { user } = useAuth();
  const { t } = useTranslation();
  const shareProfile = async () => {
    try {
      await Share.share({ message: `Book ${user?.full_name ?? 'me'} on FOODSbyme — https://foodsbyme.com/cook/${user?.username ?? ''}` });
    } catch {}
  };
  return (
    <View style={styles.emptyState}>
      <Ionicons name="mail-outline" size={40} color={C.stone} />
      <Text style={styles.emptyText}>{type}</Text>
      <Text style={styles.emptySub}>{t('cook_enquiries.share_hint')}</Text>
      <TouchableOpacity onPress={shareProfile} style={styles.emptyBtn}>
        <Ionicons name="share-outline" size={16} color={C.canvas} />
        <Text style={styles.emptyBtnText}>{t('cook_enquiries.share')}</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function EnquiriesScreen() {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('Private Chef');
  const [chefBookings, setChefBookings] = useState<PrivateChefBooking[]>([]);
  const [customReqs, setCustomReqs] = useState<CustomRequest[]>([]);
  const [bulkReqs, setBulkReqs] = useState<BulkRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const feedback = useFeedback();
  const cookCurrency = useCookCurrency();
  const fmt = (n: number) => fmtCurrency(n, cookCurrency);
  const [quoteTarget, setQuoteTarget] = useState<{ type: Tab; id: string; title: string } | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [chef, custom, bulk] = await Promise.all([
        privateChefApi.list(),
        customRequestsApi.list(),
        bulkRequestsApi.list(),
      ]);
      setChefBookings(chef.bookings ?? []);
      setCustomReqs(custom.requests ?? []);
      setBulkReqs(bulk.requests ?? []);
    } catch (e) {
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function handleQuoteSubmit(amount: number, message: string, deposit?: number) {
    if (!quoteTarget) return;
    try {
      if (quoteTarget.type === 'Private Chef') {
        const depositAmt = Math.round(amount * (deposit ?? 50) / 100);
        const { booking } = await privateChefApi.quote(quoteTarget.id, {
          quote_amount: amount, quote_message: message, deposit_amount: depositAmt,
        });
        setChefBookings(prev => prev.map(b => b.id === booking.id ? booking : b));
      } else if (quoteTarget.type === 'Custom') {
        const { request } = await customRequestsApi.quote(quoteTarget.id, { quote_amount: amount, quote_message: message });
        setCustomReqs(prev => prev.map(r => r.id === request.id ? request : r));
      } else {
        const { request } = await bulkRequestsApi.quote(quoteTarget.id, {
          quote_amount: amount, quote_message: message, deposit_percentage: deposit,
        });
        setBulkReqs(prev => prev.map(r => r.id === request.id ? request : r));
      }
      setQuoteTarget(null);
      feedback.success(t('cook_enquiries.quote_sent'), t('cook_enquiries.quote_sent_body'));
    } catch (e: any) {
      feedback.error(t('common.error'), e.message ?? t('cook_enquiries.quote_send_error'));
    }
  }

  if (loading) {
    return (
      <View style={styles.root}>
        <SafeAreaView style={{ flex: 1, padding: Spacing.lg, gap: 12 }}>
          <Bone width="50%" height={22} radius={6} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Bone width="30%" height={36} radius={20} />
            <Bone width="30%" height={36} radius={20} />
            <Bone width="30%" height={36} radius={20} />
          </View>
          <Bone width="100%" height={100} radius={14} />
          <Bone width="100%" height={100} radius={14} />
          <Bone width="100%" height={100} radius={14} />
        </SafeAreaView>
      </View>
    );
  }

  const newChef = chefBookings.filter(b => b.status === 'enquiry').length;
  const newCustom = customReqs.filter(r => r.status === 'pending').length;
  const newBulk = bulkReqs.filter(r => r.status === 'pending').length;
  const totalNew = newChef + newCustom + newBulk;

  return (
    <View style={styles.root}>
      <SafeAreaView>
        <View style={styles.topBar}>
          <Text style={styles.pageTitle}>{t('cook_enquiries.title')}</Text>
          {totalNew > 0 && (
            <View style={styles.countPill}>
              <Text style={styles.countText}>{t('cook_enquiries.new_count', { count: totalNew })}</Text>
            </View>
          )}
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tabRow}>
          {TABS.map(tabKey => {
            const count = tabKey === 'Private Chef' ? newChef : tabKey === 'Custom' ? newCustom : newBulk;
            const tabLabel = tabKey === 'Private Chef' ? t('cook_enquiries.private_chef')
              : tabKey === 'Custom' ? t('cook_enquiries.custom')
              : t('cook_enquiries.bulk');
            return (
              <TouchableOpacity key={tabKey} onPress={() => setTab(tabKey)} style={[styles.tab, tab === tabKey && styles.tabActive]}>
                <Text style={[styles.tabLabel, tab === tabKey && styles.tabLabelActive]}>
                  {tabLabel}{count > 0 ? ` (${count})` : ''}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </SafeAreaView>

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: Spacing.lg, gap: 12, paddingTop: 12 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={C.spice} />
        }
      >
        {tab === 'Private Chef' && (
          chefBookings.length === 0 ? <EmptyState type={t('cook_enquiries.no_private')} /> :
          chefBookings.map(b => (
            <View key={b.id} style={styles.card}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.customerName}>{b.customer_name ?? t('cook_enquiries.customer_fallback')}</Text>
                  <Text style={styles.meta}>{eventTypeLabel(b.event_type) || t('cook_enquiries.event_fallback')} · {fmtDate(b.event_date)} · {t('cook_enquiries.guests_count', { count: b.guest_count })}</Text>
                </View>
                <StatusPill status={b.status} />
              </View>
              <View style={styles.infoRow}>
                <Ionicons name="location-outline" size={13} color={C.bodySoft} />
                <Text style={styles.infoText} numberOfLines={1}>{b.venue_address}</Text>
              </View>
              {b.description ? (
                <Text style={styles.description} numberOfLines={3}>{b.description}</Text>
              ) : null}
              {b.dietary_requirements ? (
                <View style={styles.dietPill}>
                  <Ionicons name="leaf-outline" size={12} color={C.healthFg} />
                  <Text style={styles.dietText}>{b.dietary_requirements}</Text>
                </View>
              ) : null}
              {b.status === 'enquiry' && (
                <TouchableOpacity
                  style={styles.quoteBtn}
                  onPress={() => setQuoteTarget({ type: 'Private Chef', id: b.id, title: t('cook_enquiries.quote_title_event', { event: eventTypeLabel(b.event_type) || t('cook_enquiries.event_fallback'), customer: b.customer_name ?? t('cook_enquiries.customer_fallback') }) })}
                >
                  <Text style={styles.quoteBtnText}>{t('cook_enquiries.send_quote')}</Text>
                  <Ionicons name="arrow-forward" size={14} color={C.canvas} />
                </TouchableOpacity>
              )}
              {b.status === 'quoted' && b.quote_amount && (
                <View style={styles.quotedBanner}>
                  <Ionicons name="checkmark-circle-outline" size={15} color={C.successFg} />
                  <Text style={styles.quotedText}>{t('cook_enquiries.quoted_awaiting', { amount: fmt(b.quote_amount) })}</Text>
                </View>
              )}
            </View>
          ))
        )}

        {tab === 'Custom' && (
          customReqs.length === 0 ? <EmptyState type={t('cook_enquiries.no_custom')} /> :
          customReqs.map(r => (
            <View key={r.id} style={styles.card}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.customerName}>{r.customer_name ?? t('cook_enquiries.customer_fallback')}</Text>
                  {r.preferred_date && <Text style={styles.meta}>{t('cook_enquiries.for_date', { date: fmtDate(r.preferred_date) })}{r.serving_count ? ` · ${t('cook_enquiries.servings_count', { count: r.serving_count })}` : ''}</Text>}
                </View>
                <StatusPill status={r.status} />
              </View>
              <Text style={styles.description} numberOfLines={4}>{r.description}</Text>
              {r.budget_range && (
                <View style={styles.budgetPill}>
                  <Ionicons name="cash-outline" size={12} color={C.spice} />
                  <Text style={styles.budgetText}>{t('cook_enquiries.budget')} {r.budget_range}</Text>
                </View>
              )}
              {r.status === 'pending' && (
                <TouchableOpacity
                  style={styles.quoteBtn}
                  onPress={() => setQuoteTarget({ type: 'Custom', id: r.id, title: t('cook_enquiries.quote_title_custom', { customer: r.customer_name ?? t('cook_enquiries.customer_fallback') }) })}
                >
                  <Text style={styles.quoteBtnText}>{t('cook_enquiries.send_quote')}</Text>
                  <Ionicons name="arrow-forward" size={14} color={C.canvas} />
                </TouchableOpacity>
              )}
              {r.status === 'quoted' && r.quote_amount && (
                <View style={styles.quotedBanner}>
                  <Ionicons name="checkmark-circle-outline" size={15} color={C.successFg} />
                  <Text style={styles.quotedText}>{t('cook_enquiries.quoted_awaiting', { amount: fmt(r.quote_amount) })}</Text>
                </View>
              )}
            </View>
          ))
        )}

        {tab === 'Bulk' && (
          bulkReqs.length === 0 ? <EmptyState type={t('cook_enquiries.no_bulk')} /> :
          bulkReqs.map(r => (
            <View key={r.id} style={styles.card}>
              <View style={styles.cardTop}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.customerName}>{r.customer_name ?? t('cook_enquiries.customer_fallback')}</Text>
                  <Text style={styles.meta}>{fmtDate(r.preferred_date)} · {t('cook_enquiries.servings_count', { count: r.serving_count })}</Text>
                </View>
                <StatusPill status={r.status} />
              </View>
              <Text style={styles.description} numberOfLines={4}>{r.description}</Text>
              {r.delivery_address && (
                <View style={styles.infoRow}>
                  <Ionicons name="location-outline" size={13} color={C.bodySoft} />
                  <Text style={styles.infoText} numberOfLines={1}>{r.delivery_address}</Text>
                </View>
              )}
              {r.status === 'pending' && (
                <TouchableOpacity
                  style={styles.quoteBtn}
                  onPress={() => setQuoteTarget({ type: 'Bulk', id: r.id, title: t('cook_enquiries.quote_title_bulk', { customer: r.customer_name ?? t('cook_enquiries.customer_fallback') }) })}
                >
                  <Text style={styles.quoteBtnText}>{t('cook_enquiries.send_quote')}</Text>
                  <Ionicons name="arrow-forward" size={14} color={C.canvas} />
                </TouchableOpacity>
              )}
              {r.status === 'quoted' && r.quote_amount && (
                <View style={styles.quotedBanner}>
                  <Ionicons name="checkmark-circle-outline" size={15} color={C.successFg} />
                  <Text style={styles.quotedText}>{t('cook_enquiries.quoted_deposit', { amount: fmt(r.quote_amount), pct: r.deposit_percentage })}</Text>
                </View>
              )}
            </View>
          ))
        )}
      </ScrollView>

      {quoteTarget && (
        <QuoteModal
          visible
          title={quoteTarget.title}
          onClose={() => setQuoteTarget(null)}
          onSubmit={handleQuoteSubmit}
        />
      )}
    </View>
  );
}

function makeStyles(C: AppColors) { return StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  topBar: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: Spacing.lg, paddingTop: 16, paddingBottom: 8 },
  pageTitle: { fontFamily: Fonts.serif, fontSize: 26, color: C.textInk, flex: 1 },
  countPill: { backgroundColor: C.spice, paddingHorizontal: 10, paddingVertical: 4, borderRadius: 40 },
  countText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.canvas },

  tabRow: { paddingHorizontal: Spacing.lg, gap: 6, paddingBottom: 8 },
  tab: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 40, borderWidth: 0.5, borderColor: C.borderWarm },
  tabActive: { backgroundColor: C.ink, borderColor: C.ink },
  tabLabel: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.bodySoft },
  tabLabelActive: { color: C.canvas },

  card: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: 14, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.card, gap: 8 },
  cardTop: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  customerName: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk },
  meta: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2 },
  statusPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 40 },
  statusText: { fontFamily: Fonts.sansMedium, fontSize: 11 },
  infoRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  infoText: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, flex: 1 },
  description: { fontFamily: Fonts.sans, fontSize: 13, color: C.body, lineHeight: 19 },
  dietPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: C.healthBg, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 40, alignSelf: 'flex-start' },
  dietText: { fontFamily: Fonts.sans, fontSize: 11, color: C.healthFg },
  budgetPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: C.cream, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 40, alignSelf: 'flex-start' },
  budgetText: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft },

  quoteBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: C.ink, borderRadius: Radius.md, paddingVertical: 11, marginTop: 2 },
  quoteBtnText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.canvas },
  quotedBanner: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: C.successBg, borderRadius: Radius.sm, paddingHorizontal: 12, paddingVertical: 8 },
  quotedText: { fontFamily: Fonts.sans, fontSize: 12, color: C.successFg },

  emptyState: { alignItems: 'center', paddingTop: 60, gap: 10, paddingHorizontal: Spacing.lg },
  emptyText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk },
  emptySub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, textAlign: 'center', lineHeight: 20 },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 40, backgroundColor: C.spice },
  emptyBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.canvas },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: C.bgCard, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: Spacing.lg, gap: 12, paddingBottom: 36 },
  modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderWarm, alignSelf: 'center', marginBottom: 4 },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 18, color: C.textInk },
  inputLabel: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.caps, textTransform: 'uppercase', letterSpacing: 0.5 },
  input: { backgroundColor: C.bg, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 14, color: C.textInk },
  inputMulti: { minHeight: 80, textAlignVertical: 'top' },
  submitBtn: { backgroundColor: C.spice, borderRadius: Radius.md, paddingVertical: 14, alignItems: 'center' },
  submitText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
  cancelBtn: { alignItems: 'center', paddingVertical: 10 },
  cancelText: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft },
}); }
