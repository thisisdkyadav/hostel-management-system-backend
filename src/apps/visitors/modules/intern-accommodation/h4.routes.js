import express from "express"
import multer from "multer"
import { authenticate } from "../../../../middlewares/auth.middleware.js"
import { routeGuard } from "../../../../lib/api-kit/index.js"
import { asyncHandler } from "../../../../utils/index.js"
import { freshUser, isDesk } from "./h4.helpers.js"
import { resolveAccess, resolveFacultyAccess } from "./h4.access.js"
import * as ctrl from "./h4.controller.js"

export const H4_ROUTE_KEYS = {
  Academics: "route.academics.internAccommodation",
  Admin: "route.admin.internAccommodation",
  "Hostel Supervisor": "route.hostelSupervisor.internAccommodation",
  "Hostel Gate": "route.hostelGate.internAccommodation",
}
const requireH4Role = asyncHandler(async (req, res, next) => {
  const user = await freshUser(req.user)
  if (!user || !(isDesk(user) || ["Academics", "Hostel Supervisor", "Hostel Gate"].includes(user.role)))
    return res.status(403).json({ success: false, message: "Intern accommodation is restricted to the responsible offices and hostel staff" })
  return next()
})
const router = express.Router()
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single(
  "image",
)
const access = asyncHandler(async (req, res, next) => {
  req.h4Access = await resolveAccess(req.params.token)
  if (!req.h4Access)
    return res.status(404).json({
      success: false,
      message: "This access link is invalid or expired. Ask the requester or CW Office to resend it.",
    })
  res.setHeader("Cache-Control", "private, no-store")
  return next()
})
const facultyAccess = asyncHandler(async (req, res, next) => {
  req.h4FacultyAccess = await resolveFacultyAccess(req.params.token)
  if (!req.h4FacultyAccess)
    return res.status(404).json({
      success: false,
      message: "This approval link is invalid or expired. Ask the office to resend it, or approve from your SMS account.",
    })
  res.setHeader("Cache-Control", "private, no-store")
  return next()
})
router.get("/approve/:token", facultyAccess, ctrl.facultyLinkView)
router.post("/approve/:token", facultyAccess, ctrl.facultyLinkDecide)
router.get("/access/:token", access, ctrl.publicView)
router.post("/access/:token/payment", access, ctrl.publicPayment)
router.post("/access/:token/defer", access, ctrl.publicDefer)
router.post("/access/:token/schedule", access, ctrl.publicSchedule)
router.post("/access/:token/proof", access, upload, ctrl.publicUpload)
router.get("/access/:token/invoice", access, ctrl.publicInvoice)
router.get("/access/:token/qr", access, ctrl.publicQr)
router.post("/access/:token/photo", access, upload, ctrl.publicPhotoUpload)
router.get("/access/:token/photo", access, ctrl.publicPhoto)
router.use(authenticate, requireH4Role, routeGuard(H4_ROUTE_KEYS).access)
router.get("/options", ctrl.options)
router.get("/requests", ctrl.list)
router.get("/stats", ctrl.stats)
router.post("/batches", ctrl.create)
router.post("/batch-decision", ctrl.batchDecision)
router.post("/batch-offer", ctrl.batchOffer)
router.get("/invoices/export", ctrl.exportInvoices)
router.get("/requests/:requestId", ctrl.get)
router.get("/requests/:requestId/availability", ctrl.availability)
router.get("/requests/:requestId/invoice", ctrl.invoice)
router.get("/requests/:requestId/proof", ctrl.proof)
router.get("/requests/:requestId/qr", ctrl.qr)
router.post("/requests/:requestId/edit", ctrl.edit)
router.post("/requests/:requestId/decision/:stage", ctrl.decision)
router.post("/requests/:requestId/offer", ctrl.offer)
router.post("/requests/:requestId/payment", ctrl.submitPayment)
router.post("/requests/:requestId/defer", ctrl.defer)
router.post("/requests/:requestId/verify", ctrl.verify)
router.post("/requests/:requestId/settle", ctrl.settle)
router.post("/requests/:requestId/caterer", ctrl.caterer)
router.get("/requests/:requestId/photo", ctrl.photo)
router.post("/requests/:requestId/photo-review", ctrl.photoReview)
router.post("/requests/:requestId/photo-request", ctrl.photoUpdateRequest)
router.post("/requests/:requestId/photo-check", ctrl.photoCheck)
router.get("/requests/:requestId/photo-status", ctrl.photoStatus)
router.post("/requests/:requestId/schedule", ctrl.schedule)
router.post("/requests/:requestId/cancel", ctrl.cancel)
router.post("/requests/:requestId/room-check", ctrl.roomCheck)
router.post("/requests/:requestId/assign", ctrl.assign)
router.post("/requests/:requestId/checkin", ctrl.checkIn)
router.post("/requests/:requestId/checkout", ctrl.checkOut)
router.post("/requests/:requestId/proof", upload, ctrl.upload)
router.post("/requests/:requestId/resend", ctrl.resend)
export default router
