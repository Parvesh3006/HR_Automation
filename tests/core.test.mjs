// Core logic tests. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normName, nameSimilarity } from '../lib/names.js';
import { parseAmount } from '../lib/tables.js';
import { reconcile } from '../lib/reconcile.js';

test('names are normalised (case, spacing, titles, punctuation)', () => {
  assert.equal(normName('  priya   nair '), 'PRIYA NAIR');
  assert.equal(normName('Mr. Rahul Sharma'), 'RAHUL SHARMA');
  assert.equal(normName('SMT. LAXMI BAI'), 'LAXMI BAI');
});

test('name similarity handles common vendor spelling differences', () => {
  assert.equal(nameSimilarity('PRIYA  NAIR', 'PRIYA NAIR'), 1);
  assert.equal(nameSimilarity('NAIR PRIYA', 'PRIYA NAIR'), 1, 'word order');
  assert.ok(nameSimilarity('MOHAMMED ALI KHAN', 'MOHAMMAD ALI KHAN') >= 0.92, 'one-letter typo');
  assert.ok(nameSimilarity('RAJESH KUMAR', 'R KUMAR') >= 0.8, 'initial for first name');
  assert.ok(nameSimilarity('ANITA DEVI', 'ANITHA DEVI') < 0.92, 'close but not certain');
  assert.ok(nameSimilarity('RAHUL SHARMA', 'LAXMI BAI') < 0.6, 'different people');
});

test('amounts are parsed from Excel and PDF text', () => {
  assert.equal(parseAmount('1,234.50'), 1234.5);
  assert.equal(parseAmount(412.5), 412.5);
  assert.equal(parseAmount('(100)'), -100);
  assert.equal(parseAmount('₹ 2,000'), 2000);
  assert.equal(parseAmount('Rs. 350'), 350);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('abc'), null);
});

function sample() {
  return {
    billing: {
      records: [
        { rowNo: 2, empId: 'E1', name: 'RAHUL SHARMA', uan: '100000000001', esicNo: '1000000001', pfVendor: 1800, esicVendor: 0, netPay: 22000 },
        { rowNo: 3, empId: 'E2', name: 'PRIYA NAIR', uan: '100000000002', esicNo: '1000000002', pfVendor: 1950, esicVendor: 412.5, netPay: 25000 },
        { rowNo: 4, empId: 'E3', name: 'MOHAMMED ALI KHAN', uan: '100000000003', esicNo: '1000000003', pfVendor: 1800, esicVendor: 0, netPay: 18000 },
        { rowNo: 5, empId: 'E4', name: 'SURESH KUMAR', uan: '100000000004', esicNo: '', pfVendor: 1800, esicVendor: 0, netPay: 15000 },
        { rowNo: 6, empId: 'E5', name: 'ANITA DEVI', uan: '100000000005', esicNo: '1000000005', pfVendor: 1440, esicVendor: 0, netPay: 12000 },
        { rowNo: 7, empId: 'E6', name: 'RAJESH KUMAR', uan: '100000000006', esicNo: '1000000006', pfVendor: 1800, esicVendor: 0, netPay: 13000 },
        { rowNo: 8, empId: 'E7', name: 'RAJESH KUMAR', uan: '100000000007', esicNo: '1000000007', pfVendor: 1800, esicVendor: 0, netPay: 14000 },
        { rowNo: 9, empId: 'E8', name: 'LAXMI BAI', uan: '100000000008', esicNo: '1000000008', pfVendor: 1080, esicVendor: 0, netPay: 9000 },
      ],
    },
    pf: {
      records: [
        { uan: '100000000001', ee: 1800 },
        { uan: '100000000002', ee: 1950 },
        { uan: '100000000003', ee: 1700 },
        { uan: '100000000005', ee: 1440 },
        { uan: '100000000006', ee: 1800 },
      ],
    },
    esic: {
      records: [
        { ipNo: '1000000002', ip: 412.5 },
        { ipNo: '1000000005', ip: 0 },
      ],
    },
    bank: {
      records: [
        { name: 'RAHUL SHARMA', amount: 22000, account: '5010001' },
        { name: 'PRIYA  NAIR', amount: 24950, account: '5010002' },
        { name: 'MOHAMMAD ALI KHAN', amount: 18000, account: '5010003' },
        { name: 'SURESH KUMAR', amount: 15000, account: '5010004' },
        { name: 'SURESH KUMAR', amount: 9500, account: '5010014' },
        { name: 'ANITHA DEVI', amount: 12000, account: '5010005' },
        { name: 'RAJESH KUMAR', amount: 13000, account: '5010006' },
        { name: 'RAJESH KUMAR', amount: 13900, account: '5010007' },
      ],
    },
  };
}

const uploaded = { pf: true, esic: true, bank: true };

test('PF and ESIC differences are calculated against the source files', () => {
  const res = reconcile({ ...sample(), uploaded });
  const byId = Object.fromEntries(res.rows.map((r) => [r.empId, r]));
  assert.equal(byId.E1.pfStatus, 'ok');
  assert.equal(byId.E2.esicDiff, 0);
  assert.equal(byId.E3.pfDiff, 100, 'vendor 1800 vs EPFO 1700');
  assert.equal(byId.E3.pfStatus, 'diff');
  assert.equal(byId.E4.pfStatus, 'not_found', 'UAN missing from PF file');
  assert.equal(byId.E4.esicStatus, 'no_number', 'no ESIC number in billing');
  assert.equal(byId.E6.pfStatus, 'ok');
  assert.equal(byId.E7.pfStatus, 'not_found');
});

test('bank: confident spelling fix is applied, others need a decision', () => {
  const res = reconcile({ ...sample(), uploaded });
  const byId = Object.fromEntries(res.rows.map((r) => [r.empId, r]));
  assert.equal(byId.E3.bankWages, 18000, 'MOHAMMED matched to MOHAMMAD automatically');
  assert.equal(byId.E3.bankStatus, 'ok');
  assert.equal(byId.E2.bankDiff, 50, 'net salary 25000 minus total wages 24950');
  assert.equal(byId.E5.bankStatus, 'pending', 'ANITA vs ANITHA needs a choice');
  assert.equal(byId.E4.bankStatus, 'pending', 'repeated name in bank needs a choice');
  const kinds = Object.fromEntries(res.issues.map((i) => [i.id, i.kind]));
  assert.equal(kinds.R4, 'corrected');
  assert.equal(kinds.R5, 'duplicate');
  assert.equal(kinds.R6, 'mismatch');
  assert.equal(res.summary.status, 'needs_review');
});

test('repeated names in the billing file are separated by the user choice', () => {
  const res = reconcile({ ...sample(), uploaded });
  const pendingIds = res.issues.filter((i) => i.pending).map((i) => i.id).sort();
  assert.deepEqual(pendingIds, ['R5', 'R6', 'R7', 'R8']);

  const resolved = reconcile({
    ...sample(),
    uploaded,
    resolutions: { R5: 3, R6: 5, R7: 6, R8: 7 },
  });
  const byId = Object.fromEntries(resolved.rows.map((r) => [r.empId, r]));
  assert.equal(byId.E4.bankWages, 15000);
  assert.equal(byId.E5.bankWages, 12000);
  assert.equal(byId.E6.bankWages, 13000);
  assert.equal(byId.E7.bankWages, 13900);
  assert.equal(byId.E7.bankDiff, 100, 'net salary 14000 minus total wages 13900');
  assert.equal(resolved.summary.status, 'complete');
});

test('"Not in bank statement" leaves the bank figure blank and closes the item', () => {
  const res = reconcile({ ...sample(), uploaded, resolutions: { R6: 'NONE', R5: 3, R7: 6, R8: 7 } });
  const anita = res.rows.find((r) => r.empId === 'E5');
  assert.equal(anita.bankWages, null);
  assert.equal(anita.bankStatus, 'not_in_bank');
  assert.equal(res.summary.pending, 0);
});

test('a file that was not uploaded is shown as not uploaded, not as a failure', () => {
  const res = reconcile({ ...sample(), pf: null, uploaded: { pf: false, esic: true, bank: true } });
  assert.ok(res.rows.every((r) => r.pfStatus === 'not_uploaded'));
  assert.equal(res.summary.pfDiff, 0);
});

test('a bank entry shared by two employees is reported as a warning', () => {
  const data = sample();
  data.billing.records[1].name = 'PRIYA NAIR';
  data.billing.records.push({ rowNo: 10, empId: 'E9', name: 'PRIYA NAIR', uan: '100000000009', esicNo: '', pfVendor: 0, esicVendor: 0, netPay: 1 });
  const res = reconcile({ ...data, uploaded, resolutions: { R3: 1, R10: 1, R5: 3, R6: 5, R7: 6, R8: 7, R9: 7 } });
  assert.ok(res.warnings.some((w) => w.includes('PRIYA  NAIR') || w.includes('PRIYA NAIR')));
});

test('bank: a "TOTAL" amount column is read as total wages', async () => {
  const { parseBank } = await import('../lib/tables.js');
  const tables = [
    {
      name: 'Sheet1',
      rows: [
        ['OMNI ACTIVE', '', '', '', '', '', ''],
        ['S NO.', 'EMP ID', 'EMP NAME', 'ACCOUNT NO', 'BANK NAME', 'IFSC CODE', 'TOTAL'],
        [1, 120042, 'SADRE ALAM', '43855859039', 'STATE BANK OF INDIA', 'SBIN0008114', 6026],
        [2, 120058, 'LAXMAN ORAON', '50100792231816', 'HDFC BANK', 'HDFC0009257', 20017],
      ],
    },
  ];
  const { records, meta } = parseBank(tables);
  assert.equal(records.length, 2);
  assert.deepEqual(records.map((r) => [r.name, r.amount]), [['SADRE ALAM', 6026], ['LAXMAN ORAON', 20017]]);
  assert.equal(meta.columns['Amount used'], 'total');
});

test('bank: a spreadsheet without a name and amount header is rejected, not guessed', async () => {
  const { parseBank } = await import('../lib/tables.js');
  const tables = [{ name: 'Sheet1', rows: [['Branch', 'Code'], ['Pune', 'P01']] }];
  assert.throws(() => parseBank(tables), /could not find an employee name and a Total Wages/);
});

test('PF PDF: a 12-digit "Return File Id" line is not read as a member', async () => {
  const { parsePf } = await import('../lib/tables.js');
  const tables = [
    {
      name: 'PDF',
      rows: [
        ['Return File Id', '261122915800'],
        ['1', '101955387162', 'TRIRATNA DIPAK', '19058', '14402', '14402', '14402', '1728', '1200'],
      ],
    },
  ];
  const { records } = parsePf(tables, { pdf: true });
  assert.deepEqual(records, [{ uan: '101955387162', name: 'TRIRATNA DIPAK', ee: 1728 }]);
});
