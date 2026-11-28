import AsyncStorage from '@react-native-async-storage/async-storage';
import { paymentsApi } from '../api/payments';
import { ordersApi } from '../api/orders';
import { digitalProductsApi } from '../api/digitalProducts';
import { coursesApi } from '../api/courses';
import { cateringApi } from '../api/catering';
import { privateChefApi } from '../api/privateChef';
import { giftingApi } from '../api/gifting';
import { walletApi } from '../api/wallet';
import { subscriptionsApi } from '../api/subscriptions';

/**
 * Purchases whose payment was started but whose goods are not yet delivered.
 *
 * Money moves at the gateway first and the purchase is recorded after, by a
 * second call from the app. If the app is closed, the network drops or that
 * call fails in between, the customer has paid for nothing. So every payment
 * is written here BEFORE the gateway opens, removed once the purchase is
 * recorded, and anything left over is finished later by PendingPurchaseRecovery
 * (on the next launch, or when the app returns to the foreground).
 *
 * Finishing is safe to repeat: every fulfilment endpoint verifies the charge
 * itself and returns the existing purchase for a reference it already used.
 */

export type PendingKind =
  | 'food' | 'product' | 'course'
  | 'catering_deposit' | 'chef_deposit'
  | 'gift_card' | 'wallet_topup' | 'subscription';

export interface PendingPurchase {
  ref: string;
  kind: PendingKind;
  createdAt: number;
  attempts?: number;
  /** What the charge must cover, checked by /payments/verify. */
  expectedAmount?: number;
  /**
   * The ref is a wallet debit, not a gateway charge: there is nothing for
   * /payments/verify to check (the fulfilment endpoint checks the debit).
   */
  skipVerify?: boolean;
  /** Everything the fulfilment call needs, minus the reference. */
  payload: any;
}

export interface FulfilResult {
  /** Where the customer finds what they bought. */
  route?: string;
  /** Menu item ids the recovered food order contained (to clear a matching cart). */
  menuItemIds?: string[];
  /** Server data for the caller (e.g. the minted gift card). */
  data?: any;
}

const KEY = '@pending_purchases_v1';
/** A charge still unpaid after this long was abandoned. */
const UNPAID_GIVE_UP_MS = 2 * 60 * 60 * 1000;

// Refs a screen is completing right now; recovery leaves those alone.
const inFlight = new Set<string>();
export const markInFlight = (ref: string) => { inFlight.add(ref); };
export const clearInFlight = (ref: string) => { inFlight.delete(ref); };
export const isInFlight = (ref: string) => inFlight.has(ref);

let lock: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => {});
  return run;
}

async function read(): Promise<PendingPurchase[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

async function write(list: PendingPurchase[]) {
  await AsyncStorage.setItem(KEY, JSON.stringify(list)).catch(() => {});
}

export function listPending(): Promise<PendingPurchase[]> {
  return serial(read);
}

export function addPending(p: Omit<PendingPurchase, 'createdAt'>): Promise<void> {
  return serial(async () => {
    const list = (await read()).filter(x => x.ref !== p.ref);
    list.push({ ...p, createdAt: Date.now(), attempts: 0 });
    await write(list);
  });
}

export function removePending(ref: string): Promise<void> {
  return serial(async () => write((await read()).filter(x => x.ref !== ref)));
}

function bumpAttempts(ref: string): Promise<number> {
  return serial(async () => {
    const list = await read();
    const item = list.find(x => x.ref === ref);
    if (!item) return 0;
    item.attempts = (item.attempts ?? 0) + 1;
    await write(list);
    return item.attempts;
  });
}

/** The gateway says the charge has not (or not yet) gone through. */
export function isUnpaidError(e: any): boolean {
  const msg = String(e?.message ?? e?.error ?? '');
  return msg === 'Payment not successful' || msg === 'Payment verification failed';
}

async function fulfil(p: PendingPurchase): Promise<FulfilResult> {
  const ref = p.ref;
  switch (p.kind) {
    case 'food': {
      const { orders } = await ordersApi.place({ ...p.payload, payment_tx_ref: ref });
      const firstId = orders?.[0]?.id;
      return {
        route: firstId ? `/confirmation?orderId=${firstId}` : '/(customer)/orders',
        menuItemIds: (p.payload?.items ?? []).map((i: any) => i.menu_item_id),
      };
    }
    case 'product':
      await digitalProductsApi.purchase(p.payload.id, { tx_ref: ref });
      return { route: `/product/${p.payload.id}` };
    case 'course':
      await coursesApi.enroll(p.payload.id, { tx_ref: ref });
      return { route: `/course/${p.payload.id}` };
    case 'catering_deposit': {
      const { event } = await cateringApi.depositPaid(p.payload.id, { tx_ref: ref });
      return { route: `/catering/${p.payload.id}`, data: event };
    }
    case 'chef_deposit': {
      const { booking } = await privateChefApi.depositPaid(p.payload.id, { tx_ref: ref });
      return { route: '/(customer)/bookings', data: booking };
    }
    case 'gift_card': {
      const { gift_card } = await giftingApi.purchaseGiftCard({ ...p.payload, tx_ref: ref });
      return { route: '/(customer)/gifting', data: gift_card };
    }
    case 'subscription': {
      const { subscription } = await subscriptionsApi.subscribe({ tier_id: p.payload.id, tx_ref: ref });
      return { data: subscription };
    }
    case 'wallet_topup': {
      const r = await walletApi.topup({ ...p.payload, tx_ref: ref });
      return { data: r };
    }
  }
}

/**
 * Verify the charge and record the purchase. Removes the entry on success.
 * Throws the server's error on failure (the entry is kept for a retry).
 */
export async function completePending(p: PendingPurchase, { verify = true, transactionId }: { verify?: boolean; transactionId?: string } = {}): Promise<FulfilResult> {
  markInFlight(p.ref);
  try {
    if (verify && !p.skipVerify) {
      await paymentsApi.verify({ tx_ref: p.ref, transaction_id: transactionId, expected_amount: p.expectedAmount });
    }
    const result = await fulfil(p);
    await removePending(p.ref);
    return result;
  } finally {
    clearInFlight(p.ref);
  }
}

export type RecoveryOutcome =
  | { status: 'completed'; purchase: PendingPurchase; result: FulfilResult }
  | { status: 'abandoned'; purchase: PendingPurchase }
  | { status: 'waiting'; purchase: PendingPurchase }
  | { status: 'failing'; purchase: PendingPurchase; attempts: number; error: any };

/** Try to finish every leftover purchase that no screen is handling. */
export async function recoverPending(): Promise<RecoveryOutcome[]> {
  const out: RecoveryOutcome[] = [];
  for (const p of await listPending()) {
    if (isInFlight(p.ref)) continue;
    try {
      const result = await completePending(p);
      out.push({ status: 'completed', purchase: p, result });
    } catch (e: any) {
      if (isUnpaidError(e)) {
        if (Date.now() - p.createdAt > UNPAID_GIVE_UP_MS) {
          await removePending(p.ref);
          out.push({ status: 'abandoned', purchase: p });
        } else {
          out.push({ status: 'waiting', purchase: p });
        }
      } else {
        const attempts = await bumpAttempts(p.ref);
        out.push({ status: 'failing', purchase: p, attempts, error: e });
      }
    }
  }
  return out;
}
