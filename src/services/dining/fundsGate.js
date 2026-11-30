/**
 * The "funds must cover the period" rule (period.requireFunds).
 *
 * When a period requires funds, a student may only be allocated to it if
 * their semester funds (institute + HCU), minus the full charges of their
 * other dining periods in the same semester, cover this period's full charge:
 * daily rate x the days they would be served on the chosen caterer.
 * Applies to student self-select, Admin / Dining Office assignment and
 * auto-allocation alike. Moving an already-allocated student is not checked.
 */

import { billingQueries } from "./billingQueries.service.js"
import { loadSemesterLedger } from "./billingData.js"
import { prospectiveDays } from "./allocationDays.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const idOf = (value) => String(value?._id || value || "")

const OPEN_GATE = { enabled: false, check: () => ({ ok: true, required: 0, available: 0 }) }

/**
 * Build the gate for one period. `studentUserIds` limits the ledger read to
 * those students (single assignments); omit it for bulk runs.
 * gate.check({ studentUserId, rollNumber }, catererId) -> { ok, required, available }.
 */
export const createFundsGate = async (period, { studentUserIds = null } = {}) => {
  const rate = Math.max(0, Number(period?.dailyRate || 0))
  if (!period?.requireFunds || rate <= 0) return OPEN_GATE

  const semester = period.billingPeriodId ? await billingQueries.findBillingPeriodById(idOf(period.billingPeriodId)) : null
  const ledger = semester ? await loadSemesterLedger(semester, { studentUserIds }) : null
  const periodId = idOf(period)

  return {
    enabled: true,
    check: ({ studentUserId, rollNumber }, catererId) => {
      const required = round2(rate * prospectiveDays(period, rollNumber, catererId))
      const entry = ledger?.students.get(idOf(studentUserId)) || null
      const otherCharges = (entry?.bills || [])
        .filter((item) => idOf(item.period) !== periodId)
        .reduce((sum, item) => sum + item.bill.amount, 0)
      const available = round2((entry?.funds || 0) - otherCharges)
      return { ok: available >= required, required, available }
    },
  }
}

const formatRupees = (value) => `₹${Number(value || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`

/** The message shown when the gate refuses a student. */
export const fundsMessage = ({ required, available }, { self = false } = {}) =>
  self
    ? `Your mess funds don't cover this dining period (needs ${formatRupees(required)}, available ${formatRupees(available)}). Contact the Hostel office.`
    : `Not enough funds for this period (needs ${formatRupees(required)}, available ${formatRupees(available)})`

export default { createFundsGate, fundsMessage }
