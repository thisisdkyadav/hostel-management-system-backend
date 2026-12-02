/**
 * FormResponse Model
 * ------------------
 * One student's answers to a Form. Answers carry a snapshot of the question
 * label/type and a readable `text`, so a response still reads correctly after
 * the form's questions or options are edited or removed. `student` is a
 * snapshot of who the student was (hostel, room, …) when they submitted.
 *
 * `singleKey` ("<formId>:<userId>") is set only for one-response-per-student
 * forms; its partial unique index stops a double submit from creating two.
 */

import mongoose from "mongoose"

const FileSchema = new mongoose.Schema(
  {
    fileRef: { type: String, required: true, trim: true },
    originalName: { type: String, trim: true, default: "" },
    contentType: { type: String, trim: true, default: "" },
    size: { type: Number, default: 0 },
  },
  { _id: false }
)

const AnswerSchema = new mongoose.Schema(
  {
    fieldId: { type: String, required: true },
    label: { type: String, default: "" },
    type: { type: String, default: "" },
    // string | number | string[] (option ids) — depends on the field type
    value: { type: mongoose.Schema.Types.Mixed, default: null },
    otherText: { type: String, default: undefined },
    files: { type: [FileSchema], default: undefined },
    // Human-readable answer (option labels, file names) at the time of answering.
    text: { type: String, default: "" },
  },
  { _id: false }
)

const ActivitySchema = new mongoose.Schema(
  {
    action: { type: String, required: true }, // submitted | edited | tag_added | tag_removed | note
    tagName: { type: String, default: undefined },
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    byName: { type: String, default: "" },
    at: { type: Date, default: Date.now },
  },
  { _id: false }
)

const formResponseSchema = new mongoose.Schema(
  {
    formId: { type: mongoose.Schema.Types.ObjectId, ref: "Form", required: true },
    number: { type: Number, required: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    student: {
      name: { type: String, default: "" },
      email: { type: String, default: "" },
      rollNumber: { type: String, default: "" },
      hostel: { type: String, default: "" },
      room: { type: String, default: "" },
      degree: { type: String, default: "" },
      department: { type: String, default: "" },
      batch: { type: String, default: "" },
      gender: { type: String, default: "" },
    },
    answers: { type: [AnswerSchema], default: [] },
    tagIds: { type: [mongoose.Schema.Types.ObjectId], default: [] },
    note: { type: String, default: "" },
    noteUpdatedAt: { type: Date, default: null },
    submittedAt: { type: Date, default: Date.now },
    editedAt: { type: Date, default: null },
    editCount: { type: Number, default: 0 },
    singleKey: { type: String, default: undefined },
    activity: { type: [ActivitySchema], default: [] },
  },
  { timestamps: true }
)

formResponseSchema.index({ formId: 1, number: -1 })
formResponseSchema.index({ formId: 1, userId: 1 })
formResponseSchema.index({ formId: 1, tagIds: 1 })
formResponseSchema.index({ userId: 1, submittedAt: -1 })
formResponseSchema.index(
  { singleKey: 1 },
  { unique: true, partialFilterExpression: { singleKey: { $type: "string" } } }
)

const FormResponse = mongoose.model("FormResponse", formResponseSchema)
export default FormResponse
