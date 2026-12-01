/**
 * Loads what the charge engine needs and runs it: dining periods of a
 * semester, allocations, approved rebate days (with their type) and the
 * semester accounts. Shared by the semester (billing) pages, the student
 * billing view, the funds check and the dining sheet.
 */

import mongoose from "mongoose"
import { diningQueries } from "./diningQueries.service.js"
import { allocationQueries } from "./allocationQueries.service.js"
import { billingQueries } from "./billingQueries.service.js"
import { periodRange, todayKey } from "./allocationDays.js"
import { isOfficeRebate } from "./rebateScope.js"
import { accountFunds, catererPayBasis, computeAllocationBill, sumBills } from "./billingEngine.js"

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const idOf = (value) => String(value?._id || value || "")
const toObjectId = (value) => (value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(idOf(value)))

const PERIOD_SELECT = "startDate endDate dailyRate catererIds catererCapacities studentDateRanges billingPeriodId requireFunds isArchived eligibilityMode eligibleStudentCount"

/** Dining periods of a semester, oldest first. */
export const findSemesterPeriods = (semesterId, { select = PERIOD_SELECT } = {}) =>
  diningQueries.findPeriods({ billingPeriodId: toObjectId(semesterId) }, { select, sort: { startDate: 1 }, lean: true })

/**
 * Approved rebate days of these students inside [fromKey, toKey]:
 * { all, office }, each Map(studentUserId -> Map(dayKey -> 'short-term' | 'long-term')).
 * `office` holds only days of rebates Admin / Dining Office added (what an
 * auto-allocated student's bill counts).
 */
export const loadApprovedRebateDays = async (studentUserIds = [], fromKey, toKey) => {
  const all = new Map()
  const office = new Map()
  const ids = [...new Set(studentUserIds.map(idOf))].filter(Boolean)
  if (!ids.length || !fromKey || !toKey) return { all, office }
  const rebates = await diningQueries.findRebates(
    {
      studentUserId: { $in: ids.map(toObjectId) },
      status: "approved",
      dateKeys: { $elemMatch: { $gte: fromKey, $lte: toKey } },
    },
    { select: "studentUserId dateKeys type createdBy requestGroupId", lean: true }
  )
  const add = (target, userId, rebate) => {
    if (!target.has(userId)) target.set(userId, new Map())
    const days = target.get(userId)
    for (const key of rebate.dateKeys || []) {
      if (key >= fromKey && key <= toKey) days.set(key, rebate.type === "long-term" ? "long-term" : "short-term")
    }
  }
  for (const rebate of rebates) {
    const userId = idOf(rebate.studentUserId)
    add(all, userId, rebate)
    if (isOfficeRebate(rebate)) add(office, userId, rebate)
  }
  return { all, office }
}

const runtimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata"
const TIMEZONE = runtimeZone === "Asia/Calcutta" ? "Asia/Kolkata" : runtimeZone

/**
 * Days with at least one verified meal for the allocations paid by 'eaten':
 * Map("periodId|studentUserId" -> Set(dayKey)).
 */
export const loadEatenDays = async (allocations = []) => {
  const result = new Map()
  const rows = allocations.filter((row) => catererPayBasis(row).basis === "eaten")
  if (!rows.length) return result
  const periodIds = [...new Set(rows.map((row) => idOf(row.periodId)))].map(toObjectId)
  const userIds = [...new Set(rows.map((row) => idOf(row.studentUserId)))].map(toObjectId)
  for (const day of await diningQueries.aggregateEatenDays(periodIds, userIds, TIMEZONE)) {
    const key = `${idOf(day.periodId)}|${idOf(day.studentUserId)}`
    if (!result.has(key)) result.set(key, new Set())
    result.get(key).add(day.date)
  }
  return result
}

/** The overall day range of several periods. */
const spanOf = (periods) => {
  const ranges = periods.map(periodRange).filter((range) => range.fromKey && range.toKey)
  if (!ranges.length) return { fromKey: null, toKey: null }
  return {
    fromKey: ranges.reduce((min, range) => (range.fromKey < min ? range.fromKey : min), ranges[0].fromKey),
    toKey: ranges.reduce((max, range) => (range.toKey > max ? range.toKey : max), ranges[0].toKey),
  }
}

/**
 * Bills for allocations in these periods: [{ allocation, period, bill }].
 * `allocations` defaults to every allocation of the periods.
 */
export const computeBills = async (periods = [], { allocations = null, studentUserIds = null, today = todayKey() } = {}) => {
  if (!periods.length) return []
  const rows = allocations || (await allocationQueries.findBillingAllocations(periods.map((period) => period._id), { studentUserIds }))
  const span = spanOf(periods)
  const [rebateDays, eatenDays] = await Promise.all([
    loadApprovedRebateDays(rows.map((row) => row.studentUserId), span.fromKey, span.toKey),
    loadEatenDays(rows),
  ])
  const periodById = new Map(periods.map((period) => [idOf(period), period]))
  return rows
    .map((allocation) => {
      const period = periodById.get(idOf(allocation.periodId))
      if (!period) return null
      const bill = computeAllocationBill({
        period,
        allocation,
        rebateTypeByDay: rebateDays.all.get(idOf(allocation.studentUserId)),
        officeRebateTypeByDay: rebateDays.office.get(idOf(allocation.studentUserId)),
        eatenDays: eatenDays.get(`${idOf(allocation.periodId)}|${idOf(allocation.studentUserId)}`),
        today,
      })
      return { allocation, period, bill }
    })
    .filter(Boolean)
}

const fundsSummary = (funds, bills) => {
  const totals = sumBills(bills)
  return {
    ...funds,
    totalCharged: totals.toDate.amount,
    projectedCharges: totals.amount,
    balance: round2(funds.funds - totals.toDate.amount),
    projectedBalance: round2(funds.funds - totals.amount),
    clearance: funds.funds - totals.toDate.amount >= 0 ? "cleared" : "dues",
  }
}

/**
 * Every student of a semester (accounts ∪ allocations) with funds, bills and
 * balances. Returns { semester, periods, students: Map(studentUserId -> entry) }
 * where entry = { studentUserId, rollNumber, studentProfileId, account, bills: [{ allocation, period, bill }], ...fundsSummary }.
 */
export const loadSemesterLedger = async (semester, { studentUserIds = null, today = todayKey() } = {}) => {
  const periods = await findSemesterPeriods(semester._id)
  const [bills, accounts] = await Promise.all([
    computeBills(periods, { studentUserIds, today }),
    studentUserIds
      ? billingQueries.findAccountsByPeriodAndUsers(semester._id, studentUserIds)
      : billingQueries.findAccountsByPeriod(semester._id),
  ])

  const students = new Map()
  const ensure = (userId) => {
    const key = idOf(userId)
    if (!students.has(key)) students.set(key, { studentUserId: key, rollNumber: "", studentProfileId: null, account: null, bills: [] })
    return students.get(key)
  }
  for (const entry of bills) {
    const student = ensure(entry.allocation.studentUserId)
    student.bills.push(entry)
    if (entry.allocation.rollNumber) student.rollNumber = entry.allocation.rollNumber
    if (entry.allocation.studentProfileId) student.studentProfileId = idOf(entry.allocation.studentProfileId)
  }
  for (const account of accounts) {
    const student = ensure(account.studentUserId)
    student.account = account
    if (!student.rollNumber && account.rollNumber) student.rollNumber = account.rollNumber
    if (!student.studentProfileId && account.studentProfileId) student.studentProfileId = idOf(account.studentProfileId)
  }
  for (const student of students.values()) {
    Object.assign(student, fundsSummary(accountFunds(student.account), student.bills.map((entry) => entry.bill)))
  }
  return { semester, periods, students }
}

export default { findSemesterPeriods, loadApprovedRebateDays, loadEatenDays, computeBills, loadSemesterLedger }
