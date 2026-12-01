/**
 * One-off: caterer pay for the Autumn 2026 workbook's late-card and No Card
 * students (dining periods 23 Jul – 31 Aug, Sep, Oct).
 *
 * The workbook pays a caterer nothing for a student's days before they took
 * their mess card ("Late Cards" = days without a card) and nothing at all for
 * "No Card Taken" students. Both are treated as auto-allocated (`unregistered`:
 * billed every day, only office-added rebates count; the workbook-imported
 * rebates are office-added), and the caterer's pay is set by allocation.catererPay:
 *   late card -> { basis: "from-day", fromDay: first served day + late days }
 *   no card   -> { basis: "none" }
 * A No Card student with no allocation in the period gets one with Surinder
 * Arora (auto-allocated).
 * The card day = the first day the student is served + the late days.
 *
 * Input: JSON { entries: [{ period: "Autumn N", roll, email, kind: "late"|"nocard", late, block, wbDays }] }
 * (from artifacts/dining-data-issues-2026-12-01/source/prep_pay.py).
 *
 * Dry run by default. Idempotent.
 *   node scripts/import_dining_autumn2026_caterer_pay.mjs <target.json> [--followup out.csv] [--apply]
 */

import fs from "fs"
import mongoose from "mongoose"

import connectDatabase from "../src/config/database.config.js"
import { Caterer, DiningAllocation, DiningPeriod, StudentProfile, User } from "../src/models/index.js"
import { addDaysKey, allocationSegments, listKeys } from "../src/services/dining/allocationDays.js"

const args = process.argv.slice(2)
const APPLY = args.includes("--apply")
const INPUT = args.find((arg) => arg.endsWith(".json"))
const followIndex = args.indexOf("--followup")
const FOLLOWUP = followIndex >= 0 ? args[followIndex + 1] : "dining-caterer-pay-followup.csv"
if (!INPUT) throw new Error("Pass the target JSON")

const PERIODS = {
  "Autumn 1": { start: "2026-07-23", end: "2026-08-31", label: "23 Jul – 31 Aug" },
  "Autumn 2": { start: "2026-09-01", end: "2026-09-30", label: "1 – 30 Sep" },
  "Autumn 3": { start: "2026-10-01", end: "2026-10-31", label: "1 – 31 Oct" },
}
const BLOCKS = { Arora: /arora/i, Foodsutra: /food\s*sutra/i, Sheela: /sheela/i }
// The days the student is served (own dates, clipped to the caterer's days).
const servedDays = (period, allocation) => allocationSegments(period, allocation).flatMap((segment) => listKeys(segment.fromKey, segment.toKey))
const toDay = (key) => new Date(`${key}T00:00:00.000Z`)
const csvCell = (value) => {
  const text = String(value ?? "")
  const safe = /^[=+\-@]/.test(text) ? `'${text}` : text
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

const run = async () => {
  const { entries } = JSON.parse(fs.readFileSync(INPUT, "utf8"))
  await connectDatabase()
  console.log(`Mode: ${APPLY ? "APPLY (writing)" : "DRY RUN"}\n`)
  const followUp = []
  const note = (entry, issue) => followUp.push({ roll: entry.roll, period: entry.period, kind: entry.kind, issue })

  const caterers = await Caterer.find({}).select("name").lean()
  const catererFor = (block) => caterers.find((caterer) => BLOCKS[block].test(caterer.name))
  const arora = catererFor("Arora")
  if (!arora) throw new Error("Surinder Arora caterer not found")

  const profiles = await StudentProfile.find({}).select("rollNumber userId").lean()
  const byRoll = new Map(profiles.map((profile) => [String(profile.rollNumber || "").trim().toUpperCase(), profile]))
  const users = await User.find({ email: { $in: [...new Set(entries.map((entry) => entry.email).filter(Boolean))] } }).select("email").lean()
  const userByEmail = new Map(users.map((user) => [user.email.toLowerCase(), String(user._id)]))
  const byUser = new Map(profiles.map((profile) => [String(profile.userId), profile]))
  const profileOf = (entry) => byRoll.get(String(entry.roll).trim().toUpperCase()) || byUser.get(userByEmail.get(entry.email))

  const periods = {}
  for (const [name, spec] of Object.entries(PERIODS)) {
    const period = await DiningPeriod.findOne({ startDate: toDay(spec.start), endDate: toDay(spec.end) }).lean()
    if (!period) throw new Error(`Dining period ${spec.label} not found`)
    const allocations = await DiningAllocation.find({ periodId: period._id }).lean()
    periods[name] = { ...spec, period, allocations: new Map(allocations.map((row) => [String(row.studentUserId), row])) }
  }

  const updates = []
  const inserts = []
  const tally = {}
  const count = (key) => { tally[key] = (tally[key] || 0) + 1 }

  for (const entry of entries) {
    const spec = periods[entry.period]
    const profile = profileOf(entry)
    if (!profile) { count(`${entry.kind}: not in SMS`); note(entry, "Student not in SMS - not imported"); continue }
    const userId = String(profile.userId)
    const allocation = spec.allocations.get(userId)

    if (entry.kind === "nocard") {
      const catererPay = { basis: "none", fromDay: null, note: "No card taken (Autumn 2026 workbook)" }
      if (allocation) {
        if (allocation.catererPay?.basis === "none" && allocation.unregistered) { count("nocard: already set"); continue }
        updates.push({ _id: allocation._id, catererPay })
        count("nocard: set on existing allocation")
      } else {
        if (!(spec.period.catererIds || []).some((id) => String(id) === String(arora._id))) throw new Error(`${spec.label}: Surinder Arora does not serve this period`)
        inserts.push({
          periodId: spec.period._id,
          studentUserId: profile.userId,
          studentProfileId: profile._id,
          rollNumber: String(profile.rollNumber || entry.roll).trim().toUpperCase(),
          catererId: arora._id,
          selectedAt: new Date(),
          unregistered: true,
          catererPay,
        })
        count("nocard: new allocation with Surinder Arora")
        const days = Number(entry.wbDays || 0)
        const served = servedDays(spec.period, inserts[inserts.length - 1]).length
        if (days && days !== served) note(entry, `Workbook ${days} days, the new allocation is served ${served} days; set own dates if needed`)
      }
      continue
    }

    // Late card.
    if (!allocation) { count("late: no allocation"); note(entry, `${entry.late} late-card days: no allocation in this period in SMS - not imported`); continue }
    const want = catererFor(entry.block)
    if (want && String(want._id) !== String(allocation.catererId)) {
      note(entry, `Workbook caterer ${entry.block}, SMS caterer differs - caterer pay set on the SMS allocation`)
    }
    const served = servedDays(spec.period, allocation)
    if (!served.length) { count("late: no stay days"); note(entry, "No days in the mess in SMS - not imported"); continue }
    if (entry.wbDays && Number(entry.wbDays) !== served.length) note(entry, `Workbook ${entry.wbDays} days, SMS ${served.length} days; card day counted from the first SMS day (${served[0]})`)
    const fromDay = addDaysKey(served[0], Number(entry.late))
    const catererPay = { basis: "from-day", fromDay, note: `Card taken late: ${entry.late} days without a card (Autumn 2026 workbook)` }
    if (allocation.catererPay?.basis === "from-day" && allocation.catererPay.fromDay === fromDay && allocation.unregistered) { count("late: already set"); continue }
    updates.push({ _id: allocation._id, catererPay })
    count("late: set")
  }

  console.log(tally)
  console.log(`Allocations to update: ${updates.length}, to create: ${inserts.length}`)

  if (APPLY) {
    if (updates.length) {
      await DiningAllocation.bulkWrite(updates.map(({ _id, catererPay }) => ({ updateOne: { filter: { _id }, update: { $set: { catererPay, unregistered: true } } } })), { ordered: true })
    }
    if (inserts.length) await DiningAllocation.insertMany(inserts, { ordered: true })
    console.log("Written.")
  }

  const order = { "Autumn 1": 1, "Autumn 2": 2, "Autumn 3": 3 }
  followUp.sort((a, b) => order[a.period] - order[b.period] || String(a.roll).localeCompare(String(b.roll)))
  fs.writeFileSync(FOLLOWUP, "﻿" + ["Roll No,Period,Case,Issue", ...followUp.map((row) => [row.roll, PERIODS[row.period].label, row.kind === "late" ? "Late card" : "No card", row.issue].map(csvCell).join(","))].join("\n"))
  console.log(`\nFollow-up list: ${followUp.length} rows -> ${FOLLOWUP}`)
  if (!APPLY) console.log("\nDry run only. Re-run with --apply to write.")
}

run()
  .catch((error) => { console.error(error); process.exitCode = 1 })
  .finally(() => mongoose.disconnect())
