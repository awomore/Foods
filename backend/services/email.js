const nodemailer = require('nodemailer');

const ADMIN_EMAIL = process.env.ADMIN_ALERT_EMAIL || 'aolusegun7@gmail.com';

let _transporter = null;
function transporter() {
  if (!_transporter) {
    _transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });
  }
  return _transporter;
}

/**
 * Send a plain-text alert email to the admin address.
 * Silently logs on failure — never throws, so callers don't need try/catch.
 */
async function sendAdminAlert(subject, body) {
  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    console.warn('[email] GMAIL_USER or GMAIL_APP_PASSWORD not set — skipping alert:', subject);
    return;
  }
  try {
    await transporter().sendMail({
      from: `"FOODSbyme Alerts" <${process.env.GMAIL_USER}>`,
      to: ADMIN_EMAIL,
      subject,
      text: body,
    });
    console.log(`[email] Alert sent: ${subject}`);
  } catch (err) {
    console.error('[email] Failed to send alert:', err.message);
  }
}

/**
 * Email to a user (not the admin), through Resend. The Gmail account above is
 * for alerts to ourselves only: it is a personal mailbox with a 500-a-day limit.
 * Off until RESEND_API_KEY is set; the sending domain (EMAIL_FROM) must be
 * verified in Resend first or every send is refused.
 * Returns { ok, error? }; never throws.
 */
let _resend = null;
const userEmailEnabled = () => Boolean(process.env.RESEND_API_KEY);

async function sendUserEmail({ to, subject, text, html }) {
  if (!userEmailEnabled()) return { ok: false, error: 'RESEND_API_KEY not set' };
  try {
    if (!_resend) {
      const { Resend } = require('resend');
      _resend = new Resend(process.env.RESEND_API_KEY);
    }
    const { error } = await _resend.emails.send({
      from: process.env.EMAIL_FROM || 'FOODS <notifications@foodsbyme.com>',
      to,
      subject,
      text,
      html,
    });
    if (error) return { ok: false, error: error.message ?? String(error) };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

module.exports = { sendAdminAlert, sendUserEmail, userEmailEnabled };
