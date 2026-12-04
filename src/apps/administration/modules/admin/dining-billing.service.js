/**
 * Dining Billing Service — semesters and student funds.
 *
 * A semester (DiningBillingPeriod) has its own start/end dates; every dining
 * period belongs to exactly one semester and lies inside its dates. Each
 * student has a per-semester account with two funds: the institute fund (the
 * semester mess fee) and the HCU fund (paid to the Hostel Coordination Unit).
 * Charges are DERIVED ON READ by the charge engine (services/dining/billingEngine.js):
 * daily rate x every served day that is not an approved rebate day, each day
 * billed to the caterer serving the student that day.
 * Balance = institute + HCU - charges to date.
 */

import mongoose from 'mongoose';
import { success, notFound, badRequest } from '../../../../services/base/index.js';
import { diningQueries } from '../../../../services/dining/diningQueries.service.js';
import { userQueries } from '../../../../services/user/userQueries.service.js';
import { studentProfileQueries } from '../../../../services/student/studentProfileQueries.service.js';
import { payEatQueries } from '../../../../services/dining/payEatQueries.service.js';
import { allocationQueries } from '../../../../services/dining/allocationQueries.service.js';
import { MAX_BULK_RECORDS } from '../../../../core/constants/system-limits.constants.js';
import { billingOwner } from '../../../../services/dining/billingOwner.service.js';
import { billingQueries } from '../../../../services/dining/billingQueries.service.js';
import { findSemesterPeriods, loadSemesterLedger } from '../../../../services/dining/billingData.js';
import { dayKeyOf, isDayKey, periodRange } from '../../../../services/dining/allocationDays.js';

const VALID_MODES = new Set(['add', 'deduct', 'set']);
const VALID_FUNDS = new Set(['institute', 'hcu']);

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const idOf = (value) => String(value?._id || value || '');

const normalizeRollNumber = (value = '') => String(value || '').trim().toUpperCase();

/** "YYYY-MM-DD" (or a date) -> UTC midnight Date, the stored form of period/semester days. */
const toStoredDay = (value) => {
  const key = typeof value === 'string' && isDayKey(value.slice(0, 10)) ? value.slice(0, 10) : dayKeyOf(value);
  return key ? new Date(`${key}T00:00:00.000Z`) : null;
};

const formatDay = (value) => new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

const serializeSemesterPeriod = (period) => ({
  id: idOf(period),
  startDate: period.startDate,
  endDate: period.endDate,
  dailyRate: Math.max(0, Number(period.dailyRate || 0)),
  requireFunds: Boolean(period.requireFunds),
  isArchived: Boolean(period.isArchived),
});

const serializeBillingPeriod = (semester, { periods = [], summary = null } = {}) => ({
  id: idOf(semester),
  name: semester.name,
  note: semester.note || '',
  isArchived: Boolean(semester.isArchived),
  startDate: semester.startDate || null,
  endDate: semester.endDate || null,
  diningPeriodIds: periods.map(idOf),
  diningPeriods: periods.map(serializeSemesterPeriod),
  summary,
  createdAt: semester.createdAt,
  updatedAt: semester.updatedAt,
});

const serializeBill = (bill, period, catererNames) => ({
  periodId: idOf(period),
  startDate: period.startDate,
  endDate: period.endDate,
  dailyRate: bill.dailyRate,
  fromKey: bill.fromKey,
  toKey: bill.toKey,
  totalDays: bill.days,
  rebateDays: bill.rebateDays,
  longRebateDays: bill.longDays,
  shortRebateDays: bill.shortDays,
  chargeableDays: bill.payableDays,
  amount: bill.amount,
  toDate: {
    totalDays: bill.toDate.days,
    rebateDays: bill.toDate.rebateDays,
    chargeableDays: bill.toDate.payableDays,
    amount: bill.toDate.amount,
  },
  byCaterer: bill.byCaterer.map((part) => ({
    catererId: part.catererId,
    catererName: catererNames.get(part.catererId) || 'Caterer',
    fromKey: part.fromKey,
    toKey: part.toKey,
    totalDays: part.days,
    rebateDays: part.rebateDays,
    chargeableDays: part.payableDays,
    amount: part.amount,
  })),
});

const loadCatererNames = async () => {
  const caterers = await diningQueries.findCaterers({}, { select: 'name', lean: true });
  return new Map(caterers.map((caterer) => [idOf(caterer), caterer.name]));
};

// ---------------------------------------------------------------------------
// Computed loaders (shared by admin list + detail, office views)
// ---------------------------------------------------------------------------

/**
 * Every student of a semester (accounts ∪ allocations) with funds, charges and
 * balance. Returns { accounts, summary, periods }.
 */
export const loadBillingPeriodAccounts = async (semester, { withNames = true } = {}) => {
  const ledger = await loadSemesterLedger(semester);
  const students = [...ledger.students.values()];
  const catererNames = await loadCatererNames();

  const userIds = students.map((student) => student.studentUserId);
  const users = withNames && userIds.length
    ? await userQueries.findUsers({ _id: { $in: userIds } }, { select: 'name email profileImage', lean: true })
    : [];
  const userById = new Map(users.map((user) => [idOf(user), user]));

  const accounts = students.map((student) => {
    const user = userById.get(student.studentUserId) || null;
    return {
      studentUserId: student.studentUserId,
      studentProfileId: student.studentProfileId,
      rollNumber: student.rollNumber,
      name: user?.name || '',
      email: user?.email || '',
      profileImage: user?.profileImage || '',
      accountId: student.account ? idOf(student.account) : null,
      adjustmentCount: Array.isArray(student.account?.adjustments) ? student.account.adjustments.length : 0,
      instituteAmount: student.instituteAmount,
      hcuAmount: student.hcuAmount,
      funds: student.funds,
      // Back-compat name for "money in": both funds together.
      allocatedAmount: student.funds,
      totalCharged: student.totalCharged,
      projectedCharges: student.projectedCharges,
      balance: student.balance,
      projectedBalance: student.projectedBalance,
      clearance: student.clearance,
      perPeriod: student.bills
        .slice()
        .sort((a, b) => new Date(a.period.startDate) - new Date(b.period.startDate))
        .map((entry) => serializeBill(entry.bill, entry.period, catererNames)),
    };
  });

  accounts.sort((a, b) => String(a.rollNumber).localeCompare(String(b.rollNumber), undefined, { numeric: true }));

  const summary = accounts.reduce((acc, account) => {
    acc.totalInstitute = round2(acc.totalInstitute + account.instituteAmount);
    acc.totalHcu = round2(acc.totalHcu + account.hcuAmount);
    acc.totalCharged = round2(acc.totalCharged + account.totalCharged);
    acc.totalProjected = round2(acc.totalProjected + account.projectedCharges);
    acc.studentCount += 1;
    if (account.clearance === 'dues') acc.duesCount += 1;
    return acc;
  }, { totalInstitute: 0, totalHcu: 0, totalCharged: 0, totalProjected: 0, studentCount: 0, duesCount: 0 });
  summary.totalAllocated = round2(summary.totalInstitute + summary.totalHcu);
  summary.totalBalance = round2(summary.totalAllocated - summary.totalCharged);

  return { accounts, summary, periods: ledger.periods };
};

// ---------------------------------------------------------------------------
// Admin: semester CRUD
// ---------------------------------------------------------------------------

const validateBillingPeriodPayload = async (payload = {}, existing = null) => {
  const name = String(payload.name || '').trim();
  if (!name) return { error: 'Semester name is required' };

  const startDate = toStoredDay(payload.startDate);
  const endDate = toStoredDay(payload.endDate);
  if (!startDate || !endDate) return { error: 'Semester start date and end date are required' };
  if (startDate > endDate) return { error: 'Semester start date must be before or equal to its end date' };

  const clash = await billingQueries.findOverlappingBillingPeriod({ startDate, endDate, excludeId: existing?._id });
  if (clash) {
    return { error: `Semester dates overlap "${clash.name}" (${formatDay(clash.startDate)} – ${formatDay(clash.endDate)})` };
  }

  if (existing) {
    const periods = await findSemesterPeriods(existing._id, { select: 'startDate endDate' });
    const fromKey = dayKeyOf(startDate);
    const toKey = dayKeyOf(endDate);
    const outside = periods.find((period) => {
      const range = periodRange(period);
      return range.fromKey < fromKey || range.toKey > toKey;
    });
    if (outside) {
      return { error: `The dining period ${formatDay(outside.startDate)} – ${formatDay(outside.endDate)} would fall outside these dates` };
    }
  }

  return { data: { name, startDate, endDate, note: String(payload.note || '').trim() } };
};

const withSummary = async (semester) => {
  const { summary, periods } = await loadBillingPeriodAccounts(semester, { withNames: false });
  return serializeBillingPeriod(semester, { periods, summary });
};

export const getBillingPeriods = async (archive = 'false') => {
  const semesters = await billingQueries.findBillingPeriods(archive);
  const serialized = await Promise.all(semesters.map(withSummary));
  return success(serialized);
};

/** Lightweight semester list for pickers (period form): no charge computation. */
export const getSemesterOptions = async () => {
  const semesters = await billingQueries.findAllBillingPeriods();
  return success(semesters.map((semester) => ({
    id: idOf(semester),
    name: semester.name,
    startDate: semester.startDate || null,
    endDate: semester.endDate || null,
    isArchived: Boolean(semester.isArchived),
  })));
};

export const createBillingPeriod = async (payload = {}) => {
  const validation = await validateBillingPeriodPayload(payload);
  if (validation.error) return badRequest(validation.error);

  const created = await billingOwner.createBillingPeriod(validation.data);
  return success(serializeBillingPeriod(created), 201, 'Semester created successfully');
};

export const updateBillingPeriod = async (billingPeriodId, payload = {}) => {
  if (!mongoose.Types.ObjectId.isValid(billingPeriodId)) return badRequest('Invalid semester');

  const existing = await billingQueries.findBillingPeriodById(billingPeriodId);
  if (!existing) return notFound('Semester');

  const validation = await validateBillingPeriodPayload(payload, existing);
  if (validation.error) return badRequest(validation.error);

  const updated = await billingOwner.updateBillingPeriod(billingPeriodId, validation.data);
  if (!updated) return notFound('Semester');

  return success(await withSummary(updated), 200, 'Semester updated successfully');
};

export const changeBillingPeriodArchiveStatus = async (billingPeriodId, status) => {
  if (!mongoose.Types.ObjectId.isValid(billingPeriodId)) return badRequest('Invalid semester');

  if (!status) {
    const existing = await billingQueries.findBillingPeriodById(billingPeriodId);
    if (!existing) return notFound('Semester');
    if (existing.startDate && existing.endDate) {
      const clash = await billingQueries.findOverlappingBillingPeriod({ startDate: existing.startDate, endDate: existing.endDate, excludeId: existing._id });
      if (clash) return badRequest(`Cannot unarchive: dates overlap "${clash.name}"`);
    }
  }

  const updated = await billingOwner.setBillingPeriodArchived(billingPeriodId, status);
  if (!updated) return notFound('Semester');

  return success(
    serializeBillingPeriod(updated),
    200,
    updated.isArchived ? 'Semester archived successfully' : 'Semester unarchived successfully',
  );
};

export const getBillingPeriodAccounts = async (billingPeriodId) => {
  if (!mongoose.Types.ObjectId.isValid(billingPeriodId)) return badRequest('Invalid semester');

  const semester = await billingQueries.findBillingPeriodById(billingPeriodId);
  if (!semester) return notFound('Semester');

  const { accounts, summary, periods } = await loadBillingPeriodAccounts(semester);

  return success({
    billingPeriod: serializeBillingPeriod(semester, { periods, summary }),
    accounts,
  });
};

/** One student's fund history (adjustments, newest first) for a semester. */
export const getBillingAccountHistory = async (billingPeriodId, studentUserId) => {
  if (!mongoose.Types.ObjectId.isValid(billingPeriodId) || !mongoose.Types.ObjectId.isValid(String(studentUserId))) {
    return badRequest('Invalid semester or student');
  }
  const account = await billingQueries.findAccountByPeriodAndUser(billingPeriodId, studentUserId);
  const performerIds = [...new Set((account?.adjustments || []).map((entry) => idOf(entry.performedBy)).filter(Boolean))];
  const performers = performerIds.length ? await userQueries.findUsers({ _id: { $in: performerIds } }, { select: 'name', lean: true }) : [];
  const nameById = new Map(performers.map((user) => [idOf(user), user.name]));
  const adjustments = (account?.adjustments || [])
    .map((entry) => ({
      fund: entry.fund || 'institute',
      mode: entry.mode,
      amount: entry.amount,
      after: entry.allocatedAfter,
      reference: entry.reference || '',
      paidOn: entry.paidOn || null,
      note: entry.note || '',
      performedBy: nameById.get(idOf(entry.performedBy)) || '',
      performedAt: entry.performedAt,
    }))
    .reverse();
  return success({ adjustments });
};

/**
 * Apply fund changes by roll number: { fund, mode, entries: [{ rollNumber, amount, reference?, paidOn?, note? }] }.
 * fund 'institute' (semester fee) or 'hcu' (paid to the Hostel Coordination Unit).
 */
export const bulkUpdateBillingAccounts = async (billingPeriodId, { fund = 'institute', mode, entries = [], performedBy } = {}) => {
  if (!mongoose.Types.ObjectId.isValid(billingPeriodId)) return badRequest('Invalid semester');

  const normalizedFund = String(fund || 'institute').trim().toLowerCase();
  if (!VALID_FUNDS.has(normalizedFund)) return badRequest('Invalid fund. Use institute or hcu');

  const normalizedMode = String(mode || '').trim().toLowerCase();
  if (!VALID_MODES.has(normalizedMode)) return badRequest('Invalid mode. Use add, deduct, or set');

  if (!Array.isArray(entries) || entries.length === 0) return badRequest('Please provide at least one row');
  if (entries.length > MAX_BULK_RECORDS) return badRequest(`Maximum ${MAX_BULK_RECORDS} rows are allowed per upload`);

  const semester = await billingQueries.findBillingPeriodById(billingPeriodId);
  if (!semester) return notFound('Semester');
  if (semester.isArchived) return badRequest('Cannot modify funds for an archived semester');

  const normalized = entries.map((entry) => {
    const rawPaidOn = String(entry?.paidOn || '').trim();
    return {
      rollNumber: normalizeRollNumber(entry?.rollNumber),
      amount: Number(entry?.amount),
      reference: String(entry?.reference || '').trim().slice(0, 120),
      paidOn: rawPaidOn ? (isDayKey(rawPaidOn.slice(0, 10)) ? rawPaidOn.slice(0, 10) : 'invalid') : null,
      note: String(entry?.note || '').trim().slice(0, 300),
    };
  });

  const rollNumbers = [...new Set(normalized.map((entry) => entry.rollNumber).filter(Boolean))];
  const profiles = rollNumbers.length
    ? await studentProfileQueries.findByRollNumbers(rollNumbers, { select: '_id userId rollNumber', lean: true })
    : [];
  const profileByRoll = new Map(profiles.map((profile) => [normalizeRollNumber(profile.rollNumber), profile]));

  const skipped = [];
  let updated = 0;

  for (const entry of normalized) {
    if (!entry.rollNumber) {
      skipped.push({ rollNumber: '(blank)', reason: 'Missing roll number' });
      continue;
    }
    if (!Number.isFinite(entry.amount) || entry.amount < 0) {
      skipped.push({ rollNumber: entry.rollNumber, reason: 'Invalid amount' });
      continue;
    }
    if (entry.paidOn === 'invalid') {
      skipped.push({ rollNumber: entry.rollNumber, reason: 'Invalid payment date (use YYYY-MM-DD)' });
      continue;
    }
    const profile = profileByRoll.get(entry.rollNumber);
    if (!profile || !profile.userId) {
      skipped.push({ rollNumber: entry.rollNumber, reason: 'Roll number not found' });
      continue;
    }

    // Atomic per-account upsert via the owner (no read-modify-write race).
    // eslint-disable-next-line no-await-in-loop
    await billingOwner.applyFundAdjustment({
      billingPeriodId,
      studentUserId: profile.userId,
      studentProfileId: profile._id,
      rollNumber: entry.rollNumber,
      fund: normalizedFund,
      mode: normalizedMode,
      amount: entry.amount,
      reference: entry.reference,
      paidOn: entry.paidOn,
      note: entry.note,
      performedBy,
    });
    updated += 1;
  }

  return success(
    { updated, skipped, total: normalized.length },
    200,
    `${updated} account(s) updated${skipped.length ? `, ${skipped.length} skipped` : ''}`,
  );
};

// ---------------------------------------------------------------------------
// Student: billing overview
// ---------------------------------------------------------------------------

export const getStudentDiningBilling = async (userId) => {
  const profile = await studentProfileQueries.findByUserId(userId, { select: '_id', lean: true });
  if (!profile) return success({ billingPeriods: [] });

  const [accounts, allocations, payEatRows] = await Promise.all([
    billingQueries.findAccountBillingPeriodIdsByUser(userId),
    allocationQueries.findAllocationPeriodIdsByUser(userId),
    payEatQueries.findByStudent(userId),
  ]);
  // Pay and Eat: paid separately (not from semester funds), shown as its own category.
  const paidToEat = payEatRows.filter((row) => row.status === 'verified');

  const semesterIds = new Set(accounts.map((account) => idOf(account.billingPeriodId)));
  const periodIds = [...allocations.map((allocation) => allocation.periodId), ...paidToEat.map((row) => row.periodId)];
  const semesterOfPeriod = new Map();
  if (periodIds.length > 0) {
    const periods = await diningQueries.findPeriods({ _id: { $in: periodIds } }, { select: 'billingPeriodId', lean: true });
    periods.forEach((period) => {
      if (!period.billingPeriodId) return;
      semesterIds.add(idOf(period.billingPeriodId));
      semesterOfPeriod.set(idOf(period), idOf(period.billingPeriodId));
    });
  }
  if (semesterIds.size === 0) return success({ billingPeriods: [] });

  const semesters = await billingQueries.findBillingPeriodsByIds([...semesterIds], { activeOnly: true });
  const catererNames = await loadCatererNames();

  const result = await Promise.all(
    semesters.map(async (semester) => {
      const ledger = await loadSemesterLedger(semester, { studentUserIds: [userId] });
      const entry = ledger.students.get(idOf(userId));
      return {
        id: idOf(semester),
        name: semester.name,
        note: semester.note || '',
        startDate: semester.startDate || null,
        endDate: semester.endDate || null,
        instituteAmount: entry?.instituteAmount || 0,
        hcuAmount: entry?.hcuAmount || 0,
        allocatedAmount: entry?.funds || 0,
        totalCharged: entry?.totalCharged || 0,
        projectedCharges: entry?.projectedCharges || 0,
        balance: entry?.balance || 0,
        clearance: entry?.clearance || 'cleared',
        payAndEat: paidToEat
          .filter((row) => semesterOfPeriod.get(idOf(row.periodId)) === idOf(semester))
          .sort((a, b) => a.fromKey.localeCompare(b.fromKey))
          .map((row) => ({
            id: idOf(row),
            periodId: idOf(row.periodId),
            fromKey: row.fromKey,
            toKey: row.toKey,
            days: row.days,
            dailyRate: row.dailyRate,
            amount: row.amount,
            catererName: catererNames.get(idOf(row.catererId)) || '',
            utr: row.payment?.utr || '',
            paidOn: row.payment?.paidOn || '',
          })),
        perPeriod: (entry?.bills || [])
          .slice()
          .sort((a, b) => new Date(a.period.startDate) - new Date(b.period.startDate))
          .map((item) => serializeBill(item.bill, item.period, catererNames)),
      };
    }),
  );

  result.sort((a, b) => (b.startDate ? new Date(b.startDate).getTime() : 0) - (a.startDate ? new Date(a.startDate).getTime() : 0));

  return success({ billingPeriods: result });
};

export default {
  loadBillingPeriodAccounts,
  getBillingPeriods,
  getSemesterOptions,
  createBillingPeriod,
  updateBillingPeriod,
  changeBillingPeriodArchiveStatus,
  getBillingPeriodAccounts,
  getBillingAccountHistory,
  bulkUpdateBillingAccounts,
  getStudentDiningBilling,
};
