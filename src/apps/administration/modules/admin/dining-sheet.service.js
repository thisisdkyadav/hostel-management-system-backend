/**
 * Dining Sheet — the college mess workbook, computed live (read-only).
 *
 * One semester at a time. Returns everything the sheet page needs to draw
 * the "Master" tab (each student's funds, bill per dining period, balance)
 * and one tab per dining period (each student's days, long / short rebates,
 * payable days and bill per caterer, then student and caterer totals).
 * Every number comes from the charge engine, so it matches the semester
 * (billing) pages exactly.
 */

import mongoose from 'mongoose';
import { success, notFound, badRequest } from '../../../../services/base/index.js';
import { diningQueries } from '../../../../services/dining/diningQueries.service.js';
import { billingQueries } from '../../../../services/dining/billingQueries.service.js';
import { studentProfileQueries } from '../../../../services/student/studentProfileQueries.service.js';
import { loadSemesterLedger } from '../../../../services/dining/billingData.js';
import { catererRange, countKeys, periodRange, studentDateRange } from '../../../../services/dining/allocationDays.js';

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const idOf = (value) => String(value?._id || value || '');

const identityOf = (profile) => {
  const allocation = profile?.currentRoomAllocation;
  const room = allocation?.roomId;
  return {
    name: profile?.userId?.name || '',
    email: profile?.userId?.email || '',
    hostel: allocation?.hostelId?.name || '',
    unit: room?.unitId?.unitNumber || '',
    room: room?.roomNumber || '',
    course: profile?.degree || '',
    department: profile?.department || '',
  };
};

const tally = (bill) => ({
  days: bill.days,
  longDays: bill.longDays,
  shortDays: bill.shortDays,
  rebateDays: bill.rebateDays,
  payableDays: bill.payableDays,
  amount: bill.amount,
  eatenDays: bill.eatenDays,
  catererDays: bill.catererDays,
  catererAmount: bill.catererAmount,
});
const FIELDS = ['days', 'longDays', 'shortDays', 'rebateDays', 'payableDays', 'amount', 'eatenDays', 'catererDays', 'catererAmount'];
const zeroTally = () => Object.fromEntries(FIELDS.map((field) => [field, 0]));

export const getDiningSheet = async (semesterId) => {
  if (!mongoose.Types.ObjectId.isValid(semesterId)) return badRequest('Invalid semester');
  const semester = await billingQueries.findBillingPeriodById(semesterId);
  if (!semester) return notFound('Semester');

  const ledger = await loadSemesterLedger(semester);
  const students = [...ledger.students.values()];
  const userIds = students.map((student) => student.studentUserId);

  const [profiles, caterers] = await Promise.all([
    userIds.length ? studentProfileQueries.findDiningStudentDetailsByUserIds(userIds) : [],
    diningQueries.findCaterers({}, { select: 'name', lean: true }),
  ]);
  const profileByUser = new Map(profiles.map((profile) => [idOf(profile.userId), profile]));
  const catererName = new Map(caterers.map((caterer) => [idOf(caterer), caterer.name]));

  const periods = ledger.periods.map((period) => {
    const range = periodRange(period);
    return {
      id: idOf(period),
      startDate: period.startDate,
      endDate: period.endDate,
      fromKey: range.fromKey,
      toKey: range.toKey,
      days: countKeys(range.fromKey, range.toKey),
      dailyRate: Math.max(0, Number(period.dailyRate || 0)),
      isArchived: Boolean(period.isArchived),
      caterers: (period.catererCapacities || []).map((entry) => {
        const served = catererRange(period, entry.catererId);
        return {
          id: idOf(entry.catererId),
          name: catererName.get(idOf(entry.catererId)) || 'Caterer',
          fromKey: served?.fromKey || null,
          toKey: served?.toKey || null,
          days: served ? countKeys(served.fromKey, served.toKey) : 0,
        };
      }),
    };
  });
  const periodOrder = new Map(periods.map((period, index) => [period.id, index]));

  const rows = students.map((student) => {
    const profile = profileByUser.get(student.studentUserId);
    const byPeriod = {};
    for (const { allocation, period, bill } of student.bills) {
      const listed = studentDateRange(period, allocation.rollNumber);
      byPeriod[idOf(period)] = {
        catererId: idOf(allocation.catererId),
        caterer: catererName.get(idOf(allocation.catererId)) || 'Caterer',
        unregistered: Boolean(allocation.unregistered),
        catererPay: bill.catererPay,
        stoppedAfter: allocation.endDay || null,
        movedMidPeriod: (allocation.catererHistory || []).length > 0,
        partial: listed ? { startDay: listed.startDay || null, endDay: listed.endDay || null } : null,
        fromKey: bill.fromKey,
        toKey: bill.toKey,
        ...tally(bill),
        toDate: tally(bill.toDate),
        byCaterer: Object.fromEntries(bill.byCaterer.map((part) => [part.catererId, { fromKey: part.fromKey, toKey: part.toKey, ...tally(part) }])),
      };
    }
    const billTotal = round2(Object.values(byPeriod).reduce((sum, entry) => sum + entry.amount, 0));
    return {
      studentUserId: student.studentUserId,
      rollNumber: student.rollNumber || profile?.rollNumber || '',
      ...identityOf(profile),
      instituteAmount: student.instituteAmount,
      hcuAmount: student.hcuAmount,
      funds: student.funds,
      periods: byPeriod,
      billTotal,
      chargedToDate: student.totalCharged,
      balance: round2(student.funds - billTotal),
    };
  });

  rows.sort((a, b) => (a.hostel || '~').localeCompare(b.hostel || '~')
    || String(a.rollNumber).localeCompare(String(b.rollNumber), undefined, { numeric: true }));

  // Per period and caterer: student bill vs caterer bill totals.
  const totals = Object.fromEntries(periods.map((period) => [period.id, { students: 0, ...zeroTally(), byCaterer: {} }]));
  rows.forEach((row) => {
    Object.entries(row.periods).forEach(([periodId, entry]) => {
      const total = totals[periodId];
      if (!total) return;
      total.students += 1;
      FIELDS.forEach((field) => { total[field] = round2(total[field] + entry[field]); });
      Object.entries(entry.byCaterer).forEach(([catererId, part]) => {
        if (!total.byCaterer[catererId]) total.byCaterer[catererId] = { students: 0, ...zeroTally() };
        const slot = total.byCaterer[catererId];
        slot.students += 1;
        FIELDS.forEach((field) => { slot[field] = round2(slot[field] + part[field]); });
      });
    });
  });

  const summary = rows.reduce((acc, row) => {
    acc.institute = round2(acc.institute + row.instituteAmount);
    acc.hcu = round2(acc.hcu + row.hcuAmount);
    acc.bills = round2(acc.bills + row.billTotal);
    acc.balance = round2(acc.balance + row.balance);
    return acc;
  }, { students: rows.length, institute: 0, hcu: 0, bills: 0, balance: 0 });

  return success({
    semester: {
      id: idOf(semester),
      name: semester.name,
      startDate: semester.startDate || null,
      endDate: semester.endDate || null,
      days: semester.startDate && semester.endDate ? countKeys(periodRange(semester).fromKey, periodRange(semester).toKey) : 0,
    },
    periods: periods.sort((a, b) => periodOrder.get(a.id) - periodOrder.get(b.id)),
    rows,
    totals,
    summary,
  });
};

export default { getDiningSheet };
