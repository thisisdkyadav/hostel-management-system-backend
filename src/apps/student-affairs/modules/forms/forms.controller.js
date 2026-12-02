import { asyncHandler, sendStandardResponse } from "../../../../utils/index.js"
import { formsService } from "./forms.service.js"
import { formsStudentService } from "./forms-student.service.js"

const send = (fn) => asyncHandler(async (req, res) => sendStandardResponse(res, await fn(req)))

// ---- Admin: forms ----
export const listForms = send(() => formsService.listForms())
export const createForm = send((req) => formsService.createForm(req.body, req.user))
export const audienceOptions = send(() => formsService.audienceOptions())
export const getForm = send((req) => formsService.getForm(req.params.id))
export const updateForm = send((req) => formsService.updateForm(req.params.id, req.body, req.user))
export const duplicateForm = send((req) => formsService.duplicateForm(req.params.id, req.user))
export const deleteForm = send((req) => formsService.deleteForm(req.params.id))
export const summary = send((req) => formsService.summary(req.params.id))
export const audienceStatus = send((req) => formsService.audienceStatus(req.params.id))
export const exportResponses = send((req) => formsService.exportResponses(req.params.id))

// ---- Admin: tags ----
export const addTag = send((req) => formsService.addTag(req.params.id, req.body, req.user))
export const updateTag = send((req) => formsService.updateTag(req.params.id, req.params.tagId, req.body, req.user))
export const deleteTag = send((req) => formsService.deleteTag(req.params.id, req.params.tagId, req.user))

// ---- Admin: responses ----
export const listResponses = send((req) => formsService.listResponses(req.params.id, req.query))
export const bulkTag = send((req) => formsService.bulkTag(req.params.id, req.body, req.user))
export const getResponse = send((req) => formsService.getResponse(req.params.id, req.params.responseId))
export const toggleTag = send((req) => formsService.toggleTag(req.params.id, req.params.responseId, req.body, req.user))
export const setNote = send((req) => formsService.setNote(req.params.id, req.params.responseId, req.body.note, req.user))
export const deleteResponse = send((req) => formsService.deleteResponse(req.params.id, req.params.responseId))

// ---- Student ----
export const myForms = send((req) => formsStudentService.myForms(req.user))
export const getMyForm = send((req) => formsStudentService.getMyForm(req.user, req.params.id))
export const submit = send((req) => formsStudentService.submit(req.user, req.params.id, req.body))
export const edit = send((req) => formsStudentService.edit(req.user, req.params.id, req.params.responseId, req.body))
export const uploadFile = send((req) => formsStudentService.uploadFile(req.user, req.params.id, req.query.fieldId, req.file))
