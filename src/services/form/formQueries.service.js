/**
 * Form Queries Service
 * --------------------
 * The single READ surface for the Student Affairs forms domain (Form +
 * FormResponse). Writes live in formOwner.service.js.
 */

import mongoose from "mongoose"
import { Form, FormResponse } from "../../models/index.js"

const toObjectId = (id) => (id instanceof mongoose.Types.ObjectId ? id : new mongoose.Types.ObjectId(String(id)))

export const formQueries = {
  // ---- Form ----
  /** Every form, newest first, without the heavy field list. */
  async listForms(filter = {}) {
    return Form.find(filter)
      .sort({ createdAt: -1 })
      .select("-fields.options -fields.description -fields.showIf -audience.rollNumbers")
      .populate("createdBy", "name email")
      .lean()
  },

  /** Published forms (student side picks the ones open to them). */
  async findPublishedForms() {
    return Form.find({ status: { $ne: "draft" } }).sort({ closesAt: 1, createdAt: -1 }).lean()
  },

  async findFormsByIds(ids) {
    return Form.find({ _id: { $in: ids } }).lean()
  },

  /** One form, hydrated (mutate-then-persist). */
  async findFormById(id) {
    return Form.findById(id)
  },

  async findFormByIdLean(id) {
    return Form.findById(id).populate("createdBy", "name email").populate("updatedBy", "name email").lean()
  },

  // ---- FormResponse ----
  /** Response count per form id -> Map(formId string -> count). */
  async countResponsesByForm(formIds) {
    const rows = await FormResponse.aggregate([
      { $match: { formId: { $in: formIds.map(toObjectId) } } },
      { $group: { _id: "$formId", count: { $sum: 1 } } },
    ])
    return new Map(rows.map((row) => [String(row._id), row.count]))
  },

  /** How many responses carry each tag, per form -> Map(formId -> { tagId: count }). */
  async tagCountsByForm(formIds) {
    const rows = await FormResponse.aggregate([
      { $match: { formId: { $in: formIds.map(toObjectId) } } },
      { $unwind: "$tagIds" },
      { $group: { _id: { formId: "$formId", tagId: "$tagIds" }, count: { $sum: 1 } } },
    ])
    const out = new Map()
    for (const row of rows) {
      const key = String(row._id.formId)
      if (!out.has(key)) out.set(key, {})
      out.get(key)[String(row._id.tagId)] = row.count
    }
    return out
  },

  async countResponses(filter = {}) {
    return FormResponse.countDocuments(filter)
  },

  /** A page of responses, lean, without the activity log. */
  async listResponses(filter, { sort = { number: -1 }, skip = 0, limit = 50 } = {}) {
    return FormResponse.find(filter).sort(sort).skip(skip).limit(limit).select("-activity").lean()
  },

  /** Every response of a form (export / summary), lean, without the activity log. */
  async findAllResponses(formId) {
    return FormResponse.find({ formId }).sort({ number: 1 }).select("-activity").lean()
  },

  async findResponseLean(formId, responseId) {
    return FormResponse.findOne({ _id: responseId, formId }).lean()
  },

  /** One response, hydrated (student edit). */
  async findResponseById(responseId) {
    return FormResponse.findById(responseId)
  },

  /** The ids of every response matching a filter (bulk tagging by filter). */
  async findResponseIds(filter) {
    const rows = await FormResponse.find(filter).select("_id").lean()
    return rows.map((row) => row._id)
  },

  /** A student's responses, optionally limited to some forms, newest first. */
  async findResponsesByUser(userId, formIds = null) {
    const filter = { userId }
    if (formIds) filter.formId = { $in: formIds }
    return FormResponse.find(filter).sort({ submittedAt: -1 }).select("-activity -note").lean()
  },

  async distinctRespondentIds(formId) {
    return FormResponse.distinct("userId", { formId })
  },

  async tagCounts(formId) {
    const rows = await FormResponse.aggregate([
      { $match: { formId: toObjectId(formId) } },
      { $unwind: "$tagIds" },
      { $group: { _id: "$tagIds", count: { $sum: 1 } } },
    ])
    return Object.fromEntries(rows.map((row) => [String(row._id), row.count]))
  },
}

export default formQueries
