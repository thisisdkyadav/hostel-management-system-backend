import mongoose from "mongoose"

const DiningAllocationSchema = new mongoose.Schema(
  {
    periodId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DiningPeriod",
      required: true,
    },
    studentUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    studentProfileId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StudentProfile",
      required: true,
    },
    rollNumber: {
      type: String,
      required: true,
      trim: true,
      uppercase: true,
    },
    catererId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Caterer",
      required: true,
    },
    selectedAt: {
      type: Date,
      default: Date.now,
    },
    // Set by the auto-allocation job when it assigns a student who never chose
    // a caterer. Unregistered students can't request rebates for this period
    // until Admin / Dining Office clears the mark. Missing = registered.
    unregistered: {
      type: Boolean,
      default: false,
    },
    registrationClearedAt: {
      type: Date,
      default: null,
    },
    registrationClearedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    // The current caterer serves the student from this day ("YYYY-MM-DD");
    // null = from the start of the student's stay in the period.
    catererSince: { type: String, default: null },
    // Earlier caterers of this period, when Admin moved the student mid-period.
    // Each entry is a closed inclusive day range; bills split by these.
    catererHistory: {
      type: [
        {
          _id: false,
          catererId: { type: mongoose.Schema.Types.ObjectId, ref: "Caterer", required: true },
          startDay: { type: String, default: null },
          endDay: { type: String, required: true },
          changedAt: { type: Date, default: Date.now },
          changedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        },
      ],
      default: [],
    },
    // Set when the allocation was stopped mid-period: the student's last
    // charged day ("YYYY-MM-DD"). Days after it are neither charged nor served.
    endDay: { type: String, default: null },
    endedAt: { type: Date, default: null },
    endedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    // How the caterer is paid for this allocation (the student's bill is not
    // affected). Missing = by `unregistered`: auto-allocated students pay for
    // every day but the caterer is paid only for days they ate at least one
    // meal; everyone else pays the caterer for every payable day.
    //   all      - every payable day (overrides the auto-allocated default)
    //   eaten    - only payable days with at least one verified meal
    //   from-day - only payable days on or after `fromDay` (card taken late)
    //   none     - no days (card never taken)
    catererPay: {
      type: new mongoose.Schema(
        {
          basis: { type: String, enum: ["all", "eaten", "from-day", "none"], required: true },
          fromDay: { type: String, default: null },
          note: { type: String, default: "" },
        },
        { _id: false }
      ),
      default: null,
    },
  },
  {
    timestamps: true,
  }
)

DiningAllocationSchema.index({ periodId: 1, studentUserId: 1 }, { unique: true })
DiningAllocationSchema.index({ periodId: 1, catererId: 1 })
DiningAllocationSchema.index({ rollNumber: 1, periodId: 1 })

DiningAllocationSchema.virtual("id").get(function () {
  return this._id
})

DiningAllocationSchema.set("toJSON", { virtuals: true })

const DiningAllocation = mongoose.model("DiningAllocation", DiningAllocationSchema)

export default DiningAllocation
