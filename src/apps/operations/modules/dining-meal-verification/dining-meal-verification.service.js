import { findMealSlotForTime, resolveMealSlotsForDay } from "../../../../services/dining/mealSchedule.js"
import { catererOnDay, todayKey as localDayKey } from "../../../../services/dining/allocationDays.js"
import { coversDayFilter } from "../../../../services/dining/periodDay.js"
import mongoose from "mongoose"
import { studentProfileQueries } from "../../../../services/student/studentProfileQueries.service.js"
import { allocationQueries } from "../../../../services/dining/allocationQueries.service.js"
import { diningOwner } from "../../../../services/dining/diningOwner.service.js"
import { diningQueries } from "../../../../services/dining/diningQueries.service.js"
import { badRequest, error, notFound, success } from "../../../../services/base/index.js"
import { getIO } from "../../../../loaders/socket.loader.js"
import { LOCK_NOT_ACQUIRED, withLock } from "../../../../services/lock/distributedLock.js"
import { env } from "../../../../config/env.config.js"
import {
  getApprovedRebateStudentIdsForDay,
  getCatererDiningRebateSummary,
} from "../../../../services/dining/dining-rebate.service.js"
import { loadScanTags, loadTagContext } from "../../../../services/dining/tagResolve.js"
import { findInternDinerByPin, internEatsOn, INTERN_DINER_KIND, INTERN_DINER_LABEL } from "../../../../services/dining/internDiners.service.js"
import { PAY_EAT_LABEL, payEatCatererFor, verifiedPayEaters } from "../../../../services/dining/pay-eat.service.js"

const VERIFIED_STATUS = "verified"
const DUPLICATE_STATUS = "duplicate"
const WRONG_CATERER_STATUS = "wrong-caterer"
const NOT_ALLOCATED_STATUS = "not-allocated"
const UNKNOWN_STUDENT_STATUS = "unknown-student"
const OUTSIDE_MEAL_TIME_STATUS = "outside-meal-time"
const NO_ACTIVE_PERIOD_STATUS = "no-active-period"
const ON_REBATE_STATUS = "on-rebate"
const FACE_SCAN_INTERVAL_MS = 40_000

const STATUS_MESSAGES = {
  [VERIFIED_STATUS]: "Meal verified successfully",
  [DUPLICATE_STATUS]: "Student has already been verified for this meal",
  [WRONG_CATERER_STATUS]: "Student is allocated to another caterer",
  [NOT_ALLOCATED_STATUS]: "Student has not selected a caterer for this dining period",
  [UNKNOWN_STUDENT_STATUS]: "Student roll number not found",
  [OUTSIDE_MEAL_TIME_STATUS]: "Scan is outside configured meal timings",
  [NO_ACTIVE_PERIOD_STATUS]: "No active dining period found for this scan time",
  [ON_REBATE_STATUS]: "Student is on approved rebate for this day",
}

const normalizeRollNumber = (value = "") => String(value || "").trim().toUpperCase()

const slugifySlotName = (name = "") => String(name || "")
  .trim()
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, "-")
  .replace(/^-+|-+$/g, "")

const getDayBounds = (date = new Date()) => {
  const start = new Date(date)
  start.setHours(0, 0, 0, 0)
  const end = new Date(start)
  end.setDate(end.getDate() + 1)
  return { start, end }
}

// The meal a scan belongs to: inside its timings, or within the buffer around
// them (see findMealSlotForTime). null = outside meal time.
const getMealSlotForDate = (period, date) => {
  const slots = period ? resolveMealSlotsForDay(period, date) : []
  const found = findMealSlotForTime(slots, date)
  if (!found) return null
  const { slot } = found

  return {
    key: slugifySlotName(slot.name),
    name: slot.name,
    startTime: slot.startTime,
    endTime: slot.endTime,
  }
}

const getActiveDiningPeriodForDate = (date = new Date(), { lean = false } = {}) =>
  diningQueries.findOnePeriod(
    {
      isArchived: false,
      ...coversDayFilter(date),
    },
    { lean }
  )

const serializeCaterer = (caterer = null) => {
  if (!caterer) return null
  return {
    id: caterer._id || caterer.id,
    name: caterer.name,
    email: caterer.email,
  }
}

const serializeStudent = (profile = null) => {
  if (!profile) return null
  const user = profile.userId && typeof profile.userId === "object" ? profile.userId : null

  return {
    id: profile.userId?._id || profile.userId || null,
    profileId: profile._id || profile.id,
    name: user?.name || "",
    email: user?.email || "",
    profileImage: user?.profileImage || "",
    rollNumber: profile.rollNumber,
  }
}

const serializeAvailableStudent = ({ allocation, verificationStateByStudentId = new Map(), tags = [] }) => {
  const profile = allocation?.studentProfileId && typeof allocation.studentProfileId === "object"
    ? allocation.studentProfileId
    : null
  const student = serializeStudent(profile)
  const studentId = String(allocation?.studentUserId?._id || allocation?.studentUserId || student?.id || "")
  const verificationState = verificationStateByStudentId.get(studentId) || {}
  const latestVerification = verificationState.latest || null

  return {
    allocationId: allocation?._id || allocation?.id,
    student: student ? { ...student, tags, unregistered: Boolean(allocation?.unregistered) } : student,
    rollNumber: allocation?.rollNumber || student?.rollNumber || "",
    selectedAt: allocation?.selectedAt,
    isVerified: Boolean(verificationState.hasVerified),
    latestVerification: latestVerification ? serializeVerification(latestVerification) : null,
  }
}

export const serializeVerification = (verification = {}) => ({
  id: verification._id || verification.id,
  periodId: verification.periodId?._id || verification.periodId || null,
  catererId: verification.catererId?._id || verification.catererId || null,
  caterer: serializeCaterer(verification.catererId && typeof verification.catererId === "object" ? verification.catererId : null),
  expectedCatererId: verification.expectedCatererId?._id || verification.expectedCatererId || null,
  expectedCaterer: serializeCaterer(verification.expectedCatererId && typeof verification.expectedCatererId === "object" ? verification.expectedCatererId : null),
  student: serializeStudent(verification.studentProfileId && typeof verification.studentProfileId === "object" ? verification.studentProfileId : null)
    || (verification.dinerKind ? { id: null, profileId: null, name: verification.dinerName || "", email: "", profileImage: "", rollNumber: verification.rollNumber, category: INTERN_DINER_LABEL } : null),
  dinerKind: verification.dinerKind || "",
  rollNumber: verification.rollNumber,
  mealSlotKey: verification.mealSlotKey,
  mealSlotName: verification.mealSlotName,
  scannedAt: verification.scannedAt,
  source: verification.source,
  status: verification.status,
  scannerId: verification.scannerId?._id || verification.scannerId || null,
  scanner: verification.scannerId && typeof verification.scannerId === "object"
    ? {
      id: verification.scannerId._id || verification.scannerId.id,
      name: verification.scannerId.name,
      type: verification.scannerId.type,
    }
    : null,
  deviceId: verification.deviceId,
  message: verification.message,
  createdAt: verification.createdAt,
})

/**
 * Serialize scans with the student's effective-yes dining tags for the scan's day
 * (`student.tags`). One tag lookup for the whole batch.
 */
export const serializeVerificationsWithTags = async (verifications = []) => {
  const tagsOf = await loadScanTags(verifications)
  return verifications.map((verification) => {
    const entry = serializeVerification(verification)
    if (entry.student && verification.dinerKind) return { ...entry, student: { ...entry.student, tags: [{ id: "interns-prj", name: INTERN_DINER_LABEL }] } }
    return entry.student ? { ...entry, student: { ...entry.student, tags: tagsOf(verification) } } : entry
  })
}

/**
 * One scan, re-read populated, serialized with tags. With the student's
 * allocation in hand, `student.unregistered` is added too (no extra read).
 */
const serializeRecordWithTags = async (record, allocation = null) => {
  const populated = await diningQueries.findVerificationByIdPopulated(record._id, { lean: true })
  const [verification] = await serializeVerificationsWithTags([populated])
  if (allocation && verification?.student) verification.student.unregistered = Boolean(allocation.unregistered)
  return verification
}

export const emitDiningMealVerificationEvent = async (verification) => {
  try {
    const io = getIO()
    const populated = await diningQueries.findVerificationByIdPopulated(verification._id, { lean: true })
    const [serialized] = await serializeVerificationsWithTags([populated])
    const payload = {
      verification: serialized,
      timestamp: new Date(),
    }

    io.to("role:Admin").to("role:Super Admin").to("dining-office").emit("dining-meal-verification:new", payload)
    if (populated?.catererId?._id || populated?.catererId) {
      io.to(`caterer:${populated.catererId._id || populated.catererId}`).emit("dining-meal-verification:new", payload)
    }
  } catch (error) {
    console.error("Error emitting dining meal verification event:", error)
  }
}

const createVerificationRecord = async ({
  period = null,
  catererId = null,
  expectedCatererId = null,
  studentProfile = null,
  rollNumber,
  mealSlot = null,
  scannedAt,
  source,
  status,
  scanner = null,
  deviceId = "",
  message = "",
  diner = null,
}) => {
  const verification = await diningOwner.createVerification({
    ...(diner ? { dinerKind: INTERN_DINER_KIND, dinerName: diner.name, accommodationRequestId: diner.requestId } : {}),
    periodId: period?._id || null,
    catererId: catererId || null,
    expectedCatererId: expectedCatererId || null,
    studentUserId: studentProfile?.userId?._id || studentProfile?.userId || null,
    studentProfileId: studentProfile?._id || null,
    rollNumber: normalizeRollNumber(rollNumber),
    mealSlotKey: mealSlot?.key || "",
    mealSlotName: mealSlot?.name || "",
    scannedAt,
    source,
    status,
    scannerId: scanner?._id || null,
    deviceId,
    message: message || STATUS_MESSAGES[status] || status,
  })

  await emitDiningMealVerificationEvent(verification)
  return verification
}

const recordDiningMealAttempt = async ({
  rollNumber,
  catererId,
  scannedAt = new Date(),
  source = "manual",
  scanner = null,
  deviceId = "",
}) => {
  const normalizedRollNumber = normalizeRollNumber(rollNumber)
  if (!normalizedRollNumber) {
    return badRequest("Roll number is required")
  }
  if (!mongoose.Types.ObjectId.isValid(catererId)) {
    return badRequest("Valid caterer is required")
  }

  const [caterer, studentProfile, period] = await Promise.all([
    diningQueries.findCatererById(catererId, { lean: true }),
    studentProfileQueries.findByRollNumberCaseInsensitiveWithUserFull(normalizedRollNumber),
    getActiveDiningPeriodForDate(scannedAt, { lean: true }),
  ])

  if (!caterer) {
    return notFound("Caterer")
  }

  if (!studentProfile) {
    const diner = await findInternDinerByPin(normalizedRollNumber)
    if (diner) return recordInternMealAttempt({ diner, period, catererId, scannedAt, source, scanner, deviceId })
    const record = await createVerificationRecord({
      catererId,
      rollNumber: normalizedRollNumber,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: UNKNOWN_STUDENT_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record) }, 201, STATUS_MESSAGES[UNKNOWN_STUDENT_STATUS])
  }

  if (!period) {
    const record = await createVerificationRecord({
      catererId,
      studentProfile,
      rollNumber: normalizedRollNumber,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: NO_ACTIVE_PERIOD_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record) }, 201, STATUS_MESSAGES[NO_ACTIVE_PERIOD_STATUS])
  }

  const mealSlot = getMealSlotForDate(period, scannedAt)
  if (!mealSlot) {
    const record = await createVerificationRecord({
      period,
      catererId,
      studentProfile,
      rollNumber: normalizedRollNumber,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: OUTSIDE_MEAL_TIME_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record) }, 201, STATUS_MESSAGES[OUTSIDE_MEAL_TIME_STATUS])
  }

  const allocation = await allocationQueries.findAllocation(
    period._id,
    studentProfile.userId?._id || studentProfile.userId
  )

  // The caterer serving the student on the scan day: none outside their dates
  // (partial stay, stopped allocation, caterer not serving yet), and an
  // earlier caterer for days before a mid-period move.
  // Not served by an allocation that day: a verified Pay and Eat payment
  // covering the day lets the student eat at its caterer.
  let expectedCatererId = allocation ? catererOnDay(period, allocation, localDayKey(scannedAt)) : null
  const payEat = expectedCatererId
    ? null
    : await payEatCatererFor(period._id, studentProfile.userId?._id || studentProfile.userId, localDayKey(scannedAt))
  if (payEat) expectedCatererId = payEat.catererId
  if (!expectedCatererId) {
    const record = await createVerificationRecord({
      period,
      catererId,
      studentProfile,
      rollNumber: normalizedRollNumber,
      mealSlot,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: NOT_ALLOCATED_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record) }, 201, STATUS_MESSAGES[NOT_ALLOCATED_STATUS])
  }

  if (String(expectedCatererId) !== String(catererId)) {
    const record = await createVerificationRecord({
      period,
      catererId,
      expectedCatererId,
      studentProfile,
      rollNumber: normalizedRollNumber,
      mealSlot,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: WRONG_CATERER_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record, allocation) }, 201, STATUS_MESSAGES[WRONG_CATERER_STATUS])
  }

  const rebatedStudentIds = payEat ? new Set() : await getApprovedRebateStudentIdsForDay({
    periodId: period._id,
    catererId,
    date: scannedAt,
  })
  if (rebatedStudentIds.has(String(studentProfile.userId?._id || studentProfile.userId))) {
    const record = await createVerificationRecord({
      period,
      catererId,
      expectedCatererId,
      studentProfile,
      rollNumber: normalizedRollNumber,
      mealSlot,
      scannedAt,
      source,
      scanner,
      deviceId,
      status: ON_REBATE_STATUS,
    })
    return success({ verification: await serializeRecordWithTags(record, allocation) }, 201, STATUS_MESSAGES[ON_REBATE_STATUS])
  }

  const previousVerified = await diningQueries.findOneVerification({
    periodId: period._id,
    studentUserId: studentProfile.userId?._id || studentProfile.userId,
    mealSlotKey: mealSlot.key,
    scannedAt: {
      $gte: getDayBounds(scannedAt).start,
      $lt: getDayBounds(scannedAt).end,
    },
    status: VERIFIED_STATUS,
  }, { lean: true })

  const status = previousVerified ? DUPLICATE_STATUS : VERIFIED_STATUS
  const record = await createVerificationRecord({
    period,
    catererId,
    expectedCatererId,
    studentProfile,
    rollNumber: normalizedRollNumber,
    mealSlot,
    scannedAt,
    source,
    scanner,
    deviceId,
    status,
  })

  return success(
    { verification: await serializeRecordWithTags(record, allocation) },
    201,
    STATUS_MESSAGES[status],
  )
}

/**
 * An Interns/PRJ scan (no SMS account): allowed on the stay's days at the H4
 * caterer, once per meal. See services/dining/internDiners.service.js.
 */
const recordInternMealAttempt = async ({ diner, period, catererId, scannedAt, source, scanner, deviceId }) => {
  const base = { period, catererId, rollNumber: diner.pin, scannedAt, source, scanner, deviceId, diner }
  const save = async (status, extra = {}) => {
    const record = await createVerificationRecord({ ...base, ...extra, status })
    return success({ verification: await serializeRecordWithTags(record) }, 201, extra.message || STATUS_MESSAGES[status])
  }
  if (!period) return save(NO_ACTIVE_PERIOD_STATUS, { period: null })
  const mealSlot = getMealSlotForDate(period, scannedAt)
  if (!mealSlot) return save(OUTSIDE_MEAL_TIME_STATUS)
  const day = localDayKey(scannedAt)
  if (!internEatsOn(diner, day)) {
    return save(NOT_ALLOCATED_STATUS, { mealSlot, message: `Intern's mess is from ${diner.meals.fromKey} to ${diner.meals.toKey}` })
  }
  if (String(diner.catererId) !== String(catererId)) {
    return save(WRONG_CATERER_STATUS, { mealSlot, expectedCatererId: diner.catererId })
  }
  const { start, end } = getDayBounds(scannedAt)
  const previousVerified = await diningQueries.findOneVerification({
    rollNumber: diner.pin,
    dinerKind: INTERN_DINER_KIND,
    mealSlotKey: mealSlot.key,
    scannedAt: { $gte: start, $lt: end },
    status: VERIFIED_STATUS,
  }, { lean: true })
  return save(previousVerified ? DUPLICATE_STATUS : VERIFIED_STATUS, { mealSlot, expectedCatererId: diner.catererId })
}

export const verifyDiningMeal = async (options = {}) => {
  if (options.source !== "face-scanner") return recordDiningMealAttempt(options)

  const rollNumber = normalizeRollNumber(options.rollNumber)
  if (!rollNumber) return badRequest("Roll number is required")
  if (!mongoose.Types.ObjectId.isValid(options.catererId)) return badRequest("Valid caterer is required")
  const scannedAt = new Date(options.scannedAt ?? Date.now())
  if (Number.isNaN(scannedAt.getTime())) return badRequest("Valid scan time is required")

  // Serialize attempts across devices/workers so simultaneous pushes cannot both
  // pass the recent-scan check. A different caterer has its own scan history.
  const lockKey = `${env.REDIS_SESSION_PREFIX}lock:dining-face-scan:${options.catererId}:${rollNumber}`
  const deadline = Date.now() + 2_000
  do {
    const result = await withLock(lockKey, 60, async () => {
      const recentScan = await diningQueries.findOneVerification({
        catererId: options.catererId,
        rollNumber,
        source: "face-scanner",
        scannedAt: {
          $gt: new Date(scannedAt.getTime() - FACE_SCAN_INTERVAL_MS),
          $lt: new Date(scannedAt.getTime() + FACE_SCAN_INTERVAL_MS),
        },
      }, { select: "_id", lean: true })

      if (recentScan) {
        return success({ skipped: true }, 200, "Repeated face scan ignored (within 40 seconds)")
      }
      return recordDiningMealAttempt({ ...options, rollNumber, scannedAt })
    })
    if (result !== LOCK_NOT_ACQUIRED) return result
    await new Promise((resolve) => setTimeout(resolve, 50))
  } while (Date.now() < deadline)

  return error("Meal verification is busy. Please retry the face scan.", 503)
}

/**
 * Admin or Dining Office checking a student in by roll number from the live feed.
 * With a caterer picked, the scan is recorded at that caterer (a student allocated
 * elsewhere shows up as "wrong caterer", like at the machine). Without one, it is
 * recorded at the caterer the student is allocated to this period.
 */
export const verifyDiningMealOnBehalf = async ({ rollNumber, catererId = "" } = {}) => {
  const roll = normalizeRollNumber(rollNumber)
  if (!roll) return badRequest("Roll number is required")
  if (catererId) {
    if (!mongoose.Types.ObjectId.isValid(catererId)) return badRequest("Valid caterer is required")
    return verifyDiningMeal({ rollNumber: roll, catererId, source: "manual" })
  }

  const now = new Date()
  const [period, studentProfile] = await Promise.all([
    getActiveDiningPeriodForDate(now, { lean: true }),
    studentProfileQueries.findByRollNumberCaseInsensitiveWithUserFull(roll),
  ])
  if (!studentProfile) return badRequest(`No student with roll number ${roll}`)
  if (!period) return badRequest("No dining period is running today")
  const allocation = await allocationQueries.findAllocation(period._id, studentProfile.userId?._id || studentProfile.userId)
  const servedBy = allocation ? catererOnDay(period, allocation, localDayKey(now)) : null
  const payEat = servedBy ? null : await payEatCatererFor(period._id, studentProfile.userId?._id || studentProfile.userId, localDayKey(now))
  const catererForMeal = (servedBy ? String(servedBy) : payEat?.catererId) || (allocation?.catererId ? String(allocation.catererId) : null)
  if (!catererForMeal) return badRequest(`${roll} has no caterer this period. Pick a caterer first to record it there.`)
  return verifyDiningMeal({ rollNumber: roll, catererId: catererForMeal, scannedAt: now, source: "manual" })
}

export const getDiningMealVerificationFeed = async ({
  catererId,
  periodId,
  mealSlotKey,
  status,
  date,
  page = 1,
  limit = 20,
} = {}) => {
  const query = {}
  if (catererId && mongoose.Types.ObjectId.isValid(catererId)) query.catererId = catererId
  if (periodId && mongoose.Types.ObjectId.isValid(periodId)) query.periodId = periodId
  if (mealSlotKey) query.mealSlotKey = String(mealSlotKey).trim()
  if (status) query.status = String(status).trim()
  if (date) {
    const dayBounds = getDayBounds(new Date(date))
    query.scannedAt = { $gte: dayBounds.start, $lt: dayBounds.end }
  }

  const safePage = Math.max(1, Number(page) || 1)
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 20))
  const skip = (safePage - 1) * safeLimit

  const [entries, total] = await Promise.all([
    diningQueries.findVerificationsPopulated(query, {
      sort: { scannedAt: -1, createdAt: -1 },
      skip,
      limit: safeLimit,
      lean: true,
    }),
    diningQueries.countVerifications(query),
  ])

  return success({
    entries: await serializeVerificationsWithTags(entries),
    pagination: {
      total,
      page: safePage,
      limit: safeLimit,
      totalPages: Math.ceil(total / safeLimit),
    },
  })
}

export const resolveCatererForUser = async (user) => {
  if (!user?._id) {
    return null
  }

  return diningQueries.findOneCaterer({ userId: user._id, isArchived: false }, { select: "name email userId", lean: true })
}

export const getCurrentMealScope = async (date = new Date()) => {
  const period = await getActiveDiningPeriodForDate(date, { lean: true })
  const mealSlot = period ? getMealSlotForDate(period, date) : null

  return { period, mealSlot }
}

export const getDiningMealVerificationContext = async ({ user = null } = {}) => {
  const now = new Date()
  const caterer = await resolveCatererForUser(user)
  if (!caterer) {
    return notFound("Caterer login")
  }

  // populate through the queries service — getActiveDiningPeriodForDate is
  // async, so chaining .populate() on its return value never worked.
  const currentPeriod = await diningQueries.findOnePeriod(
    {
      isArchived: false,
      ...coversDayFilter(now),
    },
    { lean: true, populate: [{ path: "catererIds", select: "name email" }] }
  )
  const currentMealSlot = currentPeriod ? getMealSlotForDate(currentPeriod, now) : null
  const isCatererInCurrentPeriod = currentPeriod
    ? (currentPeriod.catererIds || []).some((periodCaterer) => String(periodCaterer?._id || periodCaterer) === String(caterer._id))
    : false

  return success({
    caterer: serializeCaterer(caterer),
    currentPeriod: currentPeriod
      ? {
        id: currentPeriod._id,
        startDate: currentPeriod.startDate,
        endDate: currentPeriod.endDate,
        mealSlots: resolveMealSlotsForDay(currentPeriod, now),
        currentMealSlot,
        isCatererInPeriod: isCatererInCurrentPeriod,
        caterers: Array.isArray(currentPeriod.catererIds)
          ? currentPeriod.catererIds.map(serializeCaterer)
          : [],
      }
      : null,
  })
}

export const getCurrentMealAvailableStudents = async ({ user = null } = {}) => {
  const now = new Date()
  const caterer = await resolveCatererForUser(user)
  if (!caterer) {
    return notFound("Caterer login")
  }

  const period = await getActiveDiningPeriodForDate(now, { lean: true })
  if (!period) {
    return success({
      caterer: serializeCaterer(caterer),
      currentPeriod: null,
      currentMealSlot: null,
      students: [],
      total: 0,
      verifiedCount: 0,
      pendingCount: 0,
      message: "No active dining period found",
    })
  }

  const mealSlot = getMealSlotForDate(period, now)
  // Only students this caterer serves today (partial stays / stopped allocations drop out).
  const servedToday = localDayKey(now)
  const allocations = (await allocationQueries.findAllocationsByPeriodAndCaterer(period._id, caterer._id, {
    populateStudent: true,
  })).filter((allocation) => catererOnDay(period, allocation, servedToday) === String(caterer._id))

  // Pay and Eat students this caterer serves today (verified payments).
  const payEaters = await verifiedPayEaters(period._id, caterer._id, { dayKey: servedToday })
  if (payEaters.length) {
    const profiles = await studentProfileQueries.findByUserIds(payEaters.map((row) => row.studentUserId), {
      select: "rollNumber department degree batch userId",
      populate: { path: "userId", select: "name email profileImage" },
      lean: true,
    })
    const profileOf = new Map(profiles.map((profile) => [String(profile.userId?._id || profile.userId), profile]))
    for (const row of payEaters) {
      allocations.push({ _id: row._id, studentUserId: row.studentUserId, studentProfileId: profileOf.get(String(row.studentUserId)) || null, rollNumber: row.rollNumber, selectedAt: row.reviewedAt, payEat: true })
    }
  }

  const studentUserIds = allocations.map((allocation) => allocation.studentUserId).filter(Boolean)
  const verificationQuery = {
    periodId: period._id,
    catererId: caterer._id,
    studentUserId: { $in: studentUserIds },
    scannedAt: {
      $gte: getDayBounds(now).start,
      $lt: getDayBounds(now).end,
    },
  }

  if (mealSlot?.key) {
    verificationQuery.mealSlotKey = mealSlot.key
  }

  const verifications = await diningQueries.findVerificationsPopulated(verificationQuery, {
    sort: { scannedAt: -1, createdAt: -1 },
    lean: true,
  })
  const verificationStateByStudentId = new Map()
  for (const verification of verifications) {
    const studentId = String(verification.studentUserId?._id || verification.studentUserId || "")
    if (!studentId) continue

    const currentState = verificationStateByStudentId.get(studentId) || { latest: null, hasVerified: false }
    if (!currentState.latest) {
      currentState.latest = verification
    }
    currentState.hasVerified = currentState.hasVerified || verification.status === VERIFIED_STATUS
    verificationStateByStudentId.set(studentId, currentState)
  }

  const rebatedStudentIds = await getApprovedRebateStudentIdsForDay({
    periodId: period._id,
    catererId: caterer._id,
    date: now,
  })
  const eating = allocations
    .filter((allocation) => !rebatedStudentIds.has(String(allocation.studentUserId?._id || allocation.studentUserId || "")))
  // Effective-yes tags of today (server-local day, as scans are bucketed).
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`
  const tagContext = await loadTagContext({
    periods: [period], fromKey: todayKey, toKey: todayKey,
    studentUserIds: eating.map((allocation) => String(allocation.studentUserId?._id || allocation.studentUserId || "")).filter(Boolean),
  })
  const students = eating.map((allocation) => serializeAvailableStudent({
    allocation,
    verificationStateByStudentId,
    tags: allocation.payEat
      ? [{ id: "pay-eat", name: PAY_EAT_LABEL }]
      : tagContext.yesTagsOn(String(allocation.studentUserId?._id || allocation.studentUserId || ""), todayKey, { periodId: period._id }),
  }))
  const verifiedCount = students.filter((student) => student.isVerified).length

  return success({
    caterer: serializeCaterer(caterer),
    currentPeriod: {
      id: period._id,
      startDate: period.startDate,
      endDate: period.endDate,
      mealSlots: resolveMealSlotsForDay(period, now),
    },
    currentMealSlot: mealSlot,
    students,
    total: students.length,
    verifiedCount,
    pendingCount: Math.max(students.length - verifiedCount, 0),
    rebateCount: rebatedStudentIds.size,
  })
}

export const getDiningRebateSummaryForCaterer = async ({ user = null } = {}) => {
  const caterer = await resolveCatererForUser(user)
  if (!caterer) {
    return notFound("Caterer login")
  }

  return getCatererDiningRebateSummary({ catererId: caterer._id })
}

export default {
  verifyDiningMeal,
  getDiningMealVerificationFeed,
  getDiningMealVerificationContext,
  getCurrentMealAvailableStudents,
  getDiningRebateSummaryForCaterer,
  getCurrentMealScope,
}
