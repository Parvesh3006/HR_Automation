// Tests for reading real vendor layouts and for the PF / ESIC / bank logic.
// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBilling, parseBank, parseEsic, parsePf } from '../lib/tables.js';
import { reconcile } from '../lib/reconcile.js';

const table = (rows, name = 'Sheet1') => ({ name, rows });

test('bank: a column titled TOTAL is read as the amount, and bank names are not taken as employee names', () => {
  const tables = [
    table([
      ['OMNI ACTIVE'],
      ['S NO.', 'EMP ID', 'EMP NAME', 'ACCOUNT NO', 'BANK NAME', 'IFSC CODE', 'TOTAL'],
      [1, 120042, 'SADRE ALAM', '43855859039', 'STATE BANK OF INDIA', 'SBIN0008114', 6026],
      [2, 120058, 'LAXMAN ORAON', '50100792231816', 'HDFC BANK', 'HDFC0009257', 20017],
      ['', '', '', '', '', 'TOTAL', 26043],
    ]),
  ];
  const { records, meta } = parseBank(tables);
  assert.deepEqual(
    records.map((r) => [r.name, r.amount, r.account]),
    [
      ['SADRE ALAM', 6026, '43855859039'],
      ['LAXMAN ORAON', 20017, '50100792231816'],
    ],
  );
  assert.equal(meta.columns['Amount used'], 'total', 'header labels are compared in lower case');
});

test('bank: "Total Wages" wins over "Net Pay" when both are present', () => {
  const tables = [
    table([
      ['Name', 'Account Number', 'Net Pay', 'Total Wages'],
      ['RAHUL SHARMA', '50100123400001', 22000, 21900],
    ]),
  ];
  const { records } = parseBank(tables);
  assert.equal(records[0].amount, 21900);
});

test('billing: two-row headers, employee PF / ESIC columns (not employer), and Net Payment', () => {
  const tables = [
    table([
      ['Sl. No.', 'EMP ID', 'NAME', 'UAN', 'ESIC NO', 'PAYMENT DETAILS', '', '', ''],
      ['', '', '', '', '', 'P . F @ 12%', 'ESIC @ .75%', 'Empolyer PF 13%', 'Net Payment'],
      [1, 'E1001', 'RAHUL SHARMA', '100100100101', '1000000001', 1800, 412.5, 1956, 22000],
      [2, 'E1002', 'PRIYA NAIR', '100100100102', '1000000002', 1950, 0, 2000, 25000],
    ]),
  ];
  const { records, meta } = parseBilling(tables);
  assert.equal(records.length, 2);
  assert.equal(records[0].pfVendor, 1800, 'P . F @ 12% is the employee PF, not the employer 13%');
  assert.equal(records[0].esicVendor, 412.5);
  assert.equal(records[0].netPay, 22000);
  assert.equal(records[0].esicNo, '1000000001');
  assert.match(meta.columns['PF amount (vendor)'], /p \. f @ 12%/);
  assert.doesNotMatch(meta.columns['PF amount (vendor)'], /empolyer|employer/);
});

test('billing: "E.Code" is read as the employee ID and "UAN NO" as the UAN', () => {
  const tables = [
    table([
      ['Sr No', 'E.Code', 'Employee Name', 'UAN NO', 'ESIC NO', 'Empolyer PF 13%', 'PF', 'Empolyer ESIC 3.25%', 'ESIC', 'Net Salary'],
      [1, 90174, 'RAHUL RAMESH CHANGUDE', 101922682431, 3318268684, 1956, 1805, 488.96, 112.84, 15034.16],
    ]),
  ];
  const { records } = parseBilling(tables);
  assert.equal(records[0].empId, '90174');
  assert.equal(records[0].uan, '101922682431');
  assert.equal(records[0].pfVendor, 1805);
  assert.equal(records[0].esicVendor, 112.84);
  assert.equal(records[0].netPay, 15034.16);
});

test('ESIC: the IP number and the contribution are read from different columns', () => {
  const tables = [
    table([
      ['IP Number', 'IP Name', 'No of Days', 'Total Monthly Wages', 'IP Contribution'],
      [1000000001, 'RAHUL SHARMA', 26, 22000, 412.5],
    ]),
  ];
  const { records } = parseEsic(tables);
  assert.deepEqual(records, [{ ipNo: '1000000001', name: 'RAHUL SHARMA', ip: 412.5 }]);
});

test('PF: a member name printed twice in the ECR text is read once', () => {
  const tables = [
    table([['100100100101', 'RAVI KUMAR RAVI KUMAR', '15,000.00', '15,000.00', '15,000.00', '15,000.00', '1,800.00']]),
  ];
  const { records } = parsePf(tables, { pdf: true });
  assert.equal(records[0].name, 'RAVI KUMAR');
  assert.equal(records[0].ee, 1800);
});

test('reconcile: PF and ESIC match by name when the billing file has no UAN or IP number', () => {
  const billing = {
    records: [
      { rowNo: 2, empId: 'E1', name: 'RAHUL SHARMA', uan: '', esicNo: '', pfVendor: 1800, esicVendor: 0, netPay: 22000 },
      { rowNo: 3, empId: 'E2', name: 'SURESH KUMAR', uan: '', esicNo: '', pfVendor: 1800, esicVendor: 0, netPay: 15000 },
    ],
    meta: { columns: { 'PF amount (vendor)': 'PF', 'ESIC amount (vendor)': 'ESIC', 'Net pay': 'net' } },
  };
  const pf = {
    records: [
      { uan: '101', name: 'RAHUL SHARMA', ee: 1800 },
      { uan: '102', name: 'SURESH KUMAR', ee: 1500 },
      { uan: '103', name: 'SURESH KUMAR', ee: 1700 },
    ],
  };
  const esic = { records: [{ ipNo: '1000000001', name: 'RAHUL SHARMA', ip: 0 }] };
  const { rows, summary, warnings } = reconcile({ billing, pf, esic, uploaded: { pf: true, esic: true, bank: false } });

  const [e1, e2] = rows;
  assert.equal(e1.pfMatch, 'name');
  assert.equal(e1.pfStatus, 'ok');
  assert.equal(e1.pfDiff, 0);
  assert.equal(e1.esicStatus, 'ok');
  assert.equal(e2.pfStatus, 'name_ambiguous', 'two statement entries share the name, so no guess is made');
  assert.equal(e2.pfEpfo, null);
  assert.equal(summary.pfNotFound, 1);
  assert.ok(warnings.some((w) => /matched to the PF statement by name/.test(w)));
});

test('reconcile: PF difference is billing PF minus the statement EE share', () => {
  const billing = {
    records: [{ rowNo: 2, empId: 'E1', name: 'PRIYA NAIR', uan: '100000000002', esicNo: '', pfVendor: 1950, esicVendor: 0, netPay: 25000 }],
  };
  const pf = { records: [{ uan: '100000000002', name: 'PRIYA NAIR', ee: 1900 }] };
  const { rows } = reconcile({ billing, pf, uploaded: { pf: true, esic: false, bank: false } });
  assert.equal(rows[0].pfDiff, 50);
  assert.equal(rows[0].pfStatus, 'diff');
});

test('reconcile: a billing file with no PF column is reported, not shown as a difference', () => {
  const billing = {
    records: [{ rowNo: 2, empId: 'E1', name: 'PRIYA NAIR', uan: '100000000002', esicNo: '', pfVendor: null, esicVendor: 0, netPay: 25000 }],
    meta: { columns: { UAN: 'UAN', 'PF amount (vendor)': null, 'ESIC amount (vendor)': null, 'Net pay': 'net' } },
  };
  const pf = { records: [{ uan: '100000000002', name: 'PRIYA NAIR', ee: 1900 }] };
  const { rows, warnings } = reconcile({ billing, pf, uploaded: { pf: true, esic: false, bank: false } });
  assert.equal(rows[0].pfStatus, 'no_billing_column');
  assert.equal(rows[0].pfDiff, null);
  assert.ok(warnings.some((w) => /no PF column/.test(w)));
});

test('reconcile: Total Wages is compared with Net salary', () => {
  const billing = {
    records: [{ rowNo: 2, empId: 'E1', name: 'PRIYA NAIR', uan: '', esicNo: '', pfVendor: 0, esicVendor: 0, netPay: 25000 }],
  };
  const bank = { records: [{ name: 'PRIYA NAIR', account: '', amount: 24950 }] };
  const { rows } = reconcile({ billing, bank, uploaded: { pf: false, esic: false, bank: true } });
  assert.equal(rows[0].bankWages, 24950);
  assert.equal(rows[0].bankDiff, 50);
  assert.equal(rows[0].bankStatus, 'diff');
});
