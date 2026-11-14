import { StyleSheet } from 'react-native';
import { Fonts, Spacing, Radius } from '../../constants/theme';
import type { AppColors } from '../../context/ThemeContext';

/** Styles shared by the meal-plan builder, the buyer's plans and the cook's plan screens. */
export function makeMealPlanStyles(C: AppColors) {
  return StyleSheet.create({
    scroll: { padding: Spacing.lg, paddingBottom: 120, gap: 12 },
    title: { fontFamily: Fonts.serif, fontSize: 22, color: C.textInk },
    sub: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, lineHeight: 19 },
    label: {
      fontFamily: Fonts.sansMedium, fontSize: 11, color: C.bodySoft,
      textTransform: 'uppercase', letterSpacing: 0.8, marginTop: 8,
    },
    note: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, lineHeight: 17 },
    errorText: { fontFamily: Fonts.sans, fontSize: 13, color: C.errorFg, lineHeight: 19 },

    card: {
      backgroundColor: C.bgCard, borderRadius: Radius.lg, borderWidth: 1,
      borderColor: C.borderWarm, padding: 14, gap: 8,
    },
    cardTitle: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk },
    cardMeta: { fontFamily: Fonts.sans, fontSize: 12, color: C.bodySoft, lineHeight: 17 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: C.borderWarm, marginVertical: 4 },

    chip: {
      paddingHorizontal: 12, paddingVertical: 8, borderRadius: Radius.full,
      borderWidth: 1, borderColor: C.borderWarm, backgroundColor: C.bgCard,
      alignItems: 'center',
    },
    chipActive: { backgroundColor: C.ink, borderColor: C.ink },
    chipText: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.body },
    chipTextActive: { color: C.canvas },
    chipSub: { fontFamily: Fonts.sans, fontSize: 11, color: C.bodySoft, marginTop: 1 },
    chipSubActive: { color: 'rgba(255,255,255,0.75)' },

    input: {
      backgroundColor: C.bgCard, borderWidth: 1, borderColor: C.borderWarm, borderRadius: Radius.md,
      paddingHorizontal: 14, paddingVertical: 12, fontFamily: Fonts.sans, fontSize: 15, color: C.textInk,
    },
    inputMulti: { minHeight: 80, textAlignVertical: 'top' },

    stepper: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    stepperBtn: {
      width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: C.borderWarm,
      alignItems: 'center', justifyContent: 'center', backgroundColor: C.bgCard,
    },
    stepperValue: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.textInk, minWidth: 64, textAlign: 'center' },

    primaryBtn: {
      backgroundColor: C.spice, borderRadius: Radius.full, paddingVertical: 15, paddingHorizontal: 20,
      flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    },
    primaryBtnText: { fontFamily: Fonts.sansMedium, fontSize: 15, color: C.canvas },
    secondaryBtn: {
      borderRadius: Radius.full, paddingVertical: 12, paddingHorizontal: 16, borderWidth: 1,
      borderColor: C.borderWarm, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    },
    secondaryBtnText: { fontFamily: Fonts.sansMedium, fontSize: 14, color: C.textInk },
    dangerBtn: { borderColor: C.errorFg + '55' },
    dangerBtnText: { color: C.errorFg },
    iconBtn: {
      width: 44, height: 44, borderRadius: 22, borderWidth: 1, borderColor: C.borderWarm,
      alignItems: 'center', justifyContent: 'center',
    },
    disabled: { opacity: 0.45 },

    badge: { borderRadius: Radius.full, paddingHorizontal: 9, paddingVertical: 3, alignSelf: 'flex-start' },
    badgeText: { fontFamily: Fonts.sansMedium, fontSize: 11 },

    banner: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: Radius.md, borderWidth: 1, alignItems: 'flex-start' },
    bannerText: { flex: 1, fontFamily: Fonts.sans, fontSize: 13, lineHeight: 19 },

    sumRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 3, gap: 12 },
    sumLabel: { fontFamily: Fonts.sans, fontSize: 13, color: C.bodySoft, flex: 1 },
    sumValue: { fontFamily: Fonts.sansMedium, fontSize: 13, color: C.textInk, textAlign: 'right' },
    totalValue: { fontFamily: Fonts.serif, fontSize: 22, color: C.spiceText },

    modalHeader: { flexDirection: 'row', alignItems: 'center', padding: Spacing.md, gap: 12 },
    modalBack: {
      width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: C.borderWarm,
      alignItems: 'center', justifyContent: 'center',
    },

    empty: { alignItems: 'center', justifyContent: 'center', padding: Spacing.xl, gap: 10 },
    emptyTitle: { fontFamily: Fonts.sansMedium, fontSize: 16, color: C.textInk, textAlign: 'center' },
  });
}

export type MealPlanStyles = ReturnType<typeof makeMealPlanStyles>;
