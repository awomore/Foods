const express = require('express');
const router = express.Router();
const { authenticate } = require('../middleware/auth');
const { sql } = require('../supabase/db');
const { notifyAndPush } = require('../services/push');
const { msg } = require('../notifications/i18n');
const { orchestrator } = require('../payments/orchestrator');
const ledger = require('../payments/ledger');
const { toMinor, fromMinor } = require('../payments/money');
const crypto = require('crypto');
const { DISPUTE_WINDOW_HOURS } = require('../utils/disputeWindow');

// An order is payable once its dispute window has closed and no dispute is open on it.
const ORDER_PAYABLE = (sql) => sql`payout_status = 'pending' AND status IN ('delivered', 'completed')
  AND COALESCE(dispute_window_closes_at, COALESCE(delivered_at, updated_at) + ${`${DISPUTE_WINDOW_HOURS} hours`}::interval) <= NOW()
  AND NOT EXISTS (SELECT 1 FROM disputes d WHERE d.order_id = orders.id AND d.status NOT IN ('resolved', 'closed'))`;

/**
 * What a payout requested now would pay the cook, in their currency: delivered
 * orders past their dispute window, tips, delivered meal-plan meals past their 24-hour complaint window,
 * and digital sales (recipe books, courses, memberships) past their 24-hour
 * hold. The payout request and the earnings screen both read this, so the
 * balance a cook sees is the balance they can withdraw.
 */
async function payableBalance(sql, cook) {
  const currency = cook.currency_code ?? 'NGN';
  const [orders, tips, meals, digital] = await Promise.all([
    sql`SELECT COALESCE(SUM(cook_payout), 0) AS amount,
               COALESCE(SUM(cook_payout_minor), 0) AS amount_minor
        FROM orders WHERE cook_id = ${cook.id} AND ${ORDER_PAYABLE(sql)}`,
    sql`SELECT COALESCE(SUM(amount), 0) AS amount
        FROM tips WHERE cook_id = ${cook.id} AND payout_status = 'pending'`,
    sql`SELECT COALESCE(SUM(payout_minor), 0) AS amount_minor
        FROM meal_plan_meals WHERE cook_id = ${cook.id} AND payout_status = 'pending'
          AND status = 'delivered' AND delivered_at < NOW() - INTERVAL '24 hours'
          AND currency_code = ${currency}`,
    sql`SELECT COALESCE(SUM(payout_minor), 0) AS amount_minor
        FROM creator_sales WHERE cook_id = ${cook.id} AND payout_status = 'pending'
          AND available_at <= NOW() AND currency_code = ${currency}`,
  ]);
  const ordersAmount  = parseFloat(orders[0]?.amount ?? 0);
  const tipsAmount    = parseFloat(tips[0]?.amount ?? 0);
  const mealsAmount   = fromMinor(Number(meals[0]?.amount_minor ?? 0), currency);
  const digitalAmount = fromMinor(Number(digital[0]?.amount_minor ?? 0), currency);
  return {
    ordersAmountMinor: Number(orders[0]?.amount_minor ?? 0),
    digitalAmount,
    total: ordersAmount + tipsAmount + mealsAmount + digitalAmount,
  };
}

// ── GET /api/earnings ────────────────────────────────────────────────────────
// Cook's earnings summary + breakdown
router.get('/', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id, currency_code FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });
    const { id: cookId, currency_code } = cooks[0];

    const { period = 'week' } = req.query;

    // date_trunc('day', CURRENT_DATE) === CURRENT_DATE, so map 'today' -> 'day'.
    // Pass the unit as a text param rather than nesting a sql`` fragment —
    // @neondatabase/serverless serializes nested fragments used in a value
    // position as a JSON parameter, producing an invalid-timestamp 500.
    const truncUnit =
      period === 'today' ? 'day' :
      period === 'month' ? 'month' :
      period === 'year'  ? 'year'  : 'week';

    const [summary, daily, pending, preorders] = await Promise.all([
      // Period summary
      sql`
        SELECT
          COUNT(*) AS total_orders,
          COALESCE(SUM(cook_payout), 0) AS total_earned,
          COALESCE(SUM(platform_fee), 0) AS platform_fees,
          COALESCE(SUM(delivery_fee), 0) AS delivery_fees,
          ROUND(AVG(unit_price)::numeric, 2) AS avg_order_value
        FROM orders
        WHERE cook_id = ${cookId}
          AND status IN ('delivered', 'completed', 'in_transit', 'ready', 'accepted', 'preparing')
          AND created_at >= date_trunc(${truncUnit}, CURRENT_DATE)
      `,
      // Daily breakdown (last 7 days)
      sql`
        SELECT
          DATE(created_at) AS day,
          COUNT(*) AS orders,
          COALESCE(SUM(cook_payout), 0) AS earned
        FROM orders
        WHERE cook_id = ${cookId}
          AND status IN ('delivered', 'completed', 'in_transit', 'ready', 'accepted', 'preparing')
          AND created_at >= NOW() - INTERVAL '7 days'
        GROUP BY DATE(created_at)
        ORDER BY day ASC
      `,
      // Pending payouts: everything a payout requested now would pay
      payableBalance(sql, { id: cookId, currency_code }),
      // Upcoming pre-orders value
      sql`
        SELECT COALESCE(SUM(cook_payout), 0) AS upcoming_amount, COUNT(*) AS upcoming_count
        FROM orders
        WHERE cook_id = ${cookId}
          AND status IN ('paid', 'confirmed')
          AND order_type = 'preorder'
      `,
    ]);

    // Lifetime
    const lifetime = await sql`
      SELECT COALESCE(SUM(cook_payout), 0) AS total FROM orders
      WHERE cook_id = ${cookId} AND status IN ('delivered', 'completed')
    `;

    // Digital sales (recipe books, courses, memberships), in the cook's currency
    const [digital] = await sql`
      SELECT
        COALESCE(SUM(payout_minor) FILTER (WHERE payout_status = 'pending' AND available_at > NOW()), 0) AS held_minor,
        COALESCE(SUM(payout_minor) FILTER (WHERE payout_status <> 'refunded'), 0) AS lifetime_minor,
        COUNT(*) FILTER (WHERE payout_status <> 'refunded' AND created_at >= date_trunc(${truncUnit}, CURRENT_DATE)) AS period_sales,
        COALESCE(SUM(payout_minor) FILTER (WHERE payout_status <> 'refunded' AND created_at >= date_trunc(${truncUnit}, CURRENT_DATE)), 0) AS period_minor
      FROM creator_sales
      WHERE cook_id = ${cookId} AND currency_code = ${currency_code ?? 'NGN'}
    `;
    const cur = currency_code ?? 'NGN';

    // Payout history
    const payouts = await sql`
      SELECT * FROM payouts WHERE cook_id = ${cookId}
      ORDER BY created_at DESC LIMIT 10
    `;

    // Savings balance
    const savings = await sql`
      SELECT * FROM cook_savings WHERE cook_id = ${cookId}
    `;

    res.json({
      period,
      currency_code,
      summary: summary[0],
      daily_breakdown: daily,
      pending_payout: pending.total,
      digital_sales: {
        // Sold in this period (creator's share), still in the 24-hour hold, and all-time.
        period_count: parseInt(digital?.period_sales ?? 0),
        period_earned: fromMinor(Number(digital?.period_minor ?? 0), cur),
        held: fromMinor(Number(digital?.held_minor ?? 0), cur),
        available: pending.digitalAmount,
        lifetime_earned: fromMinor(Number(digital?.lifetime_minor ?? 0), cur),
      },
      upcoming_preorders: {
        amount: parseFloat(preorders[0]?.upcoming_amount ?? 0),
        count: parseInt(preorders[0]?.upcoming_count ?? 0),
      },
      lifetime_earned: parseFloat(lifetime[0]?.total ?? 0),
      recent_payouts: payouts,
      savings: savings[0] ?? null,
    });
  } catch (err) {
    console.error('GET /earnings:', err);
    res.status(500).json({ error: 'Failed to fetch earnings' });
  }
});

// ── GET /api/earnings/orders ─────────────────────────────────────────────────
// Recent delivered orders for the cook
router.get('/orders', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });

    const { limit = 20, offset = 0 } = req.query;

    const orders = await sql`
      SELECT o.id, o.status, o.cook_payout, o.currency_code, o.created_at,
             o.payout_status, mi.title AS item_title,
             u.full_name AS customer_name
      FROM orders o
      JOIN menu_items mi ON mi.id = o.menu_item_id
      JOIN users u ON u.id = o.customer_id
      WHERE o.cook_id = ${cooks[0].id}
        AND o.status IN ('delivered', 'completed', 'in_transit', 'ready', 'accepted', 'preparing', 'payment_confirmed')
      ORDER BY o.created_at DESC
      LIMIT ${Math.min(parseInt(limit), 100)} OFFSET ${parseInt(offset)}
    `;

    res.json({ orders });
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch earnings orders' });
  }
});

// ── POST /api/earnings/payout ───────────────────────────────────────────────
router.post('/payout', authenticate, async (req, res) => {
  try {
    const cooks = await sql`SELECT id, bank_account_number, bank_account_name, bank_name, bank_code, currency_code, bank_verified, payout_blocked, payout_blocked_reason FROM cook_profiles WHERE user_id = ${req.user.id}`;
    if (!cooks.length) return res.status(403).json({ error: 'Cook profile required' });
    const cook = cooks[0];

    if (!cook.bank_account_number) {
      return res.status(400).json({ error: 'No bank account configured' });
    }

    // Phase 7: Require Flutterwave bank verification before payout
    // Changing the account clears the verification, so check the saved one now.
    // Only Nigerian accounts can be looked up; the bank's own name replaces the typed one.
    if (!cook.bank_verified && cook.bank_code && /^\d{10}$/.test(cook.bank_account_number) && (cook.currency_code ?? 'NGN') === 'NGN') {
      let resolved = null;
      try {
        resolved = await orchestrator.verifyBankAccount({ accountNumber: cook.bank_account_number, bankCode: cook.bank_code }, { country: 'NG' });
      } catch (e) {
        console.error('Payout bank check failed:', e.message);
        return res.status(503).json({ error: 'We could not check your bank account right now. Please try again shortly.', code: 'BANK_CHECK_UNAVAILABLE' });
      }
      if (resolved?.account_name) {
        const [ok] = await sql`
          UPDATE cook_profiles SET bank_verified = true, bank_verified_at = NOW(), bank_account_name = ${resolved.account_name}
          WHERE id = ${cook.id} AND bank_account_number = ${cook.bank_account_number} AND bank_code = ${cook.bank_code}
          RETURNING bank_account_name
        `;
        if (ok) { cook.bank_verified = true; cook.bank_account_name = ok.bank_account_name; }
      }
    }

    if (!cook.bank_verified) {
      return res.status(403).json({
        error: 'Bank account not verified. Please verify your account number via Settings before requesting a payout.',
        code: 'BANK_NOT_VERIFIED',
      });
    }

    // Phase 7: Block payout if cook profile is payout_blocked
    if (cook.payout_blocked) {
      return res.status(403).json({
        error: `Payouts blocked: ${cook.payout_blocked_reason ?? 'Unresolved compliance issue. Contact support.'}`,
        code: 'PAYOUT_BLOCKED',
      });
    }

    // Phase 7: Block payout if there are open disputes
    const openDisputes = await sql`
      SELECT COUNT(*) AS count FROM disputes d
      JOIN orders o ON o.id = d.order_id
      WHERE o.cook_id = ${cook.id}
        AND d.status NOT IN ('resolved','closed')
    `;
    if (parseInt(openDisputes[0].count) > 0) {
      return res.status(403).json({
        error: `You have ${openDisputes[0].count} unresolved dispute(s). Payouts are held until disputes are settled.`,
        code: 'OPEN_DISPUTES',
        dispute_count: parseInt(openDisputes[0].count),
      });
    }

    const { type = 'standard' } = req.body;

    // Wrap the payout creation in a transaction with an advisory lock to prevent
    // concurrent payout requests from the same cook resulting in double-transfer.
    let payout;
    let amount;
    let instant_fee;
    let ordersAmountMinor = 0; // minor-unit orders portion, for the ledger draw-down
    try {
      await sql.begin(async sql => {
        // Serialise payout requests per cook — only one can hold this lock at a time
        await sql`SELECT pg_advisory_xact_lock(('x' || md5(${cook.id}))::bit(64)::bigint)`;

        // Reject if a payout is already in progress (pending or processing)
        const inFlight = await sql`
          SELECT id FROM payouts WHERE cook_id = ${cook.id} AND status IN ('pending', 'processing')
        `;
        if (inFlight.length) {
          const err = new Error('A payout is already in progress. Please wait for it to complete before requesting another.');
          err.code = 'PAYOUT_IN_FLIGHT';
          throw err;
        }

        // Calculate pending payout (orders + tips + delivered meal-plan meals
        // and digital sales whose 24-hour hold has passed, in the cook's currency)
        const balance = await payableBalance(sql, cook);
        ordersAmountMinor  = balance.ordersAmountMinor;
        amount = balance.total;
        instant_fee = type === 'instant' ? Math.min(amount * 0.01, 500) : 0;

        if (amount < 1000) {
          const err = new Error('Minimum payout amount is ₦1,000');
          err.code = 'MIN_PAYOUT';
          throw err;
        }

        // Phase 2c dual-write — mirror the money amounts in minor units (kobo).
        const currency = cook.currency_code ?? 'NGN';
        const payoutRows = await sql`
          INSERT INTO payouts (cook_id, amount, currency_code, type, instant_fee, status,
                               amount_minor, instant_fee_minor)
          VALUES (${cook.id}, ${amount}, ${currency}, ${type}, ${instant_fee}, 'pending',
                  ${toMinor(amount, currency)}, ${toMinor(instant_fee, currency)})
          RETURNING *
        `;
        payout = payoutRows;

        // Mark orders and tips as payout queued atomically within the transaction
        await Promise.all([
          sql`UPDATE orders SET payout_status = 'queued', payout_batch_id = ${payoutRows[0].id}
              WHERE cook_id = ${cook.id} AND ${ORDER_PAYABLE(sql)}`,
          sql`UPDATE tips SET payout_status = 'queued', payout_batch_id = ${String(payoutRows[0].id)}
              WHERE cook_id = ${cook.id} AND payout_status = 'pending'`,
          sql`UPDATE meal_plan_meals SET payout_status = 'queued', payout_batch_id = ${String(payoutRows[0].id)}
              WHERE cook_id = ${cook.id} AND payout_status = 'pending' AND status = 'delivered'
                AND delivered_at < NOW() - INTERVAL '24 hours' AND currency_code = ${cook.currency_code ?? 'NGN'}`,
          sql`UPDATE creator_sales SET payout_status = 'queued', payout_batch_id = ${String(payoutRows[0].id)}
              WHERE cook_id = ${cook.id} AND payout_status = 'pending'
                AND available_at <= NOW() AND currency_code = ${cook.currency_code ?? 'NGN'}`,
        ]);
      });
    } catch (txErr) {
      if (txErr.code === 'PAYOUT_IN_FLIGHT') {
        return res.status(409).json({ error: txErr.message, code: 'PAYOUT_IN_FLIGHT' });
      }
      if (txErr.code === 'MIN_PAYOUT') {
        return res.status(400).json({ error: txErr.message });
      }
      throw txErr;
    }

    // Attempt payout transfer through the orchestrator if bank details are configured
    if (cook.bank_account_number && cook.bank_code) {
      // Three outcomes, and only one of them may put the money back:
      //   accepted        → processing; the webhook / reconciliation settles it.
      //   refused         → failed; orders back to pending so the cook can retry.
      //   outcome unknown → the transfer may have left (timeout, lost answer).
      //     Reverting would let the cook request it again under a NEW reference
      //     and be paid twice (the Skodz withdrawal bug). Leave it processing,
      //     which blocks another request, and alert a person to check.
      let transferResult;
      try {
        transferResult = await orchestrator.payout(
          {
            bankCode: cook.bank_code,
            accountNumber: cook.bank_account_number,
            accountName: cook.bank_account_name ?? undefined,
          },
          {
            amount: amount - instant_fee,
            currency: cook.currency_code ?? 'NGN',
            reference: `payout_${payout[0].id}`,
            narration: `FOODSbyme payout - ${payout[0].id}`,
          },
        );
      } catch (e) {
        if (e.code !== 'CONNECTOR_OUTCOME_UNKNOWN') {
          transferResult = { accepted: false, failureReason: e.message };
        } else {
          console.error(`[Payout] payout ${payout[0].id}: transfer outcome unknown —`, e.message);
          await sql`
            UPDATE payouts
            SET status = 'processing', flutterwave_transfer_ref = ${`payout_${payout[0].id}`},
                failure_reason = ${`Outcome unknown, check the gateway: ${e.message}`}
            WHERE id = ${payout[0].id}
          `.catch(err => console.error(`[Payout] could not mark payout ${payout[0].id} in doubt:`, err.message));
          require('../services/email').sendAdminAlert(
            `[FOODSbyme] Payout ${payout[0].id} outcome unknown`,
            `A transfer of ${cook.currency_code ?? 'NGN'} ${(amount - instant_fee).toFixed(2)} to cook ${cook.id} ` +
            `(reference payout_${payout[0].id}) got no readable answer from the gateway: ${e.message}\n\n` +
            'The payout is held as processing so the cook cannot request it again. Find the reference in the gateway ' +
            'dashboard: if the transfer exists, set the payout\'s flutterwave_transfer_id so reconciliation settles it; ' +
            'if it does not, mark the payout failed and set its orders, tips, meal-plan meals and sales back to pending.',
          ).catch(() => {});
          transferResult = null;
        }
      }

      if (transferResult?.accepted) {
        // The money has left. Nothing from here on may revert the payout: a
        // failed write is logged, and reconciliation can still find it by id.
        try {
          await sql`
            UPDATE payouts
            SET status                   = 'processing',
                flutterwave_transfer_id  = ${transferResult.providerTransferId ?? ''},
                flutterwave_transfer_ref = ${`payout_${payout[0].id}`}
            WHERE id = ${payout[0].id}
          `;
        } catch (err) {
          console.error(`[Payout] payout ${payout[0].id} was accepted (transfer ${transferResult.providerTransferId}) but could not be marked processing:`, err.message);
        }
      }

      if (transferResult?.accepted && ordersAmountMinor > 0) {
        // Phase 3 slice 3c — mirror the payout into the ledger: the cook's
        // earnings drain into the gateway as the money leaves for the bank.
        // Only the orders portion is ledgered (tips and instant_fee are not
        // yet modeled in the ledger). Posted only once the transfer is
        // accepted, so a failed/reverted payout leaves earnings intact — no
        // reversal needed. Best-effort: never blocks the payout.
        const currency = cook.currency_code ?? 'NGN';
        await sql.begin(async sql => {
          const earnings = await ledger.ensureAccount(sql, { ownerType: 'cook', ownerId: cook.id, accountType: 'earnings', currency });
          const gateway  = await ledger.ensureAccount(sql, { ownerType: 'platform', accountType: 'gateway_clearing', currency });
          await ledger.post(sql, {
            transactionId: crypto.randomUUID(),
            currency,
            entryType: 'payout',
            description: 'Cook payout',
            ref: `payout:${payout[0].id}`,
            legs: [
              { accountId: earnings, direction: 'debit',  amount_minor: ordersAmountMinor },
              { accountId: gateway,  direction: 'credit', amount_minor: ordersAmountMinor },
            ],
          });
        }).catch(err => {
          console.error(`[Payout] Ledger draw-down failed for payout ${payout[0].id} (payout stands):`, err.message);
        });
      }

      if (transferResult && !transferResult.accepted) {
        // The gateway refused, so no money left: mark the payout failed and
        // restore orders to pending so the cook can retry.
        const reason = transferResult.failureReason ?? 'Transfer rejected by payment provider';
        console.error(`[Payout] payout ${payout[0].id} refused:`, reason);
        await sql`
          UPDATE payouts
          SET status = 'failed', failure_reason = ${reason}
          WHERE id = ${payout[0].id}
        `.catch(() => {});
        await sql`
          UPDATE orders
          SET payout_status = 'pending', payout_batch_id = NULL
          WHERE payout_batch_id = ${payout[0].id}
        `.catch(() => {});
        await sql`
          UPDATE tips
          SET payout_status = 'pending', payout_batch_id = NULL
          WHERE payout_batch_id = ${String(payout[0].id)}
        `.catch(() => {});
        await sql`
          UPDATE meal_plan_meals
          SET payout_status = 'pending', payout_batch_id = NULL
          WHERE payout_batch_id = ${String(payout[0].id)}
        `.catch(() => {});
        await sql`
          UPDATE creator_sales
          SET payout_status = 'pending', payout_batch_id = NULL
          WHERE payout_batch_id = ${String(payout[0].id)}
        `.catch(() => {});
        notifyAndPush(
          req.user.id,
          'payout_failed',
          msg('payout.failed.title'),
          msg('payout.failed.request_body'),
          { payout_id: payout[0].id, type: 'payout_failed' }
        ).catch(() => {});
      }
    }

    const updatedPayout = await sql`SELECT * FROM payouts WHERE id = ${payout[0].id}`;
    res.status(201).json({ payout: updatedPayout[0] });
  } catch (err) {
    console.error('POST /earnings/payout:', err);
    res.status(500).json({ error: 'Failed to request payout' });
  }
});

module.exports = router;
