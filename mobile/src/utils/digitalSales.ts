import { Platform } from 'react-native';

// App Store guideline 3.1.1: digital goods sold inside an iOS app must go
// through Apple's in-app purchase. We have no in-app purchase yet, so the
// iPhone app neither lists nor sells PAID courses, digital products and
// creator memberships.
// Free ones stay, and so does anything a customer already owns (bought on
// Android or the web), which keeps their library working.
// Food, meal plans, bookings, catering, gift cards and wallet top-ups are
// physical goods and services, which Apple lets us charge for directly.
export const DIGITAL_SALES_ON_THIS_DEVICE = Platform.OS !== 'ios';

type Priced = { price?: number | string | null; is_free?: boolean | null };

export function isPaidDigital(item: Priced): boolean {
  if (item.is_free) return false;
  return Number(item.price ?? 0) > 0;
}

// Drops paid courses, digital products and membership tiers on devices that
// can't sell them.
export function sellableDigital<T extends Priced>(items: T[]): T[] {
  if (DIGITAL_SALES_ON_THIS_DEVICE) return items;
  return items.filter((item) => !isPaidDigital(item));
}

// Search mixes every kind of result; only courses and digital products are
// filtered, everything else passes through untouched.
export function sellableSearchResults<T extends Priced & { entity_type?: string }>(items: T[]): T[] {
  if (DIGITAL_SALES_ON_THIS_DEVICE) return items;
  return items.filter(
    (item) => !(item.entity_type === 'course' || item.entity_type === 'digital_product') || !isPaidDigital(item),
  );
}
