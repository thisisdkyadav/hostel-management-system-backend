/**
 * Who can take part in a dining period, with the funds rule applied.
 *
 * Used by the period form's Eligibility tab (live counts, the CSV breakdown and
 * the eligible-students export) and by period validation (the eligible count
 * the caterer seats must cover). Works on a draft period, so it runs before
 * the period exists.
 *
 * Funds rule (period.requireFunds, see services/dining/fundsGate.js): semester
 * funds minus the student's other dining periods charged WITHOUT rebates must
 * cover daily rate x the student's days in this period. The balance after
 * rebates is reported too, for reference only.
 */

import mongoose from 'mongoose';
import { success, badRequest, notFound } from '../../../../services/base/index.js';
import { billingQueries } from '../../../../services/dining/billingQueries.service.js';
import { loadSemesterLedger } from '../../../../services/dining/billingData.js';
import { fundsPosition } from '../../../../services/dining/fundsGate.js';
import { countKeys, isDayKey, studentRange } from '../../../../services/dining/allocationDays.js';
import {
  ELIGIBILITY_MODES,
  ELIGIBILITY_MODE_ALL_HOSTELLERS,
  ELIGIBILITY_MODE_CUSTOM,
} from '../../../../services/dining/diningEligibility.js';
import { studentProfileQueries } from '../../../../services/student/studentProfileQueries.service.js';
import { MAX_BULK_RECORDS } from '../../../../core/constants/system-limits.constants.js';

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const idOf = (value) => String(value?._id || value || '');
const normalizeRoll = (value) => String(value || '').trim().toUpperCase();
const toDay = (key) => new Date(`${key}T00:00:00.000Z`);

const inMode = (mode, profile) => {
  if (profile.status !== 'Active') return false;
  if (mode === ELIGIBILITY_MODE_ALL_HOSTELLERS) return profile.isDayScholar !== true;
  return true;
};

/**
 * Assess a (draft) period. `period` = { _id?, billingPeriodId, startDate, endDate,
 * dailyRate, requireFunds, eligibilityMode, eligibleRollNumbers, studentDateRanges }.
 * Returns { fundsChecked, semester, rate, periodDays, counts, mode, csv, students }.
 * `students` lists the category (custom: every listed roll) with money columns.
 */
export const assessDiningEligibility = async (period) => {
  const mode = period.eligibilityMode;
  const csvRolls = mode === ELIGIBILITY_MODE_CUSTOM ? [...new Set((period.eligibleRollNumbers || []).map(normalizeRoll).filter(Boolean))] : [];
  const rate = Math.max(0, Number(period.dailyRate || 0));
  const semester = period.billingPeriodId && mongoose.Types.ObjectId.isValid(idOf(period.billingPeriodId))
    ? await billingQueries.findBillingPeriodById(idOf(period.billingPeriodId))
    : null;
  const fundsChecked = Boolean(period.requireFunds && rate > 0 && semester);

  const [profiles, ledger] = await Promise.all([
    studentProfileQueries.findDiningEligibilityProfiles(csvRolls),
    fundsChecked ? loadSemesterLedger(semester) : null,
  ]);

  const counts = {
    allActive: profiles.filter((profile) => profile.status === 'Active').length,
    allHostellers: profiles.filter((profile) => profile.status === 'Active' && profile.isDayScholar !== true).length,
  };

  const periodId = idOf(period._id);
  const assess = (profile) => {
    const rollNumber = normalizeRoll(profile.rollNumber);
    const range = studentRange(period, { rollNumber });
    const days = range ? countKeys(range.fromKey, range.toKey) : 0;
    const required = round2(rate * days);
    const money = fundsPosition(ledger?.students.get(idOf(profile.userId)), periodId);
    const hasFunds = !fundsChecked || money.available >= required;
    return {
      rollNumber,
      name: profile.userId?.name || '',
      email: profile.userId?.email || '',
      hostel: profile.currentRoomAllocation?.hostelId?.name || '',
      dayScholar: profile.isDayScholar === true,
      status: profile.status || '',
      days,
      required,
      ...money,
      shortBy: hasFunds ? 0 : round2(required - money.available),
      hasFunds,
    };
  };

  let students;
  let csv = null;
  if (mode === ELIGIBILITY_MODE_CUSTOM) {
    const byRoll = new Map(profiles.map((profile) => [normalizeRoll(profile.rollNumber), profile]));
    const notFound = [];
    const inactive = [];
    students = [];
    for (const rollNumber of csvRolls) {
      const profile = byRoll.get(rollNumber);
      if (!profile) { notFound.push(rollNumber); students.push({ rollNumber, problem: 'Not in SMS', hasFunds: false, eligible: false }); continue; }
      const row = assess(profile);
      if (profile.status !== 'Active') { inactive.push(rollNumber); students.push({ ...row, problem: `Not active (${profile.status || 'no status'})`, eligible: false }); continue; }
      students.push({ ...row, problem: row.hasFunds ? '' : 'Not enough funds', eligible: row.hasFunds });
    }
    csv = { uploaded: csvRolls.length, active: csvRolls.length - notFound.length - inactive.length, notFound, inactive };
  } else {
    students = profiles
      .filter((profile) => inMode(mode, profile))
      .map((profile) => {
        const row = assess(profile);
        return { ...row, problem: row.hasFunds ? '' : 'Not enough funds', eligible: row.hasFunds };
      });
  }

  const inCategory = mode === ELIGIBILITY_MODE_CUSTOM ? csv.active : students.length;
  const eligible = students.filter((row) => row.eligible).length;
  return {
    fundsChecked,
    semester: semester ? { id: idOf(semester), name: semester.name } : null,
    rate,
    counts,
    mode: { eligibilityMode: mode, inCategory, eligible, withoutFunds: inCategory - eligible },
    csv,
    students,
  };
};

const ELIGIBILITY_SET = new Set(ELIGIBILITY_MODES);

/**
 * POST /admin/dining-periods/eligibility-preview. Body: the form's draft
 * (periodId, billingPeriodId, startDate, endDate, dailyRate, requireFunds,
 * eligibilityMode, eligibleRollNumbers, studentDateRanges, includeStudents).
 * Students are returned for custom lists or when includeStudents is set.
 */
export const previewDiningEligibility = async (body = {}) => {
  const startKey = String(body.startDate || '').slice(0, 10);
  const endKey = String(body.endDate || '').slice(0, 10);
  if (!isDayKey(startKey) || !isDayKey(endKey) || startKey > endKey) return badRequest('Pick the period\'s start and end dates first');
  const eligibilityMode = ELIGIBILITY_SET.has(body.eligibilityMode) ? body.eligibilityMode : ELIGIBILITY_MODE_ALL_HOSTELLERS;
  const eligibleRollNumbers = Array.isArray(body.eligibleRollNumbers) ? body.eligibleRollNumbers : [];
  if (eligibleRollNumbers.length > MAX_BULK_RECORDS) return badRequest(`Maximum ${MAX_BULK_RECORDS} roll numbers are allowed per request`);
  const periodId = body.periodId && mongoose.Types.ObjectId.isValid(String(body.periodId)) ? String(body.periodId) : null;
  if (body.billingPeriodId && !mongoose.Types.ObjectId.isValid(String(body.billingPeriodId))) return badRequest('Invalid semester');
  if (body.billingPeriodId && !(await billingQueries.findBillingPeriodById(String(body.billingPeriodId)))) return notFound('Semester');

  const result = await assessDiningEligibility({
    _id: periodId,
    billingPeriodId: body.billingPeriodId || null,
    startDate: toDay(startKey),
    endDate: toDay(endKey),
    dailyRate: Number(body.dailyRate || 0),
    requireFunds: Boolean(body.requireFunds),
    eligibilityMode,
    eligibleRollNumbers,
    studentDateRanges: (Array.isArray(body.studentDateRanges) ? body.studentDateRanges : []).map((row) => ({
      rollNumber: normalizeRoll(row?.rollNumber),
      startDay: isDayKey(row?.startDay) ? row.startDay : null,
      endDay: isDayKey(row?.endDay) ? row.endDay : null,
    })),
  });
  const includeStudents = Boolean(body.includeStudents) || eligibilityMode === ELIGIBILITY_MODE_CUSTOM;
  return success({ ...result, periodDays: countKeys(startKey, endKey), students: includeStudents ? result.students : undefined });
};

export default { assessDiningEligibility, previewDiningEligibility };
