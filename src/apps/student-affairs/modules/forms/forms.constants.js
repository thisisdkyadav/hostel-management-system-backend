import { ROLES } from "../../../../core/constants/roles.constants.js"
import { FORM_STATUS, FORM_FIELD_TYPES, FORM_FILE_KINDS, FORM_TAG_COLORS } from "../../../../models/form/Form.model.js"

export { FORM_STATUS, FORM_FIELD_TYPES, FORM_FILE_KINDS, FORM_TAG_COLORS }

// Roles that build forms and review responses.
export const MANAGER_ROLES = [ROLES.ADMIN, ROLES.SUPER_ADMIN]

// What a student sees on a form card: derived from status + window + capacity.
export const FORM_STATE = {
  DRAFT: "draft",
  SCHEDULED: "scheduled",
  OPEN: "open",
  FULL: "full",
  ENDED: "ended",
  CLOSED: "closed",
}

export const CHOICE_TYPES = new Set(["single_choice", "multi_choice", "dropdown"])
export const TEXT_TYPES = new Set(["short_text", "long_text", "email", "phone"])
export const OTHER_OPTION_ID = "__other__"

export const LIMITS = {
  fields: 150,
  options: 100,
  tags: 20,
  label: 500,
  description: 4000,
  text: 10000,
  maxFiles: 10,
  maxSizeMb: 10,
  rollNumbers: 5000,
}

// Content types each file kind accepts (the storage service checks the real bytes too).
export const FILE_KIND_TYPES = {
  image: ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"],
  pdf: ["application/pdf"],
  document: [
    "application/msword",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "application/vnd.ms-powerpoint",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
}

export const FILE_KIND_EXTENSIONS = {
  image: ["png", "jpg", "jpeg", "webp", "gif"],
  pdf: ["pdf"],
  document: ["doc", "docx", "xls", "xlsx", "ppt", "pptx"],
}

export const FORM_UPLOAD_POLICY = "form-upload"
export const FORM_UPLOAD_POLICY_KEY = "form-uploads"

export const DEFAULT_TAGS = [
  { name: "Submitted", color: "blue", applyOnSubmit: true, visibleToStudent: false },
  { name: "In Process", color: "amber", applyOnSubmit: false, visibleToStudent: false },
  { name: "Approved", color: "green", applyOnSubmit: false, visibleToStudent: false },
]
