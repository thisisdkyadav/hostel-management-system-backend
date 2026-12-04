/**
 * Pay and Eat: settings (Admin / Dining Office), the student request,
 * Accountant-only verification, the scanner letting a paid day through,
 * and the caterer bill row.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
import { setupTestDb, teardownTestDb } from "../../helpers/db.js"
import { as } from "../../helpers/http.js"
import { seed } from "../../helpers/seed.js"

const ADMIN = "/api/v1/dining-pay-eat"
const STUDENT = "/api/v1/students/dining/pay-eat"
const DAY = 86400 * 1000

const models = () => import("../../../src/models/index.js")
const keyOf = (offsetDays) => {
  const date = new Date(Date.now() + offsetDays * DAY)
  const pad = (n) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
let seq = 0
const utr = () => String(100000000000 + Date.now() % 1000000000 * 10 + ++seq).slice(0, 12)

let fixture

beforeAll(async () => {
  await setupTestDb()
  const { Caterer, DiningPeriod, StudentProfile } = await models()
  const caterers = []
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    const user = await seed.createUser({ role: "Dining", subRole: "Caterer", name: `${name} Manager` })
    const caterer = await Caterer.create({ name: `${name} Foods ${Date.now().toString(36)}`, email: `pe-${name}-${Date.now()}@hms.test`, userId: user._id })
    caterers.push({ user, caterer })
  }
  const period = await DiningPeriod.create({
    startDate: new Date(Date.now() - 2 * DAY),
    endDate: new Date(Date.now() + 10 * DAY),
    dailyRate: 150,
    catererIds: caterers.map(({ caterer }) => caterer._id),
    catererCapacities: caterers.map(({ caterer }) => ({ catererId: caterer._id, maxStudentCount: 5 })),
    mealSlots: [{ name: "All Day Meal", startTime: "00:00", endTime: "23:59" }],
  })
  const student = await seed.student()
  const profile = await StudentProfile.create({
    userId: student._id,
    rollNumber: `PE${Date.now().toString(36)}`.toUpperCase(),
    degree: "B.Tech",
    department: "CSE",
    gender: "Male",
    status: "Active",
  })
  const admin = await seed.admin()
  const accountant = await seed.admin({ subRole: "Accountant" })
  fixture = { caterers, period, student, profile, admin, accountant }
})

afterAll(async () => {
  await teardownTestDb()
})

describe("Pay and Eat", () => {
  it("settings: needs a QR to turn on; Caterer logins are refused", async () => {
    const { period, admin, caterers } = fixture
    const api = await as(admin)
    let res = await api.put(`${ADMIN}/periods/${period._id}/settings`).send({ enabled: true, audience: "all-active" })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/QR/)

    res = await api.put(`${ADMIN}/periods/${period._id}/settings`).send({ enabled: true, audience: "all-active", qrFileRef: "media://pay-eat-qr" })
    expect(res.status).toBe(200)
    expect(res.body.data.settings).toMatchObject({ enabled: true, audience: "all-active", hasQr: true })

    const catererApi = await as(caterers[0].user)
    expect((await catererApi.get(`${ADMIN}/periods`)).status).toBe(403)
  })

  it("student sees the offer with N-1 preference slots and submits a request", async () => {
    const { student, caterers, period } = fixture
    const api = await as(student)
    const overview = await api.get(STUDENT)
    expect(overview.status).toBe(200)
    const offer = overview.body.data.offers.find((row) => row.period.id === String(period._id))
    expect(offer).toBeTruthy()
    expect(offer.preferenceSlots).toBe(2)
    expect(offer.openFrom).toBe(keyOf(0))
    expect(offer.dailyRate).toBe(150)

    const base = { periodId: String(period._id), fromKey: keyOf(0), toKey: keyOf(2), fileRef: "media://proof-1", paidOn: keyOf(0) }
    // First preference is required.
    let res = await api.post(STUDENT).send({ ...base, utr: utr(), preferences: [] })
    expect(res.status).toBe(400)
    // UTR must be 12 digits.
    res = await api.post(STUDENT).send({ ...base, utr: "12345", preferences: [String(caterers[1].caterer._id)] })
    expect(res.status).toBe(400)
    // Past days are refused.
    res = await api.post(STUDENT).send({ ...base, fromKey: keyOf(-1), utr: utr(), preferences: [String(caterers[1].caterer._id)] })
    expect(res.status).toBe(400)

    const code = utr()
    res = await api.post(STUDENT).send({ ...base, utr: code, preferences: [String(caterers[1].caterer._id)] })
    expect(res.status).toBe(201)
    expect(res.body.data.request).toMatchObject({ days: 3, amount: 450, status: "submitted" })
    // Preferences: the pick first, the rest appended in period order.
    expect(res.body.data.request.preferences.map((row) => row.id)).toEqual([
      String(caterers[1].caterer._id), String(caterers[0].caterer._id), String(caterers[2].caterer._id),
    ])
    fixture.requestId = res.body.data.request.id

    // Overlapping days and a reused UTR are refused.
    res = await api.post(STUDENT).send({ ...base, fromKey: keyOf(2), toKey: keyOf(3), utr: utr(), preferences: [String(caterers[0].caterer._id)] })
    expect(res.status).toBe(400)
    res = await api.post(STUDENT).send({ ...base, fromKey: keyOf(5), toKey: keyOf(5), utr: code, preferences: [String(caterers[0].caterer._id)] })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/UTR/)
  })

  it("only an Admin with the Accountant sub-role verifies", async () => {
    const { admin, accountant, requestId, caterers, period } = fixture
    const adminApi = await as(admin)
    const list = await adminApi.get(`${ADMIN}/periods/${period._id}/requests?status=submitted`)
    expect(list.status).toBe(200)
    const row = list.body.data.requests.find((item) => item.id === requestId)
    expect(row.suggestedCaterer.id).toBe(String(caterers[1].caterer._id))

    expect((await adminApi.post(`${ADMIN}/requests/${requestId}/verify`).send({})).status).toBe(403)

    const accountantApi = await as(accountant)
    expect((await accountantApi.post(`${ADMIN}/requests/${requestId}/reject`).send({})).status).toBe(400) // reason required
    const res = await accountantApi.post(`${ADMIN}/requests/${requestId}/verify`).send({})
    expect(res.status).toBe(200)
    expect(res.body.data.request).toMatchObject({ status: "verified", caterer: { id: String(caterers[1].caterer._id) } })
    expect((await accountantApi.post(`${ADMIN}/requests/${requestId}/verify`).send({})).status).toBe(400)
  })

  it("the scanner lets the student eat at the assigned caterer on a paid day", async () => {
    const { caterers, profile } = fixture
    const right = await as(caterers[1].user)
    const res = await right.post("/api/v1/dining-meal-verification/manual").send({ rollNumber: profile.rollNumber })
    expect(res.status).toBe(201)
    expect(res.body.data.verification.status).toBe("verified")

    const wrong = await as(caterers[0].user)
    const other = await wrong.post("/api/v1/dining-meal-verification/manual").send({ rollNumber: profile.rollNumber })
    expect(other.body.data.verification.status).not.toBe("verified")
  })

  it("the caterer bill has a Pay and Eat row for the paid days", async () => {
    const { caterers, period, profile } = fixture
    const api = await as(caterers[1].user)
    const res = await api.get(`/api/v1/dining-caterer/bills?periodId=${period._id}`)
    expect(res.status).toBe(200)
    const row = res.body.data.rows.find((item) => item.basis === "pay-eat")
    expect(row).toBeTruthy()
    expect(row.student.rollNumber).toBe(profile.rollNumber)
    expect(row).toMatchObject({ days: 3, amount: 450 })
    expect(res.body.data.byBasis["pay-eat"]).toMatchObject({ students: 1 })
  })

  it("the student can cancel only a request still waiting", async () => {
    const { student, requestId, period, caterers } = fixture
    const api = await as(student)
    expect((await api.delete(`${STUDENT}/${requestId}`)).status).toBe(400)
    const created = await api.post(STUDENT).send({
      periodId: String(period._id), fromKey: keyOf(6), toKey: keyOf(6), fileRef: "media://proof-2", paidOn: keyOf(0), utr: utr(), preferences: [String(caterers[2].caterer._id)],
    })
    expect(created.status).toBe(201)
    const res = await api.delete(`${STUDENT}/${created.body.data.request.id}`)
    expect(res.status).toBe(200)
    expect(res.body.data.request.status).toBe("cancelled")
  })
})
