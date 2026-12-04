/**
 * "Pay and Eat" rules, shared by the student portal, the admin / Accountant
 * pages, the meal scanner and the caterer bill.
 *
 * A dining period can offer Pay and Eat (period.payAndEat): for its whole
 * length or a window of it, to all active students, hostellers or a roll list.
 * A student it is offered to picks days (today onward, inside the window, not
 * days their allocation already serves, not days of another live request),
 * pays days x the daily rate by the shown QR, uploads the proof with the UTR
 * and payment date, and ranks the caterers (with N caterers the first N-1
 * are asked; the first is required). Only an Admin with the Accountant
 * sub-role verifies or rejects. Verifying assigns a caterer: the most
 * preferred one serving every paid day that still has seats, unless the
 * Accountant picks one. A verified request lets the student eat at that
 * caterer on the paid days, and the caterer is paid for every paid day.
 * Semester funds are not touched: the student paid separately.
 */

import mongoose from "mongoose"
import { success, badRequest, notFound, forbidden } from "../base/index.js"
import { payEatOwner } from "./payEatOwner.service.js"
import { payEatQueries } from "./payEatQueries.service.js"
import { diningQueries } from "./diningQueries.service.js"
import { allocationQueries } from "./allocationQueries.service.js"
import { allocationSegments, catererRange, countKeys, intersectRange, isDayKey, listKeys, periodRange, todayKey } from "./allocationDays.js"
import { isProfileEligible } from "./diningEligibility.js"
import { studentProfileQueries } from "../student/studentProfileQueries.service.js"
import { storageClient } from "../storage/storage.client.js"
import { fileAccessService } from "../storage/file-access.service.js"
import { ROLES, SUBROLES } from "../../core/constants/roles.constants.js"
import { MAX_BULK_RECORDS } from "../../core/constants/system-limits.constants.js"

export const PAY_EAT_LABEL = "Pay and Eat"
export const PAY_EAT_AUDIENCES = ["all-active", "all-hostellers", "custom"]
const UTR_PATTERN = /^\d{12}$/
const MAX_PROOF_BYTES = 10 * 1024 * 1024

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100
const idOf = (value) => String(value?._id || value || "")
const validId = (value) => mongoose.Types.ObjectId.isValid(String(value || ""))
const normalizeRoll = (value) => String(value || "").trim().toUpperCase()

/** Only an Admin with the Accountant sub-role verifies payments. */
export const isAccountant = (user) => user?.role === ROLES.ADMIN && user?.subRole === SUBROLES.ACCOUNTANT

/** The days on offer: { fromKey, toKey } clipped to the period, or null. */
export const payEatWindow = (period) => {
  const range = periodRange(period)
  const settings = period?.payAndEat
  if (!settings) return range
  return intersectRange(range, { fromKey: settings.fromKey || range.fromKey, toKey: settings.toKey || range.toKey })
}

/** Is Pay and Eat offered to this profile in this period (ignoring dates)? */
export const isOfferedTo = (period, profile) => {
  const settings = period?.payAndEat
  if (!settings?.enabled || period.isArchived) return false
  return isProfileEligible({ eligibilityMode: settings.audience, eligibleRollNumbers: settings.rollNumbers || [] }, profile)
}

/** The period's caterers in period order: [{ id, name, serves: { fromKey, toKey } }]. */
const periodCaterers = async (period) => {
  const ids = (period.catererCapacities || []).map((entry) => idOf(entry.catererId))
  const rows = ids.length ? await diningQueries.findCaterers({ _id: { $in: ids } }, { select: "name", lean: true }) : []
  const nameOf = new Map(rows.map((row) => [idOf(row), row.name]))
  return ids.map((id) => ({ id, name: nameOf.get(id) || "Caterer", serves: catererRange(period, id) }))
}

/** How many caterers the student ranks: N-1 of N (none with one caterer). */
const preferenceSlots = (catererCount) => Math.max(0, catererCount - 1)

export const serializeSettings = (period) => {
  const settings = period?.payAndEat || {}
  const window = payEatWindow(period)
  return {
    enabled: Boolean(settings.enabled),
    fromKey: settings.fromKey || null,
    toKey: settings.toKey || null,
    window,
    audience: settings.audience || "all-hostellers",
    rollNumbers: settings.rollNumbers || [],
    hasQr: Boolean(settings.qrFileRef),
    instructions: settings.instructions || "",
    updatedAt: settings.updatedAt || null,
  }
}

// ---------------------------------------------------------------------------
// Settings (Admin / Dining Office)
// ---------------------------------------------------------------------------

export const updateSettings = async (periodId, body = {}, user) => {
  if (!validId(periodId)) return badRequest("Invalid dining period")
  const period = await diningQueries.findPeriodById(periodId, { lean: true })
  if (!period) return notFound("Dining period")
  if (period.isArchived) return badRequest("This dining period is archived")
  const range = periodRange(period)
  const enabled = Boolean(body.enabled)
  const fromKey = body.fromKey ? String(body.fromKey).slice(0, 10) : null
  const toKey = body.toKey ? String(body.toKey).slice(0, 10) : null
  for (const key of [fromKey, toKey]) {
    if (key && (!isDayKey(key) || key < range.fromKey || key > range.toKey)) return badRequest("Pay and Eat dates must be days inside the dining period")
  }
  if (fromKey && toKey && fromKey > toKey) return badRequest("The Pay and Eat start date is after its end date")
  const audience = PAY_EAT_AUDIENCES.includes(body.audience) ? body.audience : null
  if (!audience) return badRequest("Choose who can see Pay and Eat")
  const rollNumbers = audience === "custom" ? [...new Set((Array.isArray(body.rollNumbers) ? body.rollNumbers : []).map(normalizeRoll).filter(Boolean))] : []
  if (rollNumbers.length > MAX_BULK_RECORDS) return badRequest(`Maximum ${MAX_BULK_RECORDS} roll numbers are allowed`)
  if (audience === "custom" && enabled && !rollNumbers.length) return badRequest("Upload the roll numbers who can see Pay and Eat")
  if (rollNumbers.length) {
    const known = await studentProfileQueries.findByRollNumbers(rollNumbers, { select: "rollNumber", lean: true })
    const knownSet = new Set(known.map((row) => normalizeRoll(row.rollNumber)))
    const unknown = rollNumbers.filter((roll) => !knownSet.has(roll))
    if (unknown.length) return badRequest(`These roll numbers are not in SMS: ${unknown.slice(0, 8).join(", ")}${unknown.length > 8 ? ` and ${unknown.length - 8} more` : ""}`)
  }
  const qrFileRef = body.qrFileRef === undefined ? period.payAndEat?.qrFileRef || "" : String(body.qrFileRef || "")
  if (enabled && !qrFileRef) return badRequest("Upload the payment QR code students will pay to")
  if (enabled && !(Number(period.dailyRate) > 0)) return badRequest("Set the period's daily rate first: the amount is days x the daily rate")
  const instructions = String(body.instructions || "").trim().slice(0, 1000)
  const updated = await payEatOwner.setPeriodSettings(periodId, {
    enabled, fromKey, toKey, audience, rollNumbers, qrFileRef, instructions, updatedBy: user?._id || null, updatedAt: new Date(),
  })
  return success({ settings: serializeSettings(updated) }, 200, enabled ? "Pay and Eat is on for this period" : "Pay and Eat settings saved")
}

const sniffType = (buffer) => {
  if (!buffer || buffer.length < 4) return null
  if (buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png"
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "image/jpeg"
  if (buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp"
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf"
  return null
}

const storeFile = async (file, { allowPdf, actorId, actorRole, entityHint }) => {
  const contentType = sniffType(file?.buffer)
  if (!file?.buffer || !contentType || (!allowPdf && contentType === "application/pdf")) {
    return { error: badRequest(allowPdf ? "Upload a PNG, JPG or WEBP image, or a PDF" : "Upload a PNG, JPG or WEBP image") }
  }
  if (file.size > MAX_PROOF_BYTES) return { error: badRequest("The file is larger than 10 MB") }
  const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "application/pdf": "pdf" }[contentType]
  const stored = await storageClient.upload({
    file: { ...file, mimetype: contentType, originalname: file.originalname || `upload.${extension}` },
    policy: "dining-payment-proof",
    actorId,
    actorRole,
    sourceService: "hms-backend",
    entityHint,
    timeoutMs: 20000,
  })
  const fileRef = stored?.file_ref || stored?.fileRef || stored?.data?.fileRef
  if (!fileRef) return { error: badRequest("Upload failed. Try again.") }
  return { fileRef, contentType, fileName: String(file.originalname || "").slice(0, 120) }
}

/** Admin / Dining Office: the payment QR image for a period. */
export const uploadQr = async (file, user) => {
  try {
    const stored = await storeFile(file, { allowPdf: false, actorId: user?._id, actorRole: user?.role || "Admin", entityHint: "pay-eat-qr" })
    return stored.error || success({ fileRef: stored.fileRef })
  } catch (error) {
    return badRequest(error.message || "Upload failed")
  }
}

const streamRef = async (fileRef, filename) => {
  if (!fileRef) return notFound("File")
  const file = await fileAccessService.getBuffer(fileRef)
  return success({ ...file, filename })
}

/** The period's QR: staff always; students only when the period offers them Pay and Eat. */
export const qrFile = async (periodId, user) => {
  if (!validId(periodId)) return badRequest("Invalid dining period")
  const period = await diningQueries.findPeriodById(periodId, { lean: true })
  if (!period?.payAndEat?.qrFileRef) return notFound("Payment QR")
  if (user?.role === ROLES.STUDENT) {
    const profile = await studentProfileQueries.findByUserId(user._id, { select: "rollNumber status isDayScholar", lean: true })
    if (!isOfferedTo(period, profile)) return forbidden("Pay and Eat is not offered to you")
  }
  return streamRef(period.payAndEat.qrFileRef, "payment-qr")
}

// ---------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------

const serializeRequest = (row, catererName = new Map()) => ({
  id: idOf(row),
  periodId: idOf(row.periodId),
  rollNumber: row.rollNumber,
  fromKey: row.fromKey,
  toKey: row.toKey,
  days: row.days,
  dailyRate: row.dailyRate,
  amount: row.amount,
  preferences: (row.preferences || []).map((id) => ({ id: idOf(id), name: catererName.get(idOf(id)) || "Caterer" })),
  chosenPreferences: row.chosenPreferences || 0,
  caterer: row.catererId ? { id: idOf(row.catererId), name: catererName.get(idOf(row.catererId)) || "Caterer" } : null,
  payment: { utr: row.payment?.utr || "", paidOn: row.payment?.paidOn || "", note: row.payment?.note || "", contentType: row.payment?.contentType || "", fileName: row.payment?.fileName || "" },
  status: row.status,
  submittedAt: row.submittedAt,
  reviewedAt: row.reviewedAt,
  reviewNote: row.reviewNote || "",
})

const catererNames = async () => {
  const rows = await diningQueries.findCaterers({}, { select: "name", lean: true })
  return new Map(rows.map((row) => [idOf(row), row.name]))
}

/** Days the student's allocation already serves inside `range`, as a Set. */
const allocatedDays = (period, allocation, range) => {
  const days = new Set()
  if (!allocation || !range) return days
  for (const segment of allocationSegments(period, allocation)) {
    const part = intersectRange(segment, range)
    if (part) for (const key of listKeys(part.fromKey, part.toKey)) days.add(key)
  }
  return days
}

/** Contiguous runs of `keys` (sorted): [{ fromKey, toKey }]. */
const runsOf = (keys) => {
  const runs = []
  for (const key of [...keys].sort()) {
    const last = runs[runs.length - 1]
    if (last && listKeys(last.toKey, key).length === 2) last.toKey = key
    else runs.push({ fromKey: key, toKey: key })
  }
  return runs
}

/**
 * What a student can do: { offers: [{ period, window, openFrom, blocked, caterers,
 * preferenceSlots, dailyRate, instructions }], requests }.
 * `blocked` = day runs the student can't pay for (allocated days, live requests).
 */
export const studentOverview = async (userId) => {
  const profile = await studentProfileQueries.findByUserId(userId, { select: "rollNumber status isDayScholar", lean: true })
  if (!profile) return notFound("Student profile")
  const today = todayKey()
  const periods = await diningQueries.findPeriods(
    { isArchived: false, "payAndEat.enabled": true, endDate: { $gte: new Date(`${today}T00:00:00.000Z`) } },
    { lean: true, sort: { startDate: 1 } },
  )
  const [requests, names] = await Promise.all([payEatQueries.findByStudent(userId), catererNames()])
  const offers = []
  for (const period of periods) {
    if (!isOfferedTo(period, profile)) continue
    const window = payEatWindow(period)
    const open = window && intersectRange(window, { fromKey: today, toKey: window.toKey })
    if (!open) continue
    const allocation = await allocationQueries.findAllocation(period._id, userId)
    const blockedDays = allocatedDays(period, allocation, open)
    for (const row of requests) {
      if (idOf(row.periodId) !== idOf(period) || !["submitted", "verified"].includes(row.status)) continue
      const part = intersectRange(open, row)
      if (part) for (const key of listKeys(part.fromKey, part.toKey)) blockedDays.add(key)
    }
    if (blockedDays.size >= countKeys(open.fromKey, open.toKey)) continue
    const caterers = await periodCaterers(period)
    offers.push({
      period: { id: idOf(period), startDate: period.startDate, endDate: period.endDate, ...periodRange(period) },
      window,
      openFrom: open.fromKey,
      openTo: open.toKey,
      blocked: runsOf(blockedDays),
      caterers: caterers.map(({ id, name, serves }) => ({ id, name, serves })),
      preferenceSlots: preferenceSlots(caterers.length),
      dailyRate: round2(period.dailyRate),
      instructions: period.payAndEat.instructions || "",
    })
  }
  return success({ offers, requests: requests.map((row) => serializeRequest(row, names)) })
}

/** Student: upload a payment screenshot or PDF; returns { fileRef, contentType, fileName }. */
export const uploadProof = async (userId, file) => {
  try {
    const stored = await storeFile(file, { allowPdf: true, actorId: userId, actorRole: ROLES.STUDENT, entityHint: String(userId) })
    return stored.error || success({ fileRef: stored.fileRef, contentType: stored.contentType, fileName: stored.fileName })
  } catch (error) {
    return badRequest(error.message || "Upload failed")
  }
}

export const submitRequest = async (userId, body = {}) => {
  if (!validId(body.periodId)) return badRequest("Pick the dining period")
  const [profile, period] = await Promise.all([
    studentProfileQueries.findByUserId(userId, { select: "_id rollNumber status isDayScholar", lean: true }),
    diningQueries.findPeriodById(body.periodId, { lean: true }),
  ])
  if (!profile) return notFound("Student profile")
  if (!period || !isOfferedTo(period, profile)) return badRequest("Pay and Eat is not offered to you for this period")
  const fromKey = String(body.fromKey || "").slice(0, 10)
  const toKey = String(body.toKey || "").slice(0, 10)
  if (!isDayKey(fromKey) || !isDayKey(toKey) || fromKey > toKey) return badRequest("Pick the first and last day you want to eat")
  const window = payEatWindow(period)
  const today = todayKey()
  if (!window || fromKey < window.fromKey || toKey > window.toKey) return badRequest(`Pay and Eat is open from ${window?.fromKey} to ${window?.toKey}`)
  if (fromKey < today) return badRequest("You can pay only for today and later days")

  const allocation = await allocationQueries.findAllocation(period._id, userId)
  const clash = allocatedDays(period, allocation, { fromKey, toKey })
  if (clash.size) return badRequest(`You are already allocated a caterer on ${[...clash].sort()[0]}${clash.size > 1 ? ` and ${clash.size - 1} more day(s)` : ""}. Pick days you are not allocated.`)
  const overlapping = await payEatQueries.findLiveOverlapping(userId, period._id, fromKey, toKey)
  if (overlapping.length) return badRequest("You already have a Pay and Eat request for some of these days")

  const utr = String(body.utr || "").trim()
  if (!UTR_PATTERN.test(utr)) return badRequest("Enter the 12-digit UTR of your payment")
  if (await payEatQueries.findLiveByUtr(utr)) return badRequest("This UTR is already used on another request")
  const paidOn = String(body.paidOn || "").slice(0, 10)
  if (!isDayKey(paidOn) || paidOn > today) return badRequest("Enter the date you paid")
  const fileRef = String(body.fileRef || "").trim()
  if (!fileRef) return badRequest("Upload the payment screenshot or PDF")

  const caterers = await periodCaterers(period)
  const slots = preferenceSlots(caterers.length)
  const known = new Set(caterers.map((caterer) => caterer.id))
  const picks = (Array.isArray(body.preferences) ? body.preferences : []).map(idOf).filter(Boolean)
  if (slots > 0 && !picks.length) return badRequest("Pick your first caterer preference")
  if (picks.length > slots) return badRequest(`Pick at most ${slots} caterer preference(s)`)
  if (picks.some((id) => !known.has(id))) return badRequest("A picked caterer is not part of this period")
  if (new Set(picks).size !== picks.length) return badRequest("Pick each caterer only once")
  const preferences = [...picks, ...caterers.map((caterer) => caterer.id).filter((id) => !picks.includes(id))]

  const days = countKeys(fromKey, toKey)
  const dailyRate = round2(period.dailyRate)
  const row = await payEatOwner.createRequest({
    periodId: period._id,
    studentUserId: userId,
    studentProfileId: profile._id,
    rollNumber: normalizeRoll(profile.rollNumber),
    fromKey,
    toKey,
    days,
    dailyRate,
    amount: round2(days * dailyRate),
    preferences,
    chosenPreferences: picks.length,
    payment: {
      fileRef,
      contentType: String(body.contentType || "").slice(0, 60),
      fileName: String(body.fileName || "").slice(0, 120),
      utr,
      paidOn,
      note: String(body.note || "").trim().slice(0, 500),
    },
    status: "submitted",
    submittedAt: new Date(),
  })
  return success({ request: serializeRequest(row.toObject(), await catererNames()) }, 201, "Sent to the Accountant for verification")
}

export const cancelRequest = async (userId, requestId) => {
  if (!validId(requestId)) return badRequest("Invalid request")
  const row = await payEatQueries.findById(requestId)
  if (!row || idOf(row.studentUserId) !== idOf(userId)) return notFound("Pay and Eat request")
  const updated = await payEatOwner.transition(requestId, "submitted", { status: "cancelled", cancelledAt: new Date() })
  if (!updated) return badRequest("Only a request waiting for verification can be cancelled")
  return success({ request: serializeRequest(updated, await catererNames()) }, 200, "Request cancelled")
}

/** The payment proof: the student who sent it, or Admin / Dining Office. */
export const proofFile = async (requestId, user) => {
  if (!validId(requestId)) return badRequest("Invalid request")
  const row = await payEatQueries.findById(requestId)
  if (!row) return notFound("Pay and Eat request")
  if (user?.role === ROLES.STUDENT && idOf(row.studentUserId) !== idOf(user._id)) return notFound("Pay and Eat request")
  return streamRef(row.payment?.fileRef, row.payment?.fileName || "payment-proof")
}

// ---------------------------------------------------------------------------
// Admin / Accountant
// ---------------------------------------------------------------------------

/**
 * Seats a caterer still has over fromKey..toKey: its max minus allocated
 * students minus verified Pay and Eat students overlapping those days.
 */
const freeSeats = (period, catererId, verified, range) => {
  const entry = (period.catererCapacities || []).find((item) => idOf(item.catererId) === catererId)
  if (!entry) return 0
  const payEaters = verified.filter((row) => idOf(row.catererId) === catererId && intersectRange(row, range)).length
  return Number(entry.maxStudentCount || 0) - Number(entry.allocatedCount || 0) - payEaters
}

const servesAll = (period, catererId, range) => {
  const serves = catererRange(period, catererId)
  return Boolean(serves && serves.fromKey <= range.fromKey && serves.toKey >= range.toKey)
}

/** The caterer verification would assign: most preferred serving every day with seats left. */
export const suggestCaterer = (period, request, verified) => {
  const range = { fromKey: request.fromKey, toKey: request.toKey }
  const serving = (request.preferences || []).map(idOf).filter((id) => servesAll(period, id, range))
  return serving.find((id) => freeSeats(period, id, verified, range) > 0) || serving[0] || idOf(request.preferences?.[0]) || null
}

/** Periods for the Pay and Eat page (newest first) with settings and request counts. */
export const listPeriods = async () => {
  const periods = await diningQueries.findPeriods({ isArchived: false }, { lean: true, sort: { startDate: -1 } })
  const today = todayKey()
  const rows = []
  for (const period of periods) {
    const range = periodRange(period)
    rows.push({
      id: idOf(period),
      startDate: period.startDate,
      endDate: period.endDate,
      ...range,
      current: range.fromKey <= today && range.toKey >= today,
      dailyRate: round2(period.dailyRate),
      caterers: (await periodCaterers(period)).map(({ id, name }) => ({ id, name })),
      settings: serializeSettings(period),
      counts: await payEatQueries.countByStatus(period._id),
    })
  }
  return success({ periods: rows })
}

export const listRequests = async (periodId, { status = "" } = {}) => {
  if (!validId(periodId)) return badRequest("Invalid dining period")
  const period = await diningQueries.findPeriodById(periodId, { lean: true })
  if (!period) return notFound("Dining period")
  const [rows, names, verified] = await Promise.all([
    payEatQueries.findByPeriod(period._id, { status: status || null }),
    catererNames(),
    payEatQueries.findVerified([period._id]),
  ])
  const profiles = rows.length ? await studentProfileQueries.findDiningStudentDetailsByUserIds(rows.map((row) => row.studentUserId)) : []
  const profileOf = new Map(profiles.map((profile) => [idOf(profile.userId), profile]))
  return success({
    requests: rows.map((row) => {
      const profile = profileOf.get(idOf(row.studentUserId))
      const suggested = row.status === "submitted" ? suggestCaterer(period, row, verified) : null
      return {
        ...serializeRequest(row, names),
        student: {
          name: profile?.userId?.name || "",
          email: profile?.userId?.email || "",
          rollNumber: row.rollNumber,
          hostel: profile?.currentRoomAllocation?.hostelId?.name || "",
          room: profile?.currentRoomAllocation?.roomId?.roomNumber || "",
        },
        suggestedCaterer: suggested ? { id: suggested, name: names.get(suggested) || "Caterer" } : null,
      }
    }),
  })
}

export const verifyRequest = async (requestId, user, { catererId = "", note = "" } = {}) => {
  if (!isAccountant(user)) return forbidden("Only the Accountant can verify Pay and Eat payments")
  if (!validId(requestId)) return badRequest("Invalid request")
  const row = await payEatQueries.findById(requestId)
  if (!row) return notFound("Pay and Eat request")
  if (row.status !== "submitted") return badRequest(`This request is already ${row.status}`)
  const period = await diningQueries.findPeriodById(row.periodId, { lean: true })
  if (!period) return notFound("Dining period")
  const allocation = await allocationQueries.findAllocation(period._id, row.studentUserId)
  if (allocatedDays(period, allocation, row).size) return badRequest("The student has since been allocated a caterer on some of these days. Reject this request with a note.")
  let chosen = idOf(catererId)
  if (chosen) {
    if (!(period.catererCapacities || []).some((entry) => idOf(entry.catererId) === chosen)) return badRequest("That caterer is not part of this period")
    if (!servesAll(period, chosen, row)) return badRequest("That caterer doesn't serve every paid day")
  } else {
    chosen = suggestCaterer(period, row, await payEatQueries.findVerified([period._id]))
  }
  if (!chosen) return badRequest("Pick a caterer")
  const updated = await payEatOwner.transition(requestId, "submitted", {
    status: "verified", catererId: new mongoose.Types.ObjectId(chosen), reviewedBy: user._id, reviewedAt: new Date(), reviewNote: String(note || "").trim().slice(0, 500),
  })
  if (!updated) return badRequest("This request was already reviewed")
  return success({ request: serializeRequest(updated, await catererNames()) }, 200, "Payment verified: the student can eat on the paid days")
}

export const rejectRequest = async (requestId, user, { reason = "" } = {}) => {
  if (!isAccountant(user)) return forbidden("Only the Accountant can reject Pay and Eat payments")
  if (!validId(requestId)) return badRequest("Invalid request")
  const note = String(reason || "").trim()
  if (!note) return badRequest("Say why the payment is rejected")
  const updated = await payEatOwner.transition(requestId, "submitted", { status: "rejected", reviewedBy: user._id, reviewedAt: new Date(), reviewNote: note.slice(0, 500) })
  if (!updated) return badRequest("This request was already reviewed")
  return success({ request: serializeRequest(updated, await catererNames()) }, 200, "Payment rejected")
}

// ---------------------------------------------------------------------------
// Scanner and bills
// ---------------------------------------------------------------------------

/** The caterer a verified Pay and Eat request lets this student eat at on `dayKey`, or null. */
export const payEatCatererFor = async (periodId, studentUserId, dayKey) => {
  if (!periodId || !studentUserId) return null
  const row = await payEatQueries.findVerifiedForDay(periodId, studentUserId, dayKey)
  return row?.catererId ? { catererId: idOf(row.catererId), requestId: idOf(row) } : null
}

/** Verified requests of a period on a caterer (optionally covering a day). */
export const verifiedPayEaters = (periodId, catererId, { dayKey = null } = {}) =>
  payEatQueries.findVerified([periodId], { catererId, dayKey })

export default {
  isAccountant, payEatWindow, isOfferedTo, serializeSettings, updateSettings, uploadQr, qrFile, studentOverview,
  uploadProof, submitRequest, cancelRequest, proofFile, suggestCaterer, listPeriods, listRequests, verifyRequest,
  rejectRequest, payEatCatererFor, verifiedPayEaters,
}
