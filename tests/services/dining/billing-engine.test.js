import { describe, expect, it } from "vitest"
import {
  allocationSegments,
  catererOnDay,
  prospectiveDays,
  studentRange,
} from "../../../src/services/dining/allocationDays.js"
import { accountFunds, computeAllocationBill, sumBills } from "../../../src/services/dining/billingEngine.js"

const A = "aaaaaaaaaaaaaaaaaaaaaaaa"
const B = "bbbbbbbbbbbbbbbbbbbbbbbb"
const C = "cccccccccccccccccccccccc"

// 1–30 Sep, ₹125/day; caterer C only serves from the 11th.
const period = {
  _id: "pppppppppppppppppppppppp",
  startDate: new Date("2026-09-01T00:00:00.000Z"),
  endDate: new Date("2026-09-30T00:00:00.000Z"),
  dailyRate: 125,
  catererCapacities: [
    { catererId: A, maxStudentCount: 10 },
    { catererId: B, maxStudentCount: 10 },
    { catererId: C, maxStudentCount: 10, startDay: "2026-09-11", endDay: null },
  ],
  studentDateRanges: [
    { rollNumber: "LATE01", startDay: "2026-09-21", endDay: null },
    { rollNumber: "EARLY1", startDay: null, endDay: "2026-09-10" },
    { rollNumber: "MID001", startDay: "2026-09-05", endDay: "2026-09-14" },
  ],
}

const allocation = (extra = {}) => ({ periodId: period._id, studentUserId: "u1", rollNumber: "FULL01", catererId: A, ...extra })
const rebates = (entries) => new Map(entries)

describe("allocationDays", () => {
  it("whole period for an unlisted student", () => {
    expect(studentRange(period, allocation())).toEqual({ fromKey: "2026-09-01", toKey: "2026-09-30" })
  })

  it("start only / end only / both from the period's student list", () => {
    expect(studentRange(period, { rollNumber: "late01" })).toEqual({ fromKey: "2026-09-21", toKey: "2026-09-30" })
    expect(studentRange(period, { rollNumber: "EARLY1" })).toEqual({ fromKey: "2026-09-01", toKey: "2026-09-10" })
    expect(studentRange(period, { rollNumber: "MID001" })).toEqual({ fromKey: "2026-09-05", toKey: "2026-09-14" })
  })

  it("a stopped allocation ends on its last day", () => {
    expect(studentRange(period, allocation({ endDay: "2026-09-12" }))).toEqual({ fromKey: "2026-09-01", toKey: "2026-09-12" })
  })

  it("splits a mid-period move into caterer segments", () => {
    const moved = allocation({
      catererId: B,
      catererSince: "2026-09-11",
      catererHistory: [{ catererId: A, startDay: null, endDay: "2026-09-10" }],
    })
    expect(allocationSegments(period, moved)).toEqual([
      { catererId: A, fromKey: "2026-09-01", toKey: "2026-09-10" },
      { catererId: B, fromKey: "2026-09-11", toKey: "2026-09-30" },
    ])
    expect(catererOnDay(period, moved, "2026-09-10")).toBe(A)
    expect(catererOnDay(period, moved, "2026-09-11")).toBe(B)
    expect(catererOnDay(period, moved, "2026-10-01")).toBe(null)
  })

  it("clips to the days the caterer serves", () => {
    expect(allocationSegments(period, allocation({ catererId: C }))).toEqual([{ catererId: C, fromKey: "2026-09-11", toKey: "2026-09-30" }])
    expect(catererOnDay(period, allocation({ catererId: C }), "2026-09-05")).toBe(null)
    expect(prospectiveDays(period, "FULL01", C)).toBe(20)
    expect(prospectiveDays(period, "MID001", C)).toBe(4)
    expect(prospectiveDays(period, "FULL01", A)).toBe(30)
  })
})

describe("computeAllocationBill", () => {
  it("charges every served day minus approved rebate days, split long / short", () => {
    const bill = computeAllocationBill({
      period,
      allocation: allocation(),
      rebateTypeByDay: rebates([["2026-09-02", "short-term"], ["2026-09-03", "short-term"], ["2026-09-20", "long-term"], ["2026-10-02", "long-term"]]),
      today: "2026-09-10",
    })
    expect(bill).toMatchObject({ days: 30, shortDays: 2, longDays: 1, rebateDays: 3, payableDays: 27, amount: 3375 })
    expect(bill.toDate).toMatchObject({ days: 10, rebateDays: 2, payableDays: 8, amount: 1000 })
  })

  it("bills each caterer only for its own days after a move", () => {
    const bill = computeAllocationBill({
      period,
      allocation: allocation({ catererId: B, catererSince: "2026-09-11", catererHistory: [{ catererId: A, startDay: null, endDay: "2026-09-10" }] }),
      rebateTypeByDay: rebates([["2026-09-05", "short-term"], ["2026-09-25", "long-term"]]),
      today: "2026-09-30",
    })
    expect(bill.amount).toBe(28 * 125)
    expect(bill.byCaterer.map(({ catererId, days, payableDays, amount }) => ({ catererId, days, payableDays, amount }))).toEqual([
      { catererId: A, days: 10, payableDays: 9, amount: 1125 },
      { catererId: B, days: 20, payableDays: 19, amount: 2375 },
    ])
  })

  it("stops charging after the stop day", () => {
    const bill = computeAllocationBill({ period, allocation: allocation({ endDay: "2026-09-07" }), today: "2026-09-30" })
    expect(bill).toMatchObject({ days: 7, payableDays: 7, amount: 875 })
  })

  it("unregistered (auto-allocated) students count only office-added rebate days", () => {
    const bill = computeAllocationBill({
      period,
      allocation: allocation({ unregistered: true }),
      rebateTypeByDay: rebates([["2026-09-02", "short-term"], ["2026-09-10", "long-term"]]),
      officeRebateTypeByDay: rebates([["2026-09-10", "long-term"]]),
      today: "2026-09-30",
    })
    expect(bill).toMatchObject({ days: 30, rebateDays: 1, longDays: 1, amount: 3625 })
  })

  it("partial-stay student with a late-starting caterer", () => {
    const bill = computeAllocationBill({ period, allocation: allocation({ rollNumber: "MID001", catererId: C }), today: "2026-09-30" })
    expect(bill).toMatchObject({ fromKey: "2026-09-11", toKey: "2026-09-14", days: 4, amount: 500 })
  })

  it("normal students pay the caterer for every payable day", () => {
    const bill = computeAllocationBill({ period, allocation: allocation(), rebateTypeByDay: rebates([["2026-09-02", "short-term"]]), today: "2026-09-10" })
    expect(bill.catererPay.basis).toBe("all")
    expect(bill).toMatchObject({ payableDays: 29, amount: 3625, catererDays: 29, catererAmount: 3625 })
    expect(bill.toDate).toMatchObject({ catererDays: 9, catererAmount: 1125 })
  })

  it("auto-allocated: student billed every day, caterer paid only for days with a meal", () => {
    const eatenDays = new Set(["2026-09-03", "2026-09-04", "2026-09-12", "2026-10-01"])
    const bill = computeAllocationBill({
      period,
      allocation: allocation({ unregistered: true, catererId: B, catererSince: "2026-09-11", catererHistory: [{ catererId: A, startDay: null, endDay: "2026-09-10" }] }),
      eatenDays,
      today: "2026-09-05",
    })
    expect(bill.catererPay.basis).toBe("eaten")
    expect(bill).toMatchObject({ payableDays: 30, amount: 3750, eatenDays: 3, catererDays: 3, catererAmount: 375 })
    expect(bill.byCaterer.map(({ catererId, catererDays, toDate }) => ({ catererId, catererDays, toDateDays: toDate.catererDays }))).toEqual([
      { catererId: A, catererDays: 2, toDateDays: 2 },
      { catererId: B, catererDays: 1, toDateDays: 0 },
    ])
  })

  it("late card pays the caterer from its day; no card pays nothing", () => {
    const late = computeAllocationBill({
      period,
      allocation: allocation({ catererPay: { basis: "from-day", fromDay: "2026-09-21" } }),
      rebateTypeByDay: rebates([["2026-09-25", "short-term"], ["2026-09-05", "short-term"]]),
      today: "2026-09-30",
    })
    expect(late).toMatchObject({ payableDays: 28, amount: 3500, rebateDays: 2, catererDays: 9, catererAmount: 1125 })
    const none = computeAllocationBill({ period, allocation: allocation({ catererPay: { basis: "none" } }), today: "2026-09-30" })
    expect(none).toMatchObject({ amount: 3750, catererDays: 0, catererAmount: 0 })
  })

  it("sums bills and reads funds (legacy pot = institute)", () => {
    const one = computeAllocationBill({ period, allocation: allocation(), today: "2026-09-15" })
    const two = computeAllocationBill({ period, allocation: allocation({ endDay: "2026-09-05" }), today: "2026-09-15" })
    expect(sumBills([one, two])).toMatchObject({ days: 35, amount: 4375, toDate: { days: 20, amount: 2500 } })
    expect(accountFunds({ allocatedAmount: 16625 })).toEqual({ instituteAmount: 16625, hcuAmount: 0, funds: 16625 })
    expect(accountFunds({ instituteAmount: 100, hcuAmount: 3750, allocatedAmount: 9 })).toEqual({ instituteAmount: 100, hcuAmount: 3750, funds: 3850 })
    expect(accountFunds(null)).toEqual({ instituteAmount: 0, hcuAmount: 0, funds: 0 })
  })
})
