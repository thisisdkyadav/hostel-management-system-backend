/**
 * Dining charge engine (pure, no model access).
 *
 * A student is charged the period's daily rate for every day they are
 * served (allocationDays.allocationSegments) that is not an approved rebate
 * day. Each day's charge goes to the caterer serving them that day, so a
 * student moved mid-period pays each caterer for its own days.
 *
 * An `unregistered` allocation (auto-allocated) counts only rebates the office
 * added (the student can't apply); every other served day is charged.
 *
 * The caterer is paid separately (`catererDays` / `catererAmount`) by the
 * allocation's caterer-pay basis (catererPayBasis): normally every payable
 * day, but for an auto-allocated student only the payable days they ate at
 * least one meal; a late card pays from its day; no card pays nothing. The
 * student's bill never changes with the basis.
 *
 * Every bill carries both the FULL figures (the whole stay, used for the
 * funds check and the sheet) and `toDate` figures (days up to `today`, used
 * for running balances).
 */

import { allocationSegments, listKeys } from "./allocationDays.js"
import { countsRebates } from "./rebateScope.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const idOf = (value) => String(value?._id || value || "")

const emptyTally = () => ({ days: 0, longDays: 0, shortDays: 0, rebateDays: 0, payableDays: 0, amount: 0, eatenDays: 0, catererDays: 0, catererAmount: 0 })

const addDay = (tally, rebateType, rate, { eaten = false, catererPaid = false } = {}) => {
  tally.days += 1
  if (eaten) tally.eatenDays += 1
  if (rebateType === "long-term") tally.longDays += 1
  else if (rebateType === "short-term") tally.shortDays += 1
  if (rebateType) tally.rebateDays += 1
  else {
    tally.payableDays += 1
    tally.amount += rate
    if (catererPaid) {
      tally.catererDays += 1
      tally.catererAmount += rate
    }
  }
}

const finish = (tally) => ({ ...tally, amount: round2(tally.amount), catererAmount: round2(tally.catererAmount) })

export const CATERER_PAY_BASES = ["all", "eaten", "from-day", "none"]

/**
 * How the caterer is paid for an allocation: { basis, fromDay, note }.
 * basis: 'all' (every payable day), 'eaten' (payable days with a verified
 * meal), 'from-day' (payable days on/after fromDay), 'none'.
 */
export const catererPayBasis = (allocation) => {
  const explicit = allocation?.catererPay
  if (explicit?.basis && CATERER_PAY_BASES.includes(explicit.basis)) {
    return { basis: explicit.basis, fromDay: explicit.fromDay || null, note: explicit.note || "" }
  }
  if (allocation?.unregistered) return { basis: "eaten", fromDay: null, note: "" }
  return { basis: "all", fromDay: null, note: "" }
}

const catererPaysDay = (pay, key, eaten) => {
  if (pay.basis === "none") return false
  if (pay.basis === "eaten") return eaten
  if (pay.basis === "from-day") return Boolean(pay.fromDay) && key >= pay.fromDay
  return true
}

/**
 * One allocation's bill in its period.
 * @param {Object} args
 * @param {Object} args.period            lean period (startDate, endDate, dailyRate, catererCapacities, studentDateRanges)
 * @param {Object} args.allocation        lean allocation (catererId, rollNumber, catererSince, catererHistory, endDay, unregistered)
 * @param {Map}    [args.rebateTypeByDay] dayKey -> 'short-term' | 'long-term' (the student's APPROVED rebate days)
 * @param {Map}    [args.officeRebateTypeByDay] the same, only rebates Admin / Dining Office added (used when `unregistered`)
 * @param {Set}    [args.eatenDays]       day keys with at least one verified meal (needed for the 'eaten' basis)
 * @param {string} args.today             day key; days after it are not yet charged (toDate)
 */
export const computeAllocationBill = ({ period, allocation, rebateTypeByDay = new Map(), officeRebateTypeByDay = new Map(), eatenDays = null, today }) => {
  const rate = Math.max(0, Number(period?.dailyRate || 0))
  const rebates = (countsRebates(allocation) ? rebateTypeByDay : officeRebateTypeByDay) || new Map()
  const pay = catererPayBasis(allocation)
  const eatenSet = eatenDays || new Set()
  const total = emptyTally()
  const toDate = emptyTally()
  const byCaterer = []

  for (const segment of allocationSegments(period, allocation)) {
    const tally = emptyTally()
    const segmentToDate = emptyTally()
    for (const key of listKeys(segment.fromKey, segment.toKey)) {
      const type = rebates.get(key) || null
      const eaten = eatenSet.has(key)
      const flags = { eaten, catererPaid: catererPaysDay(pay, key, eaten) }
      addDay(tally, type, rate, flags)
      addDay(total, type, rate, flags)
      if (key <= today) {
        addDay(toDate, type, rate, flags)
        addDay(segmentToDate, type, rate, flags)
      }
    }
    byCaterer.push({ catererId: segment.catererId, fromKey: segment.fromKey, toKey: segment.toKey, ...finish(tally), toDate: finish(segmentToDate) })
  }

  return {
    periodId: idOf(period?._id || period?.id),
    dailyRate: rate,
    catererPay: pay,
    fromKey: byCaterer[0]?.fromKey || null,
    toKey: byCaterer[byCaterer.length - 1]?.toKey || null,
    ...finish(total),
    toDate: finish(toDate),
    byCaterer,
  }
}

/**
 * Totals of many bills: { days, longDays, shortDays, rebateDays, payableDays, amount, eatenDays, catererDays, catererAmount, toDate }.
 */
export const sumBills = (bills = []) => {
  const total = emptyTally()
  const toDate = emptyTally()
  for (const bill of bills) {
    for (const field of Object.keys(total)) {
      total[field] += Number(bill[field] || 0)
      toDate[field] += Number(bill.toDate?.[field] || 0)
    }
  }
  return { ...finish(total), toDate: finish(toDate) }
}

/** A semester account's funds: { instituteAmount, hcuAmount, funds }. Legacy `allocatedAmount` counts as institute. */
export const accountFunds = (account) => {
  const instituteAmount = round2(account?.instituteAmount ?? account?.allocatedAmount ?? 0)
  const hcuAmount = round2(account?.hcuAmount ?? 0)
  return { instituteAmount, hcuAmount, funds: round2(instituteAmount + hcuAmount) }
}

export default { computeAllocationBill, catererPayBasis, sumBills, accountFunds }
