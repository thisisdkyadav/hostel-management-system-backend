import mongoose from "mongoose"

/**
 * Dining Billing Period = a SEMESTER (shown as "Semester" in the UI).
 * Has its own start/end dates; every dining period belongs to exactly one
 * semester (DiningPeriod.billingPeriodId) and lies fully inside its dates.
 * Semesters never overlap. Each student gets a per-semester money account
 * (see DiningBillingAccount); daily dining charges are derived on read.
 */
const DiningBillingPeriodSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    startDate: {
      type: Date,
      default: null,
    },
    endDate: {
      type: Date,
      default: null,
    },
    // LEGACY: periods now point at their semester (DiningPeriod.billingPeriodId).
    // Kept only so the migration can read old groupings; nothing else uses it.
    diningPeriodIds: {
      type: [mongoose.Schema.Types.ObjectId],
      ref: "DiningPeriod",
      default: [],
    },
    note: {
      type: String,
      trim: true,
      default: "",
    },
    isArchived: {
      type: Boolean,
      default: false,
    },
  },
  {
    timestamps: true,
  }
)

DiningBillingPeriodSchema.index({ isArchived: 1, createdAt: -1 })
DiningBillingPeriodSchema.index({ diningPeriodIds: 1 })

DiningBillingPeriodSchema.virtual("id").get(function () {
  return this._id
})

DiningBillingPeriodSchema.set("toJSON", { virtuals: true })

const DiningBillingPeriod = mongoose.model("DiningBillingPeriod", DiningBillingPeriodSchema)

export default DiningBillingPeriod
