'use strict';

/**
 * Account deletion, end to end.
 *
 * POST /auth/delete-account used to flip is_active off and promise "permanently
 * removed within 30 days". Nothing ever removed anything, and a creator's
 * storefront stayed in the feed. App stores check that promise.
 *
 * Now, as on Skodz:
 *   1. deletionBlockers: refuse while money is still moving for this person
 *      (open orders, a payout being sent, earnings not yet paid out), so
 *      deleting never strands anyone's money.
 *   2. requestDeletion: lock the account and take a creator's storefront out
 *      of sight at once; drop push tokens so nothing more is sent.
 *   3. anonymiseDueAccounts (daily): 30 days later, remove the personal data.
 *      The users row stays, because orders, payouts and the ledger point at it
 *      and the money records must stay whole (orders.customer_id is ON DELETE
 *      RESTRICT). Its phone and email are freed, so the person can sign up
 *      again with them.
 *
 * Reviews, orders and other records other people rely on are kept, shown as
 * "Deleted user". Files in Cloudinary (ID documents, photos) are not removed
 * here: their URLs are cleared, so nothing in the app can reach them.
 */

const GRACE_DAYS = 30;

/** Order statuses where food or money is still on its way. */
const OPEN_ORDER_STATUSES = ['pending_payment', 'payment_confirmed', 'accepted', 'preparing', 'ready', 'out_for_delivery', 'in_transit'];

/**
 * Reasons this account can't be deleted yet, as messages for the person.
 * Empty array = go ahead.
 */
async function deletionBlockers(sql, userId) {
  const blockers = [];

  const [asCustomer] = await sql`
    SELECT COUNT(*)::int AS n FROM orders
    WHERE customer_id = ${userId} AND status = ANY(${OPEN_ORDER_STATUSES}::text[]) AND status <> 'pending_payment'
  `;
  if (asCustomer.n > 0) {
    blockers.push(`You have ${asCustomer.n} order(s) still on the way. Wait for them to be delivered or cancelled, then delete your account.`);
  }

  const [cook] = await sql`SELECT id FROM cook_profiles WHERE user_id = ${userId}`;
  if (cook) {
    const [asCook] = await sql`
      SELECT COUNT(*)::int AS n FROM orders
      WHERE cook_id = ${cook.id} AND status = ANY(${OPEN_ORDER_STATUSES}::text[]) AND status <> 'pending_payment'
    `;
    if (asCook.n > 0) {
      blockers.push(`Your kitchen has ${asCook.n} open order(s). Complete or cancel them first, so your customers get their food or their money back.`);
    }

    const [inFlight] = await sql`
      SELECT COUNT(*)::int AS n FROM payouts WHERE cook_id = ${cook.id} AND status IN ('pending', 'processing')
    `;
    if (inFlight.n > 0) {
      blockers.push('A payout to your bank is still being sent. Wait for it to arrive, then delete your account.');
    }

    // Earned but not yet paid out: deleting would forfeit it.
    const [unpaid] = await sql`
      SELECT COUNT(*)::int AS n FROM orders
      WHERE cook_id = ${cook.id} AND payout_status IN ('pending', 'queued')
        AND status IN ('delivered', 'completed') AND refunded_at IS NULL
    `;
    if (unpaid.n > 0) {
      blockers.push('You have earnings that have not been paid out yet. Request a payout from Earnings first. Earnings become payable 24 hours after delivery.');
    }
  }

  return blockers;
}

/**
 * Lock the account and hide it now; the personal data goes after the grace
 * period. Idempotent: a repeat keeps the first request's date.
 */
async function requestDeletion(sql, userId, reason) {
  await sql.begin(async tx => {
    await tx`
      UPDATE users
      SET is_active = false,
          deletion_requested_at = COALESCE(deletion_requested_at, NOW()),
          deletion_reason = ${reason ?? null},
          push_token = NULL,
          updated_at = NOW()
      WHERE id = ${userId}
    `;
    // A creator's storefront, menu and live status disappear at once.
    await tx`
      UPDATE cook_profiles SET is_active = false, is_available = false, is_live = false, updated_at = NOW()
      WHERE user_id = ${userId}
    `;
    await tx`UPDATE rider_profiles SET is_available = false, updated_at = NOW() WHERE user_id = ${userId}`;
    await tx`DELETE FROM push_tokens WHERE user_id = ${userId}`;
  });
}

/** Remove one account's personal data. Safe to run twice. */
async function anonymiseAccount(sql, userId) {
  await sql.begin(async tx => {
    const [u] = await tx`SELECT phone FROM users WHERE id = ${userId} FOR UPDATE`;
    if (!u) return;

    // Rows that are only about this person.
    if (u.phone) await tx`DELETE FROM otp_codes WHERE phone = ${u.phone}`;
    await tx`DELETE FROM push_tokens WHERE user_id = ${userId}`;
    // Without this a Google/Apple sign-in would land back on the old row.
    await tx`DELETE FROM social_identities WHERE user_id = ${userId}`;
    await tx`DELETE FROM customer_health_profiles WHERE user_id = ${userId}`;
    await tx`DELETE FROM identity_verifications WHERE user_id = ${userId}`;
    await tx`DELETE FROM address_verifications WHERE user_id = ${userId}`;
    await tx`DELETE FROM bank_verifications WHERE user_id = ${userId}`;
    await tx`DELETE FROM search_history WHERE user_id = ${userId}`;
    await tx`DELETE FROM customer_interest_graphs WHERE user_id = ${userId}`;
    await tx`DELETE FROM user_cuisine_preferences WHERE user_id = ${userId}`;
    await tx`DELETE FROM user_interaction_signals WHERE user_id = ${userId}`;
    await tx`DELETE FROM notifications WHERE user_id = ${userId}`;
    await tx`DELETE FROM notify_when_available WHERE user_id = ${userId}`;
    await tx`DELETE FROM user_connections WHERE requester_id = ${userId} OR recipient_id = ${userId}`;
    // Their own posts and photos.
    await tx`DELETE FROM customer_posts WHERE user_id = ${userId}`;

    await tx`
      UPDATE customer_profiles
      SET default_address = NULL, default_address_label = NULL, default_latitude = NULL, default_longitude = NULL,
          saved_addresses = NULL, allergens = NULL, dislikes = NULL, dietary_type = NULL, updated_at = NOW()
      WHERE user_id = ${userId}
    `;

    await tx`
      UPDATE cook_profiles
      SET display_name = 'Deleted creator', username = NULL, profile_slug = NULL, pronouns = NULL,
          bio = NULL, avatar_url = NULL, storefront_title = NULL, storefront_bio = NULL,
          banner_image_url = NULL, kitchen_photos = NULL, profile_video_url = NULL, cover_image = NULL,
          brand_logo = NULL, social_banner = NULL,
          location = NULL, lga = NULL, admin_area = NULL, latitude = NULL, longitude = NULL, lat = NULL, lng = NULL,
          service_address = NULL,
          instagram_handle = NULL, tiktok_handle = NULL, youtube_url = NULL, youtube_handle = NULL, twitter_handle = NULL,
          social_oauth_data = NULL, social_verification_code = NULL, social_verified_handle = NULL,
          bank_account_number = NULL, bank_account_name = NULL,
          id_doc_url = NULL, nin_number = NULL, address_proof_url = NULL, food_safety_cert_url = NULL,
          nafdac_certificate_url = NULL, other_certificates = NULL, health_credential_number = NULL,
          is_active = false, is_available = false, is_live = false, updated_at = NOW()
      WHERE user_id = ${userId}
    `;

    await tx`
      UPDATE rider_profiles
      SET full_name = 'Deleted rider', phone = '', vehicle_plate = NULL,
          government_id_url = NULL, vehicle_registration_url = NULL,
          bank_account_number = NULL, bank_account_name = NULL,
          current_latitude = NULL, current_longitude = NULL,
          kyc_verified_name = NULL, kyc_verified_dob = NULL, kyc_verified_phone = NULL, kyc_document_id = NULL,
          is_available = false, updated_at = NOW()
      WHERE user_id = ${userId}
    `;

    await tx`
      UPDATE users
      SET email = NULL, phone = NULL, password_hash = NULL, full_name = 'Deleted user', username = NULL,
          avatar_url = NULL, bio = NULL, push_token = NULL, device_fingerprints = NULL, deletion_reason = NULL,
          is_active = false, anonymised_at = NOW(), updated_at = NOW()
      WHERE id = ${userId}
    `;
  });
}

/**
 * Anonymise every account whose grace period has ended. One failure doesn't
 * stop the rest; it is retried on the next run.
 */
async function anonymiseDueAccounts(sql, { graceDays = GRACE_DAYS, limit = 200 } = {}) {
  const due = await sql`
    SELECT id FROM users
    WHERE deletion_requested_at IS NOT NULL AND anonymised_at IS NULL
      AND deletion_requested_at <= NOW() - make_interval(days => ${graceDays}::int)
    ORDER BY deletion_requested_at
    LIMIT ${limit}
  `;
  let done = 0;
  const failed = [];
  for (const { id } of due) {
    try {
      await anonymiseAccount(sql, id);
      done++;
    } catch (e) {
      failed.push(id);
      console.error(`[AccountDeletion] could not anonymise ${id}:`, e.message);
    }
  }
  return { due: due.length, done, failed };
}

/** What to tell someone who signs in to an account they asked us to delete. */
const PENDING_DELETION_MESSAGE =
  'This account is being deleted, as you asked. To keep it, email privacy@foodsbyme.com before the 30 days are up.';

module.exports = {
  GRACE_DAYS, deletionBlockers, requestDeletion, anonymiseAccount, anonymiseDueAccounts, PENDING_DELETION_MESSAGE,
};
