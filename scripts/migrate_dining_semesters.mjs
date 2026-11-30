/**
 * Migration: dining semesters + split funds.
 *
 * 1. Legacy billing periods that grouped dining periods (diningPeriodIds) get
 *    start/end dates (from their periods, when missing) and their periods
 *    point back at them (DiningPeriod.billingPeriodId).
 * 2. Dining periods that still have no semester are put in one semester:
 *    an existing one with --name, else a new one. Its dates default to the
 *    first / last day of those periods; --start / --end override them.
 * 3. Accounts on the legacy single pot (allocatedAmount) get it copied into
 *    instituteAmount (hcuAmount 0).
 *
 * Existing periods keep requireFunds off (it only defaults on for new periods).
 * Idempotent. Dry run by default.
 *
 *   node scripts/migrate_dining_semesters.mjs                                  # dry run
 *   node scripts/migrate_dining_semesters.mjs --name "Autumn 2026" --start 2026-07-23 --end 2026-12-06
 *   node scripts/migrate_dining_semesters.mjs ... --apply                     # write
 */

import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import DiningPeriod from "../src/models/dining/DiningPeriod.model.js"
import DiningBillingPeriod from "../src/models/dining/DiningBillingPeriod.model.js"
import DiningBillingAccount from "../src/models/dining/DiningBillingAccount.model.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply") && !args.includes("--dry-run")
const argValue = (flag) => {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : undefined
}
const NAME = argValue("--name") || "Autumn 2026"
const START = argValue("--start")
const END = argValue("--end")

const DAY = /^\d{4}-\d{2}-\d{2}$/
const keyOf = (date) => new Date(date).toISOString().slice(0, 10)
const toDay = (key) => new Date(`${key}T00:00:00.000Z`)

const run = async () => {
  for (const [flag, value] of [["--start", START], ["--end", END]]) {
    if (value !== undefined && !DAY.test(value)) throw new Error(`${flag} must be YYYY-MM-DD`)
  }

  await connectDatabase()
  console.log(`Mode: ${APPLY ? "APPLY (writing)" : "DRY RUN"}\n`)

  // 1. Legacy groupings.
  const legacy = await DiningBillingPeriod.find({ "diningPeriodIds.0": { $exists: true } }).lean()
  for (const semester of legacy) {
    const periods = await DiningPeriod.find({ _id: { $in: semester.diningPeriodIds } }).select("startDate endDate billingPeriodId").lean()
    const unlinked = periods.filter((period) => !period.billingPeriodId)
    const dates = {}
    if (!semester.startDate && periods.length) dates.startDate = new Date(Math.min(...periods.map((p) => new Date(p.startDate).getTime())))
    if (!semester.endDate && periods.length) dates.endDate = new Date(Math.max(...periods.map((p) => new Date(p.endDate).getTime())))
    console.log(`Legacy semester "${semester.name}": ${periods.length} period(s), ${unlinked.length} to link${Object.keys(dates).length ? `, dates ${dates.startDate ? keyOf(dates.startDate) : "-"} – ${dates.endDate ? keyOf(dates.endDate) : "-"}` : ""}`)
    if (APPLY) {
      if (Object.keys(dates).length) await DiningBillingPeriod.updateOne({ _id: semester._id }, { $set: dates })
      if (unlinked.length) await DiningPeriod.updateMany({ _id: { $in: unlinked.map((p) => p._id) } }, { $set: { billingPeriodId: semester._id } })
    }
  }

  // 2. Periods with no semester.
  const orphans = await DiningPeriod.find({ $or: [{ billingPeriodId: null }, { billingPeriodId: { $exists: false } }] })
    .select("startDate endDate isArchived")
    .sort({ startDate: 1 })
    .lean()
  if (!orphans.length) {
    console.log("\nEvery dining period already belongs to a semester.")
  } else {
    const firstKey = keyOf(orphans[0].startDate)
    const lastKey = orphans.map((p) => keyOf(p.endDate)).sort().pop()
    const startKey = START || firstKey
    const endKey = END || lastKey
    console.log(`\n${orphans.length} dining period(s) without a semester:`)
    orphans.forEach((p) => console.log(`  - ${keyOf(p.startDate)} – ${keyOf(p.endDate)}${p.isArchived ? " (archived)" : ""}`))
    if (startKey > firstKey || endKey < lastKey) {
      throw new Error(`Semester ${startKey} – ${endKey} would not contain every period (${firstKey} – ${lastKey})`)
    }

    let semester = await DiningBillingPeriod.findOne({ name: NAME }).lean()
    if (semester) {
      console.log(`Using existing semester "${NAME}" (${semester.startDate ? keyOf(semester.startDate) : "?"} – ${semester.endDate ? keyOf(semester.endDate) : "?"})`)
      if (!semester.startDate || !semester.endDate || keyOf(semester.startDate) > firstKey || keyOf(semester.endDate) < lastKey) {
        console.log(`  its dates will be set to ${startKey} – ${endKey}`)
        if (APPLY) await DiningBillingPeriod.updateOne({ _id: semester._id }, { $set: { startDate: toDay(startKey), endDate: toDay(endKey) } })
      }
    } else {
      const clash = await DiningBillingPeriod.findOne({ isArchived: false, startDate: { $lte: toDay(endKey) }, endDate: { $gte: toDay(startKey) } }).lean()
      if (clash) throw new Error(`New semester ${startKey} – ${endKey} overlaps "${clash.name}"`)
      console.log(`Creating semester "${NAME}" ${startKey} – ${endKey}`)
      if (APPLY) semester = (await DiningBillingPeriod.create({ name: NAME, startDate: toDay(startKey), endDate: toDay(endKey) })).toObject()
    }
    if (APPLY && semester) {
      const result = await DiningPeriod.updateMany({ _id: { $in: orphans.map((p) => p._id) } }, { $set: { billingPeriodId: semester._id } })
      console.log(`Linked ${result.modifiedCount} period(s) to "${NAME}"`)
    }
  }

  // 3. Legacy single-pot accounts.
  const legacyAccounts = await DiningBillingAccount.countDocuments({ instituteAmount: { $exists: false }, allocatedAmount: { $exists: true } })
  console.log(`\n${legacyAccounts} account(s) on the legacy single pot`)
  if (APPLY && legacyAccounts) {
    const result = await DiningBillingAccount.updateMany(
      { instituteAmount: { $exists: false }, allocatedAmount: { $exists: true } },
      [{ $set: { instituteAmount: "$allocatedAmount", hcuAmount: { $ifNull: ["$hcuAmount", 0] } } }],
      { updatePipeline: true }
    )
    console.log(`Moved ${result.modifiedCount} account(s) to the institute fund`)
  }

  if (!APPLY) console.log("\nDry run only. Re-run with --apply to write.")
}

run()
  .catch((error) => {
    console.error(error.message || error)
    process.exitCode = 1
  })
  .finally(() => mongoose.disconnect())
