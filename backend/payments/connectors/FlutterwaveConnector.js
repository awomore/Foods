const { PaymentConnector } = require('../PaymentConnector');

const FW_BASE = 'https://api.flutterwave.com/v3';

// Flutterwave acknowledges a refund it has queued with an HTTP 400 whose body is
//   { status: "error", data: { message: "Refund request successfully logged" } }
// The refund IS accepted and processes. Reading it as a rejection makes callers
// fall back to a wallet credit on top of the real card refund, paying the
// customer twice. (Seen live on Skodz, 2026-07-13; some replies are a 200 with
// the same message.)
const REFUND_LOGGED_RE = /refund request successfully logged/i;

/**
 * POST to Flutterwave and return { httpStatus, body }. Throws an error with
 * code CONNECTOR_OUTCOME_UNKNOWN when the request may have reached Flutterwave
 * but no readable answer came back (network failure, timeout, an HTML error
 * page). For money-moving calls that means "it may have happened": the caller
 * must not treat it as a rejection and try another way to pay.
 */
async function postForOutcome(url, headers, payload) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
  } catch (e) {
    const err = new Error(`No answer from Flutterwave (${e.message})`);
    err.code = 'CONNECTOR_OUTCOME_UNKNOWN';
    throw err;
  }
  const text = await res.text().catch(() => '');
  try {
    return { httpStatus: res.status, body: JSON.parse(text) };
  } catch {
    const err = new Error(`Unreadable answer from Flutterwave (HTTP ${res.status})`);
    err.code = 'CONNECTOR_OUTCOME_UNKNOWN';
    throw err;
  }
}

/**
 * FlutterwaveConnector — the current FOODS payment rail, extracted verbatim from
 * routes/payments.js, routes/wallet.js and routes/earnings.js into the shared
 * PaymentConnector contract. Behavior is intentionally identical; this is a
 * refactor, not a rewrite.
 *
 * Flutterwave settles NGN plus several other African currencies and USD/EUR/GBP,
 * so it is FOODS's core African rail. Capability fields below are read by the
 * orchestrator's router.
 */
class FlutterwaveConnector extends PaymentConnector {
  constructor({ secret = process.env.FLUTTERWAVE_SECRET_KEY, webhookHash = process.env.FLUTTERWAVE_WEBHOOK_HASH } = {}) {
    super();
    this._secret = secret;
    this._webhookHash = webhookHash;
  }

  get id() { return 'flutterwave'; }
  get countries() { return ['NG', 'GH', 'KE', 'UG', 'ZA', 'TZ', 'RW', 'ZM']; }
  get currencies() { return ['NGN', 'GHS', 'KES', 'UGX', 'ZAR', 'TZS', 'RWF', 'ZMW', 'USD', 'EUR', 'GBP']; }
  get methods() { return ['card', 'bank', 'momo', 'ussd']; }
  get configured() { return Boolean(this._secret); }

  _authHeaders(extra = {}) {
    return { Authorization: `Bearer ${this._secret}`, ...extra };
  }

  /** Normalize Flutterwave's payment_type into our shared method vocabulary. */
  static _method(paymentType) {
    switch (paymentType) {
      case 'card': return 'card';
      case 'account':
      case 'banktransfer':
      case 'bank_transfer': return 'bank';
      case 'mobilemoney':
      case 'mobilemoneyghana':
      case 'mpesa': return 'momo';
      case 'ussd': return 'ussd';
      default: return paymentType || 'unknown';
    }
  }

  /** @param {import('../PaymentConnector').ChargeIntent} intent */
  async createCharge(intent) {
    const payload = {
      tx_ref: intent.reference,
      amount: parseFloat(intent.amount).toFixed(2),
      currency: intent.currency,
      redirect_url: intent.redirectUrl,
      customer: {
        email: intent.customer?.email,
        phonenumber: intent.customer?.phone,
        name: intent.customer?.name,
      },
      customizations: {
        title: 'FOODSbyme',
        description: intent.description ?? 'FOODSbyme order',
        logo: 'https://foodsbyme.com/logo.png',
      },
      meta: intent.meta ?? {},
    };

    const fwRes = await fetch(`${FW_BASE}/payments`, {
      method: 'POST',
      headers: this._authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
    });
    const fwData = await fwRes.json();

    if (fwData.status !== 'success') {
      const err = new Error(fwData.message ?? 'Payment provider error');
      err.code = 'CONNECTOR_CHARGE_FAILED';
      err.detail = fwData;
      throw err;
    }

    return { reference: intent.reference, redirectLink: fwData.data.link };
  }

  /** @param {{reference?:string, providerTxId?:string}} ref */
  async verifyCharge({ reference, providerTxId } = {}) {
    const endpoint = providerTxId
      ? `${FW_BASE}/transactions/${providerTxId}/verify`
      : `${FW_BASE}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`;

    const fwRes = await fetch(endpoint, { headers: this._authHeaders() });
    const fwData = await fwRes.json();

    const ok = fwData.status === 'success' && fwData.data?.status === 'successful';
    return {
      successful: ok,
      reference: fwData.data?.tx_ref ?? reference,
      providerTxId: fwData.data?.id != null ? String(fwData.data.id) : undefined,
      amount: fwData.data?.amount != null ? parseFloat(fwData.data.amount) : undefined,
      currency: fwData.data?.currency,
      method: FlutterwaveConnector._method(fwData.data?.payment_type),
      meta: fwData.data?.meta ?? {},
      raw: fwData,
    };
  }

  /**
   * Cook payout via Flutterwave Transfers. Mirrors flutterwaveTransfer() in
   * routes/earnings.js, returning a normalized TransferResult.
   * @param {import('../PaymentConnector').PayoutDestination} dest
   * @param {{amount:number,currency:string,reference:string,narration?:string}} money
   */
  async payout(dest, money) {
    // Throws CONNECTOR_OUTCOME_UNKNOWN when the transfer may have been made but
    // the answer was lost. Only a readable refusal comes back as accepted:false.
    const { httpStatus, body: fwData } = await postForOutcome(
      `${FW_BASE}/transfers`,
      this._authHeaders({ 'Content-Type': 'application/json' }),
      {
        account_bank: dest.bankCode,
        account_number: dest.accountNumber,
        amount: money.amount,
        narration: money.narration ?? `FOODSbyme payout - ${money.reference}`,
        currency: money.currency,
        reference: money.reference,
        beneficiary_name: dest.accountName ?? undefined,
      },
    );
    if (httpStatus >= 500 && fwData.status !== 'success') {
      const err = new Error(`Flutterwave answered HTTP ${httpStatus}: ${fwData.message ?? 'no message'}`);
      err.code = 'CONNECTOR_OUTCOME_UNKNOWN';
      throw err;
    }

    if (fwData.status === 'success') {
      return { accepted: true, providerTransferId: fwData.data?.id != null ? String(fwData.data.id) : undefined };
    }
    return { accepted: false, failureReason: fwData.message ?? 'Transfer rejected by Flutterwave' };
  }

  /**
   * Reverse a charge (full or partial) back to the buyer. Mirrors the refund
   * call in routes/orders.js; passing money.amount enables partial refunds.
   * @param {{providerTxId:string,reference:string}} charge
   * @param {{amount?:number,currency?:string}} money
   */
  async refund(charge, money = {}) {
    const body = money.amount != null ? { amount: money.amount } : {};
    // Throws CONNECTOR_OUTCOME_UNKNOWN when the refund may have been made but
    // the answer was lost: crediting the wallet as well could pay twice.
    const { httpStatus, body: fwData } = await postForOutcome(
      `${FW_BASE}/transactions/${charge.providerTxId}/refund`,
      this._authHeaders({ 'Content-Type': 'application/json' }),
      body,
    );

    if (fwData.status === 'success') {
      return { accepted: true, providerTransferId: fwData.data?.id != null ? String(fwData.data.id) : undefined };
    }
    const ack = fwData.data?.message ?? fwData.message;
    if (typeof ack === 'string' && REFUND_LOGGED_RE.test(ack)) {
      return { accepted: true, providerTransferId: fwData.data?.id != null ? String(fwData.data.id) : undefined };
    }
    if (httpStatus >= 500) {
      const err = new Error(`Flutterwave answered HTTP ${httpStatus}: ${fwData.message ?? 'no message'}`);
      err.code = 'CONNECTOR_OUTCOME_UNKNOWN';
      throw err;
    }
    return { accepted: false, failureReason: fwData.message ?? 'Refund rejected by Flutterwave' };
  }

  /**
   * Resolve a bank account to its owner's name. Mirrors flutterwaveResolveAccount
   * in routes/bankVerify.js. Throws when unconfigured (route maps that to a 502),
   * returns null when the account can't be resolved.
   * @param {{accountNumber:string, bankCode:string}} acct
   */
  async verifyBankAccount({ accountNumber, bankCode }) {
    if (!this.configured) {
      throw new Error('FLUTTERWAVE_SECRET_KEY not configured — bank verification unavailable');
    }
    const res = await fetch(
      `${FW_BASE}/accounts/resolve?account_number=${accountNumber}&account_bank=${bankCode}`,
      { headers: this._authHeaders() },
    );
    const data = await res.json().catch(() => ({}));
    // A rejected key or a Flutterwave outage is not "no such account": throw, so
    // the route answers "service unavailable" instead of telling the user their
    // correct account number is wrong.
    if (res.status === 401 || res.status === 403 || res.status >= 500 || /secret key|unauthori[sz]ed/i.test(data.message ?? '')) {
      const err = new Error(`Flutterwave account resolve failed (${res.status}): ${data.message ?? 'no message'}`);
      err.code = 'CONNECTOR_UNAVAILABLE';
      throw err;
    }
    if (data.status !== 'success' || !data.data?.account_name) return null;
    return data.data; // { account_name, ... }
  }

  /**
   * List banks for a country. Non-critical: returns [] when unconfigured so the
   * caller falls back to a cached/hardcoded list (matches routes/bankVerify.js).
   */
  async listBanks(country = 'NG') {
    if (!this.configured) return [];
    const res = await fetch(`${FW_BASE}/banks/${country}`, { headers: this._authHeaders() });
    const data = await res.json();
    return data.data ?? [];
  }

  /**
   * KYC identity lookup (BVN / NIN). Mirrors verifyWithFlutterwave in routes/fleet.js.
   * Throws when unconfigured. @param {'bvn'|'nin'} type @param {string} value
   */
  async kycLookup(type, value) {
    if (!this.configured) throw new Error('FLUTTERWAVE_SECRET_KEY not set');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(`${FW_BASE}/kyc/${type}/${value}`, {
        headers: this._authHeaders(),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      const data = await res.json();
      console.log(`[KYC] Flutterwave ${type} response:`, JSON.stringify(data).slice(0, 300));
      return { ok: res.ok && data.status === 'success', data };
    } catch (err) {
      clearTimeout(timeout);
      throw err;
    }
  }

  /** verif-hash header check, matching routes/payments.js webhook handler. */
  verifyWebhookSignature(headers) {
    const signature = headers['verif-hash'];
    // Caller decides the fail-open/closed policy for a missing hash (see orchestrator).
    if (!this._webhookHash) return null; // null = "no secret configured"
    return signature === this._webhookHash;
  }

  /**
   * Poll a transfer's current status (for payout reconciliation when the
   * transfer webhook is dropped). Mirrors verifyCharge on the payout side.
   * @param {string} providerTransferId Flutterwave's transfer id
   * @returns {Promise<{status:'completed'|'failed'|'pending', raw:object}>}
   */
  async verifyTransfer(providerTransferId) {
    const res = await fetch(`${FW_BASE}/transfers/${providerTransferId}`, { headers: this._authHeaders() });
    const data = await res.json();
    const s = String(data?.data?.status ?? '').toUpperCase();
    const status = s === 'SUCCESSFUL' ? 'completed' : (s === 'FAILED' ? 'failed' : 'pending');
    return { status, raw: data };
  }

  /** @returns {import('../PaymentConnector').NormalizedEvent} */
  parseWebhook(headers, body) {
    const { event, data } = body ?? {};
    // Charges carry tx_ref; transfers (payouts) carry our `reference` (payout_<id>).
    const reference = data?.tx_ref ?? data?.reference ?? String(data?.id ?? event ?? '');
    const dedupeKey = reference;

    let type = 'unknown';
    if (event === 'charge.completed' && data?.status === 'successful') type = 'charge.succeeded';
    else if (event === 'charge.failed') type = 'charge.failed';
    else if (event === 'transfer.completed') {
      // A single event; data.status ('SUCCESSFUL' | 'FAILED') decides the outcome.
      type = String(data?.status ?? '').toUpperCase() === 'SUCCESSFUL' ? 'transfer.completed' : 'transfer.failed';
    }

    return {
      type,
      reference: data?.tx_ref ?? reference,
      providerTxId: data?.id != null ? String(data.id) : undefined,
      amount: data?.amount != null ? parseFloat(data.amount) : undefined,
      currency: data?.currency,
      dedupeKey,
      raw: body,
    };
  }
}

module.exports = { FlutterwaveConnector };
