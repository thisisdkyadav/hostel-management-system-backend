/**
 * Student Dining Service
 * Handles student-facing caterer selection for active dining periods.
 */

import { isProfileEligible, periodEligibilityClauses } from '../../../../services/dining/diningEligibility.js';
import mongoose from 'mongoose';
import {
  success,
  notFound,
  badRequest,
  forbidden,
  conflict,
} from '../../../../services/base/index.js';
import { diningQueries } from '../../../../services/dining/diningQueries.service.js';
import { studentProfileQueries } from '../../../../services/student/studentProfileQueries.service.js';
import { allocationOwner } from '../../../../services/dining/allocationOwner.service.js';
import { allocationQueries } from '../../../../services/dining/allocationQueries.service.js';
import { coversDayFilter, periodDay } from '../../../../services/dining/periodDay.js';
import {
  createStudentDiningRebate,
  previewStudentDiningRebate,
  getStudentDiningRebates,
} from '../../../../services/dining/dining-rebate.service.js';
import { createFundsGate, fundsMessage } from '../../../../services/dining/fundsGate.js';
import { getStudentDiningBilling } from '../../../administration/modules/admin/dining-billing.service.js';
import { tagOwner } from '../../../../services/dining/tagOwner.service.js';
import { getSelectionQuestions, validateSelectionAnswers } from './dining.tags.service.js';


const normalizeRollNumber = (value = '') => String(value || '').trim().toUpperCase();

const getAllocationStatus = (period) => {
  const now = new Date();
  if (!period) return 'Unavailable';
  if (period.isArchived) return 'Archived';
  // No self-registration window: the admin assigns caterers manually.
  if (period.registrationEnabled === false) return 'Manual';
  if (now < new Date(period.allocationStartAt)) return 'Not started';
  if (now > new Date(period.allocationEndAt)) return 'Closed';
  return 'Open';
};

const serializeCaterer = (caterer = {}) => ({
  id: caterer._id || caterer.id,
  name: caterer.name,
  email: caterer.email,
});

const serializeCapacity = (entry, catererMap = new Map()) => {
  const catererId = String(entry.catererId?._id || entry.catererId || '');
  const maxStudentCount = Number(entry.maxStudentCount || 0);
  const allocatedCount = Number(entry.allocatedCount || 0);

  return {
    catererId,
    caterer: catererMap.get(catererId) || null,
    maxStudentCount,
    allocatedCount,
    remainingSeats: Math.max(maxStudentCount - allocatedCount, 0),
    isFull: allocatedCount >= maxStudentCount,
  };
};

const serializeAllocation = (allocation = null) => {
  if (!allocation) return null;

  return {
    id: allocation._id || allocation.id,
    periodId: allocation.periodId,
    catererId: allocation.catererId?._id || allocation.catererId,
    caterer: allocation.catererId && typeof allocation.catererId === 'object' && allocation.catererId.name
      ? serializeCaterer(allocation.catererId)
      : null,
    selectedAt: allocation.selectedAt,
    unregistered: Boolean(allocation.unregistered),
  };
};

const serializePortalPeriod = ({ period, allocation = null, tags }) => {
  if (!period) return null;

  const caterers = Array.isArray(period.catererIds)
    ? period.catererIds.filter((item) => item && typeof item === 'object' && item.name).map(serializeCaterer)
    : [];
  const catererMap = new Map(caterers.map((caterer) => [String(caterer.id), caterer]));
  const catererCapacities = Array.isArray(period.catererCapacities)
    ? period.catererCapacities.map((entry) => serializeCapacity(entry, catererMap))
    : [];

  return {
    id: period._id || period.id,
    startDate: period.startDate,
    endDate: period.endDate,
    allocationStartAt: period.allocationStartAt,
    allocationEndAt: period.allocationEndAt,
    // When set, students who haven't chosen by then are assigned automatically.
    autoAllocationAt: period.autoAllocationAt || null,
    allocationStatus: getAllocationStatus(period),
    caterers,
    catererCapacities,
    rebateSettings: null, // rebate rules are global now: GET /students/dining/rebates returns `rules`
    selectedAllocation: serializeAllocation(allocation),
    // Only on the period whose choice window is open: the yes/no questions
    // asked with the caterer choice.
    ...(tags ? { tags } : {}),
  };
};

const getEligibilityFilterForProfile = (profile = {}) => ({
  isArchived: false,
  $or: periodEligibilityClauses(profile, normalizeRollNumber(profile?.rollNumber)),
});

const mapAllocationsByPeriod = (allocations = []) => {
  const allocationByPeriod = new Map();
  allocations.forEach((allocation) => {
    const periodId = String(allocation.periodId?._id || allocation.periodId || '');
    if (periodId) allocationByPeriod.set(periodId, allocation);
  });
  return allocationByPeriod;
};

const getStudentProfileForUser = async (userId, session = null) => {
  return studentProfileQueries.findByUserId(userId, { select: '_id rollNumber status isDayScholar', session, lean: true });
};

const isStudentEligibleForPeriod = (period, profile) => isProfileEligible(period, profile, normalizeRollNumber);

const getStudentVisiblePeriod = async (profile, session = null) => {
  const now = new Date();
  return diningQueries.findOnePeriod(
    {
      isArchived: false,
      registrationEnabled: true,
      allocationStartAt: { $lte: now },
      allocationEndAt: { $gte: now },
      $or: periodEligibilityClauses(profile, normalizeRollNumber(profile?.rollNumber)),
    },
    {
      sort: { allocationEndAt: 1, startDate: 1 },
      session: session || undefined,
    }
  );
};

// A period that requires funds is hidden from a student whose funds don't
// cover it on any of its caterers (and who isn't already allocated there):
// they never see the window, the countdown or the caterer list.
const coveredByFunds = async (period, profile, userId, allocated) => {
  if (!period || allocated || !period.requireFunds) return true;
  const gate = await createFundsGate(period, { studentUserIds: [userId] });
  if (!gate.enabled) return true;
  const catererIds = (period.catererIds || []).map((caterer) => caterer?._id || caterer);
  const student = { studentUserId: userId, rollNumber: profile.rollNumber };
  return (catererIds.length ? catererIds : [null]).some((catererId) => gate.check(student, catererId).ok);
};

export const getStudentDiningPortalState = async (userId) => {
  const profile = await getStudentProfileForUser(userId);
  if (!profile) return notFound('Student profile');

  const now = new Date();
  const eligiblePeriodFilter = getEligibilityFilterForProfile(profile);
  let [currentPeriod, activeAllocationPeriod, upcomingAllocationPeriod, futurePeriods] = await Promise.all([
    diningQueries.findOnePeriod(
      {
        ...eligiblePeriodFilter,
        ...coversDayFilter(now),
      },
      {
        populate: { path: 'catererIds', select: 'name email' },
        sort: { endDate: 1, startDate: 1 },
        lean: true,
      }
    ),
    diningQueries.findOnePeriod(
      {
        ...eligiblePeriodFilter,
        registrationEnabled: true,
        allocationStartAt: { $lte: now },
        allocationEndAt: { $gte: now },
      },
      {
        populate: { path: 'catererIds', select: 'name email' },
        sort: { allocationEndAt: 1, startDate: 1 },
        lean: true,
      }
    ),
    diningQueries.findOnePeriod(
      {
        ...eligiblePeriodFilter,
        registrationEnabled: true,
        allocationStartAt: { $gt: now },
      },
      {
        populate: { path: 'catererIds', select: 'name email' },
        sort: { allocationStartAt: 1, startDate: 1 },
        lean: true,
      }
    ),
    // Service hasn't started yet, whatever its window state: a choice made in
    // a window that has since closed must stay visible until the period runs.
    diningQueries.findPeriods(
      { ...eligiblePeriodFilter, startDate: { $gt: periodDay(now) } },
      {
        populate: { path: 'catererIds', select: 'name email' },
        sort: { startDate: 1 },
        lean: true,
      }
    ),
  ]);

  const periodIds = [
    currentPeriod?._id,
    activeAllocationPeriod?._id,
    upcomingAllocationPeriod?._id,
    ...futurePeriods.map((period) => period._id),
  ].filter(Boolean);
  const uniquePeriodIds = [...new Set(periodIds.map((periodId) => String(periodId)))];
  const allocations = uniquePeriodIds.length > 0
    ? await allocationQueries.findUserAllocationsByPeriods(userId, uniquePeriodIds)
    : [];
  const allocationByPeriod = mapAllocationsByPeriod(allocations);
  const isAllocated = (period) => Boolean(period && allocationByPeriod.has(String(period._id)));
  const [activeCovered, upcomingCovered] = await Promise.all([
    coveredByFunds(activeAllocationPeriod, profile, userId, isAllocated(activeAllocationPeriod)),
    coveredByFunds(upcomingAllocationPeriod, profile, userId, isAllocated(upcomingAllocationPeriod)),
  ]);
  if (!activeCovered) activeAllocationPeriod = null;
  if (!upcomingCovered) upcomingAllocationPeriod = null;
  const activeAllocation = activeAllocationPeriod
    ? allocationByPeriod.get(String(activeAllocationPeriod._id))
    : null;
  const allocatedFuturePeriod = futurePeriods.find((period) => allocationByPeriod.has(String(period._id))) || null;
  const selectionTags = activeAllocationPeriod ? await getSelectionQuestions(activeAllocationPeriod._id) : undefined;

  return success({
    // Mirrors selectStudentDiningCaterer's checks so the UI never offers a
    // choice the server will refuse (e.g. an inactive profile).
    canSelect: Boolean(
      activeAllocationPeriod
      && !activeAllocation
      && isStudentEligibleForPeriod(activeAllocationPeriod, profile)
    ),
    currentPeriod: serializePortalPeriod({
      period: currentPeriod,
      allocation: currentPeriod ? allocationByPeriod.get(String(currentPeriod._id)) : null,
    }),
    activeAllocationPeriod: serializePortalPeriod({
      period: activeAllocationPeriod,
      allocation: activeAllocation,
      tags: selectionTags,
    }),
    upcomingAllocationPeriod: serializePortalPeriod({
      period: upcomingAllocationPeriod,
      allocation: upcomingAllocationPeriod ? allocationByPeriod.get(String(upcomingAllocationPeriod._id)) : null,
    }),
    period: serializePortalPeriod({
      period: activeAllocationPeriod,
      allocation: activeAllocation,
      tags: selectionTags,
    }),
    allocatedUpcomingPeriod: serializePortalPeriod({
      period: allocatedFuturePeriod,
      allocation: allocatedFuturePeriod ? allocationByPeriod.get(String(allocatedFuturePeriod._id)) : null,
    }),
    message: activeAllocationPeriod
      ? 'Dining allocation is open'
      : 'No dining allocation period is open right now',
  });
};

export const selectStudentDiningCaterer = async (userId, catererId, periodId = null, tagAnswers = []) => {
  if (!mongoose.Types.ObjectId.isValid(catererId)) {
    return badRequest('Invalid caterer selected');
  }
  if (periodId && !mongoose.Types.ObjectId.isValid(periodId)) {
    return badRequest('Invalid dining period');
  }

  const profile = await getStudentProfileForUser(userId);
  if (!profile) return notFound('Student profile');

  const period = await getStudentVisiblePeriod(profile);
  if (!period) return badRequest('No dining allocation period is open right now');

  // The student confirmed against the period they were shown; if that one is
  // no longer the open one (closed, archived, edited), don't book another.
  if (periodId && String(period._id) !== String(periodId)) {
    return conflict('This dining period is no longer open for choosing. Please refresh and try again.');
  }

  if (!isStudentEligibleForPeriod(period, profile)) {
    return forbidden('You are not eligible for this dining allocation period');
  }

  // Every live allocation tag of the period must be answered yes/no.
  const tagCheck = await validateSelectionAnswers(period._id, tagAnswers);
  if (tagCheck.error) return badRequest(tagCheck.error);

  // When the period requires it, the student's semester funds must cover the
  // whole period on this caterer.
  const gate = await createFundsGate(period, { studentUserIds: [userId] });
  const funds = gate.check({ studentUserId: userId, rollNumber: profile.rollNumber }, catererId);
  if (!funds.ok) return forbidden(fundsMessage(funds, { self: true }));

  // The seat counter + allocation row are updated atomically inside the owner
  // (capacity-guarded, race-safe); self-select never forces past a full caterer.
  const result = await allocationOwner.assignStudent({
    periodId: period._id,
    studentUserId: userId,
    studentProfileId: profile._id,
    rollNumber: profile.rollNumber,
    catererId,
    force: false,
    allowMove: false,
    // Answers commit in the same transaction as the seat booking.
    afterWrite: tagCheck.answers.length
      ? ({ session }) =>
          tagOwner.setStudentValues(
            {
              studentUserId: userId,
              studentProfileId: profile._id,
              rollNumber: profile.rollNumber,
              answers: tagCheck.answers,
              source: 'student',
              updatedBy: userId,
            },
            { session }
          )
      : null,
  });

  if (!result.ok) {
    if (result.reason === 'already-allocated') {
      return conflict('You have already chosen a caterer for this period');
    }
    const messageByReason = {
      full: 'This caterer is full. Please select another caterer.',
      'caterer-not-in-period': 'Selected caterer is not available in this period',
      contention: 'Seat availability changed. Please try again.',
    };
    return badRequest(messageByReason[result.reason] || 'Unable to select caterer');
  }

  const message = result.status === 'unchanged' ? 'This caterer is already selected' : 'Caterer selected successfully';
  const allocation = result.allocation || null;
  return success({
    status: result.status,
    periodId: String(period._id),
    catererId: String(allocation?.catererId || catererId),
    previousCatererId: result.previousCatererId ? String(result.previousCatererId) : null,
    canSelect: false,
    allocation: allocation
      ? {
          id: allocation._id || allocation.id,
          periodId: allocation.periodId,
          catererId: allocation.catererId,
          selectedAt: allocation.selectedAt,
        }
      : null,
  }, 200, message);
};

export const requestStudentDiningRebate = async (userId, payload = {}) => (
  createStudentDiningRebate({ userId, payload })
);

export const previewStudentDiningRebateRequest = async (userId, payload = {}) => (
  previewStudentDiningRebate({ userId, payload })
);

export const listStudentDiningRebates = async (userId) => (
  getStudentDiningRebates({ userId })
);

export const listStudentDiningBilling = async (userId) => (
  getStudentDiningBilling(userId)
);

export default {
  getStudentDiningPortalState,
  selectStudentDiningCaterer,
  requestStudentDiningRebate,
  previewStudentDiningRebateRequest,
  listStudentDiningRebates,
  listStudentDiningBilling,
};
