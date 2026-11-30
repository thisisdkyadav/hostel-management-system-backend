/**
 * Which days a student is served, and by which caterer (pure, no model access).
 *
 * All days are "YYYY-MM-DD" keys. Dining period dates are stored as UTC
 * midnight of the calendar day (see periodDay.js), so their keys are the UTC
 * date. A student's days in a period are the intersection of:
 *   - the period's dates;
 *   - the student's own date range, when the period lists one
 *     (period.studentDateRanges, by roll number);
 *   - the allocation's stop day (allocation.endDay), when it was stopped;
 * split into caterer segments by the allocation's caterer history, and each
 * segment clipped to the days its caterer serves (catererCapacities[].startDay/endDay).
 *
 * Billing, the funds check, meal scans and the dining sheet all read days
 * through these helpers, so they never disagree.
 */

import { periodDay } from "./periodDay.js"

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 24 * 60 * 60 * 1000

const idOf = (value) => String(value?._id || value || "")

/** A stored day value (Date, ISO string or "YYYY-MM-DD") as a day key, or "". */
export const dayKeyOf = (value) => {
  if (!value) return ""
  if (typeof value === "string" && DATE_KEY.test(value)) return value
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10)
}

/** Is this a valid "YYYY-MM-DD" calendar day? */
export const isDayKey = (value) => {
  if (typeof value !== "string" || !DATE_KEY.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

/** Today's day key (server-local calendar day, like meal scans). */
export const todayKey = (now = new Date()) => periodDay(now).toISOString().slice(0, 10)

/** `key` shifted by `days` days. */
export const addDaysKey = (key, days) => new Date(new Date(`${key}T00:00:00.000Z`).getTime() + days * DAY_MS).toISOString().slice(0, 10)

/** Every day key from `fromKey` to `toKey`, inclusive ([] when empty). */
export const listKeys = (fromKey, toKey) => {
  if (!fromKey || !toKey || fromKey > toKey) return []
  const keys = []
  for (let key = fromKey; key <= toKey; key = addDaysKey(key, 1)) keys.push(key)
  return keys
}

/** Number of days in [fromKey, toKey] (0 when empty). */
export const countKeys = (fromKey, toKey) => {
  if (!fromKey || !toKey || fromKey > toKey) return 0
  return Math.round((new Date(`${toKey}T00:00:00.000Z`) - new Date(`${fromKey}T00:00:00.000Z`)) / DAY_MS) + 1
}

const maxKey = (a, b) => (!a ? b : !b ? a : a > b ? a : b)
const minKey = (a, b) => (!a ? b : !b ? a : a < b ? a : b)

/** Intersection of two ranges, or null when they don't meet. */
export const intersectRange = (a, b) => {
  if (!a || !b) return null
  const fromKey = maxKey(a.fromKey, b.fromKey)
  const toKey = minKey(a.toKey, b.toKey)
  return fromKey && toKey && fromKey <= toKey ? { fromKey, toKey } : null
}

/** { fromKey, toKey } of a dining period. */
export const periodRange = (period) => ({ fromKey: dayKeyOf(period?.startDate), toKey: dayKeyOf(period?.endDate) })

/** The days a caterer serves in the period (its own window, clipped to the period). */
export const catererRange = (period, catererId) => {
  const range = periodRange(period)
  const entry = (period?.catererCapacities || []).find((item) => idOf(item.catererId) === idOf(catererId))
  if (!entry) return range
  return intersectRange(range, { fromKey: entry.startDay || range.fromKey, toKey: entry.endDay || range.toKey })
}

const rangeIndex = new WeakMap()

/** The period's own date range entry for a roll number, or null. */
export const studentDateRange = (period, rollNumber) => {
  const list = period?.studentDateRanges
  if (!Array.isArray(list) || list.length === 0) return null
  let index = rangeIndex.get(list)
  if (!index) {
    index = new Map(list.map((entry) => [String(entry.rollNumber || "").trim().toUpperCase(), entry]))
    rangeIndex.set(list, index)
  }
  return index.get(String(rollNumber || "").trim().toUpperCase()) || null
}

/**
 * The days a student takes part in a period: period dates ∩ the student's
 * listed range ∩ the allocation's stop day. `allocation` may be a plain
 * { rollNumber } for a student who is not allocated yet. Null when empty.
 */
export const studentRange = (period, allocation) => {
  let range = periodRange(period)
  const listed = studentDateRange(period, allocation?.rollNumber)
  if (listed) range = intersectRange(range, { fromKey: listed.startDay || range.fromKey, toKey: listed.endDay || range.toKey })
  if (range && allocation?.endDay) range = intersectRange(range, { fromKey: range.fromKey, toKey: allocation.endDay })
  return range
}

/**
 * The allocation's caterer segments, in day order: [{ catererId, fromKey, toKey }].
 * Earlier caterers (catererHistory) first, then the current caterer from
 * `catererSince`. Each is clipped to the student's days and its caterer's
 * service days; empty segments are dropped.
 */
export const allocationSegments = (period, allocation) => {
  const range = studentRange(period, allocation)
  if (!range || !allocation?.catererId) return []
  const parts = [
    ...(allocation.catererHistory || []).map((entry) => ({ catererId: idOf(entry.catererId), fromKey: entry.startDay || range.fromKey, toKey: entry.endDay })),
    { catererId: idOf(allocation.catererId), fromKey: allocation.catererSince || range.fromKey, toKey: range.toKey },
  ]
  return parts
    .map((part) => {
      const clipped = intersectRange(intersectRange(range, part), catererRange(period, part.catererId))
      return clipped ? { catererId: part.catererId, ...clipped } : null
    })
    .filter(Boolean)
}

/** The caterer serving this allocation on `key`, or null (not served that day). */
export const catererOnDay = (period, allocation, key) => {
  const segment = allocationSegments(period, allocation).find((part) => key >= part.fromKey && key <= part.toKey)
  return segment ? segment.catererId : null
}

/**
 * Days a student who is not allocated yet would be charged on `catererId`
 * (their range ∩ the caterer's service days).
 */
export const prospectiveDays = (period, rollNumber, catererId) => {
  const range = intersectRange(studentRange(period, { rollNumber }), catererRange(period, catererId))
  return range ? countKeys(range.fromKey, range.toKey) : 0
}

export default {
  dayKeyOf,
  isDayKey,
  todayKey,
  addDaysKey,
  listKeys,
  countKeys,
  intersectRange,
  periodRange,
  catererRange,
  studentDateRange,
  studentRange,
  allocationSegments,
  catererOnDay,
  prospectiveDays,
}
