// Excel exports for the reconciliation and the consolidated report.
// Column order follows the approved report layout.

import * as XLSX from 'xlsx';

export const REPORT_COLUMNS = [
  { key: 'empId', label: 'Employee Id', type: 'text' },
  { key: 'name', label: 'Employee Name', type: 'text' },
  { key: 'uan', label: 'UAN', type: 'text' },
  { key: 'esicNo', label: 'ESIC', type: 'text' },
  { key: 'pfVendor', label: 'PF (Vendor)', type: 'money' },
  { key: 'pfEpfo', label: 'PF (Income Tax)', type: 'money' },
  { key: 'pfDiff', label: 'Difference', type: 'diff' },
  { key: 'esicVendor', label: 'ESIC (Vendor)', type: 'money' },
  { key: 'esicIp', label: 'ESIC (IP Contribution)', type: 'money' },
  { key: 'esicDiff', label: 'Difference', type: 'diff' },
  { key: 'netPay', label: 'Net Salary', type: 'money' },
  { key: 'bankWages', label: 'Total Wages', type: 'money' },
  { key: 'bankDiff', label: 'Difference', type: 'diff' },
];

const STATUS_TEXT = {
  pending: 'Pending review',
  not_in_bank: 'Not in bank statement',
  not_found: 'Not found in file',
  no_uan: 'No UAN',
  no_number: 'No ESIC number',
  no_value: 'No value in file',
  no_net: 'No net salary',
  name_ambiguous: 'Name matches more than one entry',
  no_billing_column: 'Column not in billing file',
  not_uploaded: 'File not uploaded',
};

function cellValue(row, col) {
  const v = row[col.key];
  if (v === null || v === undefined || v === '') {
    const status = col.key.startsWith('bank') ? row.bankStatus : col.key.startsWith('esic') ? row.esicStatus : row.pfStatus;
    return status && STATUS_TEXT[status] && col.type === 'diff' ? STATUS_TEXT[status] : '';
  }
  return v;
}

export function reconciliationWorkbook({ vendorName, period, run }) {
  const wb = XLSX.utils.book_new();
  const header = REPORT_COLUMNS.map((c) => c.label);
  const body = run.rows.map((r) => REPORT_COLUMNS.map((c) => cellValue(r, c)));
  const ws = XLSX.utils.aoa_to_sheet([header, ...body]);
  ws['!cols'] = REPORT_COLUMNS.map((c) => ({ wch: Math.max(12, c.label.length + 2) }));
  XLSX.utils.book_append_sheet(wb, ws, 'Reconciliation');
  XLSX.utils.book_append_sheet(wb, reviewSheet(run), 'Review decisions');
  XLSX.utils.book_append_sheet(wb, summarySheet({ vendorName, period, run }), 'Summary');
  return wb;
}

export function consolidatedWorkbook({ period, rows }) {
  const wb = XLSX.utils.book_new();
  const header = ['Vendor', ...REPORT_COLUMNS.map((c) => c.label)];
  const body = rows.map((r) => [r.vendorName, ...REPORT_COLUMNS.map((c) => cellValue(r, c))]);
  const ws = XLSX.utils.aoa_to_sheet([header, ...body]);
  ws['!cols'] = header.map((h) => ({ wch: Math.max(12, h.length + 2) }));
  XLSX.utils.book_append_sheet(wb, ws, 'Consolidated');
  return wb;
}

function reviewSheet(run) {
  const rows = [['Row', 'Employee Id', 'Employee Name', 'UAN', 'Review type', 'Decision', 'Matched bank name', 'Bank total wages']];
  for (const issue of run.issues) {
    const chosen = issue.chosen !== null && issue.chosen !== undefined ? issue.chosen : issue.defaultChoice;
    let decision = 'Pending';
    let bankName = '';
    let bankAmount = '';
    if (chosen === 'NONE') decision = 'Not in bank statement';
    else if (chosen !== null && chosen !== undefined) {
      const pick = issue.candidates.find((c) => c.idx === Number(chosen));
      decision = pick ? `Matched: ${pick.name}` : 'Matched';
      bankName = pick?.name || '';
      bankAmount = pick?.amount ?? '';
    }
    rows.push([issue.rowNo, issue.empId, issue.name, issue.uan, typeLabel(issue.kind), decision, bankName, bankAmount]);
  }
  return XLSX.utils.aoa_to_sheet(rows);
}

export function typeLabel(kind) {
  return { corrected: 'Spelling corrected', mismatch: 'Name mismatch', duplicate: 'Repeated name' }[kind] || kind;
}

function summarySheet({ vendorName, period, run }) {
  const s = run.summary;
  return XLSX.utils.aoa_to_sheet([
    ['Vendor', vendorName],
    ['Period', period],
    ['Employees', s.employees],
    ['PF differences', s.pfDiff],
    ['PF not found', s.pfNotFound],
    ['ESIC differences', s.esicDiff],
    ['ESIC not found', s.esicNotFound],
    ['Bank differences', s.bankDiff],
    ['Not in bank statement', s.bankNotInBank],
    ['Review items pending', s.pending],
    ['Run status', s.status === 'complete' ? 'Complete' : 'Needs review'],
    [],
    ['Warnings'],
    ...(run.warnings.length ? run.warnings.map((w) => [w]) : [['None']]),
  ]);
}

export function workbookBuffer(wb) {
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}
