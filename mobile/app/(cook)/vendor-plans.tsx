import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View, Text, ScrollView, TouchableOpacity, TextInput, ActivityIndicator, Modal,
  KeyboardAvoidingView, RefreshControl, Switch,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import { useTranslation } from 'react-i18next';
import {
  mealPlansApi, fromMinor, MEAL_SLOTS, type CookMeal, type CookMealPlan, type CookMealPlanInput, type MealSlot,
} from '../../src/api/mealPlans';
import { useColors } from '../../src/context/ThemeContext';
import { useFeedback } from '../../src/components/feedback';
import { fmtCurrency } from '../../src/utils/format';
import { addDays, fmtPlanDate, localToday } from '../../src/utils/mealPlanStints';
import { makeMealPlanStyles, type MealPlanStyles } from '../../src/components/mealPlans/styles';
import { statusTone, useSlotLabel, weekdayName } from '../../src/components/mealPlans/shared';

type Tab = 'schedule' | 'plans';
const SCHEDULE_DAYS = 14;

/**
 * A cook's meal plans: the meals booked with them, day by day (mark each one
 * delivered; it is paid 24 hours later), and the plans they sell.
 */
export default function VendorPlansScreen() {
  const { t } = useTranslation();
  const C = useColors();
  const S = useMemo(() => makeMealPlanStyles(C), [C]);
  const [tab, setTab] = useState<Tab>('schedule');

  return (
    <View style={{ flex: 1, backgroundColor: C.bg }}>
      <SafeAreaView edges={['top']}>
        <View style={S.modalHeader}>
          <TouchableOpacity style={S.modalBack} onPress={() => router.back()} accessibilityLabel={t('common.back')}>
            <Ionicons name="arrow-back" size={18} color={C.textInk} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={S.title}>{t('meal_plans.cook_title')}</Text>
            <Text style={S.note}>{t('meal_plans.cook_sub')}</Text>
          </View>
        </View>
        <View style={[S.row, { paddingHorizontal: 16, paddingBottom: 8 }]}>
          {(['schedule', 'plans'] as Tab[]).map(x => (
            <TouchableOpacity key={x} style={[S.chip, { flex: 1 }, tab === x && S.chipActive]} onPress={() => setTab(x)}>
              <Text style={[S.chipText, tab === x && S.chipTextActive]}>
                {x === 'schedule' ? t('meal_plans.tab_schedule') : t('meal_plans.tab_my_offers')}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </SafeAreaView>
      {tab === 'schedule' ? <Schedule S={S} /> : <MyOffers S={S} />}
    </View>
  );
}

// ── Schedule ─────────────────────────────────────────────────────────────────
function Schedule({ S }: { S: MealPlanStyles }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const feedback = useFeedback();
  const slotLabel = useSlotLabel();
  const today = localToday();
  // Yesterday too, so a meal delivered late last night can still be marked.
  const from = addDays(today, -1);
  const to = addDays(today, SCHEDULE_DAYS - 1);
  const [meals, setMeals] = useState<CookMeal[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(today);
  const [refreshing, setRefreshing] = useState(false);
  const [marking, setMarking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await mealPlansApi.cookMeals(from, to);
      setMeals(r.meals);
    } catch (e: any) {
      setError(e?.message ?? t('common.error'));
      setMeals(prev => prev ?? []);
    }
  }, [from, to, t]);
  useEffect(() => { load(); }, [load]);

  const byDay = useMemo(() => {
    const m = new Map<string, CookMeal[]>();
    for (const x of meals ?? []) {
      const d = String(x.delivery_date).slice(0, 10);
      m.set(d, [...(m.get(d) ?? []), x]);
    }
    return m;
  }, [meals]);
  const dates = Array.from({ length: SCHEDULE_DAYS + 1 }, (_, i) => addDays(from, i));
  const list = byDay.get(day) ?? [];

  async function markDelivered(meal: CookMeal) {
    setMarking(meal.id);
    try {
      await mealPlansApi.markDelivered(meal.id);
      setMeals(prev => prev?.map(m => (m.id === meal.id ? { ...m, status: 'delivered', delivered_at: new Date().toISOString() } : m)) ?? prev);
      feedback.success(t('meal_plans.marked_delivered'), t('meal_plans.paid_after_24h'));
    } catch (e: any) {
      feedback.error(t('common.error'), e?.message);
    } finally {
      setMarking(null);
    }
  }

  if (meals === null) return <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />;

  return (
    <ScrollView contentContainerStyle={S.scroll}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
        {dates.map(d => {
          const on = d === day;
          const n = byDay.get(d)?.filter(m => m.status === 'scheduled').length ?? 0;
          return (
            <TouchableOpacity key={d} style={[S.chip, on && S.chipActive]} onPress={() => setDay(d)}>
              <Text style={[S.chipSub, on && S.chipSubActive]}>
                {d === today ? t('meal_plans.today') : weekdayName(new Date(`${d}T00:00:00Z`).getUTCDay(), lang)}
              </Text>
              <Text style={[S.chipText, on && S.chipTextActive]}>{fmtPlanDate(d, lang)}</Text>
              <Text style={[S.chipSub, on && S.chipSubActive]}>{n > 0 ? `● ${n}` : ' '}</Text>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
      {error && <Text style={S.errorText}>{error}</Text>}
      {list.length === 0 ? (
        <View style={S.empty}>
          <Ionicons name="calendar-clear-outline" size={40} color={C.stone} />
          <Text style={S.emptyTitle}>{t('meal_plans.no_meals_day')}</Text>
        </View>
      ) : list.map(m => {
        const tone = statusTone(m.status, C);
        const canMark = m.status === 'scheduled' && String(m.delivery_date).slice(0, 10) <= today;
        return (
          <View key={m.id} style={S.card}>
            <View style={S.between}>
              <Text style={S.cardTitle}>{slotLabel(m.slot)}</Text>
              <View style={[S.badge, { backgroundColor: tone.bg }]}>
                <Text style={[S.badgeText, { color: tone.fg }]}>
                  {m.status === 'delivered' ? t('meal_plans.status_delivered') : t('meal_plans.status_scheduled')}
                </Text>
              </View>
            </View>
            <Text style={S.cardMeta}>{m.recipient_name} · {m.recipient_phone}</Text>
            <Text style={S.cardMeta}>{m.recipient_address}</Text>
            {m.preferences ? <Text style={[S.cardMeta, { color: C.body }]}>{t('meal_plans.notes', { notes: m.preferences })}</Text> : null}
            <Text style={S.cardMeta}>{t('meal_plans.you_earn', { amount: fmtCurrency(fromMinor(m.payout_minor, m.currency_code), m.currency_code) })}</Text>
            {m.status === 'scheduled' && (
              <TouchableOpacity style={[S.primaryBtn, !canMark && S.disabled]} disabled={!canMark || marking === m.id} onPress={() => markDelivered(m)}>
                {marking === m.id ? <ActivityIndicator color={C.canvas} /> : (
                  <>
                    <Ionicons name="checkmark-done-outline" size={16} color={C.canvas} />
                    <Text style={S.primaryBtnText}>{t('meal_plans.mark_delivered')}</Text>
                  </>
                )}
              </TouchableOpacity>
            )}
          </View>
        );
      })}
    </ScrollView>
  );
}

// ── The plans this cook sells ────────────────────────────────────────────────
function MyOffers({ S }: { S: MealPlanStyles }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const slotLabel = useSlotLabel();
  const [plans, setPlans] = useState<CookMealPlan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<CookMealPlan | 'new' | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await mealPlansApi.mine();
      setPlans(r.plans);
    } catch (e: any) {
      setError(e?.message ?? t('common.error'));
      setPlans(prev => prev ?? []);
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  if (plans === null) return <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />;

  return (
    <>
      <ScrollView contentContainerStyle={S.scroll}>
        <Text style={S.sub}>{t('meal_plans.offers_intro')}</Text>
        {error && <Text style={S.errorText}>{error}</Text>}
        {plans.map(p => (
          <TouchableOpacity key={p.id} style={S.card} onPress={() => setEditing(p)} activeOpacity={0.85}>
            <View style={S.between}>
              <Text style={[S.cardTitle, { flex: 1 }]}>{p.title}</Text>
              <View style={[S.badge, { backgroundColor: p.is_active ? C.successBg : C.bgCook }]}>
                <Text style={[S.badgeText, { color: p.is_active ? C.successFg : C.bodySoft }]}>
                  {p.is_active ? t('meal_plans.on_sale') : t('meal_plans.paused')}
                </Text>
              </View>
            </View>
            <Text style={S.cardMeta}>{t('meal_plans.price_per_meal', { price: fmtCurrency(Number(p.price_per_meal), p.currency_code) })}</Text>
            <Text style={S.cardMeta}>
              {p.slots.map(slotLabel).join(', ')} · {p.delivery_days.map(d => weekdayName(Number(d), lang)).join(' ')}
            </Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity style={S.primaryBtn} onPress={() => setEditing('new')}>
          <Ionicons name="add" size={18} color={C.canvas} />
          <Text style={S.primaryBtnText}>{t('meal_plans.new_offer')}</Text>
        </TouchableOpacity>
      </ScrollView>
      {editing && (
        <PlanForm S={S} plan={editing === 'new' ? null : editing}
          currency={plans[0]?.currency_code ?? null}
          onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} />
      )}
    </>
  );
}

const numText = (v: unknown) => (v == null || v === '' ? '' : String(Number(v)));

function PlanForm({ S, plan, currency, onClose, onSaved }: {
  S: MealPlanStyles; plan: CookMealPlan | null; currency: string | null; onClose: () => void; onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const feedback = useFeedback();
  const slotLabel = useSlotLabel();
  const cur = plan?.currency_code ?? currency;

  const [title, setTitle] = useState(plan?.title ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [slots, setSlots] = useState<MealSlot[]>(plan?.slots ?? ['lunch']);
  const [days, setDays] = useState<number[]>(plan?.delivery_days.map(Number) ?? [1, 2, 3, 4, 5]);
  const [price, setPrice] = useState(numText(plan?.price_per_meal));
  const [deliveryFee, setDeliveryFee] = useState(numText(plan?.delivery_fee_per_drop ?? 0));
  const [discountMin, setDiscountMin] = useState(numText(plan?.discount_min_meals));
  const [discountPrice, setDiscountPrice] = useState(numText(plan?.discount_price_per_meal));
  const [minDays, setMinDays] = useState(numText(plan?.min_days ?? 3));
  const [notice, setNotice] = useState(numText(plan?.notice_hours ?? 48));
  const [maxPerDay, setMaxPerDay] = useState(numText(plan?.max_per_day));
  const [areas, setAreas] = useState((plan?.delivery_areas ?? []).join(', '));
  const [active, setActive] = useState(plan?.is_active ?? true);
  const [saving, setSaving] = useState(false);

  const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter(y => y !== x) : [...list, x]);
  const num = (s: string) => (s.trim() === '' ? null : Number(s.replace(',', '.')));

  async function save() {
    const body: CookMealPlanInput = {
      title: title.trim(),
      description: description.trim() || null,
      slots,
      delivery_days: days,
      price_per_meal: num(price) ?? undefined,
      delivery_fee_per_drop: num(deliveryFee) ?? 0,
      discount_min_meals: num(discountMin),
      discount_price_per_meal: num(discountPrice),
      min_days: num(minDays) ?? 3,
      notice_hours: num(notice) ?? 48,
      max_per_day: num(maxPerDay),
      delivery_areas: areas.split(',').map(a => a.trim()).filter(Boolean),
      is_active: active,
    };
    setSaving(true);
    try {
      if (plan) await mealPlansApi.update(plan.id, body);
      else await mealPlansApi.create(body);
      feedback.success(t('meal_plans.offer_saved'));
      onSaved();
    } catch (e: any) {
      feedback.error(t('meal_plans.offer_not_saved'), e?.message);
    } finally {
      setSaving(false);
    }
  }

  const field = (label: string, value: string, set: (s: string) => void, opts: { numeric?: boolean; placeholder?: string; multiline?: boolean } = {}) => (
    <View style={{ gap: 6 }}>
      <Text style={S.label}>{label}</Text>
      <TextInput style={[S.input, opts.multiline && S.inputMulti]} value={value} onChangeText={set}
        placeholder={opts.placeholder} placeholderTextColor={C.caps} multiline={opts.multiline}
        keyboardType={opts.numeric ? 'decimal-pad' : 'default'} />
    </View>
  );
  const money = (label: string) => (cur ? `${label} (${cur})` : label);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={S.modalHeader}>
          <TouchableOpacity style={S.modalBack} onPress={onClose} accessibilityLabel={t('common.close')}>
            <Ionicons name="close" size={18} color={C.textInk} />
          </TouchableOpacity>
          <Text style={[S.title, { flex: 1 }]}>{plan ? t('meal_plans.edit_offer') : t('meal_plans.new_offer')}</Text>
        </View>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <ScrollView contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled">
            {field(t('meal_plans.f_title'), title, setTitle, { placeholder: t('meal_plans.f_title_ph') })}
            {field(t('meal_plans.f_description'), description, setDescription, { multiline: true, placeholder: t('meal_plans.f_description_ph') })}

            <Text style={S.label}>{t('meal_plans.f_meals')}</Text>
            <View style={S.row}>
              {MEAL_SLOTS.map(s => (
                <TouchableOpacity key={s} style={[S.chip, { flex: 1 }, slots.includes(s) && S.chipActive]} onPress={() => setSlots(toggle(slots, s))}>
                  <Text style={[S.chipText, slots.includes(s) && S.chipTextActive]}>{slotLabel(s)}</Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={S.label}>{t('meal_plans.f_days')}</Text>
            <View style={[S.row, { flexWrap: 'wrap' }]}>
              {[1, 2, 3, 4, 5, 6, 0].map(d => (
                <TouchableOpacity key={d} style={[S.chip, days.includes(d) && S.chipActive]} onPress={() => setDays(toggle(days, d))}>
                  <Text style={[S.chipText, days.includes(d) && S.chipTextActive]}>{weekdayName(d, lang)}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {field(money(t('meal_plans.f_price')), price, setPrice, { numeric: true })}
            {field(money(t('meal_plans.f_delivery_fee')), deliveryFee, setDeliveryFee, { numeric: true })}
            <Text style={S.note}>{t('meal_plans.f_fee_note')}</Text>

            <Text style={[S.label, { marginTop: 14 }]}>{t('meal_plans.f_long_plan')}</Text>
            <Text style={S.note}>{t('meal_plans.f_long_plan_note')}</Text>
            <View style={S.row}>
              <View style={{ flex: 1 }}>{field(t('meal_plans.f_from_meals'), discountMin, setDiscountMin, { numeric: true })}</View>
              <View style={{ flex: 1 }}>{field(money(t('meal_plans.f_long_price')), discountPrice, setDiscountPrice, { numeric: true })}</View>
            </View>

            <View style={S.row}>
              <View style={{ flex: 1 }}>{field(t('meal_plans.f_min_days'), minDays, setMinDays, { numeric: true })}</View>
              <View style={{ flex: 1 }}>{field(t('meal_plans.f_notice'), notice, setNotice, { numeric: true })}</View>
            </View>
            {field(t('meal_plans.f_capacity'), maxPerDay, setMaxPerDay, { numeric: true, placeholder: t('meal_plans.f_capacity_ph') })}
            {field(t('meal_plans.f_areas'), areas, setAreas, { placeholder: t('meal_plans.f_areas_ph') })}

            <View style={[S.between, { marginTop: 8 }]}>
              <View style={{ flex: 1 }}>
                <Text style={S.cardTitle}>{t('meal_plans.f_on_sale')}</Text>
                <Text style={S.note}>{t('meal_plans.f_on_sale_note')}</Text>
              </View>
              <Switch value={active} onValueChange={setActive} thumbColor={C.canvas}
                trackColor={{ true: C.spice, false: C.borderWarm }} />
            </View>
            {plan && <Text style={S.note}>{t('meal_plans.f_edit_note')}</Text>}

            <TouchableOpacity style={[S.primaryBtn, saving && S.disabled]} disabled={saving} onPress={save}>
              {saving ? <ActivityIndicator color={C.canvas} /> : <Text style={S.primaryBtnText}>{t('common.save')}</Text>}
            </TouchableOpacity>
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}
