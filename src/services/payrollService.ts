import { canonicalDb as db } from '../db/canonicalClient';
import { generateId } from '../utils/generateId';
import { PayPolicy, PayrollRun, PayrollSlip, PayrollDisbursement } from '../types/payroll';
import { getStaffAttendance } from './hrService';

// Accrual / Double Entry logic depends on chart of accounts:
// 'acc_salary_expense', 'acc_salary_payable'

export async function createPayrollRun(
  month: string, 
  runScope: string, 
  periodId: string, 
  policyId: string,
  staffIds: string[]
): Promise<PayrollRun> {
  return db.transaction('rw', [db.payrollRuns, db.payrollSlips, db.payPolicies, db.employmentTerms, db.staff, db.staffAttendance], async (tx) => {
    // Prevent duplicate active runs
    const existing = await tx.payrollRuns.where('[month+runScope]').equals([month, runScope]).toArray();
    if (existing.some(r => r.state !== 'reversed')) {
      throw new Error(`An active payroll run already exists for ${month} (${runScope})`);
    }

    const policy = await tx.payPolicies.get(policyId);
    if (!policy) throw new Error('Policy not found');

    const runId = generateId('run_');
    
    const slipsToPut: PayrollSlip[] = [];
    const monthStart = `${month}-01`;
    const lastDay = new Date(parseInt(month.split('-')[0]), parseInt(month.split('-')[1]), 0).getDate();
    const monthEnd = `${month}-${lastDay}`;

    for (const staffId of staffIds) {
      const terms = await tx.employmentTerms.where('staffId').equals(staffId).toArray();
      const activeTerm = terms.find(t => {
        if (t.startDate > monthEnd) return false;
        if (t.endDate && t.endDate < monthStart) return false;
        return t.status === 'active';
      });

      if (!activeTerm) continue; // Skip non-eligible staff

      // Fetch attendance inside transaction scope
      const attendance = await getStaffAttendance(staffId, monthStart, monthEnd, tx);
      const workedDays = attendance.filter(a => a.status === 'present').length;
      const leaveDays = attendance.filter(a => a.status === 'leave').length;
      const absentDays = attendance.filter(a => a.status === 'absent').length;
      const totalDays = lastDay;

      // Simplistic Proration
      const prorationFactor = Math.max(0, (totalDays - absentDays) / totalDays);

      const staffDoc = await tx.staff.get(staffId);
      const basicSalaryMinor =
        staffDoc?.basicSalary && Number(staffDoc.basicSalary) > 0
          ? Math.round(Number(staffDoc.basicSalary) * 100)
          : 10000 * 100;
      
      let allowancesMinor = 0;
      let deductionsMinor = 0;
      const explicitAllowances: { code: string; name: string; amountMinor: number }[] = [];
      const explicitDeductions: { code: string; name: string; amountMinor: number }[] = [];

      for (const allow of policy.allowances) {
        const amount = allow.type === 'fixed' ? allow.value * 100 : Math.floor(basicSalaryMinor * (allow.value / 100));
        if (amount > 0) { // Preserve explicit zero by omitting or storing zero explicitly
          allowancesMinor += amount;
          explicitAllowances.push({ code: allow.code, name: allow.name, amountMinor: amount });
        } else if (allow.value === 0) {
          explicitAllowances.push({ code: allow.code, name: allow.name, amountMinor: 0 }); // Explicit zero
        }
      }

      for (const ded of policy.deductions) {
        const amount = ded.type === 'fixed' ? ded.value * 100 : Math.floor(basicSalaryMinor * (ded.value / 100));
        if (amount > 0) {
          deductionsMinor += amount;
          explicitDeductions.push({ code: ded.code, name: ded.name, amountMinor: amount });
        } else if (ded.value === 0) {
          explicitDeductions.push({ code: ded.code, name: ded.name, amountMinor: 0 }); // Explicit zero
        }
      }

      const grossSalaryMinor = Math.floor((basicSalaryMinor + allowancesMinor) * prorationFactor);
      const totalDeductionsMinor = Math.floor(deductionsMinor * prorationFactor);
      const netSalaryMinor = grossSalaryMinor - totalDeductionsMinor;

      slipsToPut.push({
        id: generateId('slip_'),
        runId,
        staffId,
        employmentTermId: activeTerm.id,
        totalDays,
        workedDays,
        leaveDays,
        absentDays,
        prorationFactor,
        basicSalaryMinor,
        allowances: explicitAllowances,
        deductions: explicitDeductions,
        grossSalaryMinor,
        totalDeductionsMinor,
        netSalaryMinor,
        paidAmountMinor: 0,
        state: 'unpaid'
      });
    }

    const run: PayrollRun = {
      id: runId,
      periodId,
      month,
      runScope,
      state: 'draft',
      policySnapshot: policy,
      createdAt: new Date().toISOString()
    };

    await tx.payrollRuns.add(run);
    await tx.payrollSlips.bulkAdd(slipsToPut);

    return run;
  });
}

export async function approveAndAccruePayroll(runId: string, approvedBy: string): Promise<void> {
  return db.transaction('rw', db.payrollRuns, db.payrollSlips, db.journals, db.journalLines, async (tx) => {
    const run = await tx.payrollRuns.get(runId);
    if (!run || run.state !== 'draft') throw new Error('Invalid run state for approval');

    const slips = await tx.payrollSlips.where('runId').equals(runId).toArray();
    const totalNetMinor = slips.reduce((sum, s) => sum + s.netSalaryMinor, 0);

    // Create Accrual Journal (Debit Expense, Credit Payable)
    const journalId = generateId('jrn_');
    await tx.journals.add({
      id: journalId,
      voucherNo: `JV-PAY-${run.month}`,
      periodId: run.periodId,
      type: 'payroll',
      referenceId: run.id,
      status: 'posted'
    });

    await tx.journalLines.bulkAdd([
      { id: generateId('jrnl_'), journalId, accountId: 'acc_salary_expense', debitMinor: totalNetMinor, creditMinor: 0 },
      { id: generateId('jrnl_'), journalId, accountId: 'acc_salary_payable', debitMinor: 0, creditMinor: totalNetMinor }
    ]);

    run.state = 'accrued';
    run.approvedAt = new Date().toISOString();
    run.approvedBy = approvedBy;
    run.journalId = journalId;

    await tx.payrollRuns.put(run);
    
    // Update slips to payment pending
    for (const slip of slips) {
      slip.state = 'payment_pending';
    }
    await tx.payrollSlips.bulkPut(slips);
  });
}

export async function disburseSalary(
  slipId: string, 
  amountMinor: number, 
  paymentMethod: string, 
  accountId: string, 
  referenceNo: string, 
  idempotencyKey: string
): Promise<PayrollDisbursement> {
  if (!slipId?.trim()) throw new Error('Payroll slip ID is required.');
  if (!accountId?.trim()) throw new Error('Disbursement account ID is required.');
  if (!idempotencyKey?.trim()) throw new Error('Idempotency key is required for salary disbursement.');
  if (typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error('Disbursement amountMinor must be a positive safe integer.');
  }

  return db.transaction(
    'rw',
    [db.accounts, db.fiscalPeriods, db.payrollSlips, db.payrollDisbursements, db.journals, db.journalLines, db.payrollRuns],
    async (tx) => {
      // Idempotency check with strict intent verification
      const existing = await tx.payrollDisbursements.where('idempotencyKey').equals(idempotencyKey).first();
      if (existing) {
        if (
          existing.slipId !== slipId ||
          existing.amountMinor !== amountMinor ||
          existing.accountId !== accountId
        ) {
          throw new Error(
            `Idempotency key conflict: "${idempotencyKey}" was already used for a different disbursement payload.`
          );
        }
        return existing; // Safe retry for identical intent
      }

      const slip = await tx.payrollSlips.get(slipId);
      if (!slip || (slip.state !== 'payment_pending' && slip.state !== 'partly_paid')) {
        throw new Error('Slip is not eligible for disbursement');
      }

      const remainingUnpaid = slip.netSalaryMinor - slip.paidAmountMinor;
      if (amountMinor > remainingUnpaid) {
        throw new Error(
          `Overpayment rejected: requested ${amountMinor} exceeds remaining unpaid salary ${remainingUnpaid}.`
        );
      }

      const run = await tx.payrollRuns.get(slip.runId);
      if (!run || !run.periodId) {
        throw new Error(`Parent payroll run (${slip.runId}) or fiscal period not found.`);
      }

      // C-07: Validate disbursement account and open fiscal period
      const account = await tx.accounts.get(accountId);
      if (!account) {
        throw new Error(`Invalid disbursement account reference: "${accountId}" does not exist.`);
      }
      const period = await tx.fiscalPeriods.get(run.periodId);
      if (
        period &&
        (period.isClosed === true ||
          String(period.status || '').toLowerCase() === 'closed' ||
          String(period.status || '').toLowerCase() === 'locked')
      ) {
        throw new Error(`Fiscal period "${run.periodId}" is closed; salary disbursement is blocked.`);
      }

    const disbursement: PayrollDisbursement = {
      id: generateId('disb_'),
      slipId,
      amountMinor,
      date: new Date().toISOString().split('T')[0],
      paymentMethod,
      accountId,
      referenceNo,
      idempotencyKey,
      status: 'completed' // Assuming synchronous completion for local cash/bank
    };

    // Journal Entry (Debit Payable, Credit Bank) using authoritative source run fiscal period
    const journalId = generateId('jrn_');
    await tx.journals.add({
      id: journalId,
      voucherNo: `JV-DISB-${disbursement.id}`,
      periodId: run.periodId,
      type: 'disbursement',
      referenceId: disbursement.id,
      status: 'posted'
    });

    await tx.journalLines.bulkAdd([
      { id: generateId('jrnl_'), journalId, accountId: 'acc_salary_payable', debitMinor: amountMinor, creditMinor: 0 },
      { id: generateId('jrnl_'), journalId, accountId, debitMinor: 0, creditMinor: amountMinor }
    ]);

    disbursement.journalId = journalId;
    await tx.payrollDisbursements.add(disbursement);

    slip.paidAmountMinor += amountMinor;
    if (slip.paidAmountMinor >= slip.netSalaryMinor) {
      slip.state = 'paid';
    } else {
      slip.state = 'partly_paid';
    }
    await tx.payrollSlips.put(slip);

    // Check if run is fully paid
    const allSlips = await tx.payrollSlips.where('runId').equals(slip.runId).toArray();
    if (allSlips.every(s => s.state === 'paid')) {
      await tx.payrollRuns.update(slip.runId, { state: 'paid' });
    } else {
      await tx.payrollRuns.update(slip.runId, { state: 'partly_paid' });
    }

    return disbursement;
  });
}
