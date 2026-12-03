import { success, badRequest, forbidden, notFound } from "../../../../services/base/index.js"
import { accommodationQueries as queries } from "../../../../services/accommodation/accommodationQueries.service.js"
import { accommodationOwner as owner } from "../../../../services/accommodation/accommodationOwner.service.js"
import { diningQueries } from "../../../../services/dining/diningQueries.service.js"
import { hostelQueries } from "../../../../services/hostel/hostelQueries.service.js"
import { buildQuoteFromGuestCharges, getAccommodationConfig } from "../accommodation/accommodation.quote.js"
import {
  S,
  validId,
  isCreator,
  isOffice,
  isAccounts,
  isFaculty,
  isClosed,
  paid,
  audit,
  mutate,
  clean,
  parsePaidAt,
  freshUser,
} from "./h4.helpers.js"
import { fileAccessService } from "../../../../services/storage/file-access.service.js"
import { h4Notifications } from "./h4.notifications.js"
import { h4Service } from "./h4.service.js"
import { getH4Config, h4PaymentQr } from "./h4.config.js"
import { internPhotoStatus, startInternPhotoTest } from "../../../../services/dining/internPhotoTest.service.js"

// The student pays one combined bill (accommodation + GST + mess). The IIT
// requester may still submit proof on the student's behalf.
const canPay = (r, u) => u.external === "intern" || isCreator(r, u)
const openPayment = (r, body) => (body.additionalPaymentId ? r.additionalPayments.id(body.additionalPaymentId) : r.payment)
const needsCaterer = (r, body) => r.h4.mess === "with" && !body.additionalPaymentId
// Interns with mess eat with a dining caterer; Accounts picks it when the main
// payment is confirmed. Re-sending the current caterer is a no-op. A new
// caterer opens the student's mess-photo step.
const assignCaterer = async (r, u, catererId) => {
  if (!catererId && r.h4.caterer) return null
  if (!validId(catererId)) return badRequest("Select a caterer")
  if (String(r.h4.caterer?.catererId) === String(catererId)) return null
  const caterer = await diningQueries.findCatererById(catererId, { select: "name isArchived", lean: true })
  if (!caterer || caterer.isArchived) return badRequest("Select an active caterer")
  r.h4.caterer = { catererId: caterer._id, name: caterer.name, assignedBy: u._id, assignedAt: new Date() }
  if (!r.h4.messPhoto) r.h4.messPhoto = { status: "Pending" }
  audit(r, u, `Mess caterer assigned: ${caterer.name}`)
  return null
}
const notify = async (result, digest = false) => {
  if (result.success) await h4Notifications.handoff(result.data, { digest })
  return result
}
export const h4Payments = {
  async batchOffer(body, user) {
    if (!Array.isArray(body.requests) || !body.requests.length || body.requests.length > 100)
      return badRequest("Select between 1 and 100 requests")
    const digest = body.requests.length > 1
    const results = []
    for (const row of body.requests) {
      try {
        const response = await this.offer(row?.id, { ...row, revision: row?.revision }, user, { digest })
        results.push({ id: row?.id, success: response.success, message: response.message || (response.success ? "Saved" : "Failed"), statusCode: response.statusCode })
      } catch (e) {
        results.push({ id: row?.id, success: false, message: "Could not save this request. Refresh and retry." })
      }
    }
    const done = results.filter((r) => r.success)
    if (digest && done.length) await owner.queueH4Digest(done.map((r) => r.id), `CW Office issued charges for ${done.length} requests`)
    return success({ results })
  },
  async offer(id, body, user, { digest = false } = {}) {
    const [config, visitorConfig] = await Promise.all([getH4Config(), getAccommodationConfig()])
    const result = await mutate(id, body, user, async (r, u, session) => {
      if (!isOffice(u)) return forbidden()
      if (r.status !== S.CW_APPROVED) return badRequest("Chief Warden approval is required")
      if (!validId(body.hostelId)) return badRequest("Select the allotted hostel")
      const hostel = await hostelQueries.findHostelById(body.hostelId, { session })
      if (!hostel || hostel.isArchived) return badRequest("Select an active hostel")
      if (!["with", "without"].includes(body.mess)) return badRequest("Choose with or without mess")
      const days = r.nights
      const rate = (raw, fallback) => raw == null ? fallback : raw === "" ? NaN : Number(raw)
      const accommodationDailyRate = rate(body.accommodationDailyRate, config.accommodationDailyRate)
      const messDailyRate = body.mess === "with" ? rate(body.messDailyRate, config.messDailyRate) : 0
      if ([accommodationDailyRate, messDailyRate].some((n) => !Number.isFinite(n) || n < 0 || n > 10000000))
        return badRequest("Enter valid daily charges")
      const accommodationCalculatedAmount = Math.round(accommodationDailyRate * days * 100) / 100
      const messCalculatedAmount = Math.round(messDailyRate * days * 100) / 100
      const price = rate(body.price, accommodationCalculatedAmount)
      const messAmount = body.mess === "with" ? rate(body.messAmount, messCalculatedAmount) : 0
      if ([price, messAmount].some((n) => !Number.isFinite(n) || n < 0 || n > 10000000))
        return badRequest("Enter valid total charges")
      const quote = buildQuoteFromGuestCharges({
        guests: r.guests,
        nights: r.nights,
        guestCharges: [{ guestIndex: 0, price, gstPercentage: config.gstPercentage }],
      })
      if (quote.error) return badRequest(quote.error)
      if (quote.total === 0 && !clean(body.reason))
        return badRequest("Enter a reason for waiving accommodation charges")
      r.quote = quote
      r.h4.accommodationDailyRate = accommodationDailyRate
      r.h4.accommodationChargeDays = days
      r.h4.accommodationCalculatedAmount = accommodationCalculatedAmount
      r.h4.accommodationAmountOverridden = price !== accommodationCalculatedAmount
      r.h4.mess = body.mess
      r.h4.messCharge = body.mess === "with" ? {
        dailyRate: messDailyRate,
        days,
        calculatedAmount: messCalculatedAmount,
        amountOverridden: messAmount !== messCalculatedAmount,
        amount: Math.round(messAmount * 100) / 100,
      } : null
      r.allotment = { hostelId: hostel._id, allottedBy: u._id, allottedAt: new Date() }
      r.guestAllotments = [{ guestIndex: 0, hostelId: hostel._id }]
      // One bill for the student: accommodation (with GST) plus mess.
      const total = Math.round((quote.total + (r.h4.messCharge?.amount || 0)) * 100) / 100
      r.payment = {
        amount: total,
        status: total === 0 ? "Verified" : "Pending",
        qrRef: h4PaymentQr(config, visitorConfig),
        paymentLink: config.paymentLink,
        remarks: clean(body.remarks, 1000),
        verifiedBy: total === 0 ? u._id : null,
        verifiedAt: total === 0 ? new Date() : null,
      }
      r.currentStage = null
      audit(
        r,
        u,
        quote.total === 0
          ? `Accommodation charge waived: ${clean(body.reason)}`
          : "Hostel, mess and charges issued to the student",
        paid(r) ? S.PAYMENT_VERIFIED : S.PAYMENT_REQUESTED,
      )
    }, { digest })
    if (result.success) result.message = "Charges saved. Payment email queued for the student."
    return notify(result, digest)
  },
  async submit(id, body, user) {
    const result = await mutate(id, body, user, (r, u) => {
      if (!canPay(r, u)) return forbidden()
      if ([S.REJECTED, S.CANCELLED, S.INVOICED].includes(r.status) || r.h4.amendment?.stage)
        return badRequest("This request cannot accept payment proof now")
      const payment = openPayment(r, body)
      if (!payment || !["Pending", "Deferred", "Rejected"].includes(payment.status) || !(payment.amount > 0))
        return badRequest("There is no open payment to submit")
      if (!/^\d{12}$/.test(clean(body.utr))) return badRequest("Enter the 12-digit UTR")
      const paidAt = parsePaidAt(body.paidAt)
      if (!paidAt) return badRequest("Enter a valid payment date")
      if (!r.h4.proofRefs.includes(body.screenshotFileRef)) return badRequest("Upload payment proof for this request")
      payment.utr = clean(body.utr)
      payment.paidAt = paidAt
      payment.screenshotFileRef = body.screenshotFileRef
      payment.status = "Submitted"
      payment.mode = "now"
      payment.submittedAt = new Date()
      payment.note = ""
      audit(
        r,
        u,
        `Payment proof submitted${u.external ? " by the student" : " through an IIT requester"}`,
        !body.additionalPaymentId && [S.PAYMENT_REQUESTED, S.PAYMENT_DEFERRED, S.PAYMENT_SUBMITTED].includes(r.status)
          ? S.PAYMENT_SUBMITTED
          : r.status,
      )
    })
    return notify(result)
  },
  async defer(id, body, user) {
    return mutate(id, body, user, (r, u) => {
      if (!canPay(r, u)) return forbidden()
      if ([S.REJECTED, S.CANCELLED, S.INVOICED].includes(r.status)) return badRequest("The financial record is closed")
      if (r.h4.amendment?.stage) return badRequest("Complete the pending date change first")
      const p = openPayment(r, body)
      if (!p || !["Pending", "Rejected"].includes(p.status) || !(p.amount > 0))
        return badRequest("There is no payment to defer")
      p.status = "Deferred"
      p.mode = "later"
      const operational = [S.ROOMS_ASSIGNED, S.CHECKED_IN, S.CHECKED_OUT].includes(r.status)
      audit(
        r,
        u,
        "Payment deferred; room assignment still requires verification",
        body.additionalPaymentId || operational ? r.status : S.PAYMENT_DEFERRED,
      )
    })
  },
  async verify(id, body, user) {
    const result = await mutate(id, body, user, async (r, u) => {
      if (!isAccounts(u)) return forbidden()
      if (r.status === S.CANCELLED || r.status === S.INVOICED) return badRequest("This financial record is closed")
      const p = openPayment(r, body)
      if (!p || p.status !== "Submitted") return badRequest("Select a submitted payment")
      if (!["verify", "reject"].includes(body.action)) return badRequest("Choose verify or reject")
      if (body.action === "reject" && !clean(body.reason)) return badRequest("Enter a rejection reason")
      if (body.action === "verify" && needsCaterer(r, body)) {
        const failure = await assignCaterer(r, u, body.catererId)
        if (failure) return failure
      }
      p.status = body.action === "verify" ? "Verified" : "Rejected"
      p.note = clean(body.reason)
      p.verifiedBy = u._id
      p.verifiedAt = new Date()
      const operational = [S.ROOMS_ASSIGNED, S.CHECKED_IN, S.CHECKED_OUT].includes(r.status)
      audit(
        r,
        u,
        `Payment ${body.action === "verify" ? "verified" : `rejected: ${clean(body.reason)}`}`,
        operational
          ? r.status
          : paid(r)
            ? S.PAYMENT_VERIFIED
            : !body.additionalPaymentId
              ? S.PAYMENT_REQUESTED
              : r.status,
      )
    })
    if (result.success) await h4Service.ensureInvoice(id)
    return notify(result)
  },
  async settle(id, body, user) {
    const result = await mutate(id, body, user, async (r, u) => {
      if (!isAccounts(u)) return forbidden()
      if (r.status === S.CANCELLED || r.status === S.INVOICED || r.invoice?.generatedAt)
        return badRequest("This financial record is closed")
      const p = openPayment(r, body)
      if (!p || !p.amount || !clean(body.reason)) return badRequest("Select a payment and enter an accounts note")
      if (!["mark_paid", "mark_unpaid", "correct"].includes(body.action))
        return badRequest("Choose a valid accounts action")
      if (body.action === "mark_paid" && needsCaterer(r, body)) {
        const failure = await assignCaterer(r, u, body.catererId)
        if (failure) return failure
      }
      if (body.action !== "mark_unpaid") {
        if (body.action === "correct" && !["Submitted", "Verified"].includes(p.status))
          return badRequest("Payment details can only be corrected after collection")
        const date = parsePaidAt(body.paidAt)
        if (!date || !clean(body.reference)) return badRequest("Enter the payment reference and date")
        p.utr = clean(body.reference, 120)
        p.paidAt = date
      }
      if (body.action !== "correct") p.status = body.action === "mark_paid" ? "Verified" : "Pending"
      p.verifiedBy = u._id
      p.verifiedAt = new Date()
      p.note = clean(body.reason)
      const operational = [S.ROOMS_ASSIGNED, S.CHECKED_IN, S.CHECKED_OUT].includes(r.status)
      audit(
        r,
        u,
        `Accounts ${body.action}: ${clean(body.reason)}`,
        operational || body.action === "correct" ? r.status : paid(r) ? S.PAYMENT_VERIFIED : S.PAYMENT_REQUESTED,
      )
    })
    if (result.success) await h4Service.ensureInvoice(id)
    return notify(result)
  },
  async caterer(id, body, user) {
    const result = await mutate(id, body, user, async (r, u) => {
      if (!isAccounts(u)) return forbidden()
      if (r.h4.mess !== "with") return badRequest("This stay is without mess")
      if ([S.CANCELLED, S.REJECTED, S.INVOICED].includes(r.status)) return badRequest("This request is closed")
      if (r.payment?.status !== "Verified") return badRequest("Verify the payment first")
      if (!validId(body.catererId)) return badRequest("Select a caterer")
      if (String(r.h4.caterer?.catererId) === String(body.catererId)) return badRequest("This caterer is already assigned")
      return assignCaterer(r, u, body.catererId)
    })
    return notify(result)
  },
  // CW Office checks the student's mess photo by eye: a clear face, nothing more.
  // A rejection asks the student to upload again from the same access link.
  async photoReview(id, body, user) {
    const result = await mutate(id, body, user, (r, u) => {
      if (!isOffice(u)) return forbidden()
      if (isClosed(r)) return badRequest("This request is closed")
      if (r.h4.messPhoto?.status !== "Submitted") return badRequest("There is no submitted photo to review")
      if (!["approve", "reject"].includes(body.action)) return badRequest("Choose approve or reject")
      const reason = clean(body.reason, 500)
      if (body.action === "reject" && !reason) return badRequest("Enter what is wrong with the photo")
      r.h4.messPhoto.status = body.action === "approve" ? "Approved" : "Rejected"
      r.h4.messPhoto.reviewedBy = u._id
      r.h4.messPhoto.reviewedAt = new Date()
      r.h4.messPhoto.note = reason
      audit(r, u, body.action === "approve" ? "Mess photo approved" : `Mess photo rejected: ${reason}`)
    })
    return notify(result)
  },
  // CW Office asks the student for a new mess photo (any time, even after
  // approval) with a message; the student is emailed the upload link at once.
  // An approved photo stays on the face machines until the new one is approved.
  async photoUpdateRequest(id, body, user) {
    const message = clean(body.message, 1500)
    const result = await mutate(id, body, user, (r, u) => {
      if (!isOffice(u)) return forbidden()
      if (isClosed(r)) return badRequest("This request is closed")
      if (r.h4.mess !== "with" || !r.h4.caterer) return badRequest("Mess is not assigned for this stay")
      if (!message) return badRequest("Write a message for the student")
      if (!r.h4.messPhoto) r.h4.messPhoto = { status: "Pending" }
      r.h4.messPhoto.reupload = { requestedAt: new Date(), by: u._id, message }
      audit(r, u, `New mess photo requested: ${message}`)
    }, { notify: false })
    if (!result.success) return result
    const sent = await h4Notifications.sendPhotoUpdate(result.data)
    if (!sent?.success) return badRequest("Saved, but the email could not be sent. Try again.")
    return success(result.data, 200, "Email sent to the student")
  },
  // CW Office: send the current photo to a face machine and see if it can make a face.
  async photoCheck(id, user) {
    const read = await h4Service.get(id, user)
    if (!read.success) return read
    if (!isOffice(await freshUser(user))) return forbidden()
    const r = read.data
    if (r.h4.mess !== "with" || !r.h4.caterer) return badRequest("Mess is not assigned for this stay")
    const started = await startInternPhotoTest(r, { by: user._id })
    if (!started.ok) return badRequest(started.message)
    return success(await internPhotoStatus(await queries.findH4ById(id, { lean: true })))
  },
  async photoStatus(id, user) {
    const read = await h4Service.get(id, user)
    if (!read.success) return read
    return success(await internPhotoStatus(read.data))
  },
  async photo(id, user) {
    const result = await h4Service.get(id, user)
    if (!result.success) return result
    const ref = result.data.h4.messPhoto?.fileRef
    if (!ref) return notFound("Mess photo")
    const file = await fileAccessService.getBuffer(ref)
    return success({ ...file, contentType: file.contentType || "image/jpeg", filename: "mess-photo" })
  },
  async attachment(id, user, additionalPaymentId) {
    if (!validId(id)) return badRequest("Invalid request ID")
    const result = await h4Service.get(id, user)
    if (!result.success) return result
    const r = result.data
    // Gate and supervisors only need stay information, never payment screenshots.
    if (!(isCreator(r, user) || isFaculty(r, user) || isOffice(user) || isAccounts(user))) return forbidden()
    const p = additionalPaymentId ? r.additionalPayments.find((p) => String(p._id) === additionalPaymentId) : r.payment
    if (!p?.screenshotFileRef) return notFound("Payment proof")
    return success(await fileAccessService.getBuffer(p.screenshotFileRef))
  },
}
