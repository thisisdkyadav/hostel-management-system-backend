/**
 * Interns / PRJ in dining — TEMPORARY, without any SMS account.
 *
 * An H4 intern request "with mess" eats in dining once payment is verified, a
 * caterer is set and the mess photo is approved. Such an intern:
 *   - gets a face-machine ID (`h4.dining.pin`, digits only: 99 + 8 digits),
 *     handed out once and kept;
 *   - gets their approved mess photo stored as their machine face
 *     (DiningScannerUser row keyed by the pin), so the roster sync puts them on
 *     the machines;
 *   - is on the machines, and may eat, only from the stay's first day to its
 *     last day (stay.fromDate … stay.toDate, inclusive: breakfast on check-out
 *     day); after that the roster sync removes them;
 *   - eats at their H4 caterer; the caterer is paid for the nights they paid
 *     for (stay.fromDate … the day before stay.toDate).
 * Meal scans of an intern are recorded with dinerKind "intern" (no student).
 */
import { accommodationOwner } from "../accommodation/accommodationOwner.service.js"
import { accommodationQueries } from "../accommodation/accommodationQueries.service.js"
import { addDaysKey, dayKeyOf, todayKey } from "./allocationDays.js"
import { recordRequestFace } from "./scanner-faces.service.js"
import { logger } from "../base/Logger.js"

export const INTERN_DINER_KIND = "intern"
export const INTERN_DINER_LABEL = "Interns/PRJ"
const PIN_PATTERN = /^99\d{8}$/

const idOf = (value) => String(value?._id || value || "")

// Eats with an approved photo, or with the face of an earlier approved photo
// while a requested new photo waits for review.
const HAS_FACE_OR_APPROVED = { $or: [{ "h4.messPhoto.status": "Approved" }, { "h4.dining.faceStoredAt": { $ne: null } }] }
const hasFaceOrApproved = (row) => row.h4?.messPhoto?.status === "Approved" || Boolean(row.h4?.dining?.faceStoredAt)

/** The intern's name (the request's only guest). */
export const internName = (request) => String(request?.guests?.[0]?.name || request?.applicantName || "").trim()

/** Can this request eat (payment verified, caterer set, photo approved)? */
export const isInternDiner = (request) =>
  request?.h4?.mess === "with" &&
  request.payment?.status === "Verified" &&
  Boolean(request.h4?.caterer?.catererId) &&
  request.h4?.messPhoto?.status === "Approved"

/** Days the intern may eat: { fromKey, toKey } inclusive (check-out day included). */
export const internMealRange = (request) => ({ fromKey: dayKeyOf(request?.stay?.fromDate), toKey: dayKeyOf(request?.stay?.toDate) })

/** Days the caterer is paid for: the nights paid for (check-out day excluded). */
export const internPaidRange = (request) => {
  const { fromKey, toKey } = internMealRange(request)
  return { fromKey, toKey: toKey ? addDaysKey(toKey, -1) : "" }
}

const inRange = (range, key) => Boolean(range.fromKey && range.toKey && key >= range.fromKey && key <= range.toKey)

/** Diner view of one request. */
const toDiner = (request) => ({
  requestId: idOf(request),
  pin: request.h4?.dining?.pin || "",
  name: internName(request),
  catererId: idOf(request.h4?.caterer?.catererId),
  catererName: request.h4?.caterer?.name || "",
  category: request.h4?.category || "intern",
  meals: internMealRange(request),
  paid: internPaidRange(request),
  status: request.status,
})

/** Every intern who can eat (pin given or not). */
export const listInternDiners = async () => {
  const rows = await accommodationQueries.findH4MessDiners(HAS_FACE_OR_APPROVED)
  return rows.map(toDiner)
}

/** The intern with this machine pin, or null. */
export const findInternDinerByPin = async (pin) => {
  const key = String(pin || "").trim()
  if (!PIN_PATTERN.test(key)) return null
  const [row] = await accommodationQueries.findH4MessDiners({ "h4.dining.pin": key, ...HAS_FACE_OR_APPROVED })
  return row ? toDiner(row) : null
}

/** Is the intern allowed to eat on `dayKey`? */
export const internEatsOn = (diner, dayKey) => inRange(diner.meals, dayKey)

/**
 * The request's dining pin, handing out the next free one if it has none.
 * Returns "" when it couldn't (retry later).
 */
export const ensureInternPin = async (requestId) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const [current] = await accommodationQueries.findH4ByIds([requestId], "h4.dining.pin")
    if (current?.h4?.dining?.pin) return current.h4.dining.pin
    const last = await accommodationQueries.findLastH4DiningPin()
    const pin = `99${String((last ? Number(last.slice(2)) : 0) + 1).padStart(8, "0")}`
    if (await accommodationQueries.isH4DiningPinTaken(pin)) continue
    await accommodationOwner.initH4DiningPin(requestId, pin)
  }
  const [current] = await accommodationQueries.findH4ByIds([requestId], "h4.dining.pin")
  return current?.h4?.dining?.pin || ""
}

/**
 * Give every eligible intern whose stay hasn't ended a pin, and store their
 * approved photo as the machine face (again when the photo changes).
 * Returns { pins, faces, problems }.
 */
export const syncInternDiners = async ({ now = new Date() } = {}) => {
  const today = todayKey(now)
  const rows = await accommodationQueries.findH4MessDiners({ "h4.messPhoto.status": "Approved" })
  const result = { pins: 0, faces: 0, problems: [] }

  for (const row of rows) {
    const { toKey } = internMealRange(row)
    if (!toKey || toKey < today) continue // stay over: nothing to do
    let pin = row.h4?.dining?.pin || ""
    if (!pin) {
      pin = await ensureInternPin(row._id)
      if (!pin) continue
      result.pins++
    }
    const photoRef = row.h4?.messPhoto?.fileRef || ""
    if (!photoRef || row.h4?.dining?.photoRef === photoRef) continue
    try {
      const stored = await recordRequestFace({ rollNumber: pin, photo: { ref: photoRef }, fields: { name: internName(row), onScanner: false } })
      if (stored.ok) {
        await accommodationOwner.setH4Dining(row._id, { photoRef, faceStoredAt: new Date(), problem: "" })
        result.faces++
      } else {
        await accommodationOwner.setH4Dining(row._id, { photoRef, problem: stored.problem || "Photo can't be used" })
        result.problems.push(`${pin} ${internName(row)}: ${stored.problem}`)
      }
    } catch (error) {
      // Leave photoRef unset so the next run retries.
      result.problems.push(`${pin} ${internName(row)}: ${error?.message || error}`)
      logger.warn?.(`[intern-diners] face for ${pin} failed: ${error?.message || error}`)
    }
  }
  return result
}

/**
 * For the roster: { onMachine: [{ pin, name }], off: [pin] } — interns eating
 * today vs those whose stay hasn't started or has ended (to be removed).
 */
export const internRosterToday = async ({ now = new Date() } = {}) => {
  const today = todayKey(now)
  const rows = await accommodationQueries.findH4MessDiners({ "h4.dining.pin": { $nin: [null, ""] } })
  const onMachine = []
  const off = []
  for (const row of rows) {
    const diner = toDiner(row)
    if (hasFaceOrApproved(row) && internEatsOn(diner, today)) onMachine.push({ pin: diner.pin, name: diner.name })
    else off.push(diner.pin)
  }
  return { onMachine, off }
}

export default { listInternDiners, findInternDinerByPin, internEatsOn, syncInternDiners, internRosterToday }
