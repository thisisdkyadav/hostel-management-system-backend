/**
 * Student Affairs forms — admin side: build forms, manage their tags, review
 * and tag responses, summaries, exports and who has not answered yet.
 */

import { success, created, notFound, badRequest, conflict } from "../../../../services/base/index.js"
import { formOwner } from "../../../../services/form/formOwner.service.js"
import { formQueries } from "../../../../services/form/formQueries.service.js"
import { studentProfileQueries } from "../../../../services/student/studentProfileQueries.service.js"
import { hostelQueries } from "../../../../services/hostel/hostelQueries.service.js"
import { CHOICE_TYPES, DEFAULT_TAGS, FORM_STATE, FORM_STATUS, LIMITS, OTHER_OPTION_ID } from "./forms.constants.js"
import { audienceMatcher, formState, isAudienceRestricted, normalizeFields, studentSnapshot } from "./forms.helpers.js"

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
import { userQueries } from "../../../../services/user/userQueries.service.js"

// The session user carries no name, so look it up once per user (activity log shows it).
const nameCache = new Map()
const actorName = async (user) => {
  if (user?.name) return user.name
  const key = String(user?._id || "")
  if (!key) return ""
  if (!nameCache.has(key)) {
    const found = await userQueries.findUserById(key, { select: "name", lean: true }).catch(() => null)
    if (nameCache.size > 500) nameCache.clear()
    nameCache.set(key, found?.name || "")
  }
  return nameCache.get(key)
}
const activityBy = async (user, action, extra = {}) => ({ action, by: user?._id, byName: await actorName(user), at: new Date(), ...extra })
const toPlain = (doc) => (doc?.toObject ? doc.toObject() : doc)

/** Mongo filter for a form's responses from the table's filter controls. */
export const buildResponseFilter = (formId, { search, tagId, withoutTagId } = {}) => {
  const filter = { formId }
  const and = []
  const term = String(search || "").trim()
  if (term) {
    const numberMatch = term.match(/^#?(\d{1,7})$/)
    const regex = new RegExp(escapeRegex(term), "i")
    const or = [{ "student.name": regex }, { "student.rollNumber": regex }, { "student.email": regex }, { "student.hostel": regex }]
    if (numberMatch) or.push({ number: Number(numberMatch[1]) })
    and.push({ $or: or })
  }
  if (tagId === "none") and.push({ tagIds: { $size: 0 } })
  else if (tagId) and.push({ tagIds: tagId })
  if (withoutTagId) and.push({ tagIds: { $ne: withoutTagId } })
  if (and.length) filter.$and = and
  return filter
}

const SORTS = {
  newest: { number: -1 },
  oldest: { number: 1 },
  name: { "student.name": 1, number: 1 },
  roll: { "student.rollNumber": 1, number: 1 },
}

const withStats = (form, counts, tagCounts) => {
  const responseCount = counts.get(String(form._id)) || 0
  return {
    ...form,
    responseCount,
    tagCounts: tagCounts.get(String(form._id)) || {},
    state: formState(form, responseCount),
    fieldCount: Array.isArray(form.fields) ? form.fields.filter((f) => f.type !== "section").length : undefined,
  }
}

class FormsService {
  // ---------------------------------------------------------------- forms
  async listForms() {
    const forms = await formQueries.listForms()
    const ids = forms.map((form) => form._id)
    const [counts, tagCounts] = await Promise.all([formQueries.countResponsesByForm(ids), formQueries.tagCountsByForm(ids)])
    return success({ forms: forms.map((form) => withStats(form, counts, tagCounts)) })
  }

  async createForm(body, user) {
    const form = await formOwner.createForm({
      title: body.title,
      description: body.description || "",
      tags: DEFAULT_TAGS,
      fields: [{ id: "q1", type: "short_text", label: "Untitled question", required: false }],
      createdBy: user._id,
      updatedBy: user._id,
    })
    return created({ form: toPlain(form) }, "Form created")
  }

  async getForm(id) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const [counts, tagCounts] = await Promise.all([formQueries.countResponsesByForm([form._id]), formQueries.tagCountsByForm([form._id])])
    return success({ form: withStats(form, counts, tagCounts) })
  }

  async updateForm(id, body, user) {
    const form = await formQueries.findFormById(id)
    if (!form) return notFound("Form")

    if (body.fields) {
      const { fields, error } = normalizeFields(body.fields)
      if (error) return badRequest(error)
      form.fields = fields
    }
    for (const key of ["title", "description", "opensAt", "closesAt"]) {
      if (body[key] !== undefined) form[key] = body[key]
    }
    if (body.settings) form.settings = { ...toPlain(form.settings), ...body.settings }
    if (body.audience) {
      form.audience = {
        ...body.audience,
        rollNumbers: [...new Set(body.audience.rollNumbers.map((roll) => roll.trim().toUpperCase()).filter(Boolean))],
      }
    }
    if (form.opensAt && form.closesAt && new Date(form.closesAt) <= new Date(form.opensAt)) {
      return badRequest("The closing time must be after the opening time")
    }

    if (body.status && body.status !== form.status) {
      if (body.status === FORM_STATUS.PUBLISHED) {
        if (!form.fields.some((field) => field.type !== "section")) return badRequest("Add at least one question before publishing")
        if (!form.publishedAt) form.publishedAt = new Date()
      }
      form.status = body.status
    }

    form.updatedBy = user._id
    await formOwner.persistForm(form)
    return this.getForm(id)
  }

  async duplicateForm(id, user) {
    const source = await formQueries.findFormByIdLean(id)
    if (!source) return notFound("Form")
    const form = await formOwner.createForm({
      title: `Copy of ${source.title}`.slice(0, 200),
      description: source.description,
      fields: source.fields,
      tags: (source.tags || []).map(({ _id, ...tag }) => tag),
      settings: source.settings,
      audience: source.audience,
      createdBy: user._id,
      updatedBy: user._id,
    })
    return created({ form: toPlain(form) }, "Form copied as a draft")
  }

  async deleteForm(id) {
    const form = await formOwner.deleteFormById(id)
    if (!form) return notFound("Form")
    const removed = await formOwner.deleteResponsesOfForm(id)
    return success({ deletedResponses: removed.deletedCount || 0 }, 200, "Form deleted")
  }

  /** Choices for the audience picker. */
  async audienceOptions() {
    const active = { status: "Active" }
    const [hostels, degrees, departments, batches] = await Promise.all([
      hostelQueries.findNonArchivedHostelsSorted(),
      studentProfileQueries.distinctField("degree", active),
      studentProfileQueries.distinctField("department", active),
      studentProfileQueries.distinctField("batch", active),
    ])
    const clean = (list) => [...new Set(list.map((v) => String(v || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    return success({
      hostels: hostels.map((hostel) => ({ _id: hostel._id, name: hostel.name })),
      degrees: clean(degrees),
      departments: clean(departments),
      batches: clean(batches),
      genders: ["Male", "Female", "Other"],
    })
  }

  // ----------------------------------------------------------------- tags
  async addTag(id, body, user) {
    const form = await formQueries.findFormById(id)
    if (!form) return notFound("Form")
    if (form.tags.length >= LIMITS.tags) return badRequest(`A form can have at most ${LIMITS.tags} tags`)
    if (form.tags.some((tag) => tag.name.toLowerCase() === body.name.toLowerCase())) return conflict("This form already has a tag with that name")
    form.tags.push({ name: body.name, color: body.color || "gray", applyOnSubmit: Boolean(body.applyOnSubmit), visibleToStudent: Boolean(body.visibleToStudent) })
    form.updatedBy = user._id
    await formOwner.persistForm(form)
    return success({ tags: toPlain(form).tags }, 201, "Tag added")
  }

  async updateTag(id, tagId, body, user) {
    const form = await formQueries.findFormById(id)
    if (!form) return notFound("Form")
    const tag = form.tags.id(tagId)
    if (!tag) return notFound("Tag")
    if (body.name && form.tags.some((other) => String(other._id) !== String(tagId) && other.name.toLowerCase() === body.name.toLowerCase())) {
      return conflict("This form already has a tag with that name")
    }
    for (const key of ["name", "color", "applyOnSubmit", "visibleToStudent"]) if (body[key] !== undefined) tag[key] = body[key]
    form.updatedBy = user._id
    await formOwner.persistForm(form)
    return success({ tags: toPlain(form).tags }, 200, "Tag updated")
  }

  async deleteTag(id, tagId, user) {
    const form = await formQueries.findFormById(id)
    if (!form) return notFound("Form")
    const tag = form.tags.id(tagId)
    if (!tag) return notFound("Tag")
    tag.deleteOne()
    form.updatedBy = user._id
    await formOwner.persistForm(form)
    await formOwner.pullTagFromForm(form._id, tagId)
    return success({ tags: toPlain(form).tags }, 200, "Tag deleted")
  }

  // ------------------------------------------------------------ responses
  async listResponses(id, query) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const filter = buildResponseFilter(form._id, query)
    const page = query.page || 1
    const limit = query.limit || 25
    const [items, total, totalAll, tagCounts, untagged] = await Promise.all([
      formQueries.listResponses(filter, { sort: SORTS[query.sort] || SORTS.newest, skip: (page - 1) * limit, limit }),
      formQueries.countResponses(filter),
      formQueries.countResponses({ formId: form._id }),
      formQueries.tagCounts(form._id),
      formQueries.countResponses({ formId: form._id, tagIds: { $size: 0 } }),
    ])
    return success({
      items,
      pagination: { page, limit, total, totalPages: Math.max(Math.ceil(total / limit), 1) },
      totalAll,
      tagCounts,
      untagged,
    })
  }

  async getResponse(id, responseId) {
    const response = await formQueries.findResponseLean(id, responseId)
    if (!response) return notFound("Response")
    return success({ response })
  }

  async toggleTag(id, responseId, { tagId, on }, user) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const tag = (form.tags || []).find((t) => String(t._id) === String(tagId))
    if (!tag) return notFound("Tag")
    await formOwner.setTagOnResponses(form._id, [responseId], tag._id, on, await activityBy(user, on ? "tag_added" : "tag_removed", { tagName: tag.name }))
    const response = await formQueries.findResponseLean(id, responseId)
    if (!response) return notFound("Response")
    return success({ response })
  }

  async bulkTag(id, body, user) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const tag = (form.tags || []).find((t) => String(t._id) === String(body.tagId))
    if (!tag) return notFound("Tag")
    const ids = body.responseIds || (await formQueries.findResponseIds(buildResponseFilter(form._id, body.filter)))
    const changed = await formOwner.setTagOnResponses(form._id, ids, tag._id, body.on, await activityBy(user, body.on ? "tag_added" : "tag_removed", { tagName: tag.name }))
    const verb = body.on ? "Tagged" : "Removed the tag from"
    return success({ changed }, 200, `${verb} ${changed} response${changed === 1 ? "" : "s"}`)
  }

  async setNote(id, responseId, note, user) {
    const response = await formOwner.updateResponseNote(id, responseId, note, await activityBy(user, "note"))
    if (!response) return notFound("Response")
    return success({ response }, 200, "Note saved")
  }

  async deleteResponse(id, responseId) {
    const response = await formOwner.deleteResponse(id, responseId)
    if (!response) return notFound("Response")
    return success(null, 200, "Response deleted")
  }

  /** Every response, for the CSV export (built in the browser). */
  async exportResponses(id) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const responses = await formQueries.findAllResponses(form._id)
    return success({ form: { _id: form._id, title: form.title, fields: form.fields, tags: form.tags }, responses })
  }

  /** Per-question charts and counts, like Google Forms' summary tab. */
  async summary(id) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const responses = await formQueries.findAllResponses(form._id)

    const byDay = {}
    for (const response of responses) {
      const day = new Date(response.submittedAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" })
      byDay[day] = (byDay[day] || 0) + 1
    }

    const answersFor = (fieldId) => responses.map((r) => r.answers.find((a) => a.fieldId === fieldId)).filter(Boolean)
    const questions = form.fields
      .filter((field) => field.type !== "section")
      .map((field) => {
        const answers = answersFor(field.id)
        const base = { fieldId: field.id, label: field.label, type: field.type, answered: answers.length }
        if (CHOICE_TYPES.has(field.type)) {
          const counts = Object.fromEntries(field.options.map((o) => [o.id, 0]))
          let other = 0
          const otherTexts = []
          for (const answer of answers) {
            const picked = Array.isArray(answer.value) ? answer.value : [answer.value]
            for (const optionId of picked) {
              if (optionId === OTHER_OPTION_ID) {
                other += 1
                if (answer.otherText) otherTexts.push(answer.otherText)
              } else if (counts[optionId] !== undefined) counts[optionId] += 1
            }
          }
          return {
            ...base,
            options: [
              ...field.options.map((o) => ({ id: o.id, label: o.label, count: counts[o.id] })),
              ...(field.allowOther || other ? [{ id: OTHER_OPTION_ID, label: "Other", count: other }] : []),
            ],
            otherTexts: otherTexts.slice(-20),
          }
        }
        if (field.type === "scale" || field.type === "number") {
          const values = answers.map((a) => Number(a.value)).filter(Number.isFinite)
          const sum = values.reduce((acc, v) => acc + v, 0)
          const stats = {
            average: values.length ? sum / values.length : null,
            min: values.length ? Math.min(...values) : null,
            max: values.length ? Math.max(...values) : null,
            sum,
          }
          if (field.type === "scale") {
            const distribution = []
            for (let v = field.scaleMin; v <= field.scaleMax; v += 1) distribution.push({ value: v, count: values.filter((x) => x === v).length })
            return { ...base, ...stats, distribution, minLabel: field.minLabel, maxLabel: field.maxLabel }
          }
          return { ...base, ...stats }
        }
        if (field.type === "file") {
          return { ...base, fileCount: answers.reduce((acc, a) => acc + (a.files?.length || 0), 0) }
        }
        return { ...base, latest: answers.slice(-15).reverse().map((a) => a.text) }
      })

    return success({
      total: responses.length,
      byDay: Object.entries(byDay)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([day, count]) => ({ day, count })),
      questions,
    })
  }

  /** Who the form is for, and who among them has not answered yet. */
  async audienceStatus(id) {
    const form = await formQueries.findFormByIdLean(id)
    if (!form) return notFound("Form")
    const rolls = form.audience?.rollNumbers || []
    const profiles = await studentProfileQueries.findFormAudienceProfiles(rolls.length ? { status: "Active", rollNumber: { $in: rolls } } : { status: "Active" })
    const matches = audienceMatcher(form.audience)
    const eligible = profiles.filter(matches)
    const responded = new Set((await formQueries.distinctRespondentIds(form._id)).map(String))
    const pending = eligible
      .filter((profile) => !responded.has(String(profile.userId?._id)))
      .map((profile) => studentSnapshot(profile))
      .sort((a, b) => a.rollNumber.localeCompare(b.rollNumber, undefined, { numeric: true }))
    const answered = eligible.length - pending.length
    return success({
      restricted: isAudienceRestricted(form.audience),
      eligible: eligible.length,
      answered,
      pendingCount: pending.length,
      pending,
      state: formState(form, responded.size),
      isOpen: formState(form, responded.size) === FORM_STATE.OPEN,
    })
  }
}

export const formsService = new FormsService()
export default formsService
