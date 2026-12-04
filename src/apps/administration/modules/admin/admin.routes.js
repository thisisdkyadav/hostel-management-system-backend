/**
 * Admin Routes
 * Handles admin operations - staff management, hostels, health, insurance
 * 
 * Base path: /api/v1/admin
 */

import express from 'express';
import multer from 'multer';
import {
  addHostel,
  getHostels,
  getHostelList,
  updateHostel,
} from './hostelController.js';
import {
  createCaterer,
  getCaterers,
  updateCaterer,
  updateCatererArchiveStatus,
} from './catererController.js';
import {
  approveDiningRebateRequest,
  createDiningPeriod,
  getDiningRebateRequests,
  getDiningPeriods,
  rejectDiningRebateRequest,
  updateDiningPeriod,
  updateDiningPeriodArchiveStatus,
} from './diningPeriodController.js';
import {
  getPeriodAllocations,
  assignStudentAllocation,
  bulkAssignAllocations,
  removeStudentAllocation,
  reconcileAllocations,
} from './diningAllocationController.js';
import {
  bulkUpdateDiningBillingAccounts,
  createDiningBillingPeriod,
  getDiningBillingAccounts,
  getDiningBillingCycles,
  getDiningBillingCycle,
  getDiningBillingPeriods,
  getDiningBillingAccountHistory,
  getDiningSemesterOptions,
  previewDiningPeriodEligibility,
  getDiningSheetData,
  updateDiningBillingPeriod,
  updateDiningBillingPeriodArchiveStatus,
} from './diningBillingController.js';
import {
  getAllDiningOfficeStaff,
  createDiningOfficeStaff,
  updateDiningOfficeStaff,
  deleteDiningOfficeStaff,
} from './diningOfficeController.js';
import {
  createSecurity,
  getAllSecurities,
  updateSecurity,
  updateUserPassword,
  deleteSecurity,
  createMaintenanceStaff,
  getAllMaintenanceStaff,
  updateMaintenanceStaff,
  deleteMaintenanceStaff,
  getTaskStats,
  getMaintenanceStaffStats,
  createGymkhana,
  createAcademics,
  createAcademicsBulk,
  getAllGymkhanaUsers,
  getAllAcademicsUsers,
  updateGymkhana,
  updateAcademics,
  deleteGymkhana,
  deleteAcademics,
} from './adminController.js';
import {
  createWarden,
  getAllWardens,
  updateWarden,
  deleteWarden,
} from '../warden/warden.controller.js';
import {
  createAssociateWarden,
  getAllAssociateWardens,
  updateAssociateWarden,
  deleteAssociateWarden,
} from '../warden/associate-warden.controller.js';
import {
  createHostelSupervisor,
  getAllHostelSupervisors,
  updateHostelSupervisor,
  deleteHostelSupervisor,
} from '../warden/hostel-supervisor.controller.js';
import {
  getInsuranceProviders,
  createInsuranceProvider,
  updateInsuranceProvider,
  deleteInsuranceProvider,
  updateBulkStudentInsurance,
  attachStudentInsurancePdf,
} from './insuranceProviderController.js';
import {
  getHealth,
  updateHealth,
  createInsuranceClaim,
  getInsuranceClaims,
  updateInsuranceClaim,
  deleteInsuranceClaim,
  updateBulkStudentHealth,
} from './healthController.js';
import {
  createHostelGate,
  getAllHostelGates,
  updateHostelGate,
  deleteHostelGate,
} from './hostelGateController.js';
import {
  archiveRebate,
  createRebates,
  getRebate,
  getRebateHistory,
  getRebateExport,
  getRebateList,
  getRebateOverview,
  getRebateStudents,
  previewRebate,
  restoreRebate,
  updateRebate,
} from './diningRebateBoardController.js';
import { authenticate } from '../../../../middlewares/auth.middleware.js';
import { authorizeRoles } from '../../../../middlewares/authorize.middleware.js';
import { requireAnyCapability, requireRouteAccess } from '../../../../middlewares/authz.middleware.js';
import { routeGuard } from '../../../../lib/api-kit/index.js';

const router = express.Router();

const TEN_MB = 10 * 1024 * 1024;
const insurancePdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TEN_MB },
});

const handleInsurancePdfUpload = (req, res, next) => {
  insurancePdfUpload.single('document')(req, res, (error) => {
    if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ message: 'Document size must be 10MB or smaller' });
    }
    if (error) return next(error);
    return next();
  });
};

// All routes require authentication
router.use(authenticate);

// Public route for authenticated users
router.get('/hostel/list', getHostelList);

// Bulk health update is one tab of the student bulk-update tool, so it follows
// that tool's roles rather than this router's Admin-only default. It has to be
// registered above the blanket role gate below to escape it.
const studentToolGuard = routeGuard({
  Admin: 'route.admin.students',
  'Hostel Supervisor': 'route.hostelSupervisor.students',
});
router.post(
  '/student/health/bulk-update',
  studentToolGuard(['Admin', 'Hostel Supervisor']),
  requireAnyCapability(['cap.students.edit.personal']),
  updateBulkStudentHealth
);

// Operational dining pages are shared with the Dining Office (wardens and hall
// supervisors), who hold the same route.admin.* keys. Registered above the
// blanket Admin gate so they can reach them; caterer logins stay out.
const diningStaff = [
  authorizeRoles(['Admin', 'Dining']),
  (req, res, next) => {
    if (req.user?.role === 'Dining' && req.user?.subRole !== 'Office') {
      return res.status(403).json({ success: false, message: 'You do not have access to this route' });
    }
    next();
  },
];

// Dining caterer management
router.get('/caterers', diningStaff, requireRouteAccess('route.admin.caterers'), getCaterers);
router.post('/caterers', diningStaff, requireRouteAccess('route.admin.caterers'), createCaterer);
router.put('/caterers/:id', diningStaff, requireRouteAccess('route.admin.caterers'), updateCaterer);
router.put('/caterers/:id/archive', diningStaff, requireRouteAccess('route.admin.caterers'), updateCatererArchiveStatus);
router.get('/dining-periods/semesters', diningStaff, requireRouteAccess('route.admin.diningPeriods'), getDiningSemesterOptions);
router.post('/dining-periods/eligibility-preview', diningStaff, requireRouteAccess('route.admin.diningPeriods'), previewDiningPeriodEligibility);
router.get('/dining-periods', diningStaff, requireRouteAccess('route.admin.diningPeriods'), getDiningPeriods);
router.post('/dining-periods', diningStaff, requireRouteAccess('route.admin.diningPeriods'), createDiningPeriod);
router.put('/dining-periods/:id', diningStaff, requireRouteAccess('route.admin.diningPeriods'), updateDiningPeriod);
router.put('/dining-periods/:id/archive', diningStaff, requireRouteAccess('route.admin.diningPeriods'), updateDiningPeriodArchiveStatus);
// Manual caterer-wise student allocation management (per period)
router.get('/dining-periods/:id/allocations', diningStaff, requireRouteAccess('route.admin.diningPeriods'), getPeriodAllocations);
router.post('/dining-periods/:id/allocations', diningStaff, requireRouteAccess('route.admin.diningPeriods'), assignStudentAllocation);
router.post('/dining-periods/:id/allocations/bulk', diningStaff, requireRouteAccess('route.admin.diningPeriods'), bulkAssignAllocations);
router.post('/dining-periods/:id/allocations/reconcile', diningStaff, requireRouteAccess('route.admin.diningPeriods'), reconcileAllocations);
router.delete('/dining-periods/:id/allocations/:studentUserId', diningStaff, requireRouteAccess('route.admin.diningPeriods'), removeStudentAllocation);

router.get('/dining-rebates', diningStaff, requireRouteAccess('route.admin.diningPeriods'), getDiningRebateRequests);
router.put('/dining-rebates/:id/approve', diningStaff, requireRouteAccess('route.admin.diningPeriods'), approveDiningRebateRequest);
router.put('/dining-rebates/:id/reject', diningStaff, requireRouteAccess('route.admin.diningPeriods'), rejectDiningRebateRequest);
// Rebate board: by dining period + office create / edit / archive / restore
const rebateBoard = [diningStaff, requireRouteAccess('route.admin.diningRebates')];
router.get('/dining-rebates/board/overview', rebateBoard, getRebateOverview);
router.get('/dining-rebates/board/list', rebateBoard, getRebateList);
router.get('/dining-rebates/board/export', rebateBoard, getRebateExport);
router.get('/dining-rebates/board/students', rebateBoard, getRebateStudents);
router.post('/dining-rebates/board/preview', rebateBoard, previewRebate);
router.post('/dining-rebates/board', rebateBoard, createRebates);
router.get('/dining-rebates/board/:id', rebateBoard, getRebate);
router.get('/dining-rebates/board/:id/history', rebateBoard, getRebateHistory);
router.put('/dining-rebates/board/:id', rebateBoard, updateRebate);
router.put('/dining-rebates/board/:id/archive', rebateBoard, archiveRebate);
router.put('/dining-rebates/board/:id/restore', rebateBoard, restoreRebate);

// Dining billing management
router.get('/dining-billing-periods', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningBillingPeriods);
router.post('/dining-billing-periods', diningStaff, requireRouteAccess('route.admin.diningBilling'), createDiningBillingPeriod);
router.put('/dining-billing-periods/:id', diningStaff, requireRouteAccess('route.admin.diningBilling'), updateDiningBillingPeriod);
router.put('/dining-billing-periods/:id/archive', diningStaff, requireRouteAccess('route.admin.diningBilling'), updateDiningBillingPeriodArchiveStatus);
router.get('/dining-billing-cycles', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningBillingCycles);
router.get('/dining-billing-cycles/:id', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningBillingCycle);
router.get('/dining-billing-periods/:id/accounts', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningBillingAccounts);
router.get('/dining-billing-periods/:id/sheet', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningSheetData);
router.get('/dining-billing-periods/:id/accounts/:studentUserId/history', diningStaff, requireRouteAccess('route.admin.diningBilling'), getDiningBillingAccountHistory);
router.post('/dining-billing-periods/:id/accounts/bulk', diningStaff, requireRouteAccess('route.admin.diningBilling'), bulkUpdateDiningBillingAccounts);

// Admin-only routes
router.use(authorizeRoles(['Admin']));

// Admin profile
router.get('/profile', requireRouteAccess('route.admin.profile'), (req, res) => {
  res.json({
    success: true,
    data: {
      profile: req.user,
    },
  });
});

// Hostel management
router.get('/hostels', requireRouteAccess('route.admin.hostels'), getHostels);
router.post('/hostel', requireRouteAccess('route.admin.hostels'), addHostel);
router.put('/hostel/:id', requireRouteAccess('route.admin.hostels'), updateHostel);

router.get('/dining-office', requireRouteAccess('route.admin.diningOffice'), getAllDiningOfficeStaff);
router.post('/dining-office', requireRouteAccess('route.admin.diningOffice'), createDiningOfficeStaff);
router.put('/dining-office/:id', requireRouteAccess('route.admin.diningOffice'), updateDiningOfficeStaff);
router.delete('/dining-office/:id', requireRouteAccess('route.admin.diningOffice'), deleteDiningOfficeStaff);

// Warden management
router.get('/wardens', requireRouteAccess('route.admin.wardens'), getAllWardens);
router.post('/warden', requireRouteAccess('route.admin.wardens'), createWarden);
router.put('/warden/:id', requireRouteAccess('route.admin.wardens'), updateWarden);
router.delete('/warden/:id', requireRouteAccess('route.admin.wardens'), deleteWarden);

// Associate Warden management
router.get('/associate-wardens', requireRouteAccess('route.admin.associateWardens'), getAllAssociateWardens);
router.post('/associate-warden', requireRouteAccess('route.admin.associateWardens'), createAssociateWarden);
router.put('/associate-warden/:id', requireRouteAccess('route.admin.associateWardens'), updateAssociateWarden);
router.delete('/associate-warden/:id', requireRouteAccess('route.admin.associateWardens'), deleteAssociateWarden);

// Hostel Supervisor management
router.get('/hostel-supervisors', requireRouteAccess('route.admin.hostelSupervisors'), getAllHostelSupervisors);
router.post('/hostel-supervisor', requireRouteAccess('route.admin.hostelSupervisors'), createHostelSupervisor);
router.put('/hostel-supervisor/:id', requireRouteAccess('route.admin.hostelSupervisors'), updateHostelSupervisor);
router.delete('/hostel-supervisor/:id', requireRouteAccess('route.admin.hostelSupervisors'), deleteHostelSupervisor);

// Gymkhana user management
router.get('/gymkhana', requireRouteAccess('route.admin.gymkhana'), getAllGymkhanaUsers);
router.post('/gymkhana', requireRouteAccess('route.admin.gymkhana'), createGymkhana);
router.put('/gymkhana/:id', requireRouteAccess('route.admin.gymkhana'), updateGymkhana);
router.delete('/gymkhana/:id', requireRouteAccess('route.admin.gymkhana'), deleteGymkhana);

// Academics user management
router.get('/academics', requireRouteAccess('route.admin.academics'), getAllAcademicsUsers);
router.post('/academics', requireRouteAccess('route.admin.academics'), createAcademics);
router.post('/academics/bulk', requireRouteAccess('route.admin.academics'), createAcademicsBulk);
router.put('/academics/:id', requireRouteAccess('route.admin.academics'), updateAcademics);
router.delete('/academics/:id', requireRouteAccess('route.admin.academics'), deleteAcademics);

// Security staff management
router.get('/security', requireRouteAccess('route.admin.security'), getAllSecurities);
router.post('/security', requireRouteAccess('route.admin.security'), createSecurity);
router.put('/security/:id', requireRouteAccess('route.admin.security'), updateSecurity);
router.delete('/security/:id', requireRouteAccess('route.admin.security'), deleteSecurity);

// Maintenance staff management
router.get('/maintenance', requireRouteAccess('route.admin.maintenance'), getAllMaintenanceStaff);
router.post('/maintenance', requireRouteAccess('route.admin.maintenance'), createMaintenanceStaff);
router.put('/maintenance/:id', requireRouteAccess('route.admin.maintenance'), updateMaintenanceStaff);
router.delete('/maintenance/:id', requireRouteAccess('route.admin.maintenance'), deleteMaintenanceStaff);
router.get('/maintenance-staff-stats/:staffId', requireRouteAccess('route.admin.maintenance'), getMaintenanceStaffStats);

// Insurance providers
router.get('/insurance-providers', requireRouteAccess('route.admin.settings'), getInsuranceProviders);
router.post('/insurance-providers', requireRouteAccess('route.admin.settings'), createInsuranceProvider);
router.put('/insurance-providers/:id', requireRouteAccess('route.admin.settings'), updateInsuranceProvider);
router.delete('/insurance-providers/:id', requireRouteAccess('route.admin.settings'), deleteInsuranceProvider);
router.post('/insurance-providers/bulk-student-update', requireRouteAccess('route.admin.students'), updateBulkStudentInsurance);
router.post(
  '/insurance-providers/student-document',
  requireRouteAccess('route.admin.students'),
  handleInsurancePdfUpload,
  attachStudentInsurancePdf
);

// Student health management
router.get('/student/health/:userId', requireRouteAccess('route.admin.students'), getHealth);
router.put('/student/health/:userId', requireRouteAccess('route.admin.students'), updateHealth);
// POST /student/health/bulk-update is registered above the Admin-only gate.

// Insurance claims
router.post('/insurance-claims', requireRouteAccess('route.admin.students'), createInsuranceClaim);
router.get('/insurance-claims/:userId', requireRouteAccess('route.admin.students'), getInsuranceClaims);
router.put('/insurance-claims/:id', requireRouteAccess('route.admin.students'), updateInsuranceClaim);
router.delete('/insurance-claims/:id', requireRouteAccess('route.admin.students'), deleteInsuranceClaim);

// Hostel gate management
router.post('/hostel-gate', requireRouteAccess('route.admin.security'), createHostelGate);
router.get('/hostel-gate/all', requireRouteAccess('route.admin.security'), getAllHostelGates);
router.put('/hostel-gate/:hostelId', requireRouteAccess('route.admin.security'), updateHostelGate);
router.delete('/hostel-gate/:hostelId', requireRouteAccess('route.admin.security'), deleteHostelGate);

// User password management
router.post('/user/update-password', requireRouteAccess('route.admin.updatePassword'), updateUserPassword);

// Task statistics
router.get('/task-stats', requireRouteAccess('route.admin.taskManagement'), getTaskStats);

export default router;
