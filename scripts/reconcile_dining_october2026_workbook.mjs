/**
 * One-off: make the 1 – 31 Oct 2026 dining period match the Autumn 2026 mess
 * workbook ("Autumn 3" + "Rebates 3" tabs). October was a trial month for SMS,
 * so the workbook is the source of truth for everything, rebates included.
 *
 * The plan JSON comes from artifacts/dining-data-issues-2026-12-01/source/october/octplan.py
 * (workbook vs a read-only dump of prod) and lists:
 *   setCaterer        - allocation caterer differs from the workbook's
 *   setUnregistered   - "UR …" in the workbook, registered in SMS: mark auto-allocated;
 *                       the workbook pays the caterer every day, so catererPay basis "all"
 *   setFromDay        - late card: card day moved so the caterer's paid days match the workbook
 *   deleteAllocations - in SMS, not in the workbook
 *   createAllocations - in the workbook, no October allocation in SMS
 *   archiveRebates    - live October rebates the workbook doesn't have (archived, kept)
 *   insertRebates     - workbook-dated rebate days SMS doesn't have (office-added, import-…)
 *
 * Every step checks the record is still as planned and skips (and reports) otherwise.
 * Dry run by default. Idempotent.
 *   node scripts/reconcile_dining_october2026_workbook.mjs <oct-plan.json> [--apply]
 */

import fs from "fs"
import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import { Caterer, DiningAllocation, DiningPeriod, DiningRebate, StudentProfile } from "../src/models/index.js"
import { addDaysKey } from "../src/services/dining/allocationDays.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply")
const INPUT = args.find((arg) => arg.endsWith(".json"))
if (!INPUT) throw new Error("Pass the plan JSON")

const SOURCE = "Imported from the Autumn 2026 mess workbook (old dining website)"
const ARCHIVE_REASON = "October 2026 follows the mess workbook (SMS trial month); this rebate is not in the workbook"
const BLOCKS = { Arora: /arora/i, Foodsutra: /food\s*sutra/i, Sheela: /sheela/i }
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
  const skipped = []
  const skip = (step, roll, why) => skipped.push(`${step} ${roll}: ${why}`)

  const period = await DiningPeriod.findOne({ startDate: toDay("2026-10-01"), endDate: toDay("2026-10-31") }).lean()
  if (!period) throw new Error("October dining period not found")
  const caterers = await Caterer.find({}).select("name").lean()
  const catererFor = (block) => {
    const found = caterers.find((caterer) => BLOCKS[block]?.test(caterer.name))
    if (!found) throw new Error(`Caterer ${block} not found`)
    return found
  }
  const profiles = await StudentProfile.find({}).select("rollNumber userId").lean()
  const byRoll = new Map(profiles.map((profile) => [String(profile.rollNumber || "").trim().toUpperCase(), profile]))
  const allocations = await DiningAllocation.find({ periodId: period._id }).lean()
  const allocOf = new Map(allocations.map((row) => [String(row.studentUserId), row]))
  const allocByRoll = (roll) => {
    const profile = byRoll.get(roll)
    return profile ? allocOf.get(String(profile.userId)) : null
  }

  const allocWrites = []
  const deletes = []
  const inserts = []
  const archives = []
  const rebateInserts = []
  const count = {}
  const tally = (key) => { count[key] = (count[key] || 0) + 1 }

  for (const item of plan.setCaterer) {
    const alloc = allocByRoll(item.roll)
    const want = catererFor(item.caterer)
    if (!alloc) { skip("setCaterer", item.roll, "no allocation"); continue }
    if (String(alloc.catererId) === String(want._id)) { tally("caterer: already set"); continue }
    if ((alloc.catererHistory || []).length || alloc.catererSince) { skip("setCaterer", item.roll, "allocation has caterer history"); continue }
    allocWrites.push({ updateOne: { filter: { _id: alloc._id, catererId: alloc.catererId }, update: { $set: { catererId: want._id } } } })
    tally("caterer: set")
  }

  for (const item of plan.setUnregistered) {
    const alloc = allocByRoll(item.roll)
    if (!alloc) { skip("setUnregistered", item.roll, "no allocation"); continue }
    if (alloc.unregistered && alloc.catererPay?.basis === "all") { tally("unregistered: already set"); continue }
    if (alloc.catererPay && alloc.catererPay.basis !== "all") { skip("setUnregistered", item.roll, `caterer pay already ${alloc.catererPay.basis}`); continue }
    const catererPay = { basis: "all", fromDay: null, note: "UR in the October workbook: caterer paid every day, as in the workbook" }
    allocWrites.push({ updateOne: { filter: { _id: alloc._id }, update: { $set: { unregistered: true, catererPay } } } })
    tally("unregistered: set")
  }

  for (const item of plan.setFromDay) {
    const alloc = allocByRoll(item.roll)
    if (!alloc) { skip("setFromDay", item.roll, "no allocation"); continue }
    if (alloc.catererPay?.basis !== "from-day") { skip("setFromDay", item.roll, "not a late-card allocation"); continue }
    if (alloc.catererPay.fromDay === item.fromDay) { tally("from-day: already set"); continue }
    if (alloc.catererPay.fromDay !== item.current) { skip("setFromDay", item.roll, `card day is ${alloc.catererPay.fromDay}, planned from ${item.current}`); continue }
    const note = `Card taken late: ${item.late} days without a card; paid from ${item.fromDay} so paid days match the workbook (${item.excelDays})`
    allocWrites.push({ updateOne: { filter: { _id: alloc._id }, update: { $set: { "catererPay.fromDay": item.fromDay, "catererPay.note": note } } } })
    tally("from-day: set")
  }

  for (const item of plan.deleteAllocations) {
    const alloc = allocations.find((row) => String(row._id) === item.id)
    if (!alloc) { tally("delete: already gone"); continue }
    deletes.push(alloc)
    tally("delete")
  }

  for (const item of plan.createAllocations) {
    const profile = byRoll.get(item.roll)
    if (!profile) { skip("createAllocation", item.roll, "student not in SMS"); continue }
    if (allocOf.get(String(profile.userId))) { tally("create: already exists"); continue }
    inserts.push({
      periodId: period._id,
      studentUserId: profile.userId,
      studentProfileId: profile._id,
      rollNumber: item.roll,
      catererId: catererFor(item.caterer)._id,
      selectedAt: new Date(),
      unregistered: false,
    })
    tally("create")
  }

  const archiveIds = new Set()
  for (const item of plan.archiveRebates) {
    const rebate = await DiningRebate.findById(item.id).lean()
    if (!rebate) { skip("archiveRebate", item.roll, `rebate ${item.id} not found`); continue }
    if (rebate.archivedAt) { tally("archive: already archived"); continue }
    if (rebate.dateKeys.join() !== item.days.join()) { skip("archiveRebate", item.roll, `rebate ${item.id} days changed`); continue }
    archives.push(rebate._id)
    archiveIds.add(String(rebate._id))
    tally("archive")
  }

  const now = new Date()
  for (const item of plan.insertRebates) {
    const profile = byRoll.get(item.roll)
    if (!profile) { skip("insertRebate", item.roll, "student not in SMS"); continue }
    const live = await DiningRebate.find({ studentUserId: profile.userId, archivedAt: null, status: { $in: ["approved", "pending"] }, dateKeys: { $in: item.days } }).select("dateKeys type status").lean()
    const taken = new Set(live.filter((row) => !archiveIds.has(String(row._id))).flatMap((row) => row.dateKeys))
    const days = item.days.filter((key) => !taken.has(key))
    if (days.length < item.days.length) {
      if (!days.length) { tally("insert: already covered"); continue }
      skip("insertRebate", item.roll, `${item.days.length - days.length} of the days already have a rebate`)
    }
    const kind = item.type === "long-term" ? "long" : "short"
    for (const run of runsOf(days)) {
      rebateInserts.push({
        requestGroupId: `import-autumn2026-oct-${item.roll}-${kind}-${run[0]}`,
        studentUserId: profile.userId,
        studentProfileId: profile._id,
        rollNumber: item.roll,
        startDate: toDay(run[0]),
        endDate: toDay(run[run.length - 1]),
        dateKeys: run,
        dayCount: run.length,
        type: item.type,
        status: "approved",
        reason: SOURCE,
        adminComment: SOURCE,
        approvedAt: now,
      })
    }
    tally("insert")
  }

  console.log(count)
  console.log(`Allocation updates ${allocWrites.length}, deletes ${deletes.length}, creates ${inserts.length}`)
  console.log(`Rebates: archive ${archives.length}, insert ${rebateInserts.length} records (${rebateInserts.reduce((sum, row) => sum + row.dayCount, 0)} days)`)
  if (deletes.length) console.log("Deleting allocations:", deletes.map((row) => row.rollNumber).join(", "))
  if (skipped.length) console.log("\nSkipped:\n  " + skipped.join("\n  "))

  if (APPLY) {
    if (allocWrites.length) await DiningAllocation.bulkWrite(allocWrites, { ordered: true })
    if (deletes.length) await DiningAllocation.deleteMany({ _id: { $in: deletes.map((row) => row._id) }, periodId: period._id })
    if (inserts.length) await DiningAllocation.insertMany(inserts, { ordered: true })
    if (archives.length) await DiningRebate.updateMany({ _id: { $in: archives }, archivedAt: null }, { $set: { archivedAt: now, archiveReason: ARCHIVE_REASON } })
    if (rebateInserts.length) await DiningRebate.insertMany(rebateInserts, { ordered: true })
    console.log("\nWritten.")
  } else {
    console.log("\nDry run only. Re-run with --apply to write.")
  }
}

run()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => mongoose.disconnect())
