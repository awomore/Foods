/**
 * Sign in with Apple, server side: keep a refresh token per Apple sign-in so it
 * can be revoked when the person deletes their account (App Store guideline
 * 5.1.1(v): apps offering Sign in with Apple revoke the user's tokens on
 * account deletion, via https://appleid.apple.com/auth/revoke).
 *
 * Off until all three are set (the key is a "Sign in with Apple" key from
 * Apple Developer → Keys, enabled for com.foodsbyme.app):
 *   APPLE_TEAM_ID          e.g. 45YU7PFMM3
 *   APPLE_SIWA_KEY_ID      the key's ID
 *   APPLE_SIWA_PRIVATE_KEY the .p8 contents (PEM; literal "\n" is accepted)
 * Nothing here ever blocks sign-in or deletion: failures are logged.
 */
const { SignJWT, importPKCS8 } = require('jose');

const APPLE = 'https://appleid.apple.com';
const clientId = () => process.env.APPLE_BUNDLE_ID ?? 'com.foodsbyme.app';

function isConfigured() {
  return !!(process.env.APPLE_TEAM_ID && process.env.APPLE_SIWA_KEY_ID && process.env.APPLE_SIWA_PRIVATE_KEY);
}

let cached = null; // { secret, exp }
async function clientSecret() {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.exp - 300 > now) return cached.secret;
  const pem = process.env.APPLE_SIWA_PRIVATE_KEY.replace(/\\n/g, '\n');
  const key = await importPKCS8(pem, 'ES256');
  const exp = now + 60 * 60 * 24 * 30; // Apple allows up to 6 months
  const secret = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: process.env.APPLE_SIWA_KEY_ID })
    .setIssuer(process.env.APPLE_TEAM_ID)
    .setIssuedAt(now)
    .setExpirationTime(exp)
    .setAudience(APPLE)
    .setSubject(clientId())
    .sign(key);
  cached = { secret, exp };
  return secret;
}

async function post(path, params) {
  const r = await fetch(`${APPLE}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId(), client_secret: await clientSecret(), ...params }),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`Apple ${path} ${r.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

/**
 * Swap the one-time authorization code from the app (valid 5 minutes, single
 * use) for a refresh token and keep it on the Apple identity row.
 */
async function storeRefreshToken(sql, appleUserId, authorizationCode) {
  if (!isConfigured() || !authorizationCode || !appleUserId) return;
  try {
    const { refresh_token } = await post('/auth/token', { grant_type: 'authorization_code', code: authorizationCode });
    if (!refresh_token) return;
    await sql`
      UPDATE social_identities SET refresh_token = ${refresh_token}
      WHERE provider = 'apple' AND provider_id = ${appleUserId}
    `;
  } catch (err) {
    console.error('[Apple] could not exchange the authorization code:', err.message);
  }
}

/** Revoke every Apple token held for this user, then forget them. */
async function revokeForUser(sql, userId) {
  if (!isConfigured()) return;
  const rows = await sql`
    SELECT id, refresh_token FROM social_identities
    WHERE user_id = ${userId} AND provider = 'apple' AND refresh_token IS NOT NULL
  `.catch(() => []);
  for (const row of rows) {
    try {
      await post('/auth/revoke', { token: row.refresh_token, token_type_hint: 'refresh_token' });
      await sql`UPDATE social_identities SET refresh_token = NULL WHERE id = ${row.id}`;
    } catch (err) {
      console.error('[Apple] could not revoke a token on account deletion:', err.message);
    }
  }
}

module.exports = { isConfigured, storeRefreshToken, revokeForUser };
