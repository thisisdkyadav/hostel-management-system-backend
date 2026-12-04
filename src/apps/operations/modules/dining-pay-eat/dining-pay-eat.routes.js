import express from "express"
import multer from "multer"
import { authenticate } from "../../../../middlewares/auth.middleware.js"
import { routeGuard } from "../../../../lib/api-kit/index.js"
import * as ctrl from "./dining-pay-eat.controller.js"

/**
 * Pay and Eat (admin side). Admin and the Dining Office set it up per period
 * and see the requests; only Admin + Accountant verifies or rejects (checked
 * in pay-eat.service.js). Caterer logins are refused.
 */
const guard = routeGuard({
  Admin: "route.admin.diningPayEat",
  Dining: "route.admin.diningPayEat",
})
const officeOnly = (req, res, next) => {
  if (req.user?.role === "Dining" && req.user?.subRole !== "Office") {
    return res.status(403).json({ success: false, message: "You do not have access to this route" })
  }
  return next()
}
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single("file")

const router = express.Router()
router.use(authenticate)
router.use(guard(["Admin", "Dining"]))
router.use(officeOnly)
router.get("/periods", ctrl.periods)
router.put("/periods/:periodId/settings", ctrl.saveSettings)
router.post("/qr", upload, ctrl.uploadQr)
router.get("/periods/:periodId/qr", ctrl.qr)
router.get("/periods/:periodId/requests", ctrl.requests)
router.get("/requests/:requestId/proof", ctrl.proof)
router.post("/requests/:requestId/verify", ctrl.verify)
router.post("/requests/:requestId/reject", ctrl.reject)
export default router
