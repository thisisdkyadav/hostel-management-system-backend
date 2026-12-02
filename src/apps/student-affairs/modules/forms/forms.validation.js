import Joi from "joi"
import { objectId } from "../../../../validations/common.validation.js"
import { FORM_FIELD_TYPES, FORM_FILE_KINDS, FORM_STATUS, FORM_TAG_COLORS, LIMITS } from "./forms.constants.js"

const text = (max) => Joi.string().trim().max(max).allow("")
const optionalNumber = Joi.number().allow(null, "")
const shortId = Joi.string().trim().max(64)

// Detailed per-type rules live in normalizeFields (forms.helpers.js); this only bounds the shape.
const field = Joi.object({
  id: shortId.required(),
  type: Joi.string().valid(...FORM_FIELD_TYPES).required(),
  label: text(LIMITS.label).default(""),
  description: text(LIMITS.description).default(""),
  required: Joi.boolean().default(false),
  showInTable: Joi.boolean().default(false),
  options: Joi.array().items(Joi.object({ id: shortId.required(), label: text(LIMITS.label).default("") })).max(LIMITS.options),
  allowOther: Joi.boolean(),
  minSelections: optionalNumber,
  maxSelections: optionalNumber,
  minLength: optionalNumber,
  maxLength: optionalNumber,
  placeholder: text(200),
  min: optionalNumber,
  max: optionalNumber,
  integerOnly: Joi.boolean(),
  scaleMin: optionalNumber,
  scaleMax: optionalNumber,
  minLabel: text(100),
  maxLabel: text(100),
  fileKinds: Joi.array().items(Joi.string().valid(...FORM_FILE_KINDS)),
  maxFiles: optionalNumber,
  maxSizeMb: optionalNumber,
  showIf: Joi.object({ fieldId: shortId.required(), optionIds: Joi.array().items(shortId).default([]) }).allow(null),
})

const audience = Joi.object({
  hostelIds: Joi.array().items(objectId).max(100).default([]),
  degrees: Joi.array().items(text(200)).max(200).default([]),
  departments: Joi.array().items(text(200)).max(200).default([]),
  batches: Joi.array().items(text(100)).max(200).default([]),
  genders: Joi.array().items(Joi.string().valid("Male", "Female", "Other")).default([]),
  rollNumbers: Joi.array().items(text(50)).max(LIMITS.rollNumbers).default([]),
})

const settings = Joi.object({
  oneResponsePerStudent: Joi.boolean(),
  allowEdit: Joi.boolean(),
  maxResponses: Joi.number().integer().min(1).max(100000).allow(null),
  confirmationMessage: text(2000),
})

export const createFormSchema = Joi.object({
  title: Joi.string().trim().min(2).max(200).required(),
  description: text(LIMITS.description).default(""),
})

export const updateFormSchema = Joi.object({
  title: Joi.string().trim().min(2).max(200),
  description: text(LIMITS.description),
  status: Joi.string().valid(...Object.values(FORM_STATUS)),
  opensAt: Joi.date().iso().allow(null),
  closesAt: Joi.date().iso().allow(null),
  fields: Joi.array().items(field).max(LIMITS.fields),
  settings,
  audience,
}).min(1)

const tagBody = {
  name: Joi.string().trim().min(1).max(40),
  color: Joi.string().valid(...FORM_TAG_COLORS),
  applyOnSubmit: Joi.boolean(),
  visibleToStudent: Joi.boolean(),
}
export const createTagSchema = Joi.object({ ...tagBody, name: tagBody.name.required() })
export const updateTagSchema = Joi.object(tagBody).min(1)

const responseFilter = {
  search: Joi.string().trim().max(200).allow(""),
  tagId: Joi.alternatives().try(objectId, Joi.string().valid("none")),
  withoutTagId: objectId,
}

export const listResponsesQuerySchema = Joi.object({
  ...responseFilter,
  page: Joi.number().integer().min(1).default(1),
  limit: Joi.number().integer().min(1).max(200).default(25),
  sort: Joi.string().valid("newest", "oldest", "name", "roll").default("newest"),
})

export const toggleTagSchema = Joi.object({
  tagId: objectId.required(),
  on: Joi.boolean().required(),
})

export const bulkTagSchema = Joi.object({
  tagId: objectId.required(),
  on: Joi.boolean().required(),
  responseIds: Joi.array().items(objectId).max(1000),
  // Or every response matching a filter (the table's current filter).
  filter: Joi.object(responseFilter),
}).xor("responseIds", "filter")

export const noteSchema = Joi.object({ note: text(5000).required() })

const answer = Joi.object({
  value: Joi.alternatives().try(Joi.string().max(LIMITS.text).allow(""), Joi.number(), Joi.array().items(Joi.string().max(64)).max(LIMITS.options + 1)).allow(null),
  otherText: text(500),
  files: Joi.array()
    .items(
      Joi.object({
        fileRef: Joi.string().trim().max(200).required(),
        originalName: text(300),
        contentType: text(150),
        size: Joi.number().min(0),
      })
    )
    .max(LIMITS.maxFiles),
})

export const submitSchema = Joi.object({
  answers: Joi.object().pattern(shortId, answer).required(),
})

export const formIdSchema = Joi.object({ id: objectId.required() })
export const tagParamsSchema = Joi.object({ id: objectId.required(), tagId: objectId.required() })
export const responseParamsSchema = Joi.object({ id: objectId.required(), responseId: objectId.required() })
export const uploadQuerySchema = Joi.object({ fieldId: shortId.required() })
