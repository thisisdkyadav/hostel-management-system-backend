import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { setupTestDb, teardownTestDb } from "../../helpers/db.js"
import { seed } from "../../helpers/seed.js"

beforeAll(async () => { await setupTestDb() })
afterAll(async () => { await teardownTestDb() })

const dayKey = (offset) => new Date(Date.now() + offset * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
const day = (offset) => new Date(`${dayKey(offset)}T00:00:00.000Z`)

describe("Interns/PRJ in dining (no SMS account)", () => {
  it("roster, meal scans and caterer bill follow the H4 stay", async () => {
    const m = await import("../../../src/models/index.js")
    const { Caterer, DiningPeriod, AccommodationRequest } = m
    const owner = await seed.createUser({ role: "Dining", subRole: "Caterer", name: "Intern Caterer Manager" })
    const caterer = await Caterer.create({ name: `Intern Caterer ${Date.now()}`, email: `ic-${Date.now()}@hms.test`, userId: owner._id })
    const other = await Caterer.create({ name: `Other Caterer ${Date.now()}`, email: `oc-${Date.now()}@hms.test` })
    const period = await DiningPeriod.create({
      startDate: day(-5), endDate: day(5), dailyRate: 125, catererIds: [caterer._id, other._id],
      mealSlots: [{ name: "All Day Meal", startTime: "00:00", endTime: "23:59" }],
    })
    const requester = await seed.createUser({ role: "Admin", name: "H4 Office" })
    const base = {
      typeKey: "intern", requesterUserId: requester._id, status: "Checked In",
      guests: [{ name: "Asha Intern", gender: "Female" }],
      payment: { status: "Verified" },
    }
    const h4 = (extra = {}) => ({ mess: "with", caterer: { catererId: caterer._id, name: caterer.name }, messPhoto: { status: "Approved", fileRef: "" }, ...extra })
    const eating = await AccommodationRequest.create({ ...base, stay: { fromDate: day(-2), toDate: day(1) }, h4: h4() })
    const future = await AccommodationRequest.create({ ...base, guests: [{ name: "Later Intern", gender: "Male" }], stay: { fromDate: day(3), toDate: day(9) }, h4: h4() })
    await AccommodationRequest.create({ ...base, guests: [{ name: "No Photo", gender: "Male" }], stay: { fromDate: day(-2), toDate: day(1) }, h4: h4({ messPhoto: { status: "Submitted" } }) })

    const { syncInternDiners, internRosterToday } = await import("../../../src/services/dining/internDiners.service.js")
    const synced = await syncInternDiners()
    expect(synced.pins).toBe(2)
    const pin = (await AccommodationRequest.findById(eating._id).lean()).h4.dining.pin
    const laterPin = (await AccommodationRequest.findById(future._id).lean()).h4.dining.pin
    expect(pin).toMatch(/^99\d{8}$/)
    expect(laterPin).not.toBe(pin)
    expect((await syncInternDiners()).pins).toBe(0) // pins are kept

    const roster = await internRosterToday()
    expect(roster.onMachine.map((p) => p.pin)).toEqual([pin])
    expect(roster.off).toContain(laterPin)

    const { verifyDiningMeal } = await import("../../../src/apps/operations/modules/dining-meal-verification/dining-meal-verification.service.js")
    const scan = (rollNumber, catererId, at = new Date()) => verifyDiningMeal({ rollNumber, catererId: String(catererId), scannedAt: at, source: "manual" })
    const ok = await scan(pin, caterer._id)
    expect(ok.data.verification.status).toBe("verified")
    expect(ok.data.verification.student.name).toBe("Asha Intern")
    expect(ok.data.verification.student.tags[0].name).toBe("Interns/PRJ")
    expect((await scan(pin, caterer._id)).data.verification.status).toBe("duplicate")
    expect((await scan(pin, other._id)).data.verification.status).toBe("wrong-caterer")
    expect((await scan(laterPin, caterer._id)).data.verification.status).toBe("not-allocated")

    const { getCatererBill } = await import("../../../src/apps/operations/modules/dining-caterer/dining-caterer.bills.service.js")
    const bill = await getCatererBill({ user: owner, query: { periodId: String(period._id) } })
    const rows = bill.data.rows.filter((r) => r.basis === "intern")
    // eating: nights day(-2)..day(0) = 3; later: day(3)..day(5) (period end) = 3
    expect(rows.map((r) => [r.student.rollNumber, r.days, r.catererAmount]).sort()).toEqual([[laterPin, 3, 375], [pin, 3, 375]].sort())
    expect(bill.data.byBasis.intern.students).toBe(2)
    void period
  })

  it("a requested new photo keeps the approved face in use; the machine check reads the photo command", async () => {
    const m = await import("../../../src/models/index.js")
    const { Caterer, AccommodationRequest, IclockDevice, IclockCommand } = m
    const caterer = await Caterer.create({ name: `Photo Caterer ${Date.now()}`, email: `pc-${Date.now()}@hms.test` })
    const requester = await seed.createUser({ role: "Admin", name: "H4 Office 2" })
    const r = await AccommodationRequest.create({
      typeKey: "intern", requesterUserId: requester._id, status: "Checked In", guests: [{ name: "Face Test", gender: "Female" }],
      payment: { status: "Verified" }, stay: { fromDate: day(-1), toDate: day(3) },
      h4: { mess: "with", caterer: { catererId: caterer._id, name: caterer.name }, messPhoto: { status: "Submitted", fileRef: "media://new" }, dining: { pin: "9900009001", photoRef: "media://old", faceStoredAt: new Date() } },
    })
    const { internRosterToday, findInternDinerByPin } = await import("../../../src/services/dining/internDiners.service.js")
    expect((await internRosterToday()).onMachine.map((p) => p.pin)).toContain("9900009001")
    expect(await findInternDinerByPin("9900009001")).not.toBeNull()
    const { messReady } = await import("../../../src/apps/visitors/modules/intern-accommodation/h4.helpers.js")
    expect(messReady(r.toObject())).toBe(true)

    const { internPhotoStatus, testPinFor } = await import("../../../src/services/dining/internPhotoTest.service.js")
    expect(testPinFor("9900009001")).toBe("9800009001")
    const sn = `T${Date.now()}`
    await IclockDevice.create({ sn, sync: { enabled: true }, lastSeenAt: new Date() })
    const at = new Date(Date.now() - 60_000)
    await IclockCommand.create({ sn, commandId: 1, command: "DATA UPDATE BIOPHOTO", status: "done", returnCode: 0, doneAt: at, ref: { kind: "roster-face", key: "9800009001" } })
    const withCheck = (commandId) => ({ ...r.toObject(), h4: { ...r.toObject().h4, dining: { pin: "9900009001", check: { sn, testPin: "9800009001", commandId, photoRef: "media://new", requestedAt: at } } } })
    expect((await internPhotoStatus(withCheck(1))).check.status).toBe("works")
    await IclockCommand.create({ sn, commandId: 2, command: "DATA UPDATE BIOPHOTO", status: "done", returnCode: 0, doneAt: at, machineError: { code: "D01E0001", message: "", at }, ref: { kind: "roster-face", key: "9800009001" } })
    const refused = (await internPhotoStatus(withCheck(2))).check
    expect(refused.status).toBe("refused")
    expect(refused.message).toMatch(/face/i)
    await IclockCommand.create({ sn, commandId: 3, command: "DATA UPDATE BIOPHOTO", status: "sent", ref: { kind: "roster-face", key: "9800009001" } })
    expect((await internPhotoStatus({ ...withCheck(3), h4: { ...withCheck(3).h4, dining: { ...withCheck(3).h4.dining, check: { ...withCheck(3).h4.dining.check, requestedAt: new Date() } } } })).check.status).toBe("checking")
  })
})
