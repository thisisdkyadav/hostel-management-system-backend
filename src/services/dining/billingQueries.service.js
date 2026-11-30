/**
 * Dining Billing Queries Service
 * ------------------------------
 * The single READ surface for the DiningBillingPeriod (= semester) +
 * DiningBillingAccount collections. Every module that reads dining-billing
 * data calls these methods instead of importing the models, so those two
 * collections are touched only inside src/services/dining/ (writes live in
 * billingOwner.service.js). Charges are derived on read by the charge engine
 * (billingEngine.js / billingData.js); these methods return stored docs only.
 * A semester's dining periods are the periods whose billingPeriodId points at it.
 */

import { DiningBillingAccount, DiningBillingPeriod } from "../../models/index.js"

export const billingQueries = {
  // ==================== DiningBillingPeriod (= semester) ====================

  /** Semesters (archived or not), newest first. */
  async findBillingPeriods(archive) {
    return DiningBillingPeriod.find({ isArchived: archive === "true" }).sort({ startDate: -1, createdAt: -1 }).lean()
  },

  /** Every semester (archived too), newest first. */
  async findAllBillingPeriods() {
    return DiningBillingPeriod.find({}).sort({ startDate: -1, createdAt: -1 }).lean()
  },

  /** One semester by id. */
  async findBillingPeriodById(billingPeriodId) {
    return DiningBillingPeriod.findById(billingPeriodId).lean()
  },

  /** Semesters by id (optionally only non-archived). */
  async findBillingPeriodsByIds(ids, { activeOnly = false } = {}) {
    const filter = { _id: { $in: ids } }
    if (activeOnly) filter.isArchived = false
    return DiningBillingPeriod.find(filter).lean()
  },

  /** A non-archived semester (other than excludeId) whose dates overlap [startDate, endDate]. */
  async findOverlappingBillingPeriod({ startDate, endDate, excludeId = null }) {
    const filter = { isArchived: false, startDate: { $lte: endDate }, endDate: { $gte: startDate } }
    if (excludeId) filter._id = { $ne: excludeId }
    return DiningBillingPeriod.findOne(filter).select("name startDate endDate").lean()
  },

  /** Migration only: semesters still grouping periods the legacy way (diningPeriodIds). */
  async findLegacyGroupedBillingPeriods() {
    return DiningBillingPeriod.find({ "diningPeriodIds.0": { $exists: true } }).lean()
  },

  // ==================== DiningBillingAccount ====================

  /** All accounts for a semester. */
  async findAccountsByPeriod(billingPeriodId) {
    return DiningBillingAccount.find({ billingPeriodId }).lean()
  },

  /** Accounts of some students for a semester. */
  async findAccountsByPeriodAndUsers(billingPeriodId, studentUserIds) {
    return DiningBillingAccount.find({ billingPeriodId, studentUserId: { $in: studentUserIds } }).lean()
  },

  /** One student's account for a semester. */
  async findAccountByPeriodAndUser(billingPeriodId, studentUserId) {
    return DiningBillingAccount.findOne({ billingPeriodId, studentUserId }).lean()
  },

  /** The billingPeriodIds a student has an account in. */
  async findAccountBillingPeriodIdsByUser(studentUserId) {
    return DiningBillingAccount.find({ studentUserId }).select("billingPeriodId").lean()
  },

  /** Migration only: count of accounts still on the legacy single pot. */
  async countLegacyAccounts() {
    return DiningBillingAccount.countDocuments({ instituteAmount: { $exists: false }, allocatedAmount: { $exists: true } })
  },
}

export default billingQueries
