'use strict';

/**
 * Columns of cook_profiles only the cook may read: bank and identity details,
 * document URLs, exact location, payout state, social-login data and the
 * social-verification secret. Any route that selects cp.* and answers someone
 * other than the cook must pass each row through stripOwnerOnly.
 *
 * Shared because the list lived inside routes/cooks.js (fix b94c895) and the
 * home feed and discover, which also select cp.* for anyone, never used it:
 * the public home feed returned every listed creator's bank account number,
 * NIN, ID-document links and social OAuth data.
 */
const OWNER_ONLY_COLUMNS = [
  'bank_name', 'bank_account_number', 'bank_account_name', 'bank_code',
  'nin_number', 'id_doc_url', 'address_proof_type', 'address_proof_url',
  'food_safety_cert_url', 'nafdac_certificate_url', 'other_certificates',
  'health_credential_number', 'flutterwave_subaccount_id', 'social_verification_code',
  'payout_blocked', 'payout_blocked_reason', 'otp_required',
  'latitude', 'longitude', 'lat', 'lng', 'service_address',
  'social_oauth_data',
];

function stripOwnerOnly(row) {
  if (!row || typeof row !== 'object') return row;
  for (const col of OWNER_ONLY_COLUMNS) delete row[col];
  return row;
}

module.exports = { OWNER_ONLY_COLUMNS, stripOwnerOnly };
