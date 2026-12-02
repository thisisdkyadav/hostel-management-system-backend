/**
 * Student Affairs forms — student side: the forms open to a student, filling
 * them in (with file uploads), and editing a response while that is allowed.
 * Internal tags and notes never leave the admin side, except tags an admin
 * marked "visible to student".
 */

import { success, created, notFound, badRequest, conflict, forbidden } from "../../../../services/base/index.js"
import { formOwner } from "../../../../services/form/formOwner.service.js"
import { formQueries } from "../../../../services/form/formQueries.service.js"
import { studentProfileQueries } from "../../../../services/student/studentProfileQueries.service.js"
import { storageClient } from "../../../../services/storage/storage.client.js"
import { logger } from "../../../../services/base/Logger.js"
import { FORM_STATE, FORM_UPLOAD_POLICY, FORM_UPLOAD_POLICY_KEY } from "./forms.constants.js"
import { audienceMatcher, fileKindOf, formState, studentSnapshot, validateAnswers } from "./forms.helpers.js"

const MB = 1024 * 1024
const KIND_LABELS = { image: "images", pdf: "PDFs", document: "Word/Excel/PowerPoint files" }

const uploadHint = (userId, formId) => `${userId}:form:${formId}`

/** The parts of a form a student may see. */
const publicForm = (form) => ({
  _id: form._id,
  title: form.title,
  description: form.description,
  opensAt: form.opensAt,
  closesAt: form.closesAt,
  fields: form.fields,
  settings: {
    oneResponsePerStudent: form.settings?.oneResponsePerStudent !== false,
    allowEdit: Boolean(form.settings?.allowEdit),
    confirmationMessage: form.settings?.confirmationMessage || "",
  },
})

/** A student's own response, with only the tags they are allowed to see. */
const ownResponse = (response, form, { withAnswers = true } = {}) => {
  const visible = new Map((form.tags || []).filter((t) => t.visibleToStudent).map((t) => [String(t._id), t]))
  return {
    _id: response._id,
    number: response.number,
    submittedAt: response.submittedAt,
    editedAt: response.editedAt,
    tags: (response.tagIds || []).map(String).filter((id) => visible.has(id)).map((id) => ({ _id: id, name: visible.get(id).name, color: visible.get(id).color })),
    ...(withAnswers ? { answers: response.answers } : {}),
  }
}

class FormsStudentService {
  async _profile(user) {
    const [profile] = await studentProfileQueries.findFormAudienceProfiles({ userId: user._id })
    return profile || null
  }

  async _countFor(form) {
    return Number(form.settings?.maxResponses) > 0 ? formQueries.countResponses({ formId: form._id }) : 0
  }

  /** Form + access facts for one student. */
  async _load(user, formId) {
    const form = await formQueries.findFormByIdLean(formId)
    if (!form || form.status === "draft") return { error: notFound("Form") }
    const [profile, mine, count] = await Promise.all([this._profile(user), formQueries.findResponsesByUser(user._id, [form._id]), this._countFor(form)])
    const eligible = audienceMatcher(form.audience)(profile)
    if (!eligible && !mine.length) return { error: forbidden("This form is not open to you") }
    const state = formState(form, count)
    const single = form.settings?.oneResponsePerStudent !== false
    const canRespond = eligible && state === FORM_STATE.OPEN && !(single && mine.length)
    const canEdit = eligible && Boolean(form.settings?.allowEdit) && [FORM_STATE.OPEN, FORM_STATE.FULL].includes(state)
    return { form, profile, mine, state, eligible, canRespond, canEdit }
  }

  /** Forms on the student's Forms page: open/upcoming ones for them, plus any they answered. */
  async myForms(user) {
    const [forms, profile, responses] = await Promise.all([formQueries.findPublishedForms(), this._profile(user), formQueries.findResponsesByUser(user._id)])
    const capped = forms.filter((form) => Number(form.settings?.maxResponses) > 0)
    const counts = capped.length ? await formQueries.countResponsesByForm(capped.map((f) => f._id)) : new Map()
    const mineByForm = new Map()
    for (const response of responses) {
      const key = String(response.formId)
      if (!mineByForm.has(key)) mineByForm.set(key, [])
      mineByForm.get(key).push(response)
    }

    const items = []
    for (const form of forms) {
      const mine = mineByForm.get(String(form._id)) || []
      const eligible = audienceMatcher(form.audience)(profile)
      const state = formState(form, counts.get(String(form._id)) || 0)
      const listed = mine.length > 0 || (eligible && [FORM_STATE.OPEN, FORM_STATE.SCHEDULED, FORM_STATE.FULL].includes(state))
      if (!listed) continue
      const single = form.settings?.oneResponsePerStudent !== false
      items.push({
        _id: form._id,
        title: form.title,
        description: form.description,
        opensAt: form.opensAt,
        closesAt: form.closesAt,
        state,
        questionCount: form.fields.filter((f) => f.type !== "section").length,
        canRespond: eligible && state === FORM_STATE.OPEN && !(single && mine.length),
        canEdit: eligible && Boolean(form.settings?.allowEdit) && [FORM_STATE.OPEN, FORM_STATE.FULL].includes(state),
        responses: mine.map((response) => ownResponse(response, form, { withAnswers: false })),
      })
    }
    return success({ forms: items })
  }

  async getMyForm(user, formId) {
    const loaded = await this._load(user, formId)
    if (loaded.error) return loaded.error
    const { form, mine, state, canRespond, canEdit } = loaded
    return success({
      form: publicForm(form),
      state,
      canRespond,
      canEdit,
      responses: mine.map((response) => ownResponse(response, form)),
    })
  }

  /** Every uploaded file must be this student's upload for this form, of an allowed kind. */
  async _checkFiles(user, form, fileRefs) {
    const hint = uploadHint(user._id, form._id)
    const checks = await Promise.all(
      fileRefs.map(async ({ fileRef, kinds }) => {
        try {
          const meta = await storageClient.getMetadata(fileRef)
          const kind = fileKindOf(meta.contentType)
          return meta.policy === FORM_UPLOAD_POLICY_KEY && String(meta.actorId) === String(user._id) && meta.entityHint === hint && kinds.includes(kind)
        } catch (err) {
          logger.warn("Form upload check failed", { fileRef, message: err?.message })
          return false
        }
      })
    )
    return checks.every(Boolean)
  }

  async _validate(user, form, body) {
    const { answers, errors, fileRefs } = validateAnswers(form.fields, body.answers)
    if (errors.length) return { error: { ...badRequest(errors[0].message), errors } }
    if (fileRefs.length && !(await this._checkFiles(user, form, fileRefs))) {
      return { error: badRequest("One of the uploaded files is missing or not allowed. Please upload it again.") }
    }
    return { answers }
  }

  async submit(user, formId, body) {
    const loaded = await this._load(user, formId)
    if (loaded.error) return loaded.error
    const { form, profile, mine, state, eligible } = loaded
    if (!eligible) return forbidden("This form is not open to you")
    if (state !== FORM_STATE.OPEN) return badRequest(state === FORM_STATE.FULL ? "This form has reached its response limit" : "This form is not accepting responses")
    const single = form.settings?.oneResponsePerStudent !== false
    if (single && mine.length) return conflict("You have already answered this form")

    const { answers, error } = await this._validate(user, form, body)
    if (error) return error

    const number = await formOwner.nextResponseNumber(form._id)
    try {
      const response = await formOwner.createResponse({
        formId: form._id,
        number,
        userId: user._id,
        student: studentSnapshot(profile, user),
        answers,
        tagIds: (form.tags || []).filter((tag) => tag.applyOnSubmit).map((tag) => tag._id),
        submittedAt: new Date(),
        singleKey: single ? `${form._id}:${user._id}` : undefined,
        activity: [{ action: "submitted", by: user._id, byName: profile?.userId?.name || user.name || "", at: new Date() }],
      })
      return created({ response: ownResponse(response.toObject(), form), confirmationMessage: form.settings?.confirmationMessage || "" }, "Response submitted")
    } catch (err) {
      if (err?.code === 11000) return conflict("You have already answered this form")
      throw err
    }
  }

  async edit(user, formId, responseId, body) {
    const loaded = await this._load(user, formId)
    if (loaded.error) return loaded.error
    const { form, profile, canEdit } = loaded
    if (!canEdit) return badRequest("This response can no longer be changed")
    const response = await formQueries.findResponseById(responseId)
    if (!response || String(response.formId) !== String(form._id) || String(response.userId) !== String(user._id)) return notFound("Response")

    const { answers, error } = await this._validate(user, form, body)
    if (error) return error

    response.answers = answers
    response.student = studentSnapshot(profile, user)
    response.editedAt = new Date()
    response.editCount = (response.editCount || 0) + 1
    response.activity.push({ action: "edited", by: user._id, byName: profile?.userId?.name || user.name || "", at: new Date() })
    if (response.activity.length > 200) response.activity = response.activity.slice(-200)
    await formOwner.persistResponse(response)
    return success({ response: ownResponse(response.toObject(), form), confirmationMessage: form.settings?.confirmationMessage || "" }, 200, "Response updated")
  }

  /** Upload one file for a file question; the answer refers to it on submit. */
  async uploadFile(user, formId, fieldId, file) {
    if (!file?.buffer) return badRequest("No file uploaded")
    const loaded = await this._load(user, formId)
    if (loaded.error) return loaded.error
    const { form, canRespond, canEdit } = loaded
    if (!canRespond && !canEdit) return badRequest("This form is not accepting responses")
    const field = form.fields.find((f) => f.id === fieldId && f.type === "file")
    if (!field) return badRequest("This question does not take files")

    const kind = fileKindOf(file.mimetype, file.originalname)
    if (!kind || !field.fileKinds.includes(kind)) {
      return badRequest(`Only ${field.fileKinds.map((k) => KIND_LABELS[k]).join(", ")} are allowed here`)
    }
    if (file.size > field.maxSizeMb * MB) return badRequest(`Files must be ${field.maxSizeMb} MB or smaller`)

    try {
      const payload = await storageClient.upload({
        file,
        policy: FORM_UPLOAD_POLICY,
        actorId: user._id,
        actorRole: user.role,
        entityHint: uploadHint(user._id, form._id),
        sourceService: "hms-backend",
      })
      return success({
        fileRef: payload.file_ref || payload.fileRef,
        originalName: payload.original_name || payload.originalName || file.originalname,
        contentType: payload.content_type || payload.contentType || file.mimetype,
        size: payload.size ?? file.size,
      })
    } catch (err) {
      const message = String(err?.message || "")
      if (/not allowed/i.test(message)) return badRequest("This file type is not allowed")
      logger.error("Form file upload failed", { formId, fieldId, message })
      return { success: false, statusCode: 502, message: "Could not upload the file. Please try again." }
    }
  }
}

export const formsStudentService = new FormsStudentService()
export default formsStudentService
