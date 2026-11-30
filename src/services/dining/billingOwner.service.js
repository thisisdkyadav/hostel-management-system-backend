/**
 * Dining Billing Owner Service
 * ----------------------------
 * The single owner of all WRITES to DiningBillingPeriod (= semester) +
 * DiningBillingAccount. Every module that changes a semester or a student's
 * funds goes through these operations instead of touching the models directly.
 *
 * The important one is applyFundAdjustment: the legacy bulk-fund path did a
 * read-modify-write (findOne -> account.allocatedAmount = next -> save), so two
 * concurrent add/deduct operations on the same account both read the same base
 * and one save was lost — silently losing money. This applies the adjustment as
 * a single ATOMIC upsert: an aggregation-pipeline update that computes the new
 * fund amount AND appends the adjustment log entry (with allocatedAfter read
 * from the just-updated value) in one operation, so concurrent increments compose
 * instead of clobbering.
 *
 * Accounts hold two funds: instituteAmount (semester fee) and hcuAmount (paid to
 * the Hostel Coordination Unit). Legacy accounts kept one pot in allocatedAmount,
 * which counts as the institute fund.
 *
 * Pipeline-array updates require `{ updatePipeline: true }` on Mongoose 9.
 */

import mongoose from "mongoose"
import { DiningBillingAccount, DiningBillingPeriod } from "../../models/index.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const toObjectId = (value) =>
  value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(value)

// Current value of a fund in a pipeline stage (legacy pot = institute).
const FUND_VALUE = {
  institute: { $ifNull: ["$instituteAmount", { $ifNull: ["$allocatedAmount", 0] }] },
  hcu: { $ifNull: ["$hcuAmount", 0] },
}

export const billingOwner = {
  // ==================== DiningBillingPeriod (= semester) ====================

  /** Create a semester; returns the lean doc. */
  async createBillingPeriod(data) {
    const created = await new DiningBillingPeriod(data).save()
    return created.toObject()
  },

  /** Update a semester's editable fields; returns the lean doc or null. */
  async updateBillingPeriod(billingPeriodId, data) {
    return DiningBillingPeriod.findByIdAndUpdate(billingPeriodId, data, { new: true, runValidators: true }).lean()
  },

  /** Toggle a semester's archived flag; returns the lean doc or null. */
  async setBillingPeriodArchived(billingPeriodId, isArchived) {
    return DiningBillingPeriod.findByIdAndUpdate(billingPeriodId, { isArchived: Boolean(isArchived) }, { new: true }).lean()
  },

  // ==================== DiningBillingAccount ====================

  /**
   * Atomically apply one fund adjustment to a student's semester account.
   * fund: 'institute' | 'hcu'; mode: 'add' | 'deduct' | 'set'. Race-safe (no
   * read-modify-write); upserts the account if it doesn't exist. HCU payments
   * may carry a bank/UTR `reference` and the `paidOn` day. Returns the updated doc.
   */
  async applyFundAdjustment({
    billingPeriodId,
    studentUserId,
    studentProfileId,
    rollNumber,
    fund = "institute",
    mode,
    amount,
    reference = "",
    paidOn = null,
    note = "",
    performedBy,
  }) {
    const amt = round2(amount)
    const now = new Date()
    const fundKey = fund === "hcu" ? "hcu" : "institute"
    const field = fundKey === "hcu" ? "hcuAmount" : "instituteAmount"
    const otherKey = fundKey === "hcu" ? "institute" : "hcu"
    const otherField = otherKey === "hcu" ? "hcuAmount" : "instituteAmount"

    let nextExpr
    if (mode === "add") {
      nextExpr = { $round: [{ $add: [FUND_VALUE[fundKey], amt] }, 2] }
    } else if (mode === "deduct") {
      nextExpr = { $round: [{ $subtract: [FUND_VALUE[fundKey], amt] }, 2] }
    } else {
      nextExpr = amt // set
    }

    // Appended to adjustments[]; allocatedAfter references the value the first
    // stage just set, so it always logs the post-adjustment fund amount.
    const adjustment = {
      fund: fundKey,
      mode,
      amount: amt,
      allocatedAfter: `$${field}`,
      reference: String(reference || "").trim(),
      paidOn: paidOn || null,
      note: String(note || "").trim(),
      performedBy: performedBy ? toObjectId(performedBy) : null,
      performedAt: now,
    }

    const pipeline = [
      {
        $set: {
          [field]: nextExpr,
          // Materialize the other fund too, so a legacy pot moves into instituteAmount.
          [otherField]: FUND_VALUE[otherKey],
          studentProfileId: studentProfileId ? toObjectId(studentProfileId) : null,
          rollNumber,
          updatedAt: now,
          createdAt: { $ifNull: ["$createdAt", now] },
        },
      },
      {
        $set: {
          adjustments: { $concatArrays: [{ $ifNull: ["$adjustments", []] }, [adjustment]] },
        },
      },
    ]

    const filter = {
      billingPeriodId: toObjectId(billingPeriodId),
      studentUserId: toObjectId(studentUserId),
    }

    // Concurrent first-time upserts race on the unique (billingPeriodId,
    // studentUserId) index; the loser retries and updates the now-existing doc.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await DiningBillingAccount.findOneAndUpdate(filter, pipeline, {
          new: true,
          upsert: true,
          updatePipeline: true,
        })
      } catch (err) {
        if (err?.code === 11000 && attempt === 0) continue
        throw err
      }
    }
    return null
  },

  /** Migration only: copy legacy single-pot amounts into instituteAmount. Returns the modified count. */
  async migrateLegacyAccountFunds() {
    const result = await DiningBillingAccount.updateMany(
      { instituteAmount: { $exists: false }, allocatedAmount: { $exists: true } },
      [{ $set: { instituteAmount: "$allocatedAmount", hcuAmount: { $ifNull: ["$hcuAmount", 0] } } }],
      { updatePipeline: true }
    )
    return result.modifiedCount || 0
  },
}

export default billingOwner
