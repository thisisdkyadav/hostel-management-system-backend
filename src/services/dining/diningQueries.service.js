/**
 * Dining Queries Service
 * ----------------------
 * The single READ surface for the dining "core" collections that were not
 * already owned by the allocation/billing services: Caterer, DiningOfficeStaff,
 * and (added incrementally) DiningPeriod / DiningRebate / DiningMealVerification.
 * Writes live in diningOwner.service.js. Callers read through these instead of
 * importing the models directly.
 *
 * Caterer is queried many ways, so it uses repository-style methods (filter built
 * by the caller); model access still stays owned here.
 */

import { Caterer, DiningOfficeStaff, DiningPeriod, DiningRebate, DiningMealVerification } from "../../models/index.js"

/**
 * The canonical populate shape for a meal-verification record (caterer names,
 * student profile + user, scanner). Applied to findById/find queries so the
 * serializer sees populated refs. Mirrors the old app-side populateVerificationQuery.
 */
const VERIFICATION_POPULATE = [
  { path: "catererId", select: "name email" },
  { path: "expectedCatererId", select: "name email" },
  {
    path: "studentProfileId",
    select: "rollNumber userId",
    populate: { path: "userId", select: "name email profileImage" },
  },
  { path: "scannerId", select: "name type" },
]

const populateVerification = (query) => {
  VERIFICATION_POPULATE.forEach((p) => {
    query = query.populate(p)
  })
  return query
}

/**
 * The canonical populate shape for a dining-rebate record (period settings,
 * caterer, student profile + user). Mirrors the old app-side populateRebateQuery
 * that lived in dining-rebate.service. Note: userId select is "name email" (no
 * profileImage — unlike the verification populate above).
 */
const REBATE_POPULATE = [
  { path: "periodId", select: "startDate endDate" },
  { path: "catererId", select: "name email" },
  {
    path: "studentProfileId",
    select: "rollNumber userId",
    populate: { path: "userId", select: "name email profileImage" },
  },
]

/**
 * Archived rebates are deleted-but-kept: every rebate read skips them unless the
 * filter itself names `archivedAt` (the admin rebate board's Archived view).
 */
const liveRebates = (filter = {}, includeArchived = false) => (
  includeArchived || (filter && Object.prototype.hasOwnProperty.call(filter, "archivedAt")) ? filter : { ...filter, archivedAt: null }
)

const populateRebate = (query) => {
  REBATE_POPULATE.forEach((p) => {
    query = query.populate(p)
  })
  return query
}

export const diningQueries = {
  // ---- Caterer (repository-style) ----

  /** One caterer by arbitrary filter. Options: { select, lean }. */
  async findOneCaterer(filter, { select, lean } = {}) {
    let query = Caterer.findOne(filter)
    if (select) query = query.select(select)
    if (lean) query = query.lean()
    return query
  },

  /** Caterers by arbitrary filter. Options: { select, lean, sort }. */
  async findCaterers(filter = {}, { select, lean, sort } = {}) {
    let query = Caterer.find(filter)
    if (select) query = query.select(select)
    if (sort) query = query.sort(sort)
    if (lean) query = query.lean()
    return query
  },

  /** One caterer by id. Options: { select, lean }. */
  async findCatererById(id, { select, lean } = {}) {
    let query = Caterer.findById(id)
    if (select) query = query.select(select)
    if (lean) query = query.lean()
    return query
  },

  /** Count caterers matching a filter. */
  async countCaterers(filter = {}) {
    return Caterer.countDocuments(filter)
  },

  // ---- DiningOfficeStaff ----

  /** All office-staff with userId (name/email/phone/image) populated, LEAN. */
  async listOfficeStaffPopulated() {
    return DiningOfficeStaff.find().populate("userId", "name email phone profileImage").lean()
  },

  /** One office-staff by id. Options: { select }. HYDRATED. */
  async findOfficeStaffById(id, { select } = {}) {
    let query = DiningOfficeStaff.findById(id)
    if (select) query = query.select(select)
    return query
  },

  // ---- DiningPeriod (repository-style; catererIds populate is the common shape) ----

  /** One dining period by filter. Options: { select, lean, sort, populate, session }. */
  async findOnePeriod(filter, { select, lean, sort, populate, session } = {}) {
    let query = DiningPeriod.findOne(filter)
    if (select) query = query.select(select)
    if (populate) query = query.populate(populate)
    if (sort) query = query.sort(sort)
    if (session) query = query.session(session)
    if (lean) query = query.lean()
    return query
  },

  /** One dining period by id. Options: { select, lean, populate }. */
  async findPeriodById(id, { select, lean, populate } = {}) {
    let query = DiningPeriod.findById(id)
    if (select) query = query.select(select)
    if (populate) query = query.populate(populate)
    if (lean) query = query.lean()
    return query
  },

  /** Dining periods by filter. Options: { select, lean, sort, populate }. */
  async findPeriods(filter = {}, { select, lean, sort, populate } = {}) {
    let query = DiningPeriod.find(filter)
    if (select) query = query.select(select)
    if (populate) query = query.populate(populate)
    if (sort) query = query.sort(sort)
    if (lean) query = query.lean()
    return query
  },

  /** Count dining periods matching a filter. */
  async countPeriods(filter = {}) {
    return DiningPeriod.countDocuments(filter)
  },

  // ---- DiningRebate ----

  /** Database-side search, status-independent counts, and pagination. */
  async findCatererRebatePage(filter, { search = "", status = "all", skip = 0, limit = 20 } = {}) {
    const pipeline = [{ $match: liveRebates(filter) }]
    if (search) {
      const pattern = search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      pipeline.push(
        { $lookup: { from: "users", localField: "studentUserId", foreignField: "_id", as: "studentUser" } },
        { $match: { $or: [{ rollNumber: { $regex: pattern, $options: "i" } }, { "studentUser.name": { $regex: pattern, $options: "i" } }] } },
      )
    }
    pipeline.push({ $facet: {
      counts: [{ $group: { _id: "$status", count: { $sum: 1 } } }],
      entries: [
        ...(status === "all" ? [] : [{ $match: { status } }]),
        { $sort: { startDate: -1, createdAt: -1, _id: -1 } },
        { $skip: skip }, { $limit: limit }, { $project: { _id: 1 } },
      ],
    } })
    return (await DiningRebate.aggregate(pipeline))[0]
  },

  /**
   * Raw aggregation over ALL rebates, archived included: the pipeline must
   * handle `archivedAt` itself (admin rebate board).
   */
  async aggregateRebatesIncludingArchived(pipeline) {
    return DiningRebate.aggregate(pipeline)
  },

  /** Rebates by filter (archived skipped unless includeArchived). Options: { select, lean, sort, includeArchived }. */
  async findRebates(filter = {}, { select, lean, sort, includeArchived = false } = {}) {
    let query = DiningRebate.find(liveRebates(filter, includeArchived))
    if (select) query = query.select(select)
    if (sort) query = query.sort(sort)
    if (lean) query = query.lean()
    return query
  },

  /** Count rebates matching a filter (dashboard tiles). */
  async countRebates(filter = {}) {
    return DiningRebate.countDocuments(liveRebates(filter))
  },

  /** One rebate by filter. Options: { select, lean }. */
  async findOneRebate(filter, { select, lean } = {}) {
    let query = DiningRebate.findOne(liveRebates(filter))
    if (select) query = query.select(select)
    if (lean) query = query.lean()
    return query
  },

  /** One rebate by id. Options: { select, lean }. HYDRATED by default (mutate-then-save). */
  async findRebateById(id, { select, lean } = {}) {
    let query = DiningRebate.findById(id)
    if (select) query = query.select(select)
    if (lean) query = query.lean()
    return query
  },

  /** One rebate by id with the canonical populate. Options: { lean }. */
  async findRebateByIdPopulated(id, { lean } = {}) {
    let query = populateRebate(DiningRebate.findById(id))
    if (lean) query = query.lean()
    return query
  },

  /** Rebates by filter with the canonical populate. Options: { sort, skip, limit, lean, includeArchived }. */
  async findRebatesPopulated(filter = {}, { sort, skip, limit, lean, includeArchived = false } = {}) {
    let query = populateRebate(DiningRebate.find(liveRebates(filter, includeArchived)))
    if (sort) query = query.sort(sort)
    if (skip) query = query.skip(skip)
    if (limit) query = query.limit(limit)
    if (lean) query = query.lean()
    return query
  },

  // ---- DiningMealVerification ----

  /** First verified arrivals, as rows rather than a facet array: realistic
   * windows can exceed MongoDB's 16 MB per-document limit. timezone matches
   * Node's server-local calendar, including DST.
   */
  async aggregateDiningInsightFirstScans({ from, to, timezone }) {
    return DiningMealVerification.aggregate([
      { $match: { status: "verified", scannedAt: { $gte: from, $lt: to } } },
      { $sort: { scannedAt: 1, createdAt: 1, _id: 1 } },
      { $group: {
        _id: {
          date: { $dateToString: { date: "$scannedAt", format: "%Y-%m-%d", timezone } },
          mealSlotKey: "$mealSlotKey", catererId: "$catererId", studentId: "$studentUserId",
        },
        scannedAt: { $first: "$scannedAt" }, source: { $first: "$source" },
        minute: { $first: { $add: [
          { $multiply: [{ $hour: { date: "$scannedAt", timezone } }, 60] },
          { $minute: { date: "$scannedAt", timezone } },
        ] } },
        scans: { $sum: 1 },
      } },
    ]).allowDiskUse(true)
  },

  /** Small aggregate facets for issues, the raw clock-minute record, and
   * current-period history (needed for neverScanned beyond the window).
   */
  async aggregateDiningInsightAttempts({ from, to, timezone, currentPeriodIds }) {
    const windowMatch = { scannedAt: { $gte: from, $lt: to } }
    const historyMatch = { periodId: { $in: currentPeriodIds }, status: "verified" }
    return (await DiningMealVerification.aggregate([
      { $match: { $or: [windowMatch, historyMatch] } },
      { $facet: {
        everScanned: [
          { $match: historyMatch },
          { $group: { _id: "$studentUserId" } },
        ],
        clockMinutes: [
          { $match: { ...windowMatch, status: "verified" } },
          { $group: { _id: { $dateTrunc: { date: "$scannedAt", unit: "minute", timezone } }, scans: { $sum: 1 } } },
          { $sort: { scans: -1, _id: 1 } },
          { $limit: 1 },
        ],
        issues: [
          { $match: { ...windowMatch, status: { $ne: "verified" } } },
          { $group: { _id: {
            date: { $dateToString: { date: "$scannedAt", format: "%Y-%m-%d", timezone } },
            catererId: "$catererId", status: "$status",
          }, count: { $sum: 1 } } },
        ],
      } },
    ]).allowDiskUse(true))[0]
  },

  /** Bulk scan summaries for historical calendars (no identity population). */
  /** Per-period verification tallies (billing-cycle list): status counts + distinct verified eaters. */
  async aggregateVerificationStatsByPeriods(periodIds) {
    return DiningMealVerification.aggregate([
      { $match: { periodId: { $in: periodIds } } },
      { $group: {
        _id: "$periodId",
        verified: { $sum: { $cond: [{ $eq: ["$status", "verified"] }, 1, 0] } },
        issues: { $sum: { $cond: [{ $eq: ["$status", "verified"] }, 0, 1] } },
        eaters: { $addToSet: { $cond: [{ $eq: ["$status", "verified"] }, "$studentUserId", "$$REMOVE"] } },
      } },
      { $project: { verified: 1, issues: 1, eaterCount: { $size: "$eaters" } } },
    ]).allowDiskUse(true)
  },

  /** One period's verified meals per student x day x meal (billing-cycle detail). */
  async aggregateCycleMeals(periodId, timezone) {
    return DiningMealVerification.aggregate([
      { $match: { periodId, status: "verified" } },
      { $group: {
        _id: {
          studentUserId: "$studentUserId",
          date: { $dateToString: { date: "$scannedAt", format: "%Y-%m-%d", timezone } },
          mealSlotKey: "$mealSlotKey",
        },
      } },
      { $project: { _id: 0, studentUserId: "$_id.studentUserId", date: "$_id.date", mealSlotKey: "$_id.mealSlotKey" } },
    ]).allowDiskUse(true)
  },

  /** Days with at least one verified meal, per student: [{ studentUserId, periodId, date }]. */
  async aggregateEatenDays(periodIds, studentUserIds, timezone) {
    if (!periodIds?.length || !studentUserIds?.length) return []
    return DiningMealVerification.aggregate([
      { $match: { periodId: { $in: periodIds }, studentUserId: { $in: studentUserIds }, status: "verified" } },
      { $group: {
        _id: {
          studentUserId: "$studentUserId",
          periodId: "$periodId",
          date: { $dateToString: { date: "$scannedAt", format: "%Y-%m-%d", timezone } },
        },
      } },
      { $project: { _id: 0, studentUserId: "$_id.studentUserId", periodId: "$_id.periodId", date: "$_id.date" } },
    ]).allowDiskUse(true)
  },

  /** Count of non-verified scan attempts in one period. */
  async countCycleIssues(periodId) {
    return DiningMealVerification.countDocuments({ periodId, status: { $ne: "verified" } })
  },

  async findVerifications(filter = {}, { select, sort } = {}) {
    let query = DiningMealVerification.find(filter)
    if (select) query = query.select(select)
    if (sort) query = query.sort(sort)
    return query.lean()
  },

  /** One verification by id, with the canonical populate. Options: { lean }. */
  async findVerificationByIdPopulated(id, { lean } = {}) {
    let query = populateVerification(DiningMealVerification.findById(id))
    if (lean) query = query.lean()
    return query
  },

  /** Students with at least one verified meal matching the filter (any caterer unless filtered). */
  async distinctVerifiedStudents(filter = {}) {
    return DiningMealVerification.distinct("studentUserId", { ...filter, status: "verified" })
  },

  /** Each roll number's latest verified meal before `before`, via the rollNumber/scannedAt index. */
  async aggregateLastVerifiedByRollNumbers(rollNumbers, before) {
    if (!rollNumbers.length) return []
    return DiningMealVerification.aggregate([
      { $match: { rollNumber: { $in: rollNumbers }, status: "verified", scannedAt: { $lt: before } } },
      { $sort: { scannedAt: -1 } },
      { $group: { _id: "$rollNumber", scannedAt: { $first: "$scannedAt" }, mealSlotName: { $first: "$mealSlotName" } } },
    ])
  },

  /** Verifications by filter, with the canonical populate. Options: { sort, skip, limit, lean }. */
  async findVerificationsPopulated(filter = {}, { sort, skip, limit, lean } = {}) {
    let query = populateVerification(DiningMealVerification.find(filter))
    if (sort) query = query.sort(sort)
    if (skip) query = query.skip(skip)
    if (limit) query = query.limit(limit)
    if (lean) query = query.lean()
    return query
  },

  /** One verification by filter (no populate). Options: { select, lean }. */
  async findOneVerification(filter, { select, lean } = {}) {
    let query = DiningMealVerification.findOne(filter)
    if (select) query = query.select(select)
    if (lean) query = query.lean()
    return query
  },

  /** Count verifications matching a filter. */
  async countVerifications(filter = {}) {
    return DiningMealVerification.countDocuments(filter)
  },
}

export default diningQueries
