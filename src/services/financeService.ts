import { canonicalDb as db } from '../db/canonicalClient';
import { generateId } from '../utils/generateId';
import { Journal, JournalLine, Invoice, InvoiceLine, Receipt, ReceiptAllocation, Concession, Refund } from '../types/finance';

// Helper to ensure journals balance
function validateJournalBalance(lines: Partial<JournalLine>[]) {
  const debitSum = lines.reduce((sum, line) => sum + (line.debitMinor || 0), 0);
  const creditSum = lines.reduce((sum, line) => sum + (line.creditMinor || 0), 0);
  if (debitSum !== creditSum) {
    throw new Error(`Journal does not balance. Debits: ${debitSum}, Credits: ${creditSum}`);
  }
}

function assertPositiveMinorInteger(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} must be a positive safe integer in minor units.`);
  }
}

export async function createInvoice(
  studentId: string,
  periodId: string,
  lines: { feeHeadId: string, amountMinor: number, incomeAccountId: string }[],
  receivableAccountId: string,
  date: string,
  dueDate: string
): Promise<Invoice> {
  if (!studentId?.trim()) throw new Error('Student ID is required for invoice creation.');
  if (!periodId?.trim()) throw new Error('Fiscal period ID is required for invoice creation.');
  if (!receivableAccountId?.trim()) throw new Error('Receivable account ID is required.');
  if (!Array.isArray(lines) || lines.length === 0) {
    throw new Error('Invoice must contain at least one fee line.');
  }
  for (const l of lines) {
    if (!l.feeHeadId?.trim() || !l.incomeAccountId?.trim()) {
      throw new Error('Each invoice line must specify feeHeadId and incomeAccountId.');
    }
    assertPositiveMinorInteger(l.amountMinor, 'Invoice line amountMinor');
  }

  return db.transaction(
    'rw',
    [db.students, db.feeHeads, db.accounts, db.fiscalPeriods, db.invoices, db.invoiceLines, db.journals, db.journalLines],
    async (tx) => {
      // C-07: Strict referential integrity & open fiscal period validation inside transaction
      const student =
        (await tx.students.get(studentId)) ||
        (await tx.students.where('studentId').equals(studentId).first());
      if (!student) {
        throw new Error(`Invalid student reference: student "${studentId}" does not exist.`);
      }

      const period = await tx.fiscalPeriods.get(periodId);
      if (!period) {
        throw new Error(`Invalid fiscal period reference: "${periodId}" does not exist.`);
      }
      if (
        period.isClosed === true ||
        String(period.status || '').toLowerCase() === 'closed' ||
        String(period.status || '').toLowerCase() === 'locked'
      ) {
        throw new Error(`Fiscal period "${periodId}" is closed; new invoices cannot be posted.`);
      }

      const arAccount = await tx.accounts.get(receivableAccountId);
      if (!arAccount) {
        throw new Error(`Invalid receivable account reference: "${receivableAccountId}" does not exist.`);
      }

      for (const l of lines) {
        const fh = await tx.feeHeads.get(l.feeHeadId);
        if (!fh) {
          throw new Error(`Invalid fee head reference: "${l.feeHeadId}" does not exist.`);
        }
        const incAcc = await tx.accounts.get(l.incomeAccountId);
        if (!incAcc) {
          throw new Error(`Invalid income account reference: "${l.incomeAccountId}" does not exist.`);
        }
      }

      // 1. Create Invoice
      const invoiceId = generateId('inv_');
      const totalAmountMinor = lines.reduce((sum, l) => sum + l.amountMinor, 0);
      assertPositiveMinorInteger(totalAmountMinor, 'Invoice totalAmountMinor');
      
      const invoice: Invoice = {
        id: invoiceId,
        invoiceNo: `INV-${invoiceId.replace(/^inv_/, '').toUpperCase()}`,
        studentId,
        date,
        dueDate,
        periodId,
        totalAmountMinor,
        status: 'posted'
      };
      await tx.invoices.add(invoice);

    // 2. Create Invoice Lines
    const invoiceLines: InvoiceLine[] = lines.map(l => ({
      id: generateId('invl_'),
      invoiceId,
      feeHeadId: l.feeHeadId,
      amountMinor: l.amountMinor
    }));
    await tx.invoiceLines.bulkAdd(invoiceLines);

    // 3. Post Journal (Debit AR, Credit Incomes)
    const journalId = generateId('jrn_');
    const journalLines: Partial<JournalLine>[] = [
      { accountId: receivableAccountId, debitMinor: totalAmountMinor, creditMinor: 0 }
    ];
    lines.forEach(l => {
      journalLines.push({ accountId: l.incomeAccountId, debitMinor: 0, creditMinor: l.amountMinor });
    });
    validateJournalBalance(journalLines);

    const journal: Journal = {
      id: journalId,
      voucherNo: `JV-${journalId.replace(/^jrn_/, '').toUpperCase()}`,
      date,
      periodId,
      description: `Invoice ${invoice.invoiceNo} for student ${studentId}`,
      type: 'invoice',
      referenceId: invoiceId,
      status: 'posted'
    };
    await tx.journals.add(journal);
    await tx.journalLines.bulkAdd(journalLines.map(l => ({ ...l, id: generateId('jrnl_'), journalId } as JournalLine)));

    return invoice;
  });
}

export async function postReceipt(
  studentId: string,
  periodId: string,
  amountMinor: number,
  paymentMethod: string,
  cashAccountId: string,
  allocations: { invoiceId: string, amountMinor: number, receivableAccountId: string }[],
  advanceAccountId: string,
  date: string
): Promise<Receipt> {
  if (!studentId?.trim()) throw new Error('Student ID is required for receipt posting.');
  if (!periodId?.trim()) throw new Error('Fiscal period ID is required for receipt posting.');
  if (!cashAccountId?.trim()) throw new Error('Cash/Bank account ID is required.');
  assertPositiveMinorInteger(amountMinor, 'Receipt amountMinor');

  for (const a of allocations || []) {
    if (!a.invoiceId?.trim() || !a.receivableAccountId?.trim()) {
      throw new Error('Each receipt allocation must specify invoiceId and receivableAccountId.');
    }
    assertPositiveMinorInteger(a.amountMinor, 'Allocation amountMinor');
  }

  return db.transaction('rw', db.receipts, db.receiptAllocations, db.journals, db.journalLines, db.invoices, async (tx) => {
    const allocatedAmount = allocations.reduce((sum, a) => sum + a.amountMinor, 0);
    if (allocatedAmount > amountMinor) {
      throw new Error('Cannot allocate more than receipt amount');
    }
    const advanceAmount = amountMinor - allocatedAmount;
    if (advanceAmount > 0 && !advanceAccountId?.trim()) {
      throw new Error('Advance account ID is required when receipt contains unallocated advance.');
    }

    // Validate every referenced invoice exists, is posted, belongs to the same student, and is not over-allocated
    const requestedByInvoice = new Map<string, number>();
    for (const a of allocations) {
      requestedByInvoice.set(a.invoiceId, (requestedByInvoice.get(a.invoiceId) || 0) + a.amountMinor);
    }

    for (const [invId, reqAmt] of requestedByInvoice.entries()) {
      const inv = await tx.invoices.get(invId);
      if (!inv) {
        throw new Error(`Target invoice ${invId} does not exist.`);
      }
      if (inv.status !== 'posted') {
        throw new Error(`Target invoice ${invId} is not in posted status.`);
      }
      if (inv.studentId !== studentId) {
        throw new Error(`Target invoice ${invId} does not belong to student ${studentId}.`);
      }

      const existingAllocs = await tx.receiptAllocations.where('invoiceId').equals(invId).toArray();
      let alreadyPaid = 0;
      if (existingAllocs.length > 0) {
        const recIds = Array.from(new Set(existingAllocs.map((x) => x.receiptId)));
        const postedRecs = await tx.receipts.where('id').anyOf(recIds).filter((r) => r.status === 'posted').toArray();
        const postedRecSet = new Set(postedRecs.map((r) => r.id));
        alreadyPaid = existingAllocs
          .filter((x) => postedRecSet.has(x.receiptId))
          .reduce((sum, x) => sum + x.amountMinor, 0);
      }

      const remainingUnpaid = inv.totalAmountMinor - alreadyPaid;
      if (reqAmt > remainingUnpaid) {
        throw new Error(
          `Over-allocation rejected for invoice ${inv.invoiceNo}: requested ${reqAmt}, remaining unpaid ${remainingUnpaid}.`
        );
      }
    }

    // 1. Create Receipt
    const receiptId = generateId('rec_');
    const receipt: Receipt = {
      id: receiptId,
      receiptNo: `REC-${receiptId.replace(/^rec_/, '').toUpperCase()}`,
      studentId,
      date,
      amountMinor,
      paymentMethod,
      accountId: cashAccountId,
      status: 'posted'
    };
    await tx.receipts.add(receipt);

    // 2. Create Allocations
    if (allocations.length > 0) {
      await tx.receiptAllocations.bulkAdd(allocations.map(a => ({
        id: generateId('reca_'),
        receiptId,
        invoiceId: a.invoiceId,
        amountMinor: a.amountMinor
      })));
    }

    // 3. Post Journal (Debit Cash, Credit AR / Advance)
    const journalId = generateId('jrn_');
    const journalLines: Partial<JournalLine>[] = [
      { accountId: cashAccountId, debitMinor: amountMinor, creditMinor: 0 }
    ];
    
    // Group allocations by receivable account just in case
    const arCredits = new Map<string, number>();
    allocations.forEach(a => {
      arCredits.set(a.receivableAccountId, (arCredits.get(a.receivableAccountId) || 0) + a.amountMinor);
    });
    
    arCredits.forEach((amt, accId) => {
      journalLines.push({ accountId: accId, debitMinor: 0, creditMinor: amt });
    });

    if (advanceAmount > 0) {
      journalLines.push({ accountId: advanceAccountId, debitMinor: 0, creditMinor: advanceAmount });
    }

    validateJournalBalance(journalLines);

    const journal: Journal = {
      id: journalId,
      voucherNo: `RV-${journalId.replace(/^jrn_/, '').toUpperCase()}`,
      date,
      periodId,
      description: `Receipt ${receipt.receiptNo} for student ${studentId}`,
      type: 'receipt',
      referenceId: receiptId,
      status: 'posted'
    };
    await tx.journals.add(journal);
    await tx.journalLines.bulkAdd(journalLines.map(l => ({ ...l, id: generateId('jrnl_'), journalId } as JournalLine)));

    return receipt;
  });
}

export async function reverseReceipt(
  receiptId: string,
  periodId: string,
  reversedById: string,
  reversalReason: string
): Promise<void> {
  return db.transaction('rw', db.receipts, db.journals, db.journalLines, async (tx) => {
    const receipt = await tx.receipts.get(receiptId);
    if (!receipt || receipt.status !== 'posted') throw new Error('Invalid or already reversed receipt');

    // Find original journal
    const origJournal = await tx.journals.where('referenceId').equals(receiptId).first();
    if (!origJournal) throw new Error('Original journal not found');

    const origLines = await tx.journalLines.where('journalId').equals(origJournal.id).toArray();

    // Create reversing journal (flip debits and credits)
    const revJournalId = generateId('jrn_');
    const revLines: Partial<JournalLine>[] = origLines.map(l => ({
      accountId: l.accountId,
      debitMinor: l.creditMinor,
      creditMinor: l.debitMinor
    }));
    validateJournalBalance(revLines);

    await tx.journals.add({
      id: revJournalId,
      voucherNo: `REV-${revJournalId.replace(/^jrn_/, '').toUpperCase()}`,
      date: new Date().toISOString().split('T')[0],
      periodId,
      description: `Reversal of Receipt ${receipt.receiptNo}: ${reversalReason}`,
      type: 'reversal',
      referenceId: receiptId,
      status: 'posted'
    });
    await tx.journalLines.bulkAdd(revLines.map(l => ({ ...l, id: generateId('jrnl_'), journalId: revJournalId } as JournalLine)));

    // Mark receipt as reversed
    await tx.receipts.update(receiptId, { status: 'reversed', reversedById, reversalReason });
  });
}

export async function getStudentBalance(studentId: string): Promise<{ billed: number, paid: number, advance: number, balance: number }> {
  // Billed = sum of all posted invoices
  const invoices = await db.invoices.where('studentId').equals(studentId).filter(i => i.status === 'posted').toArray();
  const billed = invoices.reduce((sum, i) => sum + i.totalAmountMinor, 0);

  // Paid allocations against invoices
  const invoiceIds = invoices.map(i => i.id);
  const allocations = await db.receiptAllocations.where('invoiceId').anyOf(invoiceIds).toArray();
  // Filter allocations that belong to 'posted' receipts
  const receiptIds = allocations.map(a => a.receiptId);
  const receipts = await db.receipts.where('id').anyOf(receiptIds).filter(r => r.status === 'posted').toArray();
  const validReceiptIds = new Set(receipts.map(r => r.id));
  const validAllocations = allocations.filter(a => validReceiptIds.has(a.receiptId));
  const paidAllocated = validAllocations.reduce((sum, a) => sum + a.amountMinor, 0);

  // Advance = total posted receipt amounts - allocated amounts
  const allPostedReceipts = await db.receipts.where('studentId').equals(studentId).filter(r => r.status === 'posted').toArray();
  const totalPaid = allPostedReceipts.reduce((sum, r) => sum + r.amountMinor, 0);
  
  // Total allocated globally for this student
  const allStudentReceiptIds = allPostedReceipts.map(r => r.id);
  const allStudentAllocations = await db.receiptAllocations.where('receiptId').anyOf(allStudentReceiptIds).toArray();
  const totalAllocatedGlobally = allStudentAllocations.reduce((sum, a) => sum + a.amountMinor, 0);
  
  const advance = totalPaid - totalAllocatedGlobally;
  
  const balance = billed - totalAllocatedGlobally; // Does not subtract advance from overall balance, usually balance due is positive

  return { billed, paid: totalAllocatedGlobally, advance, balance };
}
