/**
 * Caterer bill for one dining period: what the caterer is paid, per student,
 * and why. Numbers come from the charge engine (billingEngine), so they match
 * the Dining Sheet's caterer bill.
 *
 * The caterer is paid the daily rate for each day it served a student that is
 * not a rebate day, except:
 *   - auto-allocated students (never chose a caterer): the student is billed
 *     for every day, but the caterer is paid only for days the student ate at
 *     least one meal (a verified scan);
 *   - card taken late: paid from the day the card was taken;
 *   - no card taken: not paid.
 * Interns/PRJ and Pay and Eat students (paid separately, Accountant-verified)
 * are listed in their own categories: every paid day the caterer serves.
 */

import { allocationQueries } from "../../../../services/dining/allocationQueries.service.js"
import { computeBills } from "../../../../services/dining/billingData.js"
import { catererRange, countKeys, intersectRange, todayKey } from "../../../../services/dining/allocationDays.js"
import { INTERN_DINER_LABEL, listInternDiners } from "../../../../services/dining/internDiners.service.js"
import { PAY_EAT_LABEL, verifiedPayEaters } from "../../../../services/dining/pay-eat.service.js"
import { success, badRequest } from "../../../../services/base/index.js"
import { idOf, getPeriodScope, serializeCaterer, serializePeriod, studentDetails, serializeStudent } from "./dining-caterer.service.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const FIELDS = ["days", "longDays", "shortDays", "rebateDays", "payableDays", "amount", "eatenDays", "catererDays", "catererAmount"]
const zero = () => Object.fromEntries(FIELDS.map((field) => [field, 0]))
const add = (into, part) => FIELDS.forEach((field) => { into[field] = round2(into[field] + Number(part[field] || 0)) })

export const BASIS_LABELS = {
  all: "Every day not on rebate",
  eaten: "Auto-allocated: days with at least one meal",
  "from-day": "Card taken late: from the card day",
  none: "No card taken: not paid",
  intern: "Interns/PRJ: every day of the paid stay",
  "pay-eat": "Pay and Eat: every day the student paid for",
}

/** Caterer-bill rows for Interns/PRJ (no SMS account) on this caterer in this period. */
const internRows = async ({ period, catererKey, today }) => {
  const rate = Math.max(0, Number(period.dailyRate || 0))
  const serving = catererRange(period, catererKey)
  const rows = []
  for (const diner of await listInternDiners()) {
    if (diner.catererId !== catererKey) continue
    const range = intersectRange(serving, diner.paid)
    if (!range) continue
    const days = countKeys(range.fromKey, range.toKey)
    const pastTo = intersectRange(range, { fromKey: range.fromKey, toKey: today })
    const daysToDate = pastTo ? countKeys(pastTo.fromKey, pastTo.toKey) : 0
    const tally = (n) => ({ ...zero(), days: n, payableDays: n, amount: round2(n * rate), catererDays: n, catererAmount: round2(n * rate) })
    rows.push({
      student: { id: null, profileId: null, name: diner.name, email: "", rollNumber: diner.pin, profileImage: "", department: "", degree: "", batch: "", hostel: null, room: null, category: INTERN_DINER_LABEL },
      basis: "intern",
      basisLabel: BASIS_LABELS.intern,
      fromDay: null,
      note: `${INTERN_DINER_LABEL}: stay ${diner.meals.fromKey} to ${diner.meals.toKey} (H4 request)`,
      unregistered: false,
      intern: true,
      segments: [range],
      ...tally(days),
      toDate: tally(daysToDate),
    })
  }
  return rows
}

/** Caterer-bill rows for verified Pay and Eat payments on this caterer in this period. */
const payEatRows = async ({ period, catererKey, today }) => {
  const requests = await verifiedPayEaters(period._id, catererKey)
  if (!requests.length) return []
  const profiles = await studentDetails(requests.map((row) => row.studentUserId))
  const serving = catererRange(period, catererKey)
  const rows = []
  for (const request of requests) {
    const range = intersectRange(serving, request)
    if (!range) continue
    const rate = Math.max(0, Number(request.dailyRate || 0))
    const days = countKeys(range.fromKey, range.toKey)
    const pastTo = intersectRange(range, { fromKey: range.fromKey, toKey: today })
    const daysToDate = pastTo ? countKeys(pastTo.fromKey, pastTo.toKey) : 0
    const tally = (n) => ({ ...zero(), days: n, payableDays: n, amount: round2(n * rate), catererDays: n, catererAmount: round2(n * rate) })
    const student = serializeStudent(profiles.get(idOf(request.studentUserId)), { rollNumber: request.rollNumber, studentUserId: request.studentUserId })
    rows.push({
      student: { ...student, category: PAY_EAT_LABEL },
      basis: "pay-eat",
      basisLabel: BASIS_LABELS["pay-eat"],
      fromDay: null,
      note: `${PAY_EAT_LABEL}: paid for ${request.fromKey} to ${request.toKey} (UTR ${request.payment?.utr || "-"})`,
      unregistered: false,
      payEat: true,
      segments: [range],
      ...tally(days),
      toDate: tally(daysToDate),
    })
  }
  return rows
}

export const getCatererBill = async ({ user, query = {} }) => {
  const { caterer, period, error } = await getPeriodScope(user, query)
  if (error) return error
  if (!caterer) return badRequest("Pick a caterer")
  const catererKey = idOf(caterer)

  const allocations = (await allocationQueries.findBillingAllocations([period._id])).filter((row) =>
    idOf(row.catererId) === catererKey || (row.catererHistory || []).some((entry) => idOf(entry.catererId) === catererKey))
  const today = todayKey()
  const bills = await computeBills([period], { allocations, today })
  const profiles = await studentDetails(bills.map(({ allocation }) => allocation.studentUserId))

  const totals = { students: 0, ...zero(), toDate: zero() }
  const byBasis = Object.fromEntries(Object.keys(BASIS_LABELS).map((basis) => [basis, { students: 0, ...zero() }]))
  const rows = []
  for (const { allocation, bill } of bills) {
    const parts = bill.byCaterer.filter((part) => idOf(part.catererId) === catererKey)
    if (!parts.length) continue
    const mine = zero()
    parts.forEach((part) => add(mine, part))
    const toDate = zero()
    parts.forEach((part) => add(toDate, part.toDate))
    const basis = bill.catererPay.basis
    totals.students += 1
    add(totals, mine)
    add(totals.toDate, toDate)
    byBasis[basis].students += 1
    add(byBasis[basis], mine)
    rows.push({
      student: serializeStudent(profiles.get(idOf(allocation.studentUserId)), allocation),
      basis,
      basisLabel: BASIS_LABELS[basis],
      fromDay: bill.catererPay.fromDay,
      note: bill.catererPay.note,
      unregistered: Boolean(allocation.unregistered),
      segments: parts.map((part) => ({ fromKey: part.fromKey, toKey: part.toKey })),
      ...mine,
      toDate,
    })
  }
  for (const row of [...await internRows({ period, catererKey, today }), ...await payEatRows({ period, catererKey, today })]) {
    totals.students += 1
    add(totals, row)
    add(totals.toDate, row.toDate)
    byBasis[row.basis].students += 1
    add(byBasis[row.basis], row)
    rows.push(row)
  }
  rows.sort((a, b) => String(a.student.rollNumber).localeCompare(String(b.student.rollNumber), undefined, { numeric: true }))

  return success({
    caterer: serializeCaterer(caterer),
    period: { ...serializePeriod(period), dailyRate: Math.max(0, Number(period.dailyRate || 0)), isArchived: Boolean(period.isArchived) },
    today,
    bases: BASIS_LABELS,
    totals,
    byBasis,
    rows,
  })
}

export default { getCatererBill }
