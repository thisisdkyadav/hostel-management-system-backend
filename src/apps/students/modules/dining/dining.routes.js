import express from 'express';
import multer from 'multer';
import payEat from '../../../../services/dining/pay-eat.service.js';
import { asyncHandler, sendStandardResponse } from '../../../../utils/index.js';
import { sendFile } from '../../../operations/modules/dining-pay-eat/dining-pay-eat.controller.js';
import {
  answerDiningTag,
  cancelBioPhotoRequest,
  createBioPhotoRequest,
  getBioPhoto,
  createDiningRebate,
  getDiningBilling,
  getDiningMeals,
  getDiningMenu,
  getDiningPortalState,
  getDiningRebates,
  getDiningTags,
  previewDiningRebate,
  selectDiningCaterer,
} from './dining.controller.js';
import { authenticate } from '../../../../middlewares/auth.middleware.js';
import { authorizeRoles } from '../../../../middlewares/authorize.middleware.js';
import { requireRouteAccess } from '../../../../middlewares/authz.middleware.js';

const router = express.Router();

router.use(authenticate);
router.use(authorizeRoles(['Student']));
router.use(requireRouteAccess('route.student.dining'));

router.get('/portal', getDiningPortalState);
router.post('/select', selectDiningCaterer);
router.get('/rebates', getDiningRebates);
router.post('/rebates/preview', previewDiningRebate);
router.post('/rebates', createDiningRebate);
router.get('/billing', getDiningBilling);
router.get('/meals', getDiningMeals);
router.get('/menu', getDiningMenu);
router.get('/tags', getDiningTags);
router.put('/tags/:tagId', answerDiningTag);
router.get('/bio-photo', getBioPhoto);
router.post('/bio-photo', createBioPhotoRequest);
router.delete('/bio-photo/:requestId', cancelBioPhotoRequest);

// Pay and Eat: pay for days of a period you are not allocated to.
const payEatCall = (fn) => asyncHandler(async (req, res) => sendStandardResponse(res, await fn(req)));
const proofUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } }).single('file');
router.get('/pay-eat', payEatCall((req) => payEat.studentOverview(req.user._id)));
router.get('/pay-eat/periods/:periodId/qr', sendFile((req) => payEat.qrFile(req.params.periodId, req.user)));
router.post('/pay-eat/proof', proofUpload, payEatCall((req) => payEat.uploadProof(req.user._id, req.file)));
router.post('/pay-eat', payEatCall((req) => payEat.submitRequest(req.user._id, req.body || {})));
router.delete('/pay-eat/:requestId', payEatCall((req) => payEat.cancelRequest(req.user._id, req.params.requestId)));
router.get('/pay-eat/:requestId/proof', sendFile((req) => payEat.proofFile(req.params.requestId, req.user)));

export default router;
