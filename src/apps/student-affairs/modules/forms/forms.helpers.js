/**
 * Pure helpers shared by the admin and student sides of Student Affairs forms:
 * the derived form state, audience matching, the submitter snapshot, form
 * definition cleanup, and answer validation. No database access here.
 */

import {
  CHOICE_TYPES,
  FILE_KIND_EXTENSIONS,
  FILE_KIND_TYPES,
  FORM_STATE,
  FORM_STATUS,
  LIMITS,
  OTHER_OPTION_ID,
  TEXT_TYPES,
} from "./forms.constants.js"

const str = (value) => (value === undefined || value === null ? "" : String(value))
const idStr = (value) => str(value?._id ?? value)

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/** draft | scheduled | open | full | ended | closed */
export const formState = (form, responseCount = 0, now = new Date()) => {
  if (form.status === FORM_STATUS.DRAFT) return FORM_STATE.DRAFT
  if (form.status === FORM_STATUS.CLOSED) return FORM_STATE.CLOSED
  if (form.opensAt && new Date(form.opensAt) > now) return FORM_STATE.SCHEDULED
  if (form.closesAt && new Date(form.closesAt) <= now) return FORM_STATE.ENDED
  const cap = Number(form.settings?.maxResponses) || 0
  if (cap > 0 && responseCount >= cap) return FORM_STATE.FULL
  return FORM_STATE.OPEN
}

// ---------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------

const lowerSet = (list) => new Set((list || []).map((v) => str(v).trim().toLowerCase()).filter(Boolean))

/** Build a matcher for a form's audience; call it with a lean audience profile. */
export const audienceMatcher = (audience = {}) => {
  const hostels = new Set((audience.hostelIds || []).map(idStr))
  const degrees = lowerSet(audience.degrees)
  const departments = lowerSet(audience.departments)
  const batches = lowerSet(audience.batches)
  const genders = lowerSet(audience.genders)
  const rolls = new Set((audience.rollNumbers || []).map((r) => str(r).trim().toUpperCase()).filter(Boolean))
  const has = (set, value) => set.size === 0 || set.has(str(value).trim().toLowerCase())

  return (profile) => {
    if (!profile || profile.status !== "Active") return false
    if (rolls.size && !rolls.has(str(profile.rollNumber).toUpperCase())) return false
    if (hostels.size && !hostels.has(idStr(profile.currentRoomAllocation?.hostelId))) return false
    return has(degrees, profile.degree) && has(departments, profile.department) && has(batches, profile.batch) && has(genders, profile.gender)
  }
}

export const isAudienceRestricted = (audience = {}) =>
  ["hostelIds", "degrees", "departments", "batches", "genders", "rollNumbers"].some((key) => (audience[key] || []).length > 0)

/** What we keep about the student on their response. */
export const studentSnapshot = (profile, user) => {
  const allocation = profile?.currentRoomAllocation
  const hostel = allocation?.hostelId
  const room = allocation?.roomId
  let roomText = ""
  if (room?.roomNumber) {
    const unit = room.unitId?.unitNumber
    roomText = unit ? `${unit}-${room.roomNumber}` : room.roomNumber
    if (allocation.bedNumber !== undefined && allocation.bedNumber !== null) roomText += `-${allocation.bedNumber}`
  }
  return {
    name: str(profile?.userId?.name || user?.name),
    email: str(profile?.userId?.email || user?.email),
    rollNumber: str(profile?.rollNumber),
    hostel: str(hostel?.name),
    room: roomText,
    degree: str(profile?.degree),
    department: str(profile?.department),
    batch: str(profile?.batch),
    gender: str(profile?.gender),
  }
}

// ---------------------------------------------------------------------------
// Form definition cleanup (admin save)
// ---------------------------------------------------------------------------

const clampInt = (value, min, max) => {
  const n = Number(value)
  if (!Number.isFinite(n)) return undefined
  return Math.min(Math.max(Math.round(n), min), max)
}
const num = (value) => (value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? undefined : Number(value))

/**
 * Keep only the settings that belong to each field's type and check the
 * cross-field rules (unique ids, valid "show if"). Returns { fields } or { error }.
 */
export const normalizeFields = (input = []) => {
  const fields = []
  const seen = new Map() // id -> field
  for (const [index, raw] of input.entries()) {
    const position = `Question ${index + 1}`
    const id = str(raw.id).trim()
    if (!id) return { error: `${position} has no id` }
    if (seen.has(id)) return { error: `${position} repeats the id of another question` }

    const type = raw.type
    const field = {
      id,
      type,
      label: str(raw.label).trim(),
      description: str(raw.description).trim(),
      required: type === "section" ? false : Boolean(raw.required),
      showInTable: type === "section" ? false : Boolean(raw.showInTable),
    }
    if (type !== "section" && !field.label) return { error: `${position} needs a question` }

    if (CHOICE_TYPES.has(type)) {
      const options = []
      const optionIds = new Set()
      for (const option of raw.options || []) {
        const optionId = str(option.id).trim()
        const label = str(option.label).trim()
        if (!optionId || !label) continue
        if (optionIds.has(optionId) || optionId === OTHER_OPTION_ID) return { error: `"${field.label}" has two options with the same id` }
        optionIds.add(optionId)
        options.push({ id: optionId, label })
      }
      if (!options.length) return { error: `"${field.label}" needs at least one option` }
      field.options = options
      if (type !== "dropdown") field.allowOther = Boolean(raw.allowOther)
      if (type === "multi_choice") {
        const choices = options.length + (field.allowOther ? 1 : 0)
        const minSel = clampInt(raw.minSelections, 0, choices)
        const maxSel = clampInt(raw.maxSelections, 1, choices)
        if (minSel) field.minSelections = minSel
        if (maxSel) field.maxSelections = maxSel
        if (minSel && maxSel && minSel > maxSel) return { error: `"${field.label}": minimum selections is more than the maximum` }
      }
    }

    if (TEXT_TYPES.has(type)) {
      if (type === "short_text" || type === "long_text") {
        const minLength = clampInt(raw.minLength, 0, LIMITS.text)
        const maxLength = clampInt(raw.maxLength, 1, LIMITS.text)
        if (minLength) field.minLength = minLength
        if (maxLength) field.maxLength = maxLength
        if (minLength && maxLength && minLength > maxLength) return { error: `"${field.label}": minimum length is more than the maximum` }
      }
      const placeholder = str(raw.placeholder).trim()
      if (placeholder) field.placeholder = placeholder.slice(0, 200)
    }

    if (type === "number") {
      const min = num(raw.min)
      const max = num(raw.max)
      if (min !== undefined) field.min = min
      if (max !== undefined) field.max = max
      if (min !== undefined && max !== undefined && min > max) return { error: `"${field.label}": minimum is more than the maximum` }
      field.integerOnly = Boolean(raw.integerOnly)
    }

    if (type === "scale") {
      field.scaleMin = clampInt(raw.scaleMin, 0, 1) ?? 1
      field.scaleMax = clampInt(raw.scaleMax, 2, 10) ?? 5
      field.minLabel = str(raw.minLabel).trim().slice(0, 100)
      field.maxLabel = str(raw.maxLabel).trim().slice(0, 100)
    }

    if (type === "file") {
      const kinds = [...new Set((raw.fileKinds || []).filter((kind) => FILE_KIND_TYPES[kind]))]
      field.fileKinds = kinds.length ? kinds : ["pdf", "image"]
      field.maxFiles = clampInt(raw.maxFiles, 1, LIMITS.maxFiles) ?? 1
      field.maxSizeMb = clampInt(raw.maxSizeMb, 1, LIMITS.maxSizeMb) ?? 5
    }

    if (raw.showIf?.fieldId && type !== "section") {
      const target = seen.get(str(raw.showIf.fieldId))
      if (!target || !CHOICE_TYPES.has(target.type)) {
        return { error: `"${field.label}" can only depend on a choice question above it` }
      }
      const valid = new Set([...target.options.map((o) => o.id), ...(target.allowOther ? [OTHER_OPTION_ID] : [])])
      const optionIds = [...new Set((raw.showIf.optionIds || []).map(str))].filter((o) => valid.has(o))
      if (!optionIds.length) return { error: `"${field.label}": pick which answers show it` }
      field.showIf = { fieldId: target.id, optionIds }
    }

    seen.set(id, field)
    fields.push(field)
  }
  return { fields }
}

// ---------------------------------------------------------------------------
// Answers (student submit)
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const PHONE_RE = /^\+?[0-9][0-9\s-]{6,18}[0-9]$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const isBlank = (value) =>
  value === undefined || value === null || (typeof value === "string" && value.trim() === "") || (Array.isArray(value) && value.length === 0)

/** Which options of a choice answer are picked (always an array). */
const pickedIds = (field, answer) => {
  if (!answer || isBlank(answer.value)) return []
  return field.type === "multi_choice" ? (Array.isArray(answer.value) ? answer.value.map(str) : []) : [str(answer.value)]
}

/** Field ids that are shown, given the answers (a hidden parent hides its children). */
export const visibleFieldIds = (fields, answersById) => {
  const visible = new Set()
  const byId = new Map(fields.map((field) => [field.id, field]))
  for (const field of fields) {
    if (field.showIf?.fieldId) {
      const parent = byId.get(field.showIf.fieldId)
      if (!parent || !visible.has(parent.id)) continue
      const picked = pickedIds(parent, answersById[parent.id])
      if (!picked.some((id) => field.showIf.optionIds.includes(id))) continue
    }
    visible.add(field.id)
  }
  return visible
}

export const fileKindOf = (contentType = "", name = "") => {
  const type = str(contentType).toLowerCase()
  for (const [kind, types] of Object.entries(FILE_KIND_TYPES)) if (types.includes(type)) return kind
  const ext = str(name).split(".").pop().toLowerCase()
  for (const [kind, exts] of Object.entries(FILE_KIND_EXTENSIONS)) if (exts.includes(ext)) return kind
  return null
}

const optionLabel = (field, id, otherText) =>
  id === OTHER_OPTION_ID ? `Other: ${otherText}` : field.options.find((option) => option.id === id)?.label || id

/**
 * Check a submission against the form. `input` is { [fieldId]: { value, otherText, files } }.
 * Returns { answers, errors, fileRefs } — errors are [{ field, message }].
 */
export const validateAnswers = (fields, input = {}) => {
  const errors = []
  const answers = []
  const fileRefs = []
  const fail = (field, message) => errors.push({ field: field.id, message: `${field.label}: ${message}` })
  const visible = visibleFieldIds(fields, input)

  for (const field of fields) {
    if (field.type === "section" || !visible.has(field.id)) continue
    const raw = input[field.id] || {}
    const base = { fieldId: field.id, label: field.label, type: field.type }

    if (field.type === "file") {
      const files = Array.isArray(raw.files) ? raw.files : []
      if (!files.length) {
        if (field.required) fail(field, "please upload a file")
        continue
      }
      if (files.length > field.maxFiles) {
        fail(field, `upload at most ${field.maxFiles} file${field.maxFiles === 1 ? "" : "s"}`)
        continue
      }
      const clean = []
      for (const file of files) {
        const fileRef = str(file?.fileRef).trim()
        if (!fileRef.startsWith("media://")) {
          fail(field, "one of the files is not valid")
          break
        }
        clean.push({
          fileRef,
          originalName: str(file.originalName).slice(0, 300),
          contentType: str(file.contentType).slice(0, 150),
          size: Number(file.size) || 0,
        })
        fileRefs.push({ fieldId: field.id, fileRef, kinds: field.fileKinds })
      }
      answers.push({ ...base, value: null, files: clean, text: clean.map((f) => f.originalName || "file").join(", ") })
      continue
    }

    const value = raw.value
    if (isBlank(value)) {
      if (field.required) fail(field, "this question is required")
      continue
    }

    if (TEXT_TYPES.has(field.type)) {
      if (typeof value !== "string") {
        fail(field, "please type an answer")
        continue
      }
      const text = value.trim()
      if (text.length > (field.maxLength || LIMITS.text)) fail(field, `use at most ${field.maxLength || LIMITS.text} characters`)
      else if (field.minLength && text.length < field.minLength) fail(field, `use at least ${field.minLength} characters`)
      else if (field.type === "email" && !EMAIL_RE.test(text)) fail(field, "enter a valid email address")
      else if (field.type === "phone" && !PHONE_RE.test(text)) fail(field, "enter a valid phone number")
      else answers.push({ ...base, value: text, text })
      continue
    }

    if (field.type === "number") {
      const n = typeof value === "number" ? value : Number(str(value).trim())
      if (!Number.isFinite(n)) fail(field, "enter a number")
      else if (field.integerOnly && !Number.isInteger(n)) fail(field, "enter a whole number")
      else if (field.min !== undefined && field.min !== null && n < field.min) fail(field, `must be at least ${field.min}`)
      else if (field.max !== undefined && field.max !== null && n > field.max) fail(field, `must be at most ${field.max}`)
      else answers.push({ ...base, value: n, text: String(n) })
      continue
    }

    if (field.type === "date" || field.type === "time") {
      const text = str(value).trim()
      const ok = field.type === "date" ? DATE_RE.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) : TIME_RE.test(text)
      if (!ok) fail(field, field.type === "date" ? "enter a valid date" : "enter a valid time")
      else answers.push({ ...base, value: text, text })
      continue
    }

    if (field.type === "scale") {
      const n = Number(value)
      if (!Number.isInteger(n) || n < field.scaleMin || n > field.scaleMax) fail(field, `pick a value from ${field.scaleMin} to ${field.scaleMax}`)
      else answers.push({ ...base, value: n, text: String(n) })
      continue
    }

    if (CHOICE_TYPES.has(field.type)) {
      const valid = new Set(field.options.map((option) => option.id))
      if (field.allowOther) valid.add(OTHER_OPTION_ID)
      const picked = field.type === "multi_choice" ? (Array.isArray(value) ? [...new Set(value.map(str))] : null) : [str(value)]
      if (!picked || picked.some((id) => !valid.has(id))) {
        fail(field, "pick one of the options")
        continue
      }
      const otherText = str(raw.otherText).trim().slice(0, 500)
      if (picked.includes(OTHER_OPTION_ID) && !otherText) {
        fail(field, 'please fill in "Other"')
        continue
      }
      if (field.type === "multi_choice") {
        if (field.minSelections && picked.length < field.minSelections) {
          fail(field, `pick at least ${field.minSelections}`)
          continue
        }
        if (field.maxSelections && picked.length > field.maxSelections) {
          fail(field, `pick at most ${field.maxSelections}`)
          continue
        }
      }
      const answer = {
        ...base,
        value: field.type === "multi_choice" ? picked : picked[0],
        text: picked.map((id) => optionLabel(field, id, otherText)).join(", "),
      }
      if (picked.includes(OTHER_OPTION_ID)) answer.otherText = otherText
      answers.push(answer)
    }
  }

  return { answers, errors, fileRefs }
}
