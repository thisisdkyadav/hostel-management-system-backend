import { describe, expect, it } from "vitest"
import { allocationScopes, countsRebates, isOfficeRebate, rebateScopeFilter, rosterScope } from "../../../src/services/dining/rebateScope.js"

const U1 = "aaaaaaaaaaaaaaaaaaaaaaaa"
const U2 = "bbbbbbbbbbbbbbbbbbbbbbbb"
const P = "cccccccccccccccccccccccc"

describe("rebateScope: office rebates for auto-allocated students", () => {
  it("office-added = createdBy set or a workbook import", () => {
    expect(isOfficeRebate({ createdBy: U1 })).toBe(true)
    expect(isOfficeRebate({ requestGroupId: "import-autumn2026-v2-x" })).toBe(true)
    expect(isOfficeRebate({ createdBy: null, requestGroupId: "abc" })).toBe(false)
  })

  it("registered rows count every rebate; unregistered only office ones", () => {
    expect(countsRebates({ unregistered: false })).toBe(true)
    expect(countsRebates({ unregistered: true })).toBe(false)
    expect(countsRebates({ unregistered: true }, { createdBy: null })).toBe(false)
    expect(countsRebates({ unregistered: true }, { createdBy: U2 })).toBe(true)
  })

  it("filter adds an office-only clause for unregistered students", () => {
    const scope = rosterScope([{ studentUserId: U1 }, { studentUserId: U2, unregistered: true }], "2026-09-01", "2026-09-30")
    const filter = rebateScopeFilter([scope], { status: "approved" })
    expect(filter.$or).toHaveLength(2)
    expect(String(filter.$or[0].studentUserId.$in[0])).toBe(U1)
    expect(filter.$or[0].$or).toBeUndefined()
    expect(String(filter.$or[1].studentUserId.$in[0])).toBe(U2)
    expect(filter.$or[1].$or).toEqual([{ createdBy: { $ne: null } }, { requestGroupId: { $regex: "^import-" } }])
    expect(filter.status).toBe("approved")
  })

  it("only unregistered students still produce a filter", () => {
    const [scope] = allocationScopes([{ _id: P, startDate: "2026-09-01T00:00:00Z", endDate: "2026-09-30T00:00:00Z" }], [{ periodId: P, studentUserId: U2, unregistered: true }])
    expect(scope.studentUserIds).toEqual([])
    expect(scope.officeStudentUserIds).toEqual([U2])
    const filter = rebateScopeFilter([scope])
    expect(filter.$or).toBeDefined()
    expect(String(filter.studentUserId.$in[0])).toBe(U2)
  })
})
