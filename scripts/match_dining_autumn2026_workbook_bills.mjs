/**
 * One-off: make the Autumn 2026 dining periods (23 Jul – 31 Aug, Sep, Oct) bill
 * exactly what the old mess workbook billed. Those bills were already issued
 * (team decision, 2 Dec 2026), so SMS bends to the workbook:
 *   - rebate days the workbook billed without dates (no dated row, short dates
 *     overlapping the long rebate, long billed beyond its dates): that many
 *     rebate days are added on the earliest free days of the stay (from the card
 *     day for late cards);
 *   - rebate days the workbook bill ignored are dropped;
 *   - late card days that were also rebate days: those rebate days move to the
 *     first free days after the card day (October: the card day goes back to
 *     first day + late days, undoing the earlier card-day shift).
 * Only workbook-imported rebates (requestGroupId import-…) are changed: the
 * planned ones are archived and the new day sets inserted as imported rebates.
 *
 * Plan JSON from artifacts/dining-data-issues-2026-12-01/source/plan_match.py.
 * Dry run by default. Idempotent.
 *   node scripts/match_dining_autumn2026_workbook_bills.mjs <match-plan.json> [--apply]
 */

import fs from "fs"
import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import { DiningAllocation, DiningPeriod, DiningRebate, StudentProfile } from "../src/models/index.js"
import { addDaysKey } from "../src/services/dining/allocationDays.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply")
const INPUT = args.find((arg) => arg.endsWith(".json"))
if (!INPUT) throw new Error("Pass the plan JSON")

const SOURCE = "Imported from the Autumn 2026 mess workbook (old dining website); dates adjusted so SMS bills what the workbook billed"
const ARCHIVE_REASON = "Replaced: Autumn 2026 rebate dates adjusted to match the issued workbook bills"
const IMPORTED = /^import-/
const toDay = (key) => new Date(`${key}T00:00:00.000Z`)
const runsOf = (keys) => {
  const runs = []
  for (const key of [...keys].sort()) {
    const last = runs[runs.length - 1]
    if (last && addDaysKey(last[last.length - 1], 1) === key) last.push(key)
    else runs.push([key])
  }
  return runs
}

const run = async () => {
  const plan = JSON.parse(fs.readFileSync(INPUT, "utf8"))
  await connectDatabase()
  console.log(`Mode: ${APPLY ? "APPLY (writing)" : "DRY RUN"}\n`)
  const problems = []
  const count = {}
  const tally = (key, n = 1) => { count[key] = (count[key] || 0) + n }

  const profiles = await StudentProfile.find({}).select("rollNumber userId").lean()
  const byRoll = new Map(profiles.map((profile) => [String(profile.rollNumber || "").trim().toUpperCase(), profile]))

  // Archive the planned imported rebates (only if still exactly as planned).
  const archives = []
  const archiveIds = new Set()
  for (const item of plan.archiveRebates) {
    const rebate = await DiningRebate.findById(item.id).lean()
    if (!rebate) { problems.push(`archive ${item.roll}: rebate ${item.id} not found`); continue }
    if (rebate.archivedAt) { tally("archive: already archived"); continue }
    if (!IMPORTED.test(rebate.requestGroupId || "")) { problems.push(`archive ${item.roll}: rebate ${item.id} is not workbook-imported`); continue }
    if (rebate.dateKeys.join() !== item.days.join()) { problems.push(`archive ${item.roll}: rebate ${item.id} days changed`); continue }
    archives.push(rebate._id)
    archiveIds.add(String(rebate._id))
    tally("archive")
  }

  // Insert the new day sets, skipping days another live rebate already holds.
  const now = new Date()
  const inserts = []
  for (const item of plan.insertRebates) {
    const profile = byRoll.get(item.roll)
    if (!profile) { problems.push(`insert ${item.roll}: student not in SMS`); continue }
    const live = await DiningRebate.find({ studentUserId: profile.userId, archivedAt: null, status: { $in: ["approved", "pending"] }, dateKeys: { $in: item.days } }).select("dateKeys type").lean()
    const held = live.filter((row) => !archiveIds.has(String(row._id)))
    const taken = new Set(held.flatMap((row) => row.dateKeys))
    const days = item.days.filter((key) => !taken.has(key))
    if (!days.length) { tally("insert: already there"); continue }
    if (days.length < item.days.length) problems.push(`insert ${item.roll}: ${item.days.length - days.length} of ${item.days.length} ${item.type} days already have another rebate`)
    const kind = item.type === "long-term" ? "long" : "short"
    for (const days_ of runsOf(days)) {
      inserts.push({
        requestGroupId: `import-autumn2026-match-${item.roll}-${kind}-${days_[0]}`,
        studentUserId: profile.userId,
        studentProfileId: profile._id,
        rollNumber: item.roll,
        startDate: toDay(days_[0]),
        endDate: toDay(days_[days_.length - 1]),
        dateKeys: days_,
        dayCount: days_.length,
        type: item.type,
        status: "approved",
        reason: SOURCE,
        adminComment: SOURCE,
        approvedAt: now,
      })
    }
    tally("insert days", days.length)
  }

  // October late cards: card day back to first day + late days.
  const october = await DiningPeriod.findOne({ startDate: toDay("2026-10-01"), endDate: toDay("2026-10-31") }).lean()
  const fromDayWrites = []
  for (const item of plan.setFromDay) {
    const profile = byRoll.get(item.roll)
    const alloc = profile && await DiningAllocation.findOne({ periodId: october._id, studentUserId: profile.userId }).lean()
    if (!alloc || alloc.catererPay?.basis !== "from-day") { problems.push(`fromDay ${item.roll}: no late-card allocation`); continue }
    const note = `Card taken late: ${item.late} days without a card (Autumn 2026 workbook)`
    if (alloc.catererPay.fromDay === item.fromDay && alloc.catererPay.note === note) { tally("fromDay: already set"); continue }
    fromDayWrites.push({ updateOne: { filter: { _id: alloc._id }, update: { $set: { "catererPay.fromDay": item.fromDay, "catererPay.note": note } } } })
    tally("fromDay: reset")
  }

  console.log(count)
  console.log(`Rebates: archive ${archives.length}, insert ${inserts.length} records (${inserts.reduce((sum, row) => sum + row.dayCount, 0)} days); card days reset ${fromDayWrites.length}`)
  if (problems.length) console.log("\nProblems:\n  " + problems.join("\n  "))

  if (APPLY) {
    if (problems.length) throw new Error("Not writing: fix the problems above first")
    if (archives.length) await DiningRebate.updateMany({ _id: { $in: archives }, archivedAt: null }, { $set: { archivedAt: now, archiveReason: ARCHIVE_REASON } })
    if (inserts.length) await DiningRebate.insertMany(inserts, { ordered: true })
    if (fromDayWrites.length) await DiningAllocation.bulkWrite(fromDayWrites, { ordered: true })
    console.log("\nWritten.")
  } else {
    console.log("\nDry run only. Re-run with --apply to write.")
  }
}

run()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => mongoose.disconnect())
