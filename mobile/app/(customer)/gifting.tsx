import i18n from 'i18next';
import React, { useState, useMemo } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, StyleSheet,
  TextInput, ActivityIndicator, KeyboardAvoidingView, Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import GatewayWebView from '../../src/components/GatewayWebView';
import {
  addPending, completePending, markInFlight, clearInFlight, isUnpaidError, type PendingPurchase,
} from '../../src/utils/pendingPurchases';
import { giftingApi } from '../../src/api/gifting';
import { paymentsApi } from '../../src/api/payments';
import { useAuth } from '../../src/context/AuthContext';
import { Fonts, Spacing, Radius, Shadow } from '../../src/constants/theme';
import { useColors, type AppColors } from '../../src/context/ThemeContext';
import { useFeedback } from '../../src/components/feedback';
import MealPlanBuilder from '../../src/components/mealPlans/MealPlanBuilder';
import MyMealPlans from '../../src/components/mealPlans/MyMealPlans';
import { useCurrency } from '../../src/hooks/useCurrency';
import { fmtCurrency as formatMoney } from '../../src/utils/format';
import { fmtMoney, presetAmounts, usdEquivalent, parseAmountInput } from '../../src/utils/fx';
import { useTranslation } from 'react-i18next';
import { uiLocale } from '../../src/i18n/locale';

type Tab = 'cards' | 'subscribe' | 'myplans' | 'redeem';

const FLUTTERWAVE_PK = process.env.EXPO_PUBLIC_FLUTTERWAVE_PK ?? 'FLWPUBK_TEST-XXXX';

// ─── Root ─────────────────────────────────────────────────────────────────────

export default function GiftingScreen() {
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const { t } = useTranslation();
  const [tab, setTab] = useState<Tab>('cards');

  const TABS: { id: Tab; label: string }[] = [
    { id: 'cards',     label: t('gifting.tab_gift_cards') },
    { id: 'subscribe', label: t('gifting.tab_meal_plans') },
    { id: 'myplans',   label: t('gifting.tab_my_plans') },
    { id: 'redeem',    label: t('gifting.tab_redeem_code') },
  ];

  return (
    <View style={styles.root}>
      <SafeAreaView edges={['top']} style={{ backgroundColor: C.bg }}>
        <View style={styles.topBar}>
          <Text style={styles.pageTitle}>{t('gifting.title')}</Text>
          <Text style={styles.pageSub}>{t('gifting.subtitle')}</Text>
        </View>
      </SafeAreaView>

      <View style={styles.tabRow}>
        {TABS.map(t => (
          <TouchableOpacity key={t.id} onPress={() => setTab(t.id)}
            style={[styles.tab, tab === t.id && styles.tabActive]}>
            <Text style={[styles.tabText, tab === t.id && styles.tabTextActive]}>{t.label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {tab === 'cards'     && <BuyTab />}
      {tab === 'subscribe' && <MealPlanBuilder onViewPlans={() => setTab('myplans')} />}
      {tab === 'myplans'   && <MyMealPlans onBuild={() => setTab('subscribe')} />}
      {tab === 'redeem'    && <RedeemTab />}
    </View>
  );
}

// ─── Gift card tab ────────────────────────────────────────────────────────────

function BuyTab() {
  const { t } = useTranslation();
  const { currency } = useCurrency();
  // A card is bought and charged in the buyer's own currency, so its amounts are labelled in it.
  const fmtCurrency = (n: number) => formatMoney(n, currency.code);
  const AMOUNTS = presetAmounts(currency.code);
  // About one US dollar. The old floor of 500 was naira-sized and meant €500 for a German.
  const MIN_CARD = usdEquivalent(1, currency.code) ?? AMOUNTS[0] / 10;
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [amount, setAmount] = useState<number | null>(null);
  const [customAmount, setCustomAmount] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<{ code: string; amount: number } | null>(null);
  const [txRef, setTxRef] = useState<string | null>(null);
  const [paymentLink, setPaymentLink] = useState<string | null>(null);
  const [showFW, setShowFW] = useState(false);
  const [pending, setPendingCard] = useState<PendingPurchase | null>(null);
  const feedback = useFeedback();
  const { user } = useAuth();

  const selectedAmount = amount ?? (customAmount ? parseAmountInput(customAmount, currency.code) : null);

  // A card is real wallet money, so it is paid for first (same checkout as a
  // wallet top-up); the server mints it only against that verified payment.
  async function handlePurchase() {
    if (!selectedAmount || selectedAmount < MIN_CARD) {
      feedback.warn(t('gifting.amount_required'), t('gifting.minimum_value', { amount: fmtCurrency(MIN_CARD) }));
      return;
    }
    setLoading(true);
    try {
      const res = await paymentsApi.initiate({
        amount: selectedAmount,
        currency: currency.code,
        redirect_url: 'foodsbyme://payment-complete',
        meta: { purpose: 'gift_card', user_id: user?.id },
      });
      setTxRef(res.tx_ref);
      const p: PendingPurchase = {
        ref: res.tx_ref, kind: 'gift_card', createdAt: Date.now(), expectedAmount: selectedAmount,
        payload: {
          denomination: selectedAmount,
          recipient_phone: recipientPhone || undefined,
          gift_message: message || undefined,
          currency: currency.code,
        },
      };
      if (res.dev_mode) {
        await mintCard(p, false);
        return;
      }
      // Kept until the card exists, so a closed app still gets its card.
      await addPending(p);
      markInFlight(res.tx_ref);
      setPendingCard(p);
      // Bachs takes the charge on its hosted page; Flutterwave uses the inline form.
      setPaymentLink(res.provider === 'bachs' ? res.payment_link : null);
      setShowFW(true);
    } catch (e: any) {
      feedback.error(t('checkout.payment_failed_title'), e?.message ?? t('checkout.start_failed'));
    } finally {
      setLoading(false);
    }
  }

  async function mintCard(p: PendingPurchase, verify: boolean, transactionId?: string) {
    setLoading(true);
    try {
      const { data: gift_card } = await completePending(p, { verify, transactionId });
      setPendingCard(null);
      setDone({ code: gift_card.code, amount: gift_card.denomination });
    } catch (e: any) {
      if (isUnpaidError(e)) feedback.error(t('checkout.not_paid_title'), t('checkout.not_paid_body'));
      else feedback.warn(t('checkout.finishing_title'), t('checkout.finishing_body'));
    } finally {
      setLoading(false);
    }
  }

  function handleFWMessage(event: any) {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.status === 'successful' || data.event === 'payment.completed') {
        setShowFW(false);
        if (pending) mintCard(pending, true, data.transaction_id);
      } else if (data.status === 'cancelled' || data.event === 'modal.closed') {
        setShowFW(false);
        if (txRef) clearInFlight(txRef);
      }
    } catch {}
  }

  // All user data is JSON-serialized to prevent injection.
  const fwHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#FFFFFF;display:flex;align-items:center;justify-content:center;height:100vh;">
<script src="https://checkout.flutterwave.com/v3.js"></script>
<script>
  window.onload=function(){FlutterwaveCheckout({
    public_key:${JSON.stringify(FLUTTERWAVE_PK)},tx_ref:${JSON.stringify(txRef ?? '')},
    amount:${Number(selectedAmount ?? 0)},currency:${JSON.stringify(currency.code)},
    customer:${JSON.stringify({ email: user?.email ?? 'customer@foodsbyme.com', name: user?.full_name ?? 'Customer', phone_number: user?.phone ?? '' })},
    customizations:${JSON.stringify({ title: i18n.t('payments.gift_card_title'), description: i18n.t('payments.gift_card'), logo: 'https://foodsbyme.com/icon.png' })},
    meta:${JSON.stringify({ user_id: user?.id ?? null, purpose: 'gift_card' })},
    callback:function(d){window.ReactNativeWebView.postMessage(JSON.stringify({status:d.status,event:"payment.completed",transaction_id:d.transaction_id}));},
    onclose:function(){window.ReactNativeWebView.postMessage(JSON.stringify({event:"modal.closed",status:"cancelled"}));}
  });};
</script></body></html>`;

  function reset() {
    setDone(null); setAmount(null); setCustomAmount('');
    setRecipientName(''); setRecipientPhone(''); setMessage('');
  }

  if (done) {
    return (
      <View style={styles.successWrap}>
        <View style={styles.successCard}>
          <View style={styles.successIcon}><Ionicons name="gift-outline" size={32} color={C.spice} /></View>
          <Text style={styles.successTitle}>{t('gifting.card_created')}</Text>
          <Text style={styles.successSub}>{t('gifting.share_code')} {recipientName || t('gifting.the_recipient')}</Text>
          <View style={styles.codeBox}><Text style={styles.codeText}>{done.code}</Text></View>
          <Text style={styles.codeValue}>{fmtCurrency(done.amount)} {t('gifting.value')}</Text>
          <TouchableOpacity style={styles.doneBtn} onPress={reset}>
            <Text style={styles.doneBtnText}>{t('gifting.create_another')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={styles.sectionLabel}>{t('gifting.select_amount')}</Text>
        <View style={styles.amountGrid}>
          {AMOUNTS.map(a => (
            <TouchableOpacity key={a} onPress={() => { setAmount(a); setCustomAmount(''); }}
              style={[styles.amountPill, amount === a && styles.amountPillActive]}>
              <Text style={[styles.amountText, amount === a && styles.amountTextActive]}>{fmtCurrency(a)}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <TextInput style={styles.input} placeholder={t('gifting.custom_amount', { symbol: currency.symbol })}
          placeholderTextColor={C.caps} keyboardType="numeric" value={customAmount}
          onChangeText={v => { setCustomAmount(v); setAmount(null); }} />

        <Text style={[styles.sectionLabel, { marginTop: 20 }]}>{t('gifting.recipient_optional')}</Text>
        <TextInput style={styles.input} placeholder={t('gifting.recipient_name')} placeholderTextColor={C.caps}
          value={recipientName} onChangeText={setRecipientName} />
        <TextInput style={styles.input} placeholder={t('gifting.recipient_phone')}
          placeholderTextColor={C.caps} keyboardType="phone-pad" value={recipientPhone} onChangeText={setRecipientPhone} />
        <TextInput style={[styles.input, styles.messageInput]} placeholder={t('gifting.personal_message')}
          placeholderTextColor={C.caps} multiline numberOfLines={3} value={message} onChangeText={setMessage} />

        <TouchableOpacity style={[styles.primaryBtn, (!selectedAmount || selectedAmount < MIN_CARD) && { opacity: 0.45 }]}
          onPress={handlePurchase} disabled={loading || !selectedAmount || selectedAmount < MIN_CARD} activeOpacity={0.85}>
          {loading ? <ActivityIndicator color={C.canvas} /> : (
            <><Ionicons name="gift-outline" size={18} color={C.canvas} />
              <Text style={styles.primaryBtnText}>
                {selectedAmount ? t('gifting.buy_card_amount', { amount: fmtCurrency(selectedAmount) }) : t('gifting.buy_card')}
              </Text></>
          )}
        </TouchableOpacity>
        <Text style={styles.note}>{t('gifting.card_note')}</Text>
      </ScrollView>

      <Modal visible={showFW} animationType="slide" onRequestClose={() => setShowFW(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.borderWarm }}>
            <TouchableOpacity onPress={() => setShowFW(false)}><Ionicons name="close" size={22} color={C.textInk} /></TouchableOpacity>
            <Text style={{ flex: 1, textAlign: 'center', fontFamily: Fonts.sansMedium, fontSize: 16, color: C.textInk }}>{t('checkout.secure_payment')}</Text>
            <View style={{ width: 22 }} />
          </View>
          <GatewayWebView paymentLink={paymentLink} html={fwHtml} onMessage={handleFWMessage} />
        </SafeAreaView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ─── Redeem tab ───────────────────────────────────────────────────────────────

function RedeemTab() {
  const { t } = useTranslation();
  const C = useColors();
  const styles = useMemo(() => makeStyles(C), [C]);
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [redeemed, setRedeemed] = useState<{ amount: number; currency: string } | null>(null);
  const feedback = useFeedback();

  async function handleRedeem() {
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) { feedback.warn(i18n.t('gifting.enter_code_title'), i18n.t('gifting.enter_code_body')); return; }
    setLoading(true);
    try {
      const { credits_added, currency } = await giftingApi.redeemGiftCard(trimmed);
      setRedeemed({ amount: credits_added, currency });
    } catch (e: any) {
      feedback.error(i18n.t('gifting.invalid_code'), e.message ?? i18n.t('gifting.invalid_code_body'));
    } finally {
      setLoading(false);
    }
  }

  if (redeemed) {
    return (
      <View style={styles.successWrap}>
        <View style={styles.successCard}>
          <View style={styles.successIcon}><Ionicons name="checkmark-circle-outline" size={32} color={C.successFg} /></View>
          <Text style={styles.successTitle}>{t('gifting.redeemed')}</Text>
          <Text style={styles.successSub}>{t('gifting.added_to_wallet', { amount: formatMoney(redeemed.amount, redeemed.currency) })}</Text>
          <TouchableOpacity style={styles.doneBtn} onPress={() => { setRedeemed(null); setCode(''); }}>
            <Text style={styles.doneBtnText}>{t('gifting.redeem_another')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Text style={styles.sectionLabel}>{t('gifting.enter_code')}</Text>
        <TextInput style={[styles.input, styles.codeInput]} placeholder={t('gifting.code_placeholder')}
          placeholderTextColor={C.caps} value={code} onChangeText={v => setCode(v.toUpperCase())}
          autoCapitalize="characters" autoCorrect={false} />
        <TouchableOpacity style={[styles.primaryBtn, !code.trim() && { opacity: 0.45 }]}
          onPress={handleRedeem} disabled={loading || !code.trim()} activeOpacity={0.85}>
          {loading ? <ActivityIndicator color={C.canvas} /> : (
            <><Ionicons name="checkmark-circle-outline" size={18} color={C.canvas} />
              <Text style={styles.primaryBtnText}>{t('gifting.redeem_code')}</Text></>
          )}
        </TouchableOpacity>
        <Text style={styles.note}>{t('gifting.redeem_note')}</Text>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

function makeStyles(C: AppColors) { return StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  topBar: { paddingHorizontal: Spacing.lg, paddingTop: 12, paddingBottom: 10 },
  pageTitle: { fontFamily: Fonts.serif, fontSize: 28, color: C.textInk },
  pageSub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, marginTop: 3 },

  tabRow: { flexDirection: 'row', marginHorizontal: Spacing.lg, marginBottom: 16,
    backgroundColor: C.bgCard, borderRadius: Radius.md, borderWidth: 0.5, borderColor: C.borderWarm, overflow: 'hidden' },
  tab: { flex: 1, paddingVertical: 11, alignItems: 'center' },
  tabActive: { backgroundColor: C.ink },
  tabText: { fontFamily: Fonts.sansMedium, fontSize: 12, color: C.body },
  tabTextActive: { color: C.canvas },

  scroll: { padding: Spacing.lg, paddingTop: 4, gap: 10, paddingBottom: 60 },

  sectionLabel: { fontFamily: Fonts.sansMedium, fontSize: 11, color: C.caps, textTransform: 'uppercase', letterSpacing: 0.8, marginBottom: 6 },
  stepTitle: { fontFamily: Fonts.serif, fontSize: 22, color: C.textInk, marginBottom: 2 },
  stepSub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, lineHeight: 19, marginBottom: 6 },

  stepRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 12, paddingHorizontal: Spacing.lg },
  stepDot: { width: 26, height: 26, borderRadius: 13, backgroundColor: C.bgCard, borderWidth: 1.5, borderColor: C.borderWarm, alignItems: 'center', justifyContent: 'center' },
  stepDotActive: { backgroundColor: C.spice, borderColor: C.spice },
  stepDotDone: { backgroundColor: C.ink, borderColor: C.ink },
  stepNum: { fontFamily: Fonts.sansMedium, fontSize: 11, color: C.bodySoft },
  stepLine: { width: 32, height: 1.5, backgroundColor: C.borderWarm, marginHorizontal: 3 },
  stepLineDone: { backgroundColor: C.ink },

  typeCard: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: Radius.lg,
    borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bg },
  typeCardActive: { backgroundColor: C.ink, borderColor: C.ink },
  typeIcon: { width: 40, height: 40, borderRadius: 12, backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center' },
  typeLabel: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
  typeLabelActive: { color: C.canvas },
  typeDesc: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2, lineHeight: 17 },
  typeDescActive: { color: 'rgba(255, 255, 255,0.65)' },

  planCard: { padding: 16, borderRadius: Radius.lg, borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bgCard, gap: 6 },
  planCardActive: { backgroundColor: C.spice, borderColor: C.spice },
  planCardHighlight: { borderColor: C.spice },
  planBadge: { alignSelf: 'flex-start', backgroundColor: C.honey, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, marginBottom: 4 },
  planBadgeText: { fontFamily: Fonts.sansMedium, fontSize: 10, color: C.spiceText },
  planLabel: { fontFamily: Fonts.serif, fontSize: 18, color: C.textInk },
  planLabelActive: { color: C.canvas },
  planDuration: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2 },
  planDurationActive: { color: 'rgba(255, 255, 255,0.7)' },
  planPrice: { fontFamily: Fonts.serif, fontSize: 20, color: C.spiceText },
  planPriceActive: { color: C.canvas },
  planPerDay: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft },
  planCheckRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4 },

  slotPill: { flex: 1, padding: 10, borderRadius: Radius.md, borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bgCard, alignItems: 'center' },
  slotPillActive: { backgroundColor: C.ink, borderColor: C.ink },
  slotText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk },
  slotTextActive: { color: C.canvas },
  slotTime: { fontFamily: Fonts.sans, fontSize: 10, color: C.bodySoft, marginTop: 2 },

  addOnCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14, borderRadius: Radius.lg,
    borderWidth: 1.5, borderColor: C.borderWarm, backgroundColor: C.bg, borderStyle: 'dashed' },
  addOnCardActive: { backgroundColor: C.ink, borderColor: C.ink, borderStyle: 'solid' },
  addOnIcon: { width: 36, height: 36, borderRadius: 10, backgroundColor: C.healthBg, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  addOnLabel: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
  addOnLabelActive: { color: C.canvas },
  addOnDesc: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, marginTop: 2, lineHeight: 17 },
  addOnDescActive: { color: 'rgba(255, 255, 255,0.65)' },
  addOnCheck: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: C.borderWarm, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  addOnCheckActive: { backgroundColor: C.successFg, borderColor: C.successFg },

  totalRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 10,
    borderTopWidth: 0.5, borderTopColor: C.borderWarm, marginTop: 4 },
  totalLabel: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.bodySoft },
  totalPrice: { fontFamily: Fonts.serif, fontSize: 22, color: C.spiceText },

  summaryCard: { backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: 16, borderWidth: 0.5, borderColor: C.borderWarm },
  summaryDivider: { height: 0.5, backgroundColor: C.borderWarm },

  infoChip: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, padding: 12, borderRadius: Radius.md, borderWidth: 0.5 },
  infoChipText: { fontFamily: Fonts.sans, fontSize: 12, color: C.body, flex: 1, lineHeight: 17 },

  amountGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  amountPill: { paddingHorizontal: 16, paddingVertical: 10, borderRadius: 40, backgroundColor: C.bgCard, borderWidth: 0.5, borderColor: C.borderWarm },
  amountPillActive: { backgroundColor: C.ink, borderColor: 'transparent' },
  amountText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.body },
  amountTextActive: { color: C.canvas },

  input: { backgroundColor: C.bgCard, borderWidth: 0.5, borderColor: C.borderWarm, borderRadius: Radius.md,
    paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 15, color: C.textInk },
  messageInput: { minHeight: 88, textAlignVertical: 'top' },
  codeInput: { fontFamily: Fonts.sansMedium, fontSize: 18, letterSpacing: 2, textAlign: 'center' },

  primaryBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: C.spice, borderRadius: Radius.lg, paddingVertical: 16 },
  primaryBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
  backBtn: { width: 50, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bgCard,
    borderRadius: Radius.lg, borderWidth: 0.5, borderColor: C.borderWarm },

  actionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 40, borderWidth: 1, borderColor: C.borderWarm },
  actionBtnText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.body },
  iconBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center',
    borderRadius: 18, borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bgCard },

  note: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, textAlign: 'center', lineHeight: 17, marginTop: 4 },

  successWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  successCard: { width: '100%', backgroundColor: C.bgCard, borderRadius: Radius.lg, padding: 28,
    alignItems: 'center', gap: 10, borderWidth: 0.5, borderColor: C.borderWarm, ...Shadow.lift },
  successIcon: { width: 68, height: 68, borderRadius: 34, backgroundColor: C.bgCook, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
  successTitle: { fontFamily: Fonts.serif, fontSize: 24, color: C.textInk },
  successSub: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft, textAlign: 'center', lineHeight: 20 },
  codeBox: { backgroundColor: C.bgCook, borderRadius: Radius.md, paddingHorizontal: 20, paddingVertical: 12, marginVertical: 4 },
  codeText: { fontFamily: Fonts.sansMedium, fontSize: 20, color: C.textInk, letterSpacing: 3 },
  codeValue: { fontFamily: Fonts.serif, fontSize: 16, color: C.spiceText },
  doneBtn: { marginTop: 8, paddingVertical: 12, paddingHorizontal: 28, backgroundColor: C.ink, borderRadius: Radius.lg },
  doneBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.canvas },

  cancelBtn: { alignItems: 'center', paddingVertical: 8 },
  cancelBtnText: { fontFamily: Fonts.sans, fontSize: 14, color: C.bodySoft },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  modalSheet: { backgroundColor: C.bgCard, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: Spacing.lg, gap: 12, paddingBottom: 36 },
  modalHandle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.borderWarm, alignSelf: 'center', marginBottom: 4 },
  modalTitle: { fontFamily: Fonts.serif, fontSize: 20, color: C.textInk },
  modalSub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, lineHeight: 18, marginTop: -6 },
}); }
