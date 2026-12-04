/**
 * @fileoverview Operations App Entry Point
 * @description Main router for operational hostel workflows
 * @module apps/operations
 *
 * @routes
 * All routes are mounted at /api/v1
 * - /tasks/* -> task management
 * - /live-checkinout/* -> live gate monitoring analytics
 * - /inventory/* -> inventory management
 * - /staff/* -> staff attendance operations
 * - /hostel/* -> room/unit/allocation operations
 * - /leave/* -> leave management
 * - /sheet/* -> allocation reporting
 * - /online-users/* -> online presence tracking
 * - /app-usage/* -> student devices + installed SMS app (ping, admin stats)
 * - /security/* -> security gate workflows
 * - /face-scanner/* -> scanner device + management workflows
 * - /dashboard/* -> operational dashboard analytics
 * - /stats/* -> cross-domain operational statistics
 */

import express from 'express';
import tasksRoutes from './modules/tasks/tasks.routes.js';
import liveCheckInOutRoutes from './modules/live-checkinout/live-checkinout.routes.js';
import inventoryRoutes from './modules/inventory/inventory.routes.js';
import staffAttendanceRoutes from './modules/staff-attendance/staff-attendance.routes.js';
import hostelRoomsRoutes from './modules/hostel-rooms/hostel-rooms.routes.js';
import leaveRoutes from './modules/leave/leave.routes.js';
import sheetRoutes from './modules/sheet/sheet.routes.js';
import onlineUsersRoutes from './modules/online-users/online-users.routes.js';
import appUsageRoutes from './modules/app-usage/app-usage.routes.js';
import securityRoutes from './modules/security/security.routes.js';
import faceScannerRoutes from './modules/face-scanner/face-scanner.routes.js';
import diningMealVerificationRoutes from './modules/dining-meal-verification/dining-meal-verification.routes.js';
import diningCatererRoutes, { catererMenuRoutes } from './modules/dining-caterer/index.js';
import diningInsightsRoutes from './modules/dining-insights/index.js';
import diningOfficeRoutes from './modules/dining-office/dining-office.routes.js';
import diningOversightRoutes from './modules/dining-oversight/index.js';
import diningAllocationsRoutes from './modules/dining-allocations/index.js';
import diningTagsRoutes from './modules/dining-tags/index.js';
import diningMenuRoutes from './modules/dining-menu/index.js';
import diningBioPhotoRoutes from './modules/dining-bio-photos/index.js';
import diningScannerUserRoutes from './modules/dining-scanner-users/index.js';
import diningPayEatRoutes from './modules/dining-pay-eat/index.js';
import dashboardRoutes from './modules/dashboard/dashboard.routes.js';
import statsRoutes from './modules/stats/stats.routes.js';

const router = express.Router();

router.use('/tasks', tasksRoutes);
router.use('/live-checkinout', liveCheckInOutRoutes);
router.use('/inventory', inventoryRoutes);
router.use('/staff', staffAttendanceRoutes);
router.use('/hostel', hostelRoomsRoutes);
router.use('/leave', leaveRoutes);
router.use('/sheet', sheetRoutes);
router.use('/online-users', onlineUsersRoutes);
router.use('/app-usage', appUsageRoutes);
router.use('/security', securityRoutes);
router.use('/face-scanner', faceScannerRoutes);
router.use('/dining-meal-verification', diningMealVerificationRoutes);
router.use('/dining-caterer', diningCatererRoutes);
router.use('/dining-insights', diningInsightsRoutes);
router.use('/dining-office', diningOfficeRoutes);
router.use('/dining-oversight', diningOversightRoutes);
router.use('/dining-allocations', diningAllocationsRoutes);
router.use('/dining-tags', diningTagsRoutes);
router.use('/dining-menu', diningMenuRoutes);
router.use('/dining-bio-photos', diningBioPhotoRoutes);
router.use('/dining-scanner-users', diningScannerUserRoutes);
router.use('/dining-pay-eat', diningPayEatRoutes);
router.use('/caterer', catererMenuRoutes);
router.use('/dashboard', dashboardRoutes);
router.use('/stats', statsRoutes);

export default router;
