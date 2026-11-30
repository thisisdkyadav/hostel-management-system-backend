/**
 * Dining charge engine (pure, no model access).
 *
 * A student is charged the period's daily rate for every day they are
 * served (allocationDays.allocationSegments) that is not an approved rebate
 * day. Each day's charge goes to the caterer serving them that day, so a
 * student moved mid-period pays each caterer for its own days.
 *
 * An `unregistered` allocation (auto-allocated) gets no rebate days: every
 * served day is charged.
 *
 * Every bill carries both the FULL figures (the whole stay, used for the
 * funds check and the sheet) and `toDate` figures (days up to `today`, used
 * for running balances).
 */

import { allocationSegments, listKeys } from "./allocationDays.js"
import { countsRebates } from "./rebateScope.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const idOf = (value) => String(value?._id || value || "")

const emptyTally = () => ({ days: 0, longDays: 0, shortDays: 0, rebateDays: 0, payableDays: 0, amount: 0 })

const addDay = (tally, rebateType, rate) => {
  tally.days += 1
  if (rebateType === "long-term") tally.longDays += 1
  else if (rebateType === "short-term") tally.shortDays += 1
  if (rebateType) tally.rebateDays += 1
  else {
    tally.payableDays += 1
    tally.amount += rate
  }
}

const finish = (tally) => ({ ...tally, amount: round2(tally.amount) })

/**
 * One allocation's bill in its period.
 * @param {Object} args
 * @param {Object} args.period            lean period (startDate, endDate, dailyRate, catererCapacities, studentDateRanges)
 * @param {Object} args.allocation        lean allocation (catererId, rollNumber, catererSince, catererHistory, endDay, unregistered)
 * @param {Map}    [args.rebateTypeByDay] dayKey -> 'short-term' | 'long-term' (the student's APPROVED rebate days)
 * @param {string} args.today             day key; days after it are not yet charged (toDate)
 */
export const computeAllocationBill = ({ period, allocation, rebateTypeByDay = new Map(), today }) => {
  const rate = Math.max(0, Number(period?.dailyRate || 0))
  const rebates = countsRebates(allocation) ? rebateTypeByDay : new Map()
  const total = emptyTally()
  const toDate = emptyTally()
  const byCaterer = []

  for (const segment of allocationSegments(period, allocation)) {
    const tally = emptyTally()
    for (const key of listKeys(segment.fromKey, segment.toKey)) {
      const type = rebates.get(key) || null
      addDay(tally, type, rate)
      addDay(total, type, rate)
      if (key <= today) addDay(toDate, type, rate)
    }
    byCaterer.push({ catererId: segment.catererId, fromKey: segment.fromKey, toKey: segment.toKey, ...finish(tally) })
  }

  return {
    periodId: idOf(period?._id || period?.id),
    dailyRate: rate,
    fromKey: byCaterer[0]?.fromKey || null,
    toKey: byCaterer[byCaterer.length - 1]?.toKey || null,
    ...finish(total),
    toDate: finish(toDate),
    byCaterer,
  }
}

/**
 * Totals of many bills: { days, longDays, shortDays, rebateDays, payableDays, amount, toDate }.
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

export default { computeAllocationBill, sumBills, accountFunds }
