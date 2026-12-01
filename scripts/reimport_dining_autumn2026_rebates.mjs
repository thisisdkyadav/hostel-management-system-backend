/**
 * One-off fix for the Autumn 2026 workbook import (import_dining_autumn2026_workbook.mjs).
 *
 * That import matched rebate rows by roll number, so it missed every extra row
 * the old dining website marked "Duplicate" / "LEFT SHORT DUPLICATE" in the
 * roll column, and it had no 8-day short-rebate cap. The input JSON (from
 * artifacts/dining-data-issues-2026-12-01/source/prep_rebates.py) holds the
 * target rebate days per student and dining period: dated long days, and the
 * first N dated short days where N = the short days the workbook billed.
 *
 * Per student, period and type, it compares the target days with the rebates
 * the first import created (requestGroupId "import-autumn2026-…"; nobody else
 * makes these) and, where they differ, deletes those and inserts the target
 * days as approved rebates. Days already covered by any other rebate in SMS
 * are left to that rebate. Only days the student is in the mess (their
 * allocation's days) are imported; the rest go to the follow-up CSV.
 *
 * Dry run by default. Idempotent.
 *
 *   node scripts/reimport_dining_autumn2026_rebates.mjs <target.json> [--followup out.csv] [--apply]
 */

import fs from "fs"
import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import { DiningAllocation, DiningPeriod, DiningRebate, StudentProfile } from "../src/models/index.js"
import { addDaysKey, allocationSegments, listKeys } from "../src/services/dining/allocationDays.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply")
const INPUT = args.find((arg) => arg.endsWith(".json"))
const followIndex = args.indexOf("--followup")
const FOLLOWUP = followIndex >= 0 ? args[followIndex + 1] : "dining-reimport-followup.csv"
if (!INPUT) throw new Error("Pass the target JSON")

const SOURCE = "Imported from the Autumn 2026 mess workbook (old dining website)"
const IMPORTED = /^import-autumn2026-/
const PERIODS = {
  "Autumn 1": { start: "2026-07-23", end: "2026-08-31", label: "23 Jul – 31 Aug" },
  "Autumn 2": { start: "2026-09-01", end: "2026-09-30", label: "1 – 30 Sep" },
  "Autumn 3": { start: "2026-10-01", end: "2026-10-31", label: "1 – 31 Oct" },
}
const TYPES = { long: "long-term", short: "short-term" }

const toDay = (key) => new Date(`${key}T00:00:00.000Z`)
const nextKey = (key) => addDaysKey(key, 1)
const runsOf = (keys) => {
  const runs = []
  for (const key of [...keys].sort()) {
    const last = runs[runs.length - 1]
    if (last && nextKey(last[last.length - 1]) === key) last.push(key)
    else runs.push([key])
  }
  return runs
}
const sameSet = (a, b) => a.size === b.size && [...a].every((key) => b.has(key))
const csvCell = (value) => {
  const text = String(value ?? "")
  return /[",\n]/.test(text) || /^[=+\-@]/.test(text) ? `"${(/^[=+\-@]/.test(text) ? "'" : "") + text.replace(/"/g, '""')}"` : text
}

const run = async () => {
  const { entries } = JSON.parse(fs.readFileSync(INPUT, "utf8"))
  await connectDatabase()
  console.log(`Mode: ${APPLY ? "APPLY (writing)" : "DRY RUN"}\n`)
  const followUp = []
  const note = (roll, period, issue) => followUp.push({ roll, period, issue })

  const profiles = await StudentProfile.find({}).select("rollNumber userId").lean()
  const byRoll = new Map(profiles.map((profile) => [String(profile.rollNumber || "").trim().toUpperCase(), profile]))
  const rollOf = new Map(profiles.map((profile) => [String(profile.userId), String(profile.rollNumber || "").trim().toUpperCase()]))

  const periods = {}
  for (const [name, spec] of Object.entries(PERIODS)) {
    const period = await DiningPeriod.findOne({ startDate: toDay(spec.start), endDate: toDay(spec.end) }).lean()
    if (!period) throw new Error(`Dining period ${spec.label} not found`)
    const allocations = await DiningAllocation.find({ periodId: period._id }).lean()
    periods[name] = { ...spec, period, allocations: new Map(allocations.map((alloc) => [String(alloc.studentUserId), alloc])) }
  }

  // Every rebate the first import made, by student.
  const imported = await DiningRebate.find({ requestGroupId: IMPORTED }).lean()
  console.log(`Rebates made by the first import: ${imported.length} (${imported.reduce((sum, row) => sum + row.dayCount, 0)} days)`)
  const importedBy = new Map()
  imported.forEach((row) => {
    const id = String(row.studentUserId)
    if (!importedBy.has(id)) importedBy.set(id, [])
    importedBy.get(id).push(row)
  })

  // Work list: every (student, period) in the target, plus any with imported rebates and no target.
  const work = new Map()
  for (const entry of entries) work.set(`${entry.roll}|${entry.period}`, entry)
  for (const row of imported) {
    const roll = rollOf.get(String(row.studentUserId)) || row.rollNumber
    for (const [name, spec] of Object.entries(PERIODS)) {
      if ((row.dateKeys || []).some((key) => key >= spec.start && key <= spec.end) && !work.has(`${roll}|${name}`)) {
        work.set(`${roll}|${name}`, { roll, period: name, long: [], short: [] })
      }
    }
  }

  const otherCache = new Map()
  const otherDays = async (userId) => {
    const id = String(userId)
    if (!otherCache.has(id)) {
      const rows = await DiningRebate.find({ studentUserId: userId, archivedAt: null, status: { $in: ["approved", "pending"] }, requestGroupId: { $not: IMPORTED } }).select("dateKeys").lean()
      otherCache.set(id, new Set(rows.flatMap((row) => row.dateKeys || [])))
    }
    return otherCache.get(id)
  }

  const toDelete = []
  const toInsert = []
  const totals = { same: 0, changed: 0, daysBefore: 0, daysAfter: 0, notInSms: 0, notAllocated: 0, outsideMess: 0, coveredBySms: 0 }
  const now = new Date()

  for (const entry of work.values()) {
    const spec = periods[entry.period]
    const profile = byRoll.get(entry.roll)
    const wanted = entry.long.length + entry.short.length
    if (!profile) {
      if (wanted) { totals.notInSms += 1; note(entry.roll, entry.period, `${wanted} dated rebate days: student not in SMS - not imported`) }
      continue
    }
    const userId = String(profile.userId)
    const alloc = spec.allocations.get(userId)
    const messDays = new Set(alloc ? allocationSegments(spec.period, alloc).flatMap((segment) => listKeys(segment.fromKey, segment.toKey)) : [])
    if (!alloc && wanted) { totals.notAllocated += 1; note(entry.roll, entry.period, `${wanted} dated rebate days: no allocation in this period in SMS - not imported`) }
    const other = await otherDays(profile.userId)
    const mine = (importedBy.get(userId) || []).filter((row) => (row.dateKeys || []).some((key) => key >= spec.start && key <= spec.end))

    for (const [kind, type] of Object.entries(TYPES)) {
      const target = entry[kind] || []
      const outside = target.filter((key) => alloc && !messDays.has(key))
      if (outside.length) { totals.outsideMess += outside.length; note(entry.roll, entry.period, `${outside.length} dated ${kind} rebate day(s) (${outside[0]} – ${outside[outside.length - 1]}) outside the days the student is in the mess - not imported`) }
      const covered = target.filter((key) => messDays.has(key) && other.has(key))
      totals.coveredBySms += covered.length
      const want = new Set(target.filter((key) => messDays.has(key) && !other.has(key)))
      const rows = mine.filter((row) => row.type === type)
      const have = new Set(rows.flatMap((row) => row.dateKeys || []))
      totals.daysBefore += have.size
      totals.daysAfter += want.size
      if (sameSet(want, have)) { if (want.size) totals.same += 1; continue }
      totals.changed += 1
      rows.forEach((row) => toDelete.push(row._id))
      runsOf(want).forEach((days) => {
        toInsert.push({
          requestGroupId: `import-autumn2026-v2-${entry.roll}-${entry.period.replace(" ", "")}-${kind}-${days[0]}`,
          studentUserId: profile.userId,
          studentProfileId: profile._id,
          rollNumber: entry.roll,
          startDate: toDay(days[0]),
          endDate: toDay(days[days.length - 1]),
          dateKeys: days,
          dayCount: days.length,
          type,
          status: "approved",
          reason: SOURCE,
          adminComment: SOURCE,
          approvedAt: now,
        })
      })
    }
  }

  console.log(`Student-period-types unchanged: ${totals.same}, to replace: ${totals.changed}`)
  console.log(`Imported rebate days: ${totals.daysBefore} now → ${totals.daysAfter} after`)
  console.log(`Records: delete ${toDelete.length}, insert ${toInsert.length}`)
  console.log(`Not imported: ${totals.notInSms} not in SMS, ${totals.notAllocated} not allocated, ${totals.outsideMess} days outside mess days; ${totals.coveredBySms} days already covered by other SMS rebates`)
  for (const name of Object.keys(PERIODS)) {
    const days = (type) => toInsert.filter((row) => row.type === type && row.dateKeys[0] >= PERIODS[name].start && row.dateKeys[0] <= PERIODS[name].end).reduce((sum, row) => sum + row.dayCount, 0)
    console.log(`  ${PERIODS[name].label}: new records long ${days("long-term")} days, short ${days("short-term")} days`)
  }

  if (APPLY) {
    if (toDelete.length) await DiningRebate.deleteMany({ _id: { $in: toDelete }, requestGroupId: IMPORTED })
    if (toInsert.length) await DiningRebate.insertMany(toInsert, { ordered: true })
    console.log("Written.")
  }

  const order = { "Autumn 1": 1, "Autumn 2": 2, "Autumn 3": 3 }
  followUp.sort((a, b) => order[a.period] - order[b.period] || String(a.roll).localeCompare(String(b.roll)))
  fs.writeFileSync(FOLLOWUP, "﻿" + ["Roll No,Period,Issue", ...followUp.map((row) => [row.roll, PERIODS[row.period].label, row.issue].map(csvCell).join(","))].join("\n"))
  console.log(`\nFollow-up list: ${followUp.length} rows → ${FOLLOWUP}`)
  if (!APPLY) console.log("\nDry run only. Re-run with --apply to write.")
}

run()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => mongoose.disconnect())

