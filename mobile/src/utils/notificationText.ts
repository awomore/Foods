import type { TFunction } from 'i18next';

/**
 * The server now writes notifications in the reader's language (it learns it
 * from the X-App-Language header). Rows written before that — or before this
 * user's language reached the server — are in English. For the order-status
 * messages the app knows the exact English wording
 * (backend/notifications/locales/en.json), so it shows its own translation
 * instead. Any other notification is shown as the server sent it.
 *
 * Matching is on the exact English title + body, so if the server's wording
 * changes, the message falls back to English rather than showing the wrong text.
 */
const KNOWN: Record<string, { title: string; body: string }> = {
  'Order accepted!\nYour cook has accepted your order.':
    { title: 'accepted_title', body: 'accepted_body' },
  'Cooking started\nYour cook has started preparing your meal.':
    { title: 'preparing_title', body: 'preparing_body' },
  'Your meal is ready!\nFood is ready and waiting for pickup.':
    { title: 'ready_title', body: 'ready_body' },
  'Out for delivery\nYour order has been picked up.':
    { title: 'out_for_delivery_title', body: 'out_for_delivery_body' },
  "It's on its way\nYour order is heading to you.":
    { title: 'in_transit_title', body: 'in_transit_body' },
  'Delivered!\nYour meal has been delivered. Enjoy!':
    { title: 'delivered_title', body: 'delivered_body' },
  'Order cancelled\nYour order has been cancelled.':
    { title: 'cancelled_title', body: 'cancelled_body' },
  'Order cancelled\nThe cook has cancelled your order.':
    { title: 'cancelled_title', body: 'cancelled_by_cook_body' },
};

export function localizeNotification(
  n: { title: string; body: string },
  t: TFunction,
): { title: string; body: string } {
  const hit = KNOWN[`${n.title}\n${n.body}`];
  if (!hit) return { title: n.title, body: n.body };
  return {
    title: t(`notifications.server.${hit.title}`),
    body: t(`notifications.server.${hit.body}`),
  };
}

/** Exposed for the consistency check in scripts/notification-text-test.js. */
export const KNOWN_SERVER_COPY = KNOWN;
