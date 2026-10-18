import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator, Modal, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import {
  mealPlansApi, fromMinor, type MealPlanOrder, type MealPlanSegment, type PlanMeal,
} from '../../api/mealPlans';
import { useColors } from '../../context/ThemeContext';
import { useFeedback } from '../feedback';
import { fmtCurrency } from '../../utils/format';
import { fmtPlanDate } from '../../utils/mealPlanStints';
import { makeMealPlanStyles } from './styles';
import { SumRow, statusTone, useSlotLabel } from './shared';

/** The buyer's meal plans: list, each plan's vendors and meals, and cancelling. */
export default function MyMealPlans({ onBuild }: { onBuild?: () => void }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const S = useMemo(() => makeMealPlanStyles(C), [C]);
  const [orders, setOrders] = useState<MealPlanOrder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await mealPlansApi.orders();
      setOrders(r.orders);
    } catch (e: any) {
      setError(e?.message ?? t('common.error'));
      setOrders(prev => prev ?? []);
    }
  }, [t]);
  useEffect(() => { load(); }, [load]);

  const statusLabel = (s: string) => ({
    active: t('meal_plans.status_active'), completed: t('meal_plans.status_completed'), cancelled: t('meal_plans.status_cancelled'),
  } as Record<string, string>)[s] ?? s;

  if (orders === null) return <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />;

  return (
    <>
      <ScrollView contentContainerStyle={S.scroll}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}>
        {error && <Text style={S.errorText}>{error}</Text>}
        {orders.length === 0 && !error && (
          <View style={S.empty}>
            <Ionicons name="calendar-outline" size={44} color={C.stone} />
            <Text style={S.emptyTitle}>{t('meal_plans.no_plans')}</Text>
            <Text style={[S.sub, { textAlign: 'center' }]}>{t('meal_plans.no_plans_sub')}</Text>
            {onBuild && (
              <TouchableOpacity style={[S.primaryBtn, { alignSelf: 'stretch', marginTop: 8 }]} onPress={onBuild}>
                <Text style={S.primaryBtnText}>{t('meal_plans.build_title')}</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
        {orders.map(o => {
          const tone = statusTone(o.status, C);
          return (
            <TouchableOpacity key={o.id} style={S.card} onPress={() => setOpenId(o.id)} activeOpacity={0.85}>
              <View style={S.between}>
                <Text style={[S.cardTitle, { flex: 1 }]}>{o.recipient_name}</Text>
                <View style={[S.badge, { backgroundColor: tone.bg }]}>
                  <Text style={[S.badgeText, { color: tone.fg }]}>{statusLabel(o.status)}</Text>
                </View>
              </View>
              <Text style={S.cardMeta}>
                {fmtPlanDate(o.start_date, lang, { weekday: true })} – {fmtPlanDate(o.end_date, lang, { weekday: true, year: true })}
              </Text>
              <View style={S.between}>
                <Text style={S.cardMeta}>{t('meal_plans.meals_count', { count: o.meals_count })}{o.is_gift ? ` · ${t('meal_plans.gift')}` : ''}</Text>
                <Text style={S.sumValue}>{fmtCurrency(fromMinor(o.total_minor, o.currency_code), o.currency_code)}</Text>
              </View>
            </TouchableOpacity>
          );
        })}
      </ScrollView>
      {openId && <PlanDetail id={openId} onClose={() => setOpenId(null)} onChanged={load} statusLabel={statusLabel} />}
    </>
  );
}

function PlanDetail({ id, onClose, onChanged, statusLabel }: {
  id: string; onClose: () => void; onChanged: () => void; statusLabel: (s: string) => string;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const C = useColors();
  const S = useMemo(() => makeMealPlanStyles(C), [C]);
  const feedback = useFeedback();
  const slotLabel = useSlotLabel();
  const [data, setData] = useState<{ order: MealPlanOrder; segments: MealPlanSegment[]; meals: PlanMeal[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const load = useCallback(() => {
    mealPlansApi.order(id).then(setData).catch((e: any) => setError(e?.message ?? t('common.error')));
  }, [id, t]);
  useEffect(() => { load(); }, [load]);

  const money = (minor: number | string) => data ? fmtCurrency(fromMinor(minor, data.order.currency_code), data.order.currency_code) : '';
  const cookName = (cookId: string) => data?.segments.find(s => s.cook_id === cookId)?.cook_name ?? '';

  function confirmCancel() {
    feedback.confirm({
      title: t('meal_plans.cancel_title'),
      message: t('meal_plans.cancel_message'),
      confirmLabel: t('meal_plans.cancel_confirm'),
      danger: true,
      onConfirm: async () => {
        setCancelling(true);
        try {
          const r = await mealPlansApi.cancel(id);
          const amount = fmtCurrency(r.refunded, r.currency);
          feedback.success(
            t('meal_plans.cancelled_title'),
            r.refunded_minor > 0
              ? (r.refunded_to === 'card' ? t('meal_plans.refunded_card', { amount }) : t('meal_plans.refunded_wallet', { amount }))
              : t('meal_plans.nothing_refundable'),
          );
          load();
          onChanged();
        } catch (e: any) {
          feedback.error(t('meal_plans.cancel_failed'), e?.message);
        } finally {
          setCancelling(false);
        }
      },
    });
  }

  // Meals grouped by date, in order.
  const days = useMemo(() => {
    const map = new Map<string, PlanMeal[]>();
    for (const m of data?.meals ?? []) {
      const d = String(m.delivery_date).slice(0, 10);
      map.set(d, [...(map.get(d) ?? []), m]);
    }
    return [...map.entries()];
  }, [data]);

  const mealIcon = (s: string) => (s === 'delivered' ? 'checkmark-circle' : s === 'cancelled' ? 'close-circle-outline' : 'time-outline');
  const mealColor = (s: string) => (s === 'delivered' ? C.successFg : s === 'cancelled' ? C.stone : C.bodySoft);

  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={S.modalHeader}>
          <TouchableOpacity style={S.modalBack} onPress={onClose} accessibilityLabel={t('common.back')}>
            <Ionicons name="arrow-back" size={18} color={C.textInk} />
          </TouchableOpacity>
          <Text style={[S.title, { flex: 1 }]}>{t('meal_plans.plan_detail')}</Text>
        </View>
        {!data && !error && <ActivityIndicator style={{ marginTop: 40 }} color={C.spice} />}
        {error && <Text style={[S.errorText, { padding: 24 }]}>{error}</Text>}
        {data && (
          <ScrollView contentContainerStyle={S.scroll}>
            <View style={S.card}>
              <View style={S.between}>
                <Text style={[S.cardTitle, { flex: 1 }]}>{data.order.recipient_name}</Text>
                <View style={[S.badge, { backgroundColor: statusTone(data.order.status, C).bg }]}>
                  <Text style={[S.badgeText, { color: statusTone(data.order.status, C).fg }]}>{statusLabel(data.order.status)}</Text>
                </View>
              </View>
              <Text style={S.cardMeta}>{data.order.recipient_phone}</Text>
              <Text style={S.cardMeta}>{data.order.recipient_address}</Text>
              {data.order.preferences ? <Text style={S.cardMeta}>{data.order.preferences}</Text> : null}
              <View style={S.divider} />
              <SumRow S={S} label={t('meal_plans.meals_subtotal')} value={money(data.order.subtotal_minor)} />
              <SumRow S={S} label={t('meal_plans.delivery')} value={money(data.order.delivery_fee_minor)} />
              <SumRow S={S} label={t('meal_plans.service_fee')} value={money(data.order.platform_fee_minor)} />
              <SumRow S={S} label={t('checkout.total')} value={money(data.order.total_minor)} bold />
              {Number(data.order.refunded_minor) > 0 && (
                <SumRow S={S} label={t('meal_plans.refunded')} value={money(data.order.refunded_minor)} />
              )}
            </View>

            <Text style={S.label}>{t('meal_plans.vendors')}</Text>
            {data.segments.map(s => (
              <View key={s.id} style={S.card}>
                <Text style={S.cardTitle}>{s.plan_title}</Text>
                <Text style={S.cardMeta}>{s.cook_name}</Text>
                <Text style={S.cardMeta}>
                  {fmtPlanDate(s.start_date, lang)} – {fmtPlanDate(s.end_date, lang)} · {s.slots.map(slotLabel).join(', ')} · {t('meal_plans.meals_count', { count: s.meals_count })}
                </Text>
              </View>
            ))}

            <Text style={S.label}>{t('meal_plans.schedule')}</Text>
            {days.map(([date, meals]) => (
              <View key={date} style={[S.card, { gap: 4 }]}>
                <Text style={S.cardTitle}>{fmtPlanDate(date, lang, { weekday: true })}</Text>
                {meals.map(m => (
                  <View key={m.id} style={S.row}>
                    <Ionicons name={mealIcon(m.status) as any} size={16} color={mealColor(m.status)} />
                    <Text style={[S.cardMeta, { flex: 1 }]}>{slotLabel(m.slot)} · {cookName(m.cook_id)}</Text>
                  </View>
                ))}
              </View>
            ))}

            {data.order.status === 'active' && (
              <>
                <Text style={S.note}>{t('meal_plans.cancel_hint')}</Text>
                <TouchableOpacity style={[S.secondaryBtn, S.dangerBtn]} onPress={confirmCancel} disabled={cancelling}>
                  {cancelling ? <ActivityIndicator color={C.errorFg} /> : (
                    <Text style={[S.secondaryBtnText, S.dangerBtnText]}>{t('meal_plans.cancel_plan')}</Text>
                  )}
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
        )}
      </SafeAreaView>
    </Modal>
  );
}
