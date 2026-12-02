import express from "express"
import multer from "multer"
import { authenticate } from "../../../../middlewares/auth.middleware.js"
import { routeGuard } from "../../../../lib/api-kit/index.js"
import { validate } from "../../../../middlewares/validate.middleware.js"
import { ROLES } from "../../../../core/constants/roles.constants.js"
import { LIMITS, MANAGER_ROLES } from "./forms.constants.js"
import * as controller from "./forms.controller.js"
import * as v from "./forms.validation.js"

const router = express.Router()
router.use(authenticate)

// Admin builds forms and reviews responses; Super Admin (unmapped) falls through the role gate.
const adminGuard = routeGuard({ [ROLES.ADMIN]: "route.admin.forms" }, { onUnmapped: "allow" })(MANAGER_ROLES)
const studentGuard = routeGuard({ [ROLES.STUDENT]: "route.student.forms" })([ROLES.STUDENT])

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: LIMITS.maxSizeMb * 1024 * 1024, files: 1 } })
const handleUpload = (req, res, next) =>
  upload.single("file")(req, res, (error) => {
    if (error instanceof multer.MulterError) {
      const message = error.code === "LIMIT_FILE_SIZE" ? `Files must be ${LIMITS.maxSizeMb} MB or smaller` : 'Upload one file in the "file" field'
      return res.status(400).json({ success: false, message, data: null, errors: null })
    }
    return next(error)
  })

const params = validate(v.formIdSchema, "params")
const responseParams = validate(v.responseParamsSchema, "params")

// ---- Student (before /:id so "my" is not read as an id) ----
router.get("/my", studentGuard, controller.myForms)
router.get("/my/:id", studentGuard, params, controller.getMyForm)
router.post("/my/:id/files", studentGuard, params, validate(v.uploadQuerySchema, "query"), handleUpload, controller.uploadFile)
router.post("/my/:id/responses", studentGuard, params, validate(v.submitSchema), controller.submit)
router.patch("/my/:id/responses/:responseId", studentGuard, responseParams, validate(v.submitSchema), controller.edit)

// ---- Admin: forms ----
router.get("/", adminGuard, controller.listForms)
router.post("/", adminGuard, validate(v.createFormSchema), controller.createForm)
router.get("/audience-options", adminGuard, controller.audienceOptions)
router.get("/:id", adminGuard, params, controller.getForm)
router.patch("/:id", adminGuard, params, validate(v.updateFormSchema), controller.updateForm)
router.delete("/:id", adminGuard, params, controller.deleteForm)
router.post("/:id/duplicate", adminGuard, params, controller.duplicateForm)
router.get("/:id/summary", adminGuard, params, controller.summary)
router.get("/:id/audience", adminGuard, params, controller.audienceStatus)
router.get("/:id/export", adminGuard, params, controller.exportResponses)

// ---- Admin: tags ----
router.post("/:id/tags", adminGuard, params, validate(v.createTagSchema), controller.addTag)
router.patch("/:id/tags/:tagId", adminGuard, validate(v.tagParamsSchema, "params"), validate(v.updateTagSchema), controller.updateTag)
router.delete("/:id/tags/:tagId", adminGuard, validate(v.tagParamsSchema, "params"), controller.deleteTag)

// ---- Admin: responses ----
router.get("/:id/responses", adminGuard, params, validate(v.listResponsesQuerySchema, "query"), controller.listResponses)
router.post("/:id/responses/bulk-tags", adminGuard, params, validate(v.bulkTagSchema), controller.bulkTag)
router.get("/:id/responses/:responseId", adminGuard, responseParams, controller.getResponse)
router.patch("/:id/responses/:responseId/tags", adminGuard, responseParams, validate(v.toggleTagSchema), controller.toggleTag)
router.patch("/:id/responses/:responseId/note", adminGuard, responseParams, validate(v.noteSchema), controller.setNote)
router.delete("/:id/responses/:responseId", adminGuard, responseParams, controller.deleteResponse)

export default router
