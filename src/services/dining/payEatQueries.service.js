/**
 * Pay and Eat Queries Service: the only reader of DiningPayEatRequest.
 * Writes live in payEatOwner.service.js.
 */

import { DiningPayEatRequest } from "../../models/index.js"

const LIVE = ["submitted", "verified"]

export const payEatQueries = {
  async findById(requestId) {
    return DiningPayEatRequest.findById(requestId).lean()
  },

  /** Requests of a period (optionally one status), newest first. */
  async findByPeriod(periodId, { status = null } = {}) {
    return DiningPayEatRequest.find({ periodId, ...(status ? { status } : {}) }).sort({ submittedAt: -1 }).lean()
  },

  /** A student's requests, newest first (optionally in some periods). */
  async findByStudent(studentUserId, { periodIds = null } = {}) {
    return DiningPayEatRequest.find({ studentUserId, ...(periodIds ? { periodId: { $in: periodIds } } : {}) }).sort({ submittedAt: -1 }).lean()
  },

  /** A student's submitted / verified requests in a period that touch fromKey..toKey. */
  async findLiveOverlapping(studentUserId, periodId, fromKey, toKey, { excludeId = null } = {}) {
    return DiningPayEatRequest.find({
      studentUserId,
      periodId,
      status: { $in: LIVE },
      fromKey: { $lte: toKey },
      toKey: { $gte: fromKey },
      ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    }).lean()
  },

  /** A submitted / verified request already using this UTR, or null. */
  async findLiveByUtr(utr) {
    return DiningPayEatRequest.findOne({ "payment.utr": utr, status: { $in: LIVE } }).lean()
  },

  /** The verified request letting this student eat on `dayKey` in the period, or null. */
  async findVerifiedForDay(periodId, studentUserId, dayKey) {
    return DiningPayEatRequest.findOne({ periodId, studentUserId, status: "verified", fromKey: { $lte: dayKey }, toKey: { $gte: dayKey } }).lean()
  },

  /** Verified requests of periods (optionally one caterer, optionally covering a day). */
  async findVerified(periodIds, { catererId = null, dayKey = null } = {}) {
    return DiningPayEatRequest.find({
      periodId: { $in: periodIds },
      status: "verified",
      ...(catererId ? { catererId } : {}),
      ...(dayKey ? { fromKey: { $lte: dayKey }, toKey: { $gte: dayKey } } : {}),
    }).lean()
  },

  /** Count of requests per status in a period: { submitted, verified, rejected, cancelled }. */
  async countByStatus(periodId) {
    const rows = await DiningPayEatRequest.aggregate([{ $match: { periodId } }, { $group: { _id: "$status", n: { $sum: 1 } } }])
    return Object.fromEntries(rows.map((row) => [row._id, row.n]))
  },
}

export default payEatQueries
