import { api } from './client';

// Vendor-priced meal plans (backend/routes/mealPlans.js). Money on plan rows is in
// major units (numeric columns, often strings); on orders and meals it is in
// minor units (*_minor bigint columns, also strings). Dates are 'YYYY-MM-DD' or
// a midnight-UTC timestamp: read them with .slice(0, 10).

export type MealSlot = 'breakfast' | 'lunch' | 'dinner';
export const MEAL_SLOTS: MealSlot[] = ['breakfast', 'lunch', 'dinner'];

export interface CookMealPlan {
  id: string;
  cook_id: string;
  title: string;
  description: string | null;
  slots: MealSlot[];
  price_per_meal: number | string;
  currency_code: string;
  delivery_days: number[];
  delivery_fee_per_drop: number | string;
  discount_min_meals: number | null;
  discount_price_per_meal: number | string | null;
  min_days: number;
  notice_hours: number;
  max_per_day: number | null;
  delivery_areas: string[];
  is_active: boolean;
  // /browse only
  cook_name?: string | null;
  cook_username?: string | null;
  cook_avatar?: string | null;
}

export type CookMealPlanInput = Partial<Omit<CookMealPlan, 'id' | 'cook_id' | 'cook_name' | 'cook_username' | 'cook_avatar'>>;

export interface QuoteSegmentInput { plan_id: string; start_date: string; end_date: string; slots: MealSlot[] }
export interface QuoteBody { start_date: string; end_date: string; segments: QuoteSegmentInput[] }

export interface PlanQuote {
  currency: string;
  start_date: string;
  end_date: string;
  days: number;
  meals_count: number;
  subtotal: number;
  delivery_fee: number;
  platform_fee: number;
  total: number;
  total_minor: number;
  segments: Array<{
    plan_id: string; cook_id: string; title: string | null;
    start_date: string; end_date: string; days: number; slots: MealSlot[];
    meals_count: number; discount_applied: boolean; price_per_meal: number; subtotal: number;
  }>;
  gaps: Array<{ date: string; cook_id: string; plan_id: string }>;
}

export interface MealPlanOrder {
  id: string;
  is_gift: boolean;
  recipient_name: string;
  recipient_phone: string;
  recipient_address: string;
  preferences: string | null;
  start_date: string;
  end_date: string;
  currency_code: string;
  meals_count: number;
  subtotal_minor: number | string;
  delivery_fee_minor: number | string;
  platform_fee_minor: number | string;
  total_minor: number | string;
  refunded_minor: number | string;
  payment_method: 'card' | 'wallet';
  status: 'active' | 'completed' | 'cancelled';
  created_at: string;
}

export interface MealPlanSegment {
  id: string; cook_id: string; cook_name: string | null; plan_title: string | null;
  start_date: string; end_date: string; slots: MealSlot[]; meals_count: number;
}

export interface PlanMeal {
  id: string; delivery_date: string; slot: MealSlot;
  status: 'scheduled' | 'delivered' | 'cancelled'; cook_id: string; delivered_at: string | null;
}

export interface CookMeal {
  id: string; order_id: string; delivery_date: string; slot: MealSlot;
  status: 'scheduled' | 'delivered' | 'cancelled';
  price_minor: number | string; payout_minor: number | string; currency_code: string;
  delivered_at: string | null;
  recipient_name: string; recipient_phone: string; recipient_address: string; preferences: string | null;
}

export interface PurchaseBody extends QuoteBody {
  recipient_name: string;
  recipient_phone: string;
  recipient_address: string;
  is_gift: boolean;
  preferences?: string;
  tx_ref: string;
  payment_method?: 'wallet';
}

export interface CancelResult {
  refunded: number; refunded_minor: number; currency: string;
  refunded_to: 'wallet' | 'card' | null; meals_cancelled: number; meals_still_coming: number;
}

export const mealPlansApi = {
  // Cook
  mine: () => api.get<{ plans: CookMealPlan[] }>('/meal-plans/mine'),
  create: (data: CookMealPlanInput) => api.post<{ plan: CookMealPlan }>('/meal-plans', data, { noRetry: true }),
  update: (id: string, data: CookMealPlanInput) => api.patch<{ plan: CookMealPlan }>(`/meal-plans/${id}`, data, { noRetry: true }),
  cookMeals: (from: string, to: string) => api.get<{ meals: CookMeal[] }>('/meal-plans/cook/meals', { params: { from, to } }),
  markDelivered: (mealId: string) => api.post<{ meal: CookMeal }>(`/meal-plans/meals/${mealId}/delivered`, {}, { noRetry: true }),

  // Customer
  browse: (currency?: string) => api.get<{ plans: CookMealPlan[] }>('/meal-plans/browse', { params: currency ? { currency } : undefined }),
  quote: (body: QuoteBody) => api.post<{ quote: PlanQuote; available: boolean }>('/meal-plans/quote', body),
  purchase: (body: PurchaseBody) => api.post<{ order: MealPlanOrder; already_applied: boolean }>('/meal-plans/purchase', body, { noRetry: true }),
  orders: () => api.get<{ orders: MealPlanOrder[] }>('/meal-plans/orders'),
  order: (id: string) => api.get<{ order: MealPlanOrder; segments: MealPlanSegment[]; meals: PlanMeal[] }>(`/meal-plans/orders/${id}`),
  cancel: (id: string) => api.post<CancelResult>(`/meal-plans/orders/${id}/cancel`, {}, { noRetry: true }),
};

/** Minor units → major, using the currency's ISO 4217 exponent. */
const ZERO_DECIMAL = ['BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const THREE_DECIMAL = ['BHD', 'IQD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND'];
export function fromMinor(minor: number | string, currency: string): number {
  const exp = ZERO_DECIMAL.includes(currency) ? 0 : THREE_DECIMAL.includes(currency) ? 3 : 2;
  return Number(minor) / 10 ** exp;
}
