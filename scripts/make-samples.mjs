// Creates sample vendor files for testing the app. Run: npm run samples
// Output: data/samples/  (billing.xlsx, pf-ecr.pdf, pf-statement.xlsx, esic.xlsx, bank.pdf, bank.xlsx)
// The sample data includes spelling differences, repeated names and a missing PF
// record so every review path can be checked.

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(here, '..', 'data', 'samples');

const employees = [
  { id: 'E1001', name: 'RAHUL SHARMA', uan: '100100100101', esic: '1000000001', pf: 1800, esicAmt: 0, net: 22000 },
  { id: 'E1002', name: 'PRIYA NAIR', uan: '100100100102', esic: '1000000002', pf: 1950, esicAmt: 412.5, net: 25000 },
  { id: 'E1003', name: 'MOHAMMED ALI KHAN', uan: '100100100103', esic: '1000000003', pf: 1800, esicAmt: 0, net: 18000 },
  { id: 'E1004', name: 'SURESH KUMAR', uan: '100100100104', esic: '1000000004', pf: 1800, esicAmt: 0, net: 15000 },
  { id: 'E1005', name: 'ANITA DEVI', uan: '100100100105', esic: '1000000005', pf: 1440, esicAmt: 0, net: 12000 },
  { id: 'E1006', name: 'RAJESH KUMAR', uan: '100100100106', esic: '1000000006', pf: 1800, esicAmt: 0, net: 13000 },
  { id: 'E1007', name: 'RAJESH KUMAR', uan: '100100100107', esic: '1000000007', pf: 1800, esicAmt: 0, net: 14000 },
  { id: 'E1008', name: 'LAXMI BAI', uan: '100100100108', esic: '1000000008', pf: 1080, esicAmt: 0, net: 9000 },
];

// PF statement (EPFO ECR layout): UAN, member name, gross, EPF wages, EPS wages, EDLI wages, EE share, EPS share, diff, NCP, refund
const pfEe = { '100100100101': 1800, '100100100102': 1950, '100100100103': 1700, '100100100105': 1440, '100100100106': 1800, '100100100108': 1080 };
// ESIC IP contribution by IP number
const esicIp = { '1000000001': 0, '1000000002': 412.5, '1000000003': 0, '1000000004': 0, '1000000005': 0, '1000000006': 0, '1000000007': 0, '1000000008': 0 };

const bank = [
  { name: 'RAHUL SHARMA', acc: '50100123400001', amt: 22000 },
  { name: 'PRIYA  NAIR', acc: '50100123400002', amt: 24950 },
  { name: 'MOHAMMAD ALI KHAN', acc: '50100123400003', amt: 18000 },
  { name: 'SURESH KUMAR', acc: '50100123400004', amt: 15000 },
  { name: 'SURESH KUMAR', acc: '50100123400014', amt: 9500 },
  { name: 'ANITHA DEVI', acc: '50100123400005', amt: 12000 },
  { name: 'RAJESH KUMAR', acc: '50100123400006', amt: 13000 },
  { name: 'RAJESH KUMAR', acc: '50100123400007', amt: 13900 },
  { name: 'ZUBAIR AHMED', acc: '50100123400008', amt: 30000 },
];

function fmt(n) {
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ---------- Excel files ----------

function sheetFile(rows) {
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

function billingRows() {
  const rows = [['OMNI BILLING FORMAT - OCT 2026', '', '', '', '', '', '', '', ''], []];
  rows.push(['Sr No', 'Employee Id', 'Employee Name', 'UAN', 'ESIC No', 'PF (Vendor)', 'ESIC (Vendor)', 'Net Pay', 'Remarks']);
  employees.forEach((e, i) => rows.push([i + 1, e.id, e.name, Number(e.uan), Number(e.esic), e.pf, e.esicAmt, e.net, '']));
  rows.push(['', '', 'TOTAL', '', '', employees.reduce((s, e) => s + e.pf, 0), '', employees.reduce((s, e) => s + e.net, 0), '']);
  return rows;
}

function pfStatementRows() {
  const rows = [['UAN', 'Member Name', 'EPF Wages', 'EPF Contribution Remitted (EE 12%)', 'EPS Contribution']];
  for (const [uan, ee] of Object.entries(pfEe)) {
    const m = employees.find((e) => e.uan === uan);
    rows.push([Number(uan), m.name, ee / 0.12, ee, Math.round(ee * 0.0833)]);
  }
  return rows;
}

function esicRows() {
  const rows = [['IP Number', 'IP Name', 'No of Days', 'Total Monthly Wages', 'IP Contribution', 'Reason Code', 'Last Working Day']];
  for (const e of employees) {
    const ip = esicIp[e.esic] ?? 0;
    rows.push([Number(e.esic), e.name, 26, e.net, ip, '', '']);
  }
  return rows;
}

function bankRows() {
  const rows = [['Sr No', 'Employee Name', 'Account Number', 'IFSC', 'Total Wages']];
  bank.forEach((b, i) => rows.push([i + 1, b.name, b.acc, 'SBIN0001234', b.amt]));
  return rows;
}

// ---------- Minimal PDF writer (Helvetica text, one page per table) ----------

function pdfEscape(s) {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function makePdf(pages) {
  // pages: array of arrays of lines; each line is an array of cells {x, text}
  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  const pagesId = objects.length + pages.length * 2 + 1; // object number of the /Pages node
  for (const lines of pages) {
    let stream = '';
    let y = 800;
    for (const cells of lines) {
      for (const c of cells) stream += `BT /F1 8 Tf ${c.x} ${y} Td (${pdfEscape(c.text)}) Tj ET\n`;
      y -= 12;
    }
    const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream`);
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }
  const pagesObj = add(`<< /Type /Pages /Kids [${pageIds.map((p) => `${p} 0 R`).join(' ')}] /Count ${pageIds.length} >>`);
  const catalog = add(`<< /Type /Catalog /Pages ${pagesObj} 0 R >>`);

  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

function pfEcrPdf() {
  // ECR-style rows with no header line: UAN, name, gross, EPF wages, EPS wages, EDLI, EE share, EPS share, diff, NCP, refund
  const lines = [[{ x: 30, text: 'EPFO - Electronic Challan cum Return (ECR) - October 2026' }]];
  for (const [uan, ee] of Object.entries(pfEe)) {
    const m = employees.find((e) => e.uan === uan);
    const gross = Math.round(ee / 0.12);
    const cells = [
      { x: 30, text: uan },
      { x: 110, text: m.name },
      { x: 250, text: fmt(gross) },
      { x: 300, text: fmt(gross) },
      { x: 350, text: fmt(15000) },
      { x: 390, text: fmt(15000) },
      { x: 430, text: fmt(ee) },
      { x: 470, text: fmt(Math.round(ee * 0.0833)) },
      { x: 510, text: '0.00' },
      { x: 545, text: '0' },
      { x: 570, text: '0.00' },
    ];
    lines.push(cells);
  }
  return makePdf([lines]);
}

function bankPdf() {
  const lines = [[{ x: 30, text: 'Salary Credit Statement - October 2026' }]];
  lines.push([
    { x: 30, text: 'Sr No' },
    { x: 80, text: 'Employee Name' },
    { x: 250, text: 'Account Number' },
    { x: 380, text: 'IFSC' },
    { x: 480, text: 'Total Wages' },
  ]);
  bank.forEach((b, i) =>
    lines.push([
      { x: 30, text: String(i + 1) },
      { x: 80, text: b.name },
      { x: 250, text: b.acc },
      { x: 380, text: 'SBIN0001234' },
      { x: 480, text: fmt(b.amt) },
    ]),
  );
  lines.push([{ x: 80, text: 'TOTAL' }, { x: 480, text: fmt(bank.reduce((s, b) => s + b.amt, 0)) }]);
  return makePdf([lines]);
}

async function main() {
  await fs.mkdir(OUT, { recursive: true });
  const files = {
    'billing.xlsx': sheetFile(billingRows()),
    'pf-ecr.pdf': pfEcrPdf(),
    'pf-statement.xlsx': sheetFile(pfStatementRows()),
    'esic.xlsx': sheetFile(esicRows()),
    'bank.pdf': bankPdf(),
    'bank.xlsx': sheetFile(bankRows()),
  };
  for (const [name, buf] of Object.entries(files)) {
    await fs.writeFile(path.join(OUT, name), buf);
    console.log('wrote', path.join(OUT, name));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
