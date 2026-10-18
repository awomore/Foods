import React from 'react';
import { View, Text, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { AppColors } from '../../context/ThemeContext';
import type { MealSlot } from '../../api/mealPlans';
import type { MealPlanStyles } from './styles';

export function useSlotLabel() {
  const { t } = useTranslation();
  const labels: Record<MealSlot, string> = {
    breakfast: t('gifting.slot_breakfast'),
    lunch: t('gifting.slot_lunch'),
    dinner: t('gifting.slot_dinner'),
  };
  return (slot: string) => labels[slot as MealSlot] ?? slot;
}

/** Short weekday name for 0 = Sunday … 6 = Saturday, in the app's language. */
export function weekdayName(day: number, locale: string): string {
  // 4 January 2026 was a Sunday.
  const d = new Date(Date.UTC(2026, 0, 4 + day));
  try { return d.toLocaleDateString(locale, { weekday: 'short', timeZone: 'UTC' }); }
  catch { return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day]; }
}

export function statusTone(status: string, C: AppColors): { bg: string; fg: string } {
  if (status === 'active' || status === 'delivered') return { bg: C.successBg, fg: C.successFg };
  if (status === 'cancelled') return { bg: C.errorBg, fg: C.errorFg };
  if (status === 'completed') return { bg: C.infoBg, fg: C.infoFg };
  return { bg: C.bgCook, fg: C.body };
}

export function SumRow({ S, label, value, bold }: { S: MealPlanStyles; label: string; value: string; bold?: boolean }) {
  return (
    <View style={S.sumRow}>
      <Text style={[S.sumLabel, bold && { color: S.cardTitle.color }]}>{label}</Text>
      <Text style={bold ? S.totalValue : S.sumValue}>{value}</Text>
    </View>
  );
}

export function Stepper({ S, C, value, display, onChange, min, max }: {
  S: MealPlanStyles; C: AppColors; value: number; display: string;
  onChange: (n: number) => void; min: number; max: number;
}) {
  return (
    <View style={S.stepper}>
      <TouchableOpacity style={[S.stepperBtn, value <= min && S.disabled]} disabled={value <= min}
        onPress={() => onChange(value - 1)} accessibilityRole="button" accessibilityLabel="−">
        <Ionicons name="remove" size={16} color={C.textInk} />
      </TouchableOpacity>
      <Text style={S.stepperValue}>{display}</Text>
      <TouchableOpacity style={[S.stepperBtn, value >= max && S.disabled]} disabled={value >= max}
        onPress={() => onChange(value + 1)} accessibilityRole="button" accessibilityLabel="+">
        <Ionicons name="add" size={16} color={C.textInk} />
      </TouchableOpacity>
    </View>
  );
}
