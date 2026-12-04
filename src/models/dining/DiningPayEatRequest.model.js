import mongoose from "mongoose"

/**
 * "Pay and Eat": a student who is not allocated to a dining period pays for a
 * range of its days and eats once the Accountant verifies the payment.
 *
 * submitted -> verified (caterer assigned; the scanner lets the student eat on
 * fromKey..toKey) | rejected (reviewNote says why) | cancelled (by the student
 * before review). Amount = days x the period's daily rate, fixed at submission.
 */
export const PAY_EAT_STATUSES = ["submitted", "verified", "rejected", "cancelled"]

const id = { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null }

const DiningPayEatRequestSchema = new mongoose.Schema(
  {
    periodId: { type: mongoose.Schema.Types.ObjectId, ref: "DiningPeriod", required: true },
    studentUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    studentProfileId: { type: mongoose.Schema.Types.ObjectId, ref: "StudentProfile", required: true },
    rollNumber: { type: String, required: true, trim: true, uppercase: true },
    fromKey: { type: String, required: true },
    toKey: { type: String, required: true },
    days: { type: Number, required: true, min: 1 },
    dailyRate: { type: Number, required: true, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    // Every caterer of the period, most preferred first (the student's picks,
    // then the rest in period order).
    preferences: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: "Caterer" }], default: [] },
    // How many of `preferences` the student chose (the rest were filled in).
    chosenPreferences: { type: Number, default: 0 },
    catererId: { type: mongoose.Schema.Types.ObjectId, ref: "Caterer", default: null },
    payment: {
      type: new mongoose.Schema(
        {
          fileRef: { type: String, required: true },
          contentType: { type: String, default: "" },
          fileName: { type: String, default: "" },
          utr: { type: String, required: true, trim: true },
          paidOn: { type: String, required: true }, // YYYY-MM-DD
          note: { type: String, default: "", trim: true, maxlength: 500 },
        },
        { _id: false },
      ),
      required: true,
    },
    status: { type: String, enum: PAY_EAT_STATUSES, default: "submitted" },
    submittedAt: { type: Date, default: Date.now },
    reviewedBy: id,
    reviewedAt: { type: Date, default: null },
    reviewNote: { type: String, default: "", trim: true, maxlength: 500 },
    cancelledAt: { type: Date, default: null },
  },
  { timestamps: true },
)

DiningPayEatRequestSchema.index({ periodId: 1, status: 1, submittedAt: -1 })
DiningPayEatRequestSchema.index({ studentUserId: 1, periodId: 1, status: 1 })
DiningPayEatRequestSchema.index({ "payment.utr": 1 })

export default mongoose.model("DiningPayEatRequest", DiningPayEatRequestSchema)
