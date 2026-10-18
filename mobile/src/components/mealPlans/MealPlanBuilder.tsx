import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator,
  KeyboardAvoidingView, Modal, StyleSheet,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import {
  mealPlansApi, type CookMealPlan, type MealSlot, type PlanQuote, type QuoteBody, type MealPlanOrder,
} from '../../api/mealPlans';
import { paymentsApi } from '../../api/payments';
import { walletApi } from '../../api/wallet';
import { useAuth } from '../../context/AuthContext';
import { useColors } from '../../context/ThemeContext';
import { useFeedback } from '../feedback';
import GatewayWebView from '../GatewayWebView';
import { Fonts } from '../../constants/theme';
import { fmtCurrency } from '../../utils/format';
import {
  addDays, chainStints, earliestStart, fmtPlanDate, localToday, planEnd, splitForNewStint, stintMinDays,
} from '../../utils/mealPlanStints';
import { makeMealPlanStyles, type MealPlanStyles } from './styles';
import { Stepper, SumRow, useSlotLabel, weekdayName } from './shared';

const FLUTTERWAVE_PK = process.env.EXPO_PUBLIC_FLUTTERWAVE_PK ?? 'FLWPUBK_TEST-XXXX';
const LENGTHS = [7, 14, 30];
const MAX_DAYS = 366;

type Step = 'plan' | 'details' | 'review' | 'done';
interface Stint { key: string; plan: CookMealPlan; days: number; slots: MealSlot[] }

/**
 * Build a meal plan from back-to-back vendor stints, price it live on the server
 * (POST /meal-plans/quote), then pay and book it (POST /meal-plans/purchase).
 * Payment only starts when the server says plans are on sale (`available`), so
 * nobody is charged for a plan that can't be booked.
 */
export default function MealPlanBuilder({ onViewPlans }: { onViewPlans?: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const S = useMemo(() => makeMealPlanStyles(C), [C]);
  const feedback = useFeedback();
  const { user } = useAuth();
  const slotLabel = useSlotLabel();

  const [step, setStep] = useState<Step>('plan');
  const [startDate, setStartDate] = useState(() => earliestStart(48));
  const [totalDays, setTotalDays] = useState(7);
  const [stints, setStints] = useState<Stint[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [quote, setQuote] = useState<PlanQuote | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [available, setAvailable] = useState(false);

  const [forSelf, setForSelf] = useState(true);
  const [name, setName] = useState(user?.full_name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [address, setAddress] = useState('');
  const [prefs, setPrefs] = useState('');

  const [payMethod, setPayMethod] = useState<'card' | 'wallet'>('card');
  const [wallet, setWallet] = useState<{ balance: number; currency: string } | null>(null);
  const [paying, setPaying] = useState(false);
  const [txRef, setTxRef] = useState<string | null>(null);
  const [paymentLink, setPaymentLink] = useState<string | null>(null);
  const [showPay, setShowPay] = useState(false);
  // A payment taken but not yet turned into a plan: retrying reuses it (purchase is idempotent per tx_ref).
  const [pending, setPending] = useState<{ ref: string; method: 'card' | 'wallet'; verify: boolean } | null>(null);
  const [purchaseError, setPurchaseError] = useState<{ stage: 'verify' | 'book'; message: string } | null>(null);
  const [order, setOrder] = useState<MealPlanOrder | null>(null);

  const chained = useMemo(
    () => chainStints(startDate, totalDays, stints.map(s => ({ days: s.days }))),
    [startDate, totalDays, stints],
  );
  const endDate = planEnd(startDate, totalDays);
  const locallyValid = stints.length > 0 && chained.every(c => c.days >= 1) && stints.every(s => s.slots.length > 0);
  const body: QuoteBody | null = useMemo(() => locallyValid ? {
    start_date: startDate,
    end_date: endDate,
    segments: stints.map((s, i) => ({ plan_id: s.plan.id, start_date: chained[i].start_date, end_date: chained[i].end_date, slots: s.slots })),
  } : null, [locallyValid, startDate, endDate, stints, chained]);
  const bodyKey = body ? JSON.stringify(body) : '';

  // Live price, debounced. Every change re-prices on the server, which owns the rules.
  const quoteSeq = useRef(0);
  useEffect(() => {
    setQuote(null);
    setQuoteError(null);
    if (!body) return;
    const seq = ++quoteSeq.current;
    setQuoting(true);
    const timer = setTimeout(async () => {
      try {
        const r = await mealPlansApi.quote(body);
        if (seq !== quoteSeq.current) return;
        setQuote(r.quote);
        setAvailable(r.available);
      } catch (e: any) {
        if (seq !== quoteSeq.current) return;
        setQuoteError(e?.message ?? t('common.error'));
      } finally {
        if (seq === quoteSeq.current) setQuoting(false);
      }
    }, 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bodyKey]);

  useEffect(() => {
    if (step !== 'review') return;
    walletApi.get().then(r => setWallet({ balance: Number(r.balance), currency: r.currency })).catch(() => setWallet(null));
  }, [step]);

  const currency = quote?.currency ?? stints[0]?.plan.currency_code ?? null;
  const money = (n: number | string) => (currency ? fmtCurrency(Number(n), currency) : String(n));
  const walletCovers = !!(quote && wallet && wallet.currency === quote.currency && wallet.balance >= quote.total);

  // ── Stint editing ──────────────────────────────────────────────────────────
  function addStint(plan: CookMealPlan) {
    setPickerOpen(false);
    setStints(prev => {
      const prevSlots = prev[prev.length - 1]?.slots ?? [];
      const keep = prevSlots.filter(s => plan.slots.includes(s));
      const slots: MealSlot[] = keep.length ? keep : [plan.slots.includes('lunch') ? 'lunch' : plan.slots[0]];
      const days = prev.length ? splitForNewStint(totalDays, chained.map(c => c.days)) : [];
      const next = prev.map((s, i) => ({ ...s, days: days[i] ?? s.days }));
      return [...next, { key: `${plan.id}-${Date.now()}`, plan, days: totalDays, slots }];
    });
  }
  function setStintDays(i: number, days: number) {
    setStints(prev => prev.map((s, j) => (j === i ? { ...s, days } : s)));
  }
  function toggleSlot(i: number, slot: MealSlot) {
    setStints(prev => prev.map((s, j) => {
      if (j !== i) return s;
      const has = s.slots.includes(slot);
      return { ...s, slots: has ? s.slots.filter(x => x !== slot) : [...s.slots, slot] };
    }));
  }
  function removeStint(i: number) {
    setStints(prev => prev.filter((_, j) => j !== i));
  }

  // ── Paying ─────────────────────────────────────────────────────────────────
  async function pay() {
    if (!body || !quote || !available) return;
    setPaying(true);
    setPurchaseError(null);
    try {
      // Price again right before charging: the amount paid must be today's price.
      const fresh = await mealPlansApi.quote(body);
      setAvailable(fresh.available);
      if (!fresh.available) return;
      if (fresh.quote.total_minor !== quote.total_minor) {
        setQuote(fresh.quote);
        feedback.warn(t('meal_plans.price_changed'), t('meal_plans.price_changed_sub'));
        return;
      }
      if (payMethod === 'wallet') {
        const { wallet_tx_ref } = await walletApi.pay({ amount: quote.total, currency: quote.currency });
        await completePurchase({ ref: wallet_tx_ref, method: 'wallet', verify: false });
        return;
      }
      const res = await paymentsApi.initiate({
        amount: quote.total,
        currency: quote.currency,
        redirect_url: 'foodsbyme://payment-complete',
        meta: { purpose: 'meal_plan', user_id: user?.id },
      });
      setTxRef(res.tx_ref);
      if (res.dev_mode) {
        await completePurchase({ ref: res.tx_ref, method: 'card', verify: false });
        return;
      }
      setPaymentLink(res.provider === 'bachs' ? res.payment_link : null);
      setShowPay(true);
    } catch (e: any) {
      feedback.error(t('meal_plans.pay_failed'), e?.message);
    } finally {
      setPaying(false);
    }
  }

  async function completePurchase(p: { ref: string; method: 'card' | 'wallet'; verify: boolean }) {
    if (!body || !quote) return;
    setPending(p);
    setPaying(true);
    setPurchaseError(null);
    if (p.verify) {
      try {
        await paymentsApi.verify({ tx_ref: p.ref, expected_amount: quote.total });
      } catch (e: any) {
        setPurchaseError({ stage: 'verify', message: e?.message ?? t('common.error') });
        setPaying(false);
        return;
      }
    }
    try {
      const { order: o } = await mealPlansApi.purchase({
        ...body,
        recipient_name: name.trim(),
        recipient_phone: phone.trim(),
        recipient_address: address.trim(),
        is_gift: !forSelf,
        preferences: prefs.trim() || undefined,
        tx_ref: p.ref,
        ...(p.method === 'wallet' ? { payment_method: 'wallet' as const } : {}),
      });
      setPending(null);
      setOrder(o);
      setStep('done');
    } catch (e: any) {
      setPurchaseError({ stage: 'book', message: e?.message ?? t('common.error') });
    } finally {
      setPaying(false);
    }
  }

  // Either rail ends here (GatewayWebView turns Bachs's return page into the same
  // message). The server still verifies the charge before booking anything.
  function onGatewayMessage(event: any) {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if (data.status === 'successful' || data.status === 'completed') {
        setShowPay(false);
        if (txRef) completePurchase({ ref: txRef, method: 'card', verify: true });
      } else if (data.event === 'payment.completed') {
        setShowPay(false);
        feedback.error(t('meal_plans.pay_failed'), t('meal_plans.not_charged'));
      } else if (data.status === 'cancelled' || data.event === 'modal.closed') {
        setShowPay(false);
      }
    } catch {}
  }

  const fwHtml = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#FFFFFF;display:flex;align-items:center;justify-content:center;height:100vh;">
<script src="https://checkout.flutterwave.com/v3.js"></script>
<script>
  window.onload=function(){FlutterwaveCheckout({
    public_key:${JSON.stringify(FLUTTERWAVE_PK)},tx_ref:${JSON.stringify(txRef ?? '')},
    amount:${Number(quote?.total ?? 0)},currency:${JSON.stringify(quote?.currency ?? '')},
    customer:${JSON.stringify({ email: user?.email ?? 'customer@foodsbyme.com', name: user?.full_name ?? 'Customer', phone_number: user?.phone ?? '' })},
    customizations:{title:"FOODS meal plan",description:"Meal plan",logo:"https://foodsbyme.com/icon.png"},
    meta:${JSON.stringify({ user_id: user?.id ?? null, purpose: 'meal_plan' })},
    callback:function(d){window.ReactNativeWebView.postMessage(JSON.stringify({status:d.status,event:"payment.completed",transaction_id:d.transaction_id}));},
    onclose:function(){window.ReactNativeWebView.postMessage(JSON.stringify({event:"modal.closed",status:"cancelled"}));}
  });};
</script></body></html>`;

  function resetAll() {
    setStep('plan'); setStints([]); setQuote(null); setOrder(null); setPending(null); setPurchaseError(null);
    setTxRef(null); setAddress(''); setPrefs('');
  }

  // ── Render ─────────────────────────────────────────────────────────────────
  if (step === 'done' && order) {
    return (
      <View style={S.empty}>
        <Ionicons name="checkmark-circle" size={56} color={C.successFg} />
        <Text style={S.title}>{t('meal_plans.booked_title')}</Text>
        <Text style={[S.sub, { textAlign: 'center' }]}>
          {t('meal_plans.booked_sub', {
            start: fmtPlanDate(order.start_date, lang, { weekday: true }),
            end: fmtPlanDate(order.end_date, lang, { weekday: true }),
          })}
        </Text>
        {onViewPlans && (
          <TouchableOpacity style={[S.primaryBtn, { alignSelf: 'stretch', marginTop: 12 }]} onPress={() => { resetAll(); onViewPlans(); }}>
            <Text style={S.primaryBtnText}>{t('meal_plans.view_my_plans')}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity style={[S.secondaryBtn, { alignSelf: 'stretch' }]} onPress={resetAll}>
          <Text style={S.secondaryBtnText}>{t('meal_plans.build_another')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  const dateChoices = Array.from({ length: 28 }, (_, i) => addDays(localToday(), i + 1));

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
      <ScrollView contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        {step === 'plan' && (
          <>
            <Text style={S.title}>{t('meal_plans.build_title')}</Text>
            <Text style={S.sub}>{t('meal_plans.build_sub')}</Text>

            <Text style={S.label}>{t('meal_plans.start_date')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
              {dateChoices.map(d => {
                const on = d === startDate;
                return (
                  <TouchableOpacity key={d} style={[S.chip, on && S.chipActive]} onPress={() => setStartDate(d)}>
                    <Text style={[S.chipSub, on && S.chipSubActive]}>{weekdayName(new Date(`${d}T00:00:00Z`).getUTCDay(), lang)}</Text>
                    <Text style={[S.chipText, on && S.chipTextActive]}>{fmtPlanDate(d, lang)}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <Text style={S.label}>{t('meal_plans.length')}</Text>
            <View style={[S.row, { flexWrap: 'wrap' }]}>
              {LENGTHS.map(n => (
                <TouchableOpacity key={n} style={[S.chip, totalDays === n && S.chipActive]} onPress={() => setTotalDays(n)}>
                  <Text style={[S.chipText, totalDays === n && S.chipTextActive]}>{t('meal_plans.n_days', { count: n })}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <View style={S.between}>
              <Text style={S.note}>{t('meal_plans.plan_runs', { start: fmtPlanDate(startDate, lang, { weekday: true }), end: fmtPlanDate(endDate, lang, { weekday: true }) })}</Text>
              <Stepper S={S} C={C} value={totalDays} min={3} max={MAX_DAYS}
                display={t('meal_plans.n_days', { count: totalDays })} onChange={setTotalDays} />
            </View>

            <Text style={S.label}>{t('meal_plans.vendors')}</Text>
            {stints.length === 0 && <Text style={S.note}>{t('meal_plans.vendors_hint')}</Text>}
            {stints.map((s, i) => (
              <StintCard key={s.key} S={S} C={C} stint={s} chained={chained[i]} isLast={i === stints.length - 1}
                maxDays={totalDays - chained.filter((_, j) => j !== i && j !== stints.length - 1).reduce((a, c) => a + c.days, 0) - 1}
                lang={lang} slotLabel={slotLabel} t={t}
                onDays={d => setStintDays(i, d)} onSlot={slot => toggleSlot(i, slot)} onRemove={() => removeStint(i)} />
            ))}
            <TouchableOpacity style={S.secondaryBtn} onPress={() => setPickerOpen(true)}>
              <Ionicons name="add" size={18} color={C.textInk} />
              <Text style={S.secondaryBtnText}>{stints.length ? t('meal_plans.add_vendor_next') : t('meal_plans.add_vendor')}</Text>
            </TouchableOpacity>
            {stints.length > 0 && chained.some(c => c.days < 1) && (
              <Text style={S.errorText}>{t('meal_plans.too_many_days')}</Text>
            )}

            <QuotePanel S={S} C={C} quote={quote} error={quoteError} loading={quoting && !!body} money={money}
              lang={lang} t={t} stints={stints} />

            <TouchableOpacity style={[S.primaryBtn, (!quote || quoting) && S.disabled]} disabled={!quote || quoting}
              onPress={() => setStep('details')}>
              <Text style={S.primaryBtnText}>{t('common.continue')}</Text>
              <Ionicons name="arrow-forward" size={16} color={C.canvas} />
            </TouchableOpacity>
          </>
        )}

        {step === 'details' && (
          <>
            <Text style={S.title}>{t('gifting.who_is_this_for')}</Text>
            <View style={S.row}>
              {[{ label: t('gifting.for_me'), val: true }, { label: t('gifting.gift_someone'), val: false }].map(o => (
                <TouchableOpacity key={String(o.val)} style={[S.chip, { flex: 1 }, forSelf === o.val && S.chipActive]}
                  onPress={() => {
                    setForSelf(o.val);
                    setName(o.val ? (user?.full_name ?? '') : '');
                    setPhone(o.val ? (user?.phone ?? '') : '');
                  }}>
                  <Text style={[S.chipText, forSelf === o.val && S.chipTextActive]}>{o.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={S.label}>{forSelf ? t('meal_plans.your_details') : t('gifting.recipient_details')}</Text>
            <TextInput style={S.input} placeholder={t('gifting.full_name_req')} placeholderTextColor={C.caps}
              value={name} onChangeText={setName} />
            <TextInput style={S.input} placeholder={t('meal_plans.phone_req')} placeholderTextColor={C.caps}
              keyboardType="phone-pad" value={phone} onChangeText={setPhone} />
            <TextInput style={[S.input, S.inputMulti]} placeholder={t('gifting.delivery_address_req')} placeholderTextColor={C.caps}
              multiline value={address} onChangeText={setAddress} />
            <Text style={S.label}>{t('gifting.meal_preferences')}</Text>
            <TextInput style={[S.input, S.inputMulti]} placeholder={t('gifting.preferences_placeholder')} placeholderTextColor={C.caps}
              multiline value={prefs} onChangeText={setPrefs} />
            <Text style={S.note}>{t('meal_plans.prefs_note')}</Text>
            <View style={S.row}>
              <TouchableOpacity style={S.iconBtn} onPress={() => setStep('plan')} accessibilityLabel={t('common.back')}>
                <Ionicons name="arrow-back" size={18} color={C.body} />
              </TouchableOpacity>
              {(() => {
                const ok = !!(name.trim() && phone.trim() && address.trim());
                return (
                  <TouchableOpacity style={[S.primaryBtn, { flex: 1 }, !ok && S.disabled]} disabled={!ok} onPress={() => setStep('review')}>
                    <Text style={S.primaryBtnText}>{t('meal_plans.review')}</Text>
                    <Ionicons name="arrow-forward" size={16} color={C.canvas} />
                  </TouchableOpacity>
                );
              })()}
            </View>
          </>
        )}

        {step === 'review' && quote && (
          <>
            <Text style={S.title}>{t('meal_plans.review_title')}</Text>
            <View style={S.card}>
              {quote.segments.map((seg, i) => (
                <View key={`${seg.plan_id}-${seg.start_date}`} style={{ gap: 2 }}>
                  {i > 0 && <View style={S.divider} />}
                  <Text style={S.cardTitle}>{seg.title ?? stints[i]?.plan.title}</Text>
                  <Text style={S.cardMeta}>
                    {stints[i]?.plan.cook_name ? `${stints[i].plan.cook_name} · ` : ''}
                    {fmtPlanDate(seg.start_date, lang)} – {fmtPlanDate(seg.end_date, lang)} · {seg.slots.map(slotLabel).join(', ')}
                  </Text>
                  <SumRow S={S} label={t('meal_plans.meals_at_price', { count: seg.meals_count, price: money(seg.price_per_meal) })} value={money(seg.subtotal)} />
                  {seg.discount_applied && <Text style={[S.note, { color: C.successFg }]}>{t('meal_plans.long_plan_rate_applied')}</Text>}
                </View>
              ))}
              <View style={S.divider} />
              <SumRow S={S} label={t('meal_plans.meals_subtotal')} value={money(quote.subtotal)} />
              <SumRow S={S} label={t('meal_plans.delivery')} value={money(quote.delivery_fee)} />
              <SumRow S={S} label={t('meal_plans.service_fee')} value={money(quote.platform_fee)} />
              <View style={S.divider} />
              <SumRow S={S} label={t('checkout.total')} value={money(quote.total)} bold />
            </View>
            <View style={S.card}>
              <Text style={S.cardTitle}>{name}</Text>
              <Text style={S.cardMeta}>{phone}</Text>
              <Text style={S.cardMeta}>{address}</Text>
            </View>

            <Text style={S.label}>{t('meal_plans.pay_with')}</Text>
            <View style={S.row}>
              {(['card', 'wallet'] as const).map(m => (
                <TouchableOpacity key={m} style={[S.chip, { flex: 1 }, payMethod === m && S.chipActive]} onPress={() => setPayMethod(m)}>
                  <Text style={[S.chipText, payMethod === m && S.chipTextActive]}>{m === 'card' ? t('meal_plans.pay_card') : t('meal_plans.pay_wallet')}</Text>
                  {m === 'wallet' && wallet && (
                    <Text style={[S.chipSub, payMethod === m && S.chipSubActive]}>{fmtCurrency(wallet.balance, wallet.currency)}</Text>
                  )}
                </TouchableOpacity>
              ))}
            </View>
            {payMethod === 'wallet' && !walletCovers && (
              <Text style={S.errorText}>
                {wallet && wallet.currency !== quote.currency && wallet.balance > 0
                  ? t('currency.wallet_other_currency', { wallet: wallet.currency, order: quote.currency })
                  : t('meal_plans.wallet_short')}
              </Text>
            )}

            <View style={[S.banner, { backgroundColor: C.infoBg, borderColor: C.infoFg + '40' }]}>
              <Ionicons name="shield-checkmark-outline" size={16} color={C.infoFg} />
              <Text style={[S.bannerText, { color: C.infoFg }]}>{t('meal_plans.money_held_note')}</Text>
            </View>
            {!available && (
              <View style={[S.banner, { backgroundColor: C.warnBg, borderColor: C.warnFg + '40' }]}>
                <Ionicons name="time-outline" size={16} color={C.warnFg} />
                <Text style={[S.bannerText, { color: C.warnFg }]}>{t('meal_plans.coming_soon')}</Text>
              </View>
            )}

            {pending && purchaseError ? (
              <View style={[S.banner, { backgroundColor: C.errorBg, borderColor: C.errorFg + '40', flexDirection: 'column' }]}>
                <Text style={[S.bannerText, { color: C.errorFg }]}>
                  {purchaseError.stage === 'verify'
                    ? t('meal_plans.payment_unconfirmed', { ref: pending.ref })
                    : t('meal_plans.paid_not_booked', { ref: pending.ref })}
                </Text>
                <Text style={[S.bannerText, { color: C.errorFg }]}>{purchaseError.message}</Text>
                <TouchableOpacity style={[S.secondaryBtn, { alignSelf: 'stretch' }]} disabled={paying} onPress={() => completePurchase(pending)}>
                  {paying ? <ActivityIndicator color={C.textInk} /> : <Text style={S.secondaryBtnText}>{t('common.retry')}</Text>}
                </TouchableOpacity>
              </View>
            ) : (
              <View style={S.row}>
                <TouchableOpacity style={S.iconBtn} onPress={() => setStep('details')} accessibilityLabel={t('common.back')}>
                  <Ionicons name="arrow-back" size={18} color={C.body} />
                </TouchableOpacity>
                {(() => {
                  const ok = available && !paying && (payMethod === 'card' || walletCovers);
                  return (
                    <TouchableOpacity style={[S.primaryBtn, { flex: 1 }, !ok && S.disabled]} disabled={!ok} onPress={pay}>
                      {paying ? <ActivityIndicator color={C.canvas} /> : (
                        <>
                          <Ionicons name={payMethod === 'wallet' ? 'wallet-outline' : 'lock-closed-outline'} size={16} color={C.canvas} />
                          <Text style={S.primaryBtnText}>{t('meal_plans.pay_amount', { amount: money(quote.total) })}</Text>
                        </>
                      )}
                    </TouchableOpacity>
                  );
                })()}
              </View>
            )}
          </>
        )}
      </ScrollView>

      <VendorPicker visible={pickerOpen} onClose={() => setPickerOpen(false)} onPick={addStint}
        currency={stints[0]?.plan.currency_code ?? null} S={S} C={C} lang={lang} t={t} slotLabel={slotLabel} />

      <Modal visible={showPay} animationType="slide" onRequestClose={() => setShowPay(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', padding: 16, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.borderWarm }}>
            <TouchableOpacity onPress={() => setShowPay(false)} accessibilityLabel={t('common.close')}>
              <Ionicons name="close" size={22} color={C.textInk} />
            </TouchableOpacity>
            <Text style={{ flex: 1, textAlign: 'center', fontFamily: Fonts.sansMedium, fontSize: 16, color: C.textInk }}>{t('checkout.secure_payment')}</Text>
            <View style={{ width: 22 }} />
          </View>
          <GatewayWebView paymentLink={paymentLink} html={fwHtml} onMessage={onGatewayMessage} />
        </SafeAreaView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

// ── One vendor stint ─────────────────────────────────────────────────────────
function StintCard({ S, C, stint, chained, isLast, maxDays, lang, slotLabel, t, onDays, onSlot, onRemove }: {
  S: MealPlanStyles; C: ReturnType<typeof useColors>; stint: Stint;
  chained: { start_date: string; end_date: string; days: number }; isLast: boolean; maxDays: number;
  lang: string; slotLabel: (s: string) => string; t: (k: string, o?: any) => string;
  onDays: (d: number) => void; onSlot: (s: MealSlot) => void; onRemove: () => void;
}) {
  const min = stintMinDays(stint.plan);
  const short = chained.days >= 1 && chained.days < min;
  return (
    <View style={S.card}>
      <View style={S.between}>
        <View style={{ flex: 1 }}>
          <Text style={S.cardTitle}>{stint.plan.title}</Text>
          <Text style={S.cardMeta}>
            {stint.plan.cook_name ? `${stint.plan.cook_name} · ` : ''}
            {t('meal_plans.price_per_meal', { price: fmtCurrency(Number(stint.plan.price_per_meal), stint.plan.currency_code) })}
          </Text>
        </View>
        <TouchableOpacity onPress={onRemove} accessibilityLabel={t('common.remove')} hitSlop={10}>
          <Ionicons name="close-circle-outline" size={22} color={C.bodySoft} />
        </TouchableOpacity>
      </View>
      <Text style={S.cardMeta}>
        {chained.days >= 1
          ? `${fmtPlanDate(chained.start_date, lang, { weekday: true })} – ${fmtPlanDate(chained.end_date, lang, { weekday: true })}`
          : '—'}
      </Text>
      {isLast ? (
        <Text style={S.note}>{t('meal_plans.rest_of_plan', { count: Math.max(chained.days, 0) })}</Text>
      ) : (
        <Stepper S={S} C={C} value={stint.days} min={min} max={Math.max(min, maxDays)}
          display={t('meal_plans.n_days', { count: stint.days })} onChange={onDays} />
      )}
      {short && <Text style={S.errorText}>{t('meal_plans.min_days_warning', { count: min })}</Text>}
      <View style={[S.row, { flexWrap: 'wrap' }]}>
        {stint.plan.slots.map(slot => {
          const on = stint.slots.includes(slot);
          return (
            <TouchableOpacity key={slot} style={[S.chip, on && S.chipActive]} onPress={() => onSlot(slot)}>
              <Text style={[S.chipText, on && S.chipTextActive]}>{slotLabel(slot)}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
      {stint.slots.length === 0 && <Text style={S.errorText}>{t('meal_plans.pick_a_meal')}</Text>}
    </View>
  );
}

// ── Live price ───────────────────────────────────────────────────────────────
function QuotePanel({ S, C, quote, error, loading, money, lang, t, stints }: {
  S: MealPlanStyles; C: ReturnType<typeof useColors>; quote: PlanQuote | null; error: string | null; loading: boolean;
  money: (n: number) => string; lang: string; t: (k: string, o?: any) => string; stints: Stint[];
}) {
  if (loading) return <View style={[S.card, { alignItems: 'center' }]}><ActivityIndicator color={C.spice} /></View>;
  if (error) {
    return (
      <View style={[S.banner, { backgroundColor: C.errorBg, borderColor: C.errorFg + '40' }]}>
        <Ionicons name="alert-circle-outline" size={16} color={C.errorFg} />
        <Text style={[S.bannerText, { color: C.errorFg }]}>{error}</Text>
      </View>
    );
  }
  if (!quote) return null;
  const titleOf = (planId: string) => stints.find(s => s.plan.id === planId)?.plan.title ?? '';
  return (
    <View style={S.card}>
      <SumRow S={S} label={t('meal_plans.total_meals')} value={String(quote.meals_count)} />
      <SumRow S={S} label={t('meal_plans.meals_subtotal')} value={money(quote.subtotal)} />
      <SumRow S={S} label={t('meal_plans.delivery')} value={money(quote.delivery_fee)} />
      <SumRow S={S} label={t('meal_plans.service_fee')} value={money(quote.platform_fee)} />
      <View style={S.divider} />
      <SumRow S={S} label={t('checkout.total')} value={money(quote.total)} bold />
      {quote.gaps.length > 0 && (
        <View style={[S.banner, { backgroundColor: C.warnBg, borderColor: C.warnFg + '40', marginTop: 6 }]}>
          <Ionicons name="calendar-clear-outline" size={16} color={C.warnFg} />
          <Text style={[S.bannerText, { color: C.warnFg }]}>
            {t('meal_plans.gaps_note')}{'\n'}
            {quote.gaps.map(g => `${fmtPlanDate(g.date, lang, { weekday: true })} (${titleOf(g.plan_id)})`).join('\n')}
          </Text>
        </View>
      )}
    </View>
  );
}

// ── Vendor picker ────────────────────────────────────────────────────────────
function VendorPicker({ visible, onClose, onPick, currency, S, C, lang, t, slotLabel }: {
  visible: boolean; onClose: () => void; onPick: (p: CookMealPlan) => void; currency: string | null;
  S: MealPlanStyles; C: ReturnType<typeof useColors>; lang: string; t: (k: string, o?: any) => string;
  slotLabel: (s: string) => string;
}) {
  const [plans, setPlans] = useState<CookMealPlan[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    setPlans(null);
    setError(null);
    mealPlansApi.browse(currency ?? undefined)
      .then(r => setPlans(r.plans))
      .catch((e: any) => setError(e?.message ?? t('common.error')));
  }, [visible, currency, t]);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={S.modalHeader}>
          <TouchableOpacity style={S.modalBack} onPress={onClose} accessibilityLabel={t('common.close')}>
            <Ionicons name="close" size={18} color={C.textInk} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={S.title}>{t('meal_plans.choose_vendor')}</Text>
            {currency && <Text style={S.note}>{t('meal_plans.same_currency_note', { currency })}</Text>}
          </View>
        </View>
        {plans === null && !error && <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />}
        {error && <Text style={[S.errorText, { padding: 24 }]}>{error}</Text>}
        {plans && plans.length === 0 && (
          <View style={S.empty}>
            <Ionicons name="restaurant-outline" size={40} color={C.stone} />
            <Text style={S.emptyTitle}>{t('meal_plans.no_vendors')}</Text>
          </View>
        )}
        {plans && plans.length > 0 && (
          <ScrollView contentContainerStyle={S.scroll}>
            {plans.map(p => (
              <TouchableOpacity key={p.id} style={S.card} onPress={() => onPick(p)} activeOpacity={0.85}>
                <View style={S.between}>
                  <Text style={[S.cardTitle, { flex: 1 }]}>{p.title}</Text>
                  <Text style={S.sumValue}>{t('meal_plans.price_per_meal', { price: fmtCurrency(Number(p.price_per_meal), p.currency_code) })}</Text>
                </View>
                {p.cook_name ? <Text style={S.cardMeta}>{p.cook_name}</Text> : null}
                {p.description ? <Text style={S.cardMeta} numberOfLines={3}>{p.description}</Text> : null}
                <Text style={S.cardMeta}>
                  {p.slots.map(slotLabel).join(', ')} · {p.delivery_days.map(d => weekdayName(Number(d), lang)).join(' ')}
                </Text>
                <Text style={S.cardMeta}>
                  {t('meal_plans.vendor_terms', { days: Math.max(3, Number(p.min_days)), hours: p.notice_hours })}
                  {Number(p.delivery_fee_per_drop) > 0 ? ` · ${t('meal_plans.delivery_per_meal', { price: fmtCurrency(Number(p.delivery_fee_per_drop), p.currency_code) })}` : ''}
                </Text>
                {p.discount_min_meals != null && p.discount_price_per_meal != null && (
                  <Text style={[S.cardMeta, { color: C.successFg }]}>
                    {t('meal_plans.long_plan_offer', { count: p.discount_min_meals, price: fmtCurrency(Number(p.discount_price_per_meal), p.currency_code) })}
                  </Text>
                )}
                {p.delivery_areas?.length ? <Text style={S.cardMeta}>{t('meal_plans.areas', { areas: p.delivery_areas.join(', ') })}</Text> : null}
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}
