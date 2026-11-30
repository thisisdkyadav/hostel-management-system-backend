/**
 * Dining Allocation Admin Service
 * -------------------------------
 * Admin-facing management of the caterer-wise student lists for a dining
 * period: view students grouped by caterer, assign/move a single student,
 * bulk-assign a roll-number list to one caterer, remove a student, and
 * reconcile the seat counters.
 *
 * All writes delegate to the allocation owner (services/dining/allocationOwner)
 * so the DiningAllocation rows and the per-caterer allocatedCount counter stay
 * atomic and capacity-guarded. This service only resolves student identity
 * (roll number -> profile), validates the caterer belongs to the period, and
 * shapes the response.
 */

import mongoose from "mongoose"
import { success, badRequest, notFound } from "../../../../services/base/index.js"
import { diningQueries } from "../../../../services/dining/diningQueries.service.js"
import { studentProfileQueries } from "../../../../services/student/studentProfileQueries.service.js"
import { MAX_BULK_RECORDS } from "../../../../core/constants/system-limits.constants.js"
import { allocationOwner } from "../../../../services/dining/allocationOwner.service.js"
import { allocationQueries } from "../../../../services/dining/allocationQueries.service.js"
import { createFundsGate, fundsMessage } from "../../../../services/dining/fundsGate.js"
import { isDayKey, studentDateRange, studentRange, todayKey } from "../../../../services/dining/allocationDays.js"

const normalizeRollNumber = (value = "") => String(value || "").trim().toUpperCase()

const normalizeRollNumbers = (values = []) => [
  ...new Set((Array.isArray(values) ? values : []).map(normalizeRollNumber).filter(Boolean)),
]

// Owner failure reason -> human message for a single assignment attempt.
const reasonMessage = (result, catererLabel = "the selected caterer") => {
  switch (result.reason) {
    case "full":
      return `${catererLabel} is full (${result.allocatedCount}/${result.maxStudentCount}). Enable "force" to exceed its capacity.`
    case "caterer-not-in-period":
      return "That caterer is not part of this dining period."
    case "period-not-found":
      return "Dining period not found."
    case "contention":
      return "Seat availability changed while assigning. Please try again."
    case "not-found":
      return "This student is not allocated in this period."
    case "after-stay":
      return "The change date is after the student's last day in this period."
    case "no-funds":
      return fundsMessage(result)
    default:
      return "Unable to update the allocation. Please try again."
  }
}

const getCatererLabelMap = (period) => {
  const map = new Map()
  ;(Array.isArray(period.catererIds) ? period.catererIds : []).forEach((caterer) => {
    if (caterer && typeof caterer === "object" && caterer.name) {
      map.set(String(caterer._id || caterer.id), caterer.name)
    }
  })
  return map
}

const serializeStudentRow = (allocation) => {
  const profile = allocation.studentProfileId && typeof allocation.studentProfileId === "object"
    ? allocation.studentProfileId
    : null
  const user = profile?.userId && typeof profile.userId === "object" ? profile.userId : null
  return {
    allocationId: String(allocation._id),
    studentUserId: String(allocation.studentUserId),
    studentProfileId: profile ? String(profile._id) : String(allocation.studentProfileId || ""),
    rollNumber: allocation.rollNumber,
    name: user?.name || null,
    email: user?.email || null,
    department: profile?.department || null,
    degree: profile?.degree || null,
    batch: profile?.batch || null,
    selectedAt: allocation.selectedAt,
    unregistered: Boolean(allocation.unregistered),
    endDay: allocation.endDay || null,
    catererSince: allocation.catererSince || null,
    catererHistory: (allocation.catererHistory || []).map((entry) => ({
      catererId: String(entry.catererId),
      startDay: entry.startDay || null,
      endDay: entry.endDay,
    })),
  }
}

/** The period-listed date range of a student (partial stay), or null. */
const listedRange = (period, rollNumber) => {
  const entry = studentDateRange(period, rollNumber)
  return entry ? { startDay: entry.startDay || null, endDay: entry.endDay || null } : null
}

/** The change date for a move: the given "YYYY-MM-DD", else today. */
const resolveEffectiveDay = (value) => {
  const raw = String(value || "").trim().slice(0, 10)
  if (!raw) return { day: todayKey() }
  return isDayKey(raw) ? { day: raw } : { error: "Invalid change date (use YYYY-MM-DD)" }
}

const loadPeriodWithCaterers = (periodId) =>
  diningQueries.findPeriodById(periodId, { populate: { path: "catererIds", select: "name email" }, lean: true })

const catererIdSet = (period) =>
  new Set(
    (Array.isArray(period.catererCapacities) ? period.catererCapacities : [])
      .map((entry) => String(entry.catererId?._id || entry.catererId || ""))
      .filter(Boolean)
  )

class DiningAllocationService {
  /** Caterer-wise student lists for a period, with live (actual) seat counts. */
  async getPeriodAllocations(periodId) {
    if (!mongoose.Types.ObjectId.isValid(periodId)) return badRequest("Invalid dining period")

    const period = await loadPeriodWithCaterers(periodId)
    if (!period) return notFound("Dining period")

    const allocations = await allocationQueries.findAllocationsByPeriod(periodId, { populateStudent: true })
    const catererLabels = getCatererLabelMap(period)

    const rowsByCaterer = new Map()
    allocations.forEach((allocation) => {
      const catererId = String(allocation.catererId)
      if (!rowsByCaterer.has(catererId)) rowsByCaterer.set(catererId, [])
      rowsByCaterer.get(catererId).push({ ...serializeStudentRow(allocation), dateRange: listedRange(period, allocation.rollNumber) })
    })
    rowsByCaterer.forEach((rows) => rows.sort((a, b) => (a.rollNumber || "").localeCompare(b.rollNumber || "")))

    const caterers = (Array.isArray(period.catererCapacities) ? period.catererCapacities : []).map((entry) => {
      const catererId = String(entry.catererId?._id || entry.catererId || "")
      const students = rowsByCaterer.get(catererId) || []
      const maxStudentCount = Number(entry.maxStudentCount || 0)
      const storedCount = Number(entry.allocatedCount || 0)
      const actualCount = students.length
      return {
        catererId,
        name: catererLabels.get(catererId) || "Unknown caterer",
        maxStudentCount,
        allocatedCount: storedCount,
        actualCount,
        // Surfaces counter drift so the UI can offer a one-click reconcile.
        countDrift: storedCount !== actualCount,
        remainingSeats: Math.max(maxStudentCount - actualCount, 0),
        isFull: actualCount >= maxStudentCount,
        students,
      }
    })

    const totalAssigned = allocations.length
    const totalCapacity = caterers.reduce((sum, entry) => sum + entry.maxStudentCount, 0)

    return success({
      periodId: String(period._id),
      registrationEnabled: period.registrationEnabled !== false,
      startDate: period.startDate,
      endDate: period.endDate,
      eligibilityMode: period.eligibilityMode,
      eligibleStudentCount: Number(period.eligibleStudentCount || 0),
      totalCapacity,
      totalAssigned,
      hasDrift: caterers.some((entry) => entry.countDrift),
      caterers,
    })
  }

  /** Resolve a caterer target + student identity and assign/move one student. */
  async assignStudent(periodId, payload = {}, actorId = null) {
    if (!mongoose.Types.ObjectId.isValid(periodId)) return badRequest("Invalid dining period")

    const catererId = String(payload.catererId || "").trim()
    if (!mongoose.Types.ObjectId.isValid(catererId)) return badRequest("Please select a valid caterer")

    const period = await loadPeriodWithCaterers(periodId)
    if (!period) return notFound("Dining period")
    if (!catererIdSet(period).has(catererId)) return badRequest("That caterer is not part of this dining period")

    const student = await this.resolveStudent(payload)
    if (student.error) return badRequest(student.error)

    const effective = resolveEffectiveDay(payload.effectiveDate)
    if (effective.error) return badRequest(effective.error)

    // New allocations must be covered by the student's semester funds when the
    // period requires it (no override). Moving an allocated student is not checked.
    const existing = await allocationQueries.findAllocation(periodId, student.userId)
    if (!existing) {
      const gate = await createFundsGate(period, { studentUserIds: [student.userId] })
      const funds = gate.check({ studentUserId: student.userId, rollNumber: student.rollNumber }, catererId)
      if (!funds.ok) return badRequest(`${student.rollNumber}: ${fundsMessage(funds)}`)
    }

    const result = await allocationOwner.assignStudent({
      periodId,
      studentUserId: student.userId,
      studentProfileId: student.profileId,
      rollNumber: student.rollNumber,
      catererId,
      force: Boolean(payload.force),
      effectiveDay: effective.day,
      changedBy: actorId,
    })

    if (!result.ok) {
      const label = getCatererLabelMap(period).get(catererId) || "The selected caterer"
      return badRequest(reasonMessage(result, label))
    }

    const messageByStatus = {
      assigned: `Assigned ${student.rollNumber} successfully`,
      moved: `Moved ${student.rollNumber} successfully`,
      resumed: `${student.rollNumber} is back on this caterer`,
      unchanged: `${student.rollNumber} is already on this caterer`,
    }
    return success({ status: result.status, rollNumber: student.rollNumber }, 200, messageByStatus[result.status])
  }

  /** Assign a roll-number list to one caterer; reports a per-row breakdown. */
  async bulkAssign(periodId, payload = {}, actorId = null) {
    if (!mongoose.Types.ObjectId.isValid(periodId)) return badRequest("Invalid dining period")

    const catererId = String(payload.catererId || "").trim()
    if (!mongoose.Types.ObjectId.isValid(catererId)) return badRequest("Please select a valid caterer")

    const rollNumbers = normalizeRollNumbers(payload.rollNumbers)
    if (rollNumbers.length === 0) return badRequest("Please provide at least one roll number")
    if (rollNumbers.length > MAX_BULK_RECORDS) {
      return badRequest(`Maximum ${MAX_BULK_RECORDS} roll numbers are allowed per request`)
    }

    const period = await loadPeriodWithCaterers(periodId)
    if (!period) return notFound("Dining period")
    if (!catererIdSet(period).has(catererId)) return badRequest("That caterer is not part of this dining period")

    const force = Boolean(payload.force)
    const catererLabel = getCatererLabelMap(period).get(catererId) || "the selected caterer"

    const effective = resolveEffectiveDay(payload.effectiveDate)
    if (effective.error) return badRequest(effective.error)

    const profiles = await studentProfileQueries.findByRollNumbers(rollNumbers, { select: "_id userId rollNumber status", lean: true })
    const profileByRoll = new Map(profiles.map((profile) => [normalizeRollNumber(profile.rollNumber), profile]))
    const [gate, existingRows] = await Promise.all([
      createFundsGate(period, { studentUserIds: profiles.map((profile) => profile.userId) }),
      allocationQueries.findAllocationsByPeriod(periodId),
    ])
    const allocatedUsers = new Set(existingRows.map((row) => String(row.studentUserId)))

    const summary = { assigned: 0, moved: 0, resumed: 0, unchanged: 0, failed: 0 }
    const failures = []

    // Sequential so the capacity guard sees each prior assignment (a parallel
    // fan-out would let more than `remaining` seats slip past the max).
    for (const rollNumber of rollNumbers) {
      const profile = profileByRoll.get(rollNumber)
      if (!profile) {
        summary.failed += 1
        failures.push({ rollNumber, reason: "No student found with this roll number" })
        continue
      }

      if (!allocatedUsers.has(String(profile.userId))) {
        const funds = gate.check({ studentUserId: profile.userId, rollNumber: profile.rollNumber }, catererId)
        if (!funds.ok) {
          summary.failed += 1
          failures.push({ rollNumber, reason: fundsMessage(funds) })
          continue
        }
      }

      const result = await allocationOwner.assignStudent({
        periodId,
        studentUserId: profile.userId,
        studentProfileId: profile._id,
        rollNumber: normalizeRollNumber(profile.rollNumber),
        catererId,
        force,
        effectiveDay: effective.day,
        changedBy: actorId,
      })

      if (result.ok) {
        summary[result.status] += 1
      } else {
        summary.failed += 1
        failures.push({ rollNumber, reason: reasonMessage(result, catererLabel) })
      }
    }

    const changed = summary.assigned + summary.moved + summary.resumed
    const message = summary.failed > 0
      ? `Assigned ${changed}, ${summary.unchanged} unchanged, ${summary.failed} failed`
      : `Assigned ${changed} student${changed === 1 ? "" : "s"} to ${catererLabel}`

    return success({ summary, failures }, 200, message)
  }

  /**
   * Take a student off the period. Before their stay starts the allocation is
   * deleted. Once it has started it is STOPPED instead: `lastDay` (default
   * today) is their last charged day, so the days they stayed still bill.
   */
  async removeStudent(periodId, studentUserId, { lastDay = null, actorId = null } = {}) {
    if (!mongoose.Types.ObjectId.isValid(periodId)) return badRequest("Invalid dining period")
    if (!mongoose.Types.ObjectId.isValid(String(studentUserId))) return badRequest("Invalid student")

    const period = await diningQueries.findPeriodById(periodId, { select: "startDate endDate catererCapacities studentDateRanges", lean: true })
    if (!period) return notFound("Dining period")
    const allocation = await allocationQueries.findAllocation(periodId, studentUserId)
    if (!allocation) return notFound("Student allocation")

    const rawLast = String(lastDay || "").trim().slice(0, 10)
    if (rawLast && !isDayKey(rawLast)) return badRequest("Invalid last day (use YYYY-MM-DD)")
    const range = studentRange(period, { rollNumber: allocation.rollNumber })
    const last = rawLast || todayKey()

    // Not started yet (or stopped before the first day): nothing to bill, delete.
    if (!range || last < range.fromKey) {
      const result = await allocationOwner.removeStudent({ periodId, studentUserId })
      if (!result.ok) {
        if (result.reason === "not-found") return notFound("Student allocation")
        return badRequest(reasonMessage(result))
      }
      return success({ removed: true, stopped: false }, 200, "Student removed from the period")
    }

    if (last >= range.toKey) return badRequest("The last day must be before the student's final day in this period")

    const result = await allocationOwner.stopStudent({ periodId, studentUserId, lastDay: last, endedBy: actorId })
    if (!result.ok) return notFound("Student allocation")
    return success({ removed: false, stopped: true, lastDay: last }, 200, `Stopped ${allocation.rollNumber}: charged up to ${last}`)
  }

  /** Recompute the per-caterer seat counters from the actual allocation rows. */
  async reconcile(periodId) {
    if (!mongoose.Types.ObjectId.isValid(periodId)) return badRequest("Invalid dining period")

    const result = await allocationOwner.reconcileAllocatedCounts(periodId)
    if (!result.ok) return notFound("Dining period")

    return success(
      { changed: result.changed, caterers: result.caterers },
      200,
      result.changed > 0 ? `Corrected ${result.changed} caterer seat count(s)` : "Seat counts already correct"
    )
  }

  /** Resolve student identity from an explicit userId or a roll number. */
  async resolveStudent(payload = {}) {
    let profile = null
    if (payload.studentUserId && mongoose.Types.ObjectId.isValid(String(payload.studentUserId))) {
      profile = await studentProfileQueries.findByUserId(payload.studentUserId, { select: "_id userId rollNumber status", lean: true })
    } else if (payload.rollNumber) {
      profile = await studentProfileQueries.findByRollNumber(normalizeRollNumber(payload.rollNumber), { select: "_id userId rollNumber status", lean: true })
    } else {
      return { error: "Please provide a roll number or student" }
    }

    if (!profile) return { error: "No student found for the given roll number" }
    return {
      userId: profile.userId,
      profileId: profile._id,
      rollNumber: normalizeRollNumber(profile.rollNumber),
      status: profile.status,
    }
  }
}

export const diningAllocationService = new DiningAllocationService()
export default diningAllocationService
