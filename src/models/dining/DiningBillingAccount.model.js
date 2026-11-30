import mongoose from "mongoose"

/**
 * Dining Billing Account
 * A student's money for one semester, in two separate funds:
 * - instituteAmount: the semester mess fee (institute funds);
 * - hcuAmount: money paid directly to the Hostel Coordination Unit (pay per stay).
 * Both are admin-managed (add/deduct/set ops, each logged in `adjustments`
 * with its fund). Daily dining charges are NOT stored here: they are computed
 * on read. Balance = instituteAmount + hcuAmount - charges.
 * `allocatedAmount` is LEGACY (the single pot before the split); readers fall
 * back to it for instituteAmount until the migration copies it over.
 */
const DiningBillingAccountSchema = new mongoose.Schema(
  {
    billingPeriodId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "DiningBillingPeriod",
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
    },
    rollNumber: {
      type: String,
      trim: true,
      uppercase: true,
    },
    allocatedAmount: {
      type: Number,
      default: undefined,
    },
    instituteAmount: {
      type: Number,
      default: 0,
    },
    hcuAmount: {
      type: Number,
      default: 0,
    },
    adjustments: {
      type: [
        {
          fund: {
            type: String,
            enum: ["institute", "hcu"],
            default: "institute",
          },
          mode: {
            type: String,
            enum: ["add", "deduct", "set"],
            required: true,
          },
          // HCU payments: bank / UTR reference and the payment date (YYYY-MM-DD).
          reference: {
            type: String,
            trim: true,
            default: "",
          },
          paidOn: {
            type: String,
            default: null,
          },
          amount: {
            type: Number,
            required: true,
          },
          allocatedAfter: {
            type: Number,
            required: true,
          },
          note: {
            type: String,
            trim: true,
            default: "",
          },
          performedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
          },
          performedAt: {
            type: Date,
            default: Date.now,
          },
        },
      ],
      default: [],
    },
  },
  {
    timestamps: true,
  }
)

DiningBillingAccountSchema.index({ billingPeriodId: 1, studentUserId: 1 }, { unique: true })
DiningBillingAccountSchema.index({ billingPeriodId: 1, rollNumber: 1 })

DiningBillingAccountSchema.virtual("id").get(function () {
  return this._id
})

DiningBillingAccountSchema.set("toJSON", { virtuals: true })

const DiningBillingAccount = mongoose.model("DiningBillingAccount", DiningBillingAccountSchema)

export default DiningBillingAccount
