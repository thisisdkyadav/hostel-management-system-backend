import { asyncHandler, sendStandardResponse } from "../../../../utils/index.js"
import payEat from "../../../../services/dining/pay-eat.service.js"

const call = (fn) => asyncHandler(async (req, res) => sendStandardResponse(res, await fn(req)))

/** Streams a stored file result ({ buffer, contentType, filename }). */
export const sendFile = (fn) =>
  asyncHandler(async (req, res) => {
    const result = await fn(req)
    if (!result.success) return sendStandardResponse(res, result)
    const { buffer, contentType, filename = "file" } = result.data
    res.setHeader("Content-Type", contentType || "application/octet-stream")
    res.setHeader("Cache-Control", "private, no-store")
    res.setHeader("X-Content-Type-Options", "nosniff")
    res.setHeader("Content-Disposition", `${req.query.disposition === "attachment" ? "attachment" : "inline"}; filename="${String(filename).replace(/[^\w.-]/g, "_")}"`)
    return res.end(buffer)
  })

export const periods = call(() => payEat.listPeriods())
export const saveSettings = call((req) => payEat.updateSettings(req.params.periodId, req.body, req.user))
export const uploadQr = call((req) => payEat.uploadQr(req.file, req.user))
export const qr = sendFile((req) => payEat.qrFile(req.params.periodId, req.user))
export const requests = call((req) => payEat.listRequests(req.params.periodId, { status: req.query.status }))
export const proof = sendFile((req) => payEat.proofFile(req.params.requestId, req.user))
export const verify = call((req) => payEat.verifyRequest(req.params.requestId, req.user, req.body || {}))
export const reject = call((req) => payEat.rejectRequest(req.params.requestId, req.user, req.body || {}))
