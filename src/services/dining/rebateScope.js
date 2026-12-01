/**
 * Rebates are standalone date ranges per student: they no longer belong to a
 * dining period or caterer. A rebate counts for a caterer on the days a student
 * allocated to that caterer has it, inside the allocation's period. These
 * helpers build that "who + which days" filter once, so every reader scopes
 * rebates the same way.
 *
 * A scope is { studentUserIds, fromKey, toKey } — the students allocated in one
 * period (optionally one caterer) and that period's day keys (YYYY-MM-DD).
 *
 * An allocation marked `unregistered` (auto-allocated: the student never chose
 * a caterer) counts only rebates the office added (Admin / Dining Office
 * created it, `createdBy` set, or the workbook import made it): the student
 * cannot apply there, and their own rebates don't count until the mark is
 * cleared (computed at read time). Every allocation read feeding attribution
 * must select `unregistered`; rebate reads checked with countsRebates(allocation,
 * rebate) must select `createdBy requestGroupId`.
 */

import mongoose from "mongoose"

const toObjectId = (value) => (value instanceof mongoose.Types.ObjectId ? value : new mongoose.Types.ObjectId(String(value?._id || value)))

const IMPORTED_GROUP = /^import-/

/** Did Admin / Dining Office add this rebate (not the student)? Workbook imports count as office. */
export const isOfficeRebate = (rebate) => Boolean(rebate?.createdBy) || IMPORTED_GROUP.test(String(rebate?.requestGroupId || ""))

/** Mongo match for office-added rebates (same rule as isOfficeRebate). */
export const OFFICE_REBATE_MATCH = { $or: [{ createdBy: { $ne: null } }, { requestGroupId: { $regex: "^import-" } }] }

/**
 * Does this allocation row attribute rebate days? Registered rows count every
 * rebate. An `unregistered` row counts only office-added rebates, so without a
 * rebate it answers false ("not the student's own rebates").
 */
export const countsRebates = (allocation, rebate) => !allocation?.unregistered || (rebate !== undefined && isOfficeRebate(rebate))

/** The allocation rows that attribute every rebate (registered). */
export const rebateEligibleAllocations = (allocations = []) => (allocations || []).filter((row) => countsRebates(row))

/** The rows that attribute only office-added rebates (unregistered). */
export const officeOnlyAllocations = (allocations = []) => (allocations || []).filter((row) => !countsRebates(row))

/** A scope for these allocation rows over [fromKey, toKey]: every rebate of registered students, office rebates of unregistered ones. */
export const rosterScope = (allocations = [], fromKey, toKey) => ({
  studentUserIds: rebateEligibleAllocations(allocations).map((row) => row.studentUserId),
  officeStudentUserIds: officeOnlyAllocations(allocations).map((row) => row.studentUserId),
  fromKey,
  toKey,
})

/**
 * Mongo filter matching rebates of the scopes' students that touch the scopes'
 * days. Ids are cast to ObjectId so the filter also works in aggregations.
 * Returns null when no scope has students (callers skip the query).
 */
export const rebateScopeFilter = (scopes = [], { status } = {}) => {
  const ids = (list) => [...new Set(list.map(String))].map(toObjectId)
  const clauses = scopes
    .filter((scope) => scope && scope.fromKey && scope.toKey && scope.fromKey <= scope.toKey)
    .flatMap((scope) => {
      const days = { $elemMatch: { $gte: scope.fromKey, $lte: scope.toKey } }
      return [
        ...(scope.studentUserIds?.length ? [{ studentUserId: { $in: ids(scope.studentUserIds) }, dateKeys: days }] : []),
        ...(scope.officeStudentUserIds?.length ? [{ studentUserId: { $in: ids(scope.officeStudentUserIds) }, dateKeys: days, ...OFFICE_REBATE_MATCH }] : []),
      ]
    })
  if (!clauses.length) return null
  const filter = clauses.length === 1 ? clauses[0] : { $or: clauses }
  if (status) filter.status = Array.isArray(status) ? { $in: status } : status
  return filter
}

/** Predicate: does this rebate belong to the scope's students (office-only students need an office rebate)? Ignores days. */
export const scopeHasRebate = (scope) => {
  const all = new Set((scope?.studentUserIds || []).map(String))
  const office = new Set((scope?.officeStudentUserIds || []).map(String))
  return (rebate) => {
    const id = String(rebate?.studentUserId?._id || rebate?.studentUserId)
    return all.has(id) || (office.has(id) && isOfficeRebate(rebate))
  }
}

/** The rebate's day keys that fall inside [fromKey, toKey]. */
export const keysInRange = (rebate, fromKey, toKey) =>
  (Array.isArray(rebate?.dateKeys) ? rebate.dateKeys : []).filter((key) => key >= fromKey && key <= toKey)

/** The same rebate with dateKeys/dayCount clipped to [fromKey, toKey]. */
export const clipRebate = (rebate, fromKey, toKey) => {
  const dateKeys = keysInRange(rebate, fromKey, toKey)
  return { ...rebate, dateKeys, dayCount: dateKeys.length }
}

/** A period's day keys as stored: period dates are UTC midnight (same as getDayKey). */
const utcDayKey = (value) => {
  const date = value ? new Date(value) : null
  return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : ""
}

/**
 * { fromKey, toKey } of a dining period. `keyOf` lets a module that buckets
 * period days with its own helper (e.g. the caterer modules' server-local
 * dayKey) stay consistent with its period selection; defaults to UTC keys.
 */
export const periodKeyRange = (period, keyOf = utcDayKey) => ({ fromKey: keyOf(period?.startDate), toKey: keyOf(period?.endDate) })

/**
 * One scope per period from allocation rows ({ periodId, studentUserId, unregistered }):
 * the period's students and its day keys, optionally narrowed to [from, to].
 * Each scope also carries `periodId` for the caller's bucketing. Unregistered
 * rows go to `officeStudentUserIds` (only office-added rebates count).
 */
export const allocationScopes = (periods = [], allocations = [], { keyOf, from, to } = {}) => {
  const studentsByPeriod = new Map()
  const officeByPeriod = new Map()
  for (const allocation of allocations || []) {
    const periodId = String(allocation.periodId?._id || allocation.periodId)
    const bucket = countsRebates(allocation) ? studentsByPeriod : officeByPeriod
    if (!bucket.has(periodId)) bucket.set(periodId, [])
    bucket.get(periodId).push(allocation.studentUserId)
  }
  return periods.map((period) => {
    const periodId = String(period._id || period.id)
    const range = periodKeyRange(period, keyOf)
    return {
      periodId,
      studentUserIds: studentsByPeriod.get(periodId) || [],
      officeStudentUserIds: officeByPeriod.get(periodId) || [],
      fromKey: from && from > range.fromKey ? from : range.fromKey,
      toKey: to && to < range.toKey ? to : range.toKey,
    }
  })
}

export default { isOfficeRebate, OFFICE_REBATE_MATCH, countsRebates, rebateEligibleAllocations, officeOnlyAllocations, rosterScope, rebateScopeFilter, scopeHasRebate, keysInRange, clipRebate, periodKeyRange, allocationScopes }
