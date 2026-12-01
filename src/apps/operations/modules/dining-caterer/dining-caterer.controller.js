import { asyncHandler } from "../../../../utils/index.js"
import { getMealFeed, getMealPulse, getMealRecordOptions, getMealRecordOverview, getMealRecords } from "./dining-caterer.meal-records.service.js"
import { getRebateOverview, getRebateDay, getRebates } from "./dining-caterer.rebates.service.js"
import { getDailyReport } from "./dining-caterer.daily-report.service.js"
import { getCatererBill } from "./dining-caterer.bills.service.js"
import { getCatererScope } from "./dining-caterer.service.js"
import { getCatererMenu } from "../dining-menu/dining-menu.service.js"
import { verifyDiningMealOnBehalf } from "../dining-meal-verification/dining-meal-verification.service.js"

export const mealRecordOptions = asyncHandler(async (req, res) => {
  const result = await getMealRecordOptions({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const mealRecordOverview = asyncHandler(async (req, res) => {
  const result = await getMealRecordOverview({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const mealRecords = asyncHandler(async (req, res) => {
  const result = await getMealRecords({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const mealPulse = asyncHandler(async (req, res) => {
  const result = await getMealPulse({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const mealFeed = asyncHandler(async (req, res) => {
  const result = await getMealFeed({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
/** Admin or Dining Office: check a student in by roll number from the live feed. */
export const manualCheckIn = asyncHandler(async (req, res) => {
  const result = await verifyDiningMealOnBehalf({ rollNumber: req.body?.rollNumber, catererId: req.body?.catererId || "" })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const rebateOverview = asyncHandler(async (req, res) => {
  const result = await getRebateOverview({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const rebateDay = asyncHandler(async (req, res) => {
  const result = await getRebateDay({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const rebates = asyncHandler(async (req, res) => {
  const result = await getRebates({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const catererBill = asyncHandler(async (req, res) => {
  const result = await getCatererBill({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const dailyReport = asyncHandler(async (req, res) => {
  const result = await getDailyReport({ user: req.user, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
export const menu = asyncHandler(async (req, res) => {
  const { caterer, error } = await getCatererScope(req.user)
  const result = error || await getCatererMenu({ caterer, query: req.query })
  res.status(result.statusCode).json({ success: result.success, message: result.message, data: result.data })
})
