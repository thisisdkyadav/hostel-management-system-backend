/**
 * One-off import: the college's "Autumn 2026 Data for SMS.xlsx" mess workbook.
 *
 * Input is a JSON prepared from the workbook (fees, the two dining periods SMS
 * never had, dated rebates). It:
 *   1. creates the missing dining periods (23 Jul – 31 Aug, 1 – 30 Sep) in the
 *      "Autumn 2026" semester, closed, ₹125/day, with each student on their
 *      workbook caterer (Sheela from 23 Jul, the others from 27 Jul; students
 *      with fewer days get their own start date);
 *   2. adds the workbook's dated rebates as real approved rebates (only days
 *      not already covered by a rebate in SMS; only where the student is
 *      allocated in that period);
 *   3. sets each student's Institute fund to the workbook's "Fee Paid by Student".
 * Everything that could not be imported goes to a follow-up CSV.
 *
 * Dry run by default. Idempotent (existing periods / allocations / rebates /
 * fees are skipped).
 *
 *   node scripts/import_dining_autumn2026_workbook.mjs <import.json> [--followup out.csv] [--apply]
 */

import fs from "fs"
import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import {
  Caterer,
  DiningAllocation,
  DiningBillingAccount,
  DiningBillingPeriod,
  DiningPeriod,
  DiningRebate,
  StudentProfile,
} from "../src/models/index.js"
import billingOwner from "../src/services/dining/billingOwner.service.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply")
const INPUT = args.find((arg) => arg.endsWith(".json"))
const followIndex = args.indexOf("--followup")
const FOLLOWUP = followIndex >= 0 ? args[followIndex + 1] : "dining-import-followup.csv"
if (!INPUT) throw new Error("Pass the prepared import JSON")

const SEMESTER = "Autumn 2026"
const RATE = 125
const SOURCE = "Imported from the Autumn 2026 mess workbook (old dining website)"
const FEE_NOTE = "Semester fee (Fee Paid by Student) from the Autumn 2026 mess workbook"
const CATERER_START = { "Autumn 1": { "Sheela Caterers": "2026-07-23" } }
const PERIOD_DEFAULT_START = { "Autumn 1": "2026-07-27" }

const toDay = (key) => new Date(`${key}T00:00:00.000Z`)
const nextKey = (key) => {
  const date = toDay(key)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}
const runsOf = (keys) => {
  const sorted = [...keys].sort()
  const runs = []
  for (const key of sorted) {
    const last = runs[runs.length - 1]
    if (last && nextKey(last[last.length - 1]) === key) last.push(key)
    else runs.push([key])
  }
  return runs
}
const csvCell = (value) => {
  const text = String(value ?? "")
  return /[",\n]/.test(text) || /^[=+\-@]/.test(text) ? `"${(/^[=+\-@]/.test(text) ? "'" : "") + text.replace(/"/g, '""')}"` : text
}

const run = async () => {
  const input = JSON.parse(fs.readFileSync(INPUT, "utf8"))
  await connectDatabase()
  console.log(`Mode: ${APPLY ? "APPLY (writing)" : "DRY RUN"}\n`)
  const followUp = [...input.followUp]
  const note = (roll, name, period, issue) => followUp.push({ roll, name, period, issue })

  const semester = await DiningBillingPeriod.findOne({ name: SEMESTER }).lean()
  if (!semester) throw new Error(`Semester "${SEMESTER}" not found - run migrate:dining-semesters first`)

  const caterers = await Caterer.find({}).select("name").lean()
  const catererId = new Map(caterers.map((caterer) => [caterer.name, caterer._id]))

  const profiles = await StudentProfile.find({}).select("rollNumber userId").lean()
  const byRoll = new Map(profiles.map((profile) => [String(profile.rollNumber || "").trim().toUpperCase(), profile]))
  const nameOf = new Map(input.fees.map((fee) => [fee.roll, fee.name]))

  const template = await DiningPeriod.findOne({ startDate: toDay("2026-10-01") }).lean()
  if (!template) throw new Error("October period (template) not found")
  const periodIds = { "Autumn 3": template._id }
  const plannedAllocations = new Map()

  // ---------- 1. Missing dining periods + allocations ----------
  for (const [label, spec] of Object.entries(input.periods)) {
    const rows = []
    for (const alloc of spec.allocations) {
      const profile = byRoll.get(alloc.roll)
      if (!profile) { note(alloc.roll, nameOf.get(alloc.roll), label, "not found in SMS - not allocated"); continue }
      if (!catererId.has(alloc.caterer)) throw new Error(`Unknown caterer ${alloc.caterer}`)
      rows.push({ ...alloc, profile })
    }

    const counts = new Map()
    rows.forEach((row) => counts.set(row.caterer, (counts.get(row.caterer) || 0) + 1))
    const capacities = [...catererId.entries()].map(([name, id]) => ({
      catererId: id,
      maxStudentCount: Math.max(1500, counts.get(name) || 0),
      allocatedCount: counts.get(name) || 0,
      startDay: CATERER_START[label]?.[name] || PERIOD_DEFAULT_START[label] || null,
      endDay: null,
    }))
    // A caterer start equal to the period start adds nothing.
    capacities.forEach((capacity) => { if (capacity.startDay === spec.start) capacity.startDay = null })
    const studentDateRanges = rows
      .filter((row) => row.startDay)
      .map((row) => ({ rollNumber: row.roll, startDay: row.startDay, endDay: null }))

    let period = await DiningPeriod.findOne({ startDate: toDay(spec.start), endDate: toDay(spec.end) }).lean()
    console.log(`${label} ${spec.start} – ${spec.end}: ${rows.length} students (${[...counts].map(([n, c]) => `${n} ${c}`).join(", ")}), ${studentDateRanges.length} with their own dates${period ? " - period already exists" : ""}`)
    if (!period && APPLY) {
      const created = await new DiningPeriod({
        startDate: toDay(spec.start),
        endDate: toDay(spec.end),
        registrationEnabled: false,
        allocationStartAt: null,
        allocationEndAt: null,
        notificationAt: null,
        catererIds: [...catererId.values()],
        catererCapacities: capacities,
        mealSlots: template.mealSlots.map(({ name, startTime, endTime }) => ({ name, startTime, endTime })),
        weekSchedule: [],
        dateSchedule: [],
        dailyRate: RATE,
        rebateSettings: template.rebateSettings,
        eligibilityMode: "custom",
        eligibleRollNumbers: rows.map((row) => row.roll),
        eligibleStudentCount: rows.length,
        billingPeriodId: semester._id,
        requireFunds: false,
        studentDateRanges,
        isArchived: false,
      }).save()
      period = created.toObject()
    }
    periodIds[label] = period?._id || null
    if (!period) {
      // Dry run: the period doesn't exist yet; count its planned students as allocated.
      plannedAllocations.set(label, rows.map((row) => String(row.profile.userId)))
      continue
    }

    const existing = new Set((await DiningAllocation.find({ periodId: period._id }).select("studentUserId").lean()).map((a) => String(a.studentUserId)))
    const docs = rows
      .filter((row) => !existing.has(String(row.profile.userId)))
      .map((row) => ({
        periodId: period._id,
        studentUserId: row.profile.userId,
        studentProfileId: row.profile._id,
        rollNumber: row.roll,
        catererId: catererId.get(row.caterer),
        selectedAt: toDay(spec.start),
        unregistered: false,
      }))
    console.log(`  allocations to insert: ${docs.length}`)
    if (APPLY && docs.length) await DiningAllocation.insertMany(docs, { ordered: false })
  }

  // ---------- 2. Dated rebates ----------
  const allocated = new Map() // `${label}|${userId}` → true
  plannedAllocations.forEach((userIds, label) => userIds.forEach((id) => allocated.set(`${label}|${id}`, true)))
  for (const [label, periodId] of Object.entries(periodIds)) {
    if (!periodId) continue
    const allocs = await DiningAllocation.find({ periodId }).select("studentUserId").lean()
    allocs.forEach((alloc) => allocated.set(`${label}|${alloc.studentUserId}`, true))
  }

  const rebateDocs = []
  const skipped = { notInSms: 0, notAllocated: 0, alreadyCovered: 0, imported: 0 }
  const coveredCache = new Map()
  const coveredFor = async (userId) => {
    const id = String(userId)
    if (!coveredCache.has(id)) {
      const rows = await DiningRebate.find({ studentUserId: userId, archivedAt: null, status: { $in: ["approved", "pending"] } }).select("dateKeys requestGroupId").lean()
      coveredCache.set(id, { keys: new Set(rows.flatMap((row) => row.dateKeys || [])), groups: new Set(rows.map((row) => row.requestGroupId)) })
    }
    return coveredCache.get(id)
  }
  const now = new Date()
  for (const rebate of input.rebates) {
    const profile = byRoll.get(rebate.roll)
    if (!profile) { skipped.notInSms += 1; note(rebate.roll, nameOf.get(rebate.roll), rebate.period, `rebate ${rebate.start} – ${rebate.end}: student not in SMS`); continue }
    if (!allocated.get(`${rebate.period}|${profile.userId}`)) {
      skipped.notAllocated += 1
      note(rebate.roll, nameOf.get(rebate.roll), rebate.period, `rebate ${rebate.start} – ${rebate.end} (${rebate.days.length} days): no allocation in this period in SMS - not imported`)
      continue
    }
    const covered = await coveredFor(profile.userId)
    const baseGroup = `import-autumn2026-${rebate.roll}-${rebate.period.replace(" ", "")}-${rebate.start}`
    const fresh = rebate.days.filter((key) => !covered.keys.has(key))
    if (fresh.length < rebate.days.length) skipped.alreadyCovered += rebate.days.length - fresh.length
    runsOf(fresh).forEach((days, index) => {
      const requestGroupId = index ? `${baseGroup}-${index}` : baseGroup
      if (covered.groups.has(requestGroupId)) return
      days.forEach((key) => covered.keys.add(key))
      covered.groups.add(requestGroupId)
      skipped.imported += days.length
      rebateDocs.push({
        requestGroupId,
        studentUserId: profile.userId,
        studentProfileId: profile._id,
        rollNumber: rebate.roll,
        startDate: toDay(days[0]),
        endDate: toDay(days[days.length - 1]),
        dateKeys: days,
        dayCount: days.length,
        type: rebate.type,
        status: "approved",
        reason: SOURCE,
        adminComment: SOURCE,
        approvedAt: now,
      })
    })
  }
  console.log(`\nRebates: ${rebateDocs.length} records, ${skipped.imported} days to import; ${skipped.alreadyCovered} days already in SMS; ${skipped.notAllocated} not allocated; ${skipped.notInSms} not in SMS`)
  if (APPLY && rebateDocs.length) await DiningRebate.insertMany(rebateDocs, { ordered: false })

  // ---------- 3. Institute funds ----------
  let feesSet = 0
  let feesSame = 0
  for (const fee of input.fees) {
    const profile = byRoll.get(fee.roll)
    if (!profile) { note(fee.roll, fee.name, "Semester", `fee ₹${fee.amount} not imported: student not in SMS`); continue }
    if (!(fee.amount > 0)) continue
    feesSet += 1
    if (!APPLY) continue
    const current = await DiningBillingAccount.findOne({ billingPeriodId: semester._id, studentUserId: profile.userId }).select("instituteAmount").lean()
    if (current && Number(current.instituteAmount) === fee.amount) { feesSame += 1; continue }
    await billingOwner.applyFundAdjustment({
      billingPeriodId: semester._id,
      studentUserId: profile.userId,
      studentProfileId: profile._id,
      rollNumber: fee.roll,
      fund: "institute",
      mode: "set",
      amount: fee.amount,
      note: FEE_NOTE,
      performedBy: null,
    })
  }
  console.log(`Institute funds: ${feesSet} students${feesSame ? ` (${feesSame} already set)` : ""}, ₹${input.fees.reduce((sum, fee) => sum + (byRoll.has(fee.roll) ? fee.amount : 0), 0).toLocaleString("en-IN")}`)

  // ---------- Follow-up list ----------
  const order = { "Autumn 1": 1, "Autumn 2": 2, "Autumn 3": 3, Semester: 0 }
  const label = { "Autumn 1": "23 Jul – 31 Aug", "Autumn 2": "1 – 30 Sep", "Autumn 3": "1 – 31 Oct", Semester: "Semester" }
  followUp.sort((a, b) => (order[a.period] - order[b.period]) || String(a.roll).localeCompare(String(b.roll)))
  fs.writeFileSync(FOLLOWUP, "﻿" + ["Roll No,Name,Period,Issue", ...followUp.map((row) => [row.roll, row.name, label[row.period] || row.period, row.issue].map(csvCell).join(","))].join("\n"))
  console.log(`\nFollow-up list: ${followUp.length} rows → ${FOLLOWUP}`)
  if (!APPLY) console.log("\nDry run only. Re-run with --apply to write.")
}

run()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => mongoose.disconnect())
