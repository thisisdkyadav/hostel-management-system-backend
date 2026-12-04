/**
 * Pay and Eat Owner Service
 * -------------------------
 * The single WRITE surface for "Pay and Eat": DiningPayEatRequest rows and the
 * period's `payAndEat` settings. Reads live in payEatQueries.service.js; the
 * rules in pay-eat.service.js.
 */

import { DiningPayEatRequest, DiningPeriod } from "../../models/index.js"

export const payEatOwner = {
  /** Replace a period's Pay and Eat settings. Returns the lean period or null. */
  async setPeriodSettings(periodId, settings) {
    return DiningPeriod.findByIdAndUpdate(periodId, { $set: { payAndEat: settings } }, { new: true }).lean()
  },

  /** Create a request (status submitted). */
  async createRequest(data) {
    return DiningPayEatRequest.create(data)
  },

  /**
   * Move a request on only if it is still in `fromStatus` (guards double
   * clicks and races). Returns the updated lean row or null.
   */
  async transition(requestId, fromStatus, updates) {
    return DiningPayEatRequest.findOneAndUpdate({ _id: requestId, status: fromStatus }, { $set: updates }, { new: true }).lean()
  },
}

export default payEatOwner
