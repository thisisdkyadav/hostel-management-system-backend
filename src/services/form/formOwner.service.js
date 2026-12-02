/**
 * Form Owner Service
 * ------------------
 * The single owner of all WRITES to the Student Affairs forms domain:
 * Form (definition, tags, settings) and FormResponse (answers, tags, notes).
 * App services mutate hydrated forms and persist through here; response tag
 * and note changes are atomic updates so two admins tagging at once never
 * overwrite each other.
 */

import { Form, FormResponse } from "../../models/index.js"

const ACTIVITY_KEEP = -200

export const formOwner = {
  // ---- Form ----
  async createForm(data) {
    return Form.create(data)
  },

  async persistForm(form) {
    await form.save()
    return form
  },

  async deleteFormById(id) {
    return Form.findByIdAndDelete(id)
  },

  /** Hand out the next response number for a form (#1, #2, …). */
  async nextResponseNumber(formId) {
    const form = await Form.findByIdAndUpdate(formId, { $inc: { responseSeq: 1 } }, { new: true, projection: { responseSeq: 1 } }).lean()
    return form?.responseSeq ?? null
  },

  // ---- FormResponse ----
  async createResponse(data) {
    return FormResponse.create(data)
  },

  async persistResponse(response) {
    await response.save()
    return response
  },

  /**
   * Put a tag on (on=true) or take it off one or more responses of a form.
   * Only responses whose tag state actually changes are touched, and each
   * gets an activity entry. Returns the number changed.
   */
  async setTagOnResponses(formId, responseIds, tagId, on, activity) {
    const filter = {
      formId,
      _id: { $in: responseIds },
      tagIds: on ? { $ne: tagId } : tagId,
    }
    const update = {
      [on ? "$addToSet" : "$pull"]: { tagIds: tagId },
      $push: { activity: { $each: [activity], $slice: ACTIVITY_KEEP } },
    }
    const result = await FormResponse.updateMany(filter, update)
    return result.modifiedCount || 0
  },

  async updateResponseNote(formId, responseId, note, activity) {
    return FormResponse.findOneAndUpdate(
      { _id: responseId, formId },
      {
        $set: { note, noteUpdatedAt: new Date() },
        $push: { activity: { $each: [activity], $slice: ACTIVITY_KEEP } },
      },
      { new: true }
    ).lean()
  },

  /** A deleted tag comes off every response of the form. */
  async pullTagFromForm(formId, tagId) {
    return FormResponse.updateMany({ formId, tagIds: tagId }, { $pull: { tagIds: tagId } })
  },

  async deleteResponse(formId, responseId) {
    return FormResponse.findOneAndDelete({ _id: responseId, formId })
  },

  async deleteResponsesOfForm(formId) {
    return FormResponse.deleteMany({ formId })
  },
}

export default formOwner
