/**
 * Form Model
 * ----------
 * A Student Affairs form, built like a Google Form: an ordered list of fields
 * (questions and section headers), an active window (opensAt..closesAt), who
 * may answer it (audience), and the form's own tags that admins put on
 * responses to track them (Submitted / In Process / Approved by default).
 *
 * Responses live in FormResponse. Field ids are short strings made by the
 * builder; answers refer to them, so a field keeps its id across edits.
 */

import mongoose from "mongoose"

export const FORM_STATUS = {
  DRAFT: "draft",
  PUBLISHED: "published",
  CLOSED: "closed",
}

export const FORM_FIELD_TYPES = [
  "section",
  "short_text",
  "long_text",
  "number",
  "email",
  "phone",
  "date",
  "time",
  "single_choice",
  "multi_choice",
  "dropdown",
  "scale",
  "file",
]

export const FORM_FILE_KINDS = ["image", "pdf", "document"]

export const FORM_TAG_COLORS = ["blue", "amber", "green", "red", "violet", "pink", "teal", "gray"]

const OptionSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    label: { type: String, trim: true, default: "" },
  },
  { _id: false }
)

const FieldSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, trim: true },
    type: { type: String, enum: FORM_FIELD_TYPES, required: true },
    label: { type: String, trim: true, default: "" },
    description: { type: String, trim: true, default: "" },
    required: { type: Boolean, default: false },
    // Choice fields
    options: { type: [OptionSchema], default: undefined },
    allowOther: { type: Boolean, default: undefined },
    minSelections: { type: Number, default: undefined },
    maxSelections: { type: Number, default: undefined },
    // Text fields
    minLength: { type: Number, default: undefined },
    maxLength: { type: Number, default: undefined },
    placeholder: { type: String, trim: true, default: undefined },
    // Number fields
    min: { type: Number, default: undefined },
    max: { type: Number, default: undefined },
    integerOnly: { type: Boolean, default: undefined },
    // Linear scale
    scaleMin: { type: Number, default: undefined },
    scaleMax: { type: Number, default: undefined },
    minLabel: { type: String, trim: true, default: undefined },
    maxLabel: { type: String, trim: true, default: undefined },
    // File upload
    fileKinds: { type: [String], enum: FORM_FILE_KINDS, default: undefined },
    maxFiles: { type: Number, default: undefined },
    maxSizeMb: { type: Number, default: undefined },
    // Show this field only when an earlier choice field has one of these options.
    showIf: {
      type: new mongoose.Schema(
        {
          fieldId: { type: String, required: true },
          optionIds: { type: [String], default: [] },
        },
        { _id: false }
      ),
      default: undefined,
    },
    // Admin responses table: show this answer as a column.
    showInTable: { type: Boolean, default: false },
  },
  { _id: false }
)

const TagSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  color: { type: String, enum: FORM_TAG_COLORS, default: "gray" },
  // Put on every new response automatically.
  applyOnSubmit: { type: Boolean, default: false },
  // Students see this tag on their own response (e.g. "Approved").
  visibleToStudent: { type: Boolean, default: false },
})

const formSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: "" },
    status: { type: String, enum: Object.values(FORM_STATUS), default: FORM_STATUS.DRAFT },
    opensAt: { type: Date, default: null },
    closesAt: { type: Date, default: null },
    fields: { type: [FieldSchema], default: [] },
    tags: { type: [TagSchema], default: [] },
    settings: {
      oneResponsePerStudent: { type: Boolean, default: true },
      allowEdit: { type: Boolean, default: false },
      maxResponses: { type: Number, default: null },
      confirmationMessage: { type: String, trim: true, default: "" },
    },
    // Empty lists = no restriction. Lists combine with AND; values in one list with OR.
    audience: {
      hostelIds: { type: [mongoose.Schema.Types.ObjectId], ref: "Hostel", default: [] },
      degrees: { type: [String], default: [] },
      departments: { type: [String], default: [] },
      batches: { type: [String], default: [] },
      genders: { type: [String], default: [] },
      rollNumbers: { type: [String], default: [] },
    },
    // Last response number handed out (responses are numbered #1, #2, … per form).
    responseSeq: { type: Number, default: 0 },
    publishedAt: { type: Date, default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
)

formSchema.index({ status: 1, createdAt: -1 })

const Form = mongoose.model("Form", formSchema)
export default Form
