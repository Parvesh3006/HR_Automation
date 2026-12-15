// Reads vendor files (PDF / Excel / CSV) and turns them into clean records.
// Vendors change layouts, so every source is detected by header synonyms first
// and falls back to a position/token based reader for PDFs that have no header.

import fs from 'node:fs/promises';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { IMAGE_EXT, ocrPdfPage, ocrImageFile, readOcrCache, writeOcrCache } from './ocr.js';

export const SOURCE_TYPES = ['billing', 'pf', 'esic', 'bank'];

// Every source accepts every format the app can read. Scanned PDFs and images
// are read with OCR.
const SHEET_EXT = ['.xlsx', '.xlsm', '.xls', '.ods', '.csv', '.tsv'];
const ALL_FORMATS = ['.pdf', ...SHEET_EXT, ...IMAGE_EXT];
export const ACCEPTED = {
  billing: ALL_FORMATS,
  pf: ALL_FORMATS,
  esic: ALL_FORMATS,
  bank: ALL_FORMATS,
};

export function extOf(name) {
  return path.extname(String(name || '')).toLowerCase();
}

export function parseAmount(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  let s = String(value).trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/₹|\brs\.?|\binr\b/gi, '').replace(/,/g, '').replace(/\s/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return negative ? -n : n;
}

const digitsOnly = (value) => String(value ?? '').replace(/\D/g, '');
const text = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

// ---------- Reading files ----------

// Reads a file into tables of rows. `format` is PDF (text or scanned), IMAGE
// (scanned picture) or the spreadsheet type. `scanned` is true when OCR was used.
export async function readTables(filePath, originalName) {
  const ext = extOf(originalName || filePath);
  const buf = await fs.readFile(filePath);

  if (ext === '.pdf' || IMAGE_EXT.includes(ext)) {
    const cached = await readOcrCache(filePath, buf.length);
    if (cached) return { format: ext === '.pdf' ? 'PDF' : 'IMAGE', scanned: true, tables: [{ name: 'OCR', rows: cached }] };
    let rows;
    let scanned = false;
    if (ext === '.pdf') {
      ({ rows, scanned } = await pdfRows(buf));
    } else {
      rows = (await ocrImageFile(buf)).map((l) => l.cells);
      scanned = true;
    }
    if (scanned) await writeOcrCache(filePath, buf.length, rows);
    return { format: ext === '.pdf' ? 'PDF' : 'IMAGE', scanned, tables: [{ name: 'PDF', rows }] };
  }

  if (SHEET_EXT.includes(ext)) {
    const wb = XLSX.read(buf, { type: 'buffer', cellDates: false, raw: true });
    const tables = wb.SheetNames.map((name) => ({
      name,
      rows: XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true, blankrows: false }),
    }));
    return { format: ext.slice(1).toUpperCase(), tables };
  }
  throw new Error(`Unsupported file type. Upload one of: ${ALL_FORMATS.join(', ').replace(/\./g, '').toUpperCase()}.`);
}

// Rebuilds table rows from a PDF. Pages with a text layer use text positions;
// pages with no text are rendered and read with OCR.
// Text on the same baseline is one row; text separated by a wide gap is a new cell.
// Multiplies two PDF transform matrices [a, b, c, d, e, f] (same as pdf.js Util.transform).
function mulTransform(m, t) {
  return [
    m[0] * t[0] + m[2] * t[1],
    m[1] * t[0] + m[3] * t[1],
    m[0] * t[2] + m[2] * t[3],
    m[1] * t[2] + m[3] * t[3],
    m[0] * t[4] + m[2] * t[5] + m[4],
    m[1] * t[4] + m[3] * t[5] + m[5],
  ];
}

async function pdfRows(buf) {
  const task = getDocument({ data: new Uint8Array(buf), useSystemFonts: true, verbosity: 0 });
  const doc = await task.promise;
  const rows = [];
  let scanned = false;
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      // Positions are taken in the displayed page space (page rotation applied),
      // so rotated statements read in rows and columns like the printed page.
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items = content.items
        .filter((it) => typeof it.str === 'string' && it.str.trim().length)
        .map((it) => {
          const m = mulTransform(viewport.transform, it.transform);
          return { str: it.str, x: m[4], y: m[5], w: (it.width || 0) * Math.hypot(m[0], m[1]) };
        });

      if (!items.length) {
        scanned = true;
        for (const cells of await ocrPdfPage(page)) rows.push(cells.map(text).filter(Boolean));
        continue;
      }

      // Viewport y grows downwards, so top of the page comes first.
      items.sort((a, b) => a.y - b.y || a.x - b.x);
      const lines = [];
      for (const it of items) {
        const last = lines[lines.length - 1];
        if (last && Math.abs(last.y - it.y) <= 2) last.items.push(it);
        else lines.push({ y: it.y, items: [it] });
      }
      for (const line of lines) {
        line.items.sort((a, b) => a.x - b.x);
        const cells = [];
        let lastEnd = null;
        for (const it of line.items) {
          const gap = lastEnd === null ? null : it.x - lastEnd;
          // Items that touch or sit a few points apart are one cell; items that
          // overlap or are far apart start a new cell.
          if (gap !== null && gap >= -2 && gap <= 8) {
            cells[cells.length - 1] += (gap > 0.6 ? ' ' : '') + it.str;
          } else {
            cells.push(it.str);
          }
          lastEnd = it.x + it.w;
        }
        rows.push(cells.map(text).filter(Boolean));
      }
    }
  } finally {
    await task.destroy();
  }
  return { rows, scanned };
}

// ---------- Header detection ----------

const normCell = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

// A header can be split over two or three rows: a group title ("AMOUNT OF WAGES
// EARNED") above the real column names ("Net Payment"). A row that follows a
// header is a sub-header when it holds text and almost no numbers.
const MAX_HEADER_ROWS = 3;
const isSubHeaderRow = (cells) => {
  const filled = cells.filter((c) => c !== '');
  if (!filled.length || !filled.some((c) => /[a-z]/.test(c))) return false;
  const numeric = filled.filter((c) => parseAmount(c) !== null).length;
  return numeric / filled.length < 0.3;
};

// Finds the header in a table. Each matcher is a function on a lowercase
// header label. Returns the best header with the first column index per field
// and every matching column index per field (used for value sniffing). `row`
// is the last row of the header block, so data starts on row + 1.
export function findHeader(rows, matchers, maxScan = 60) {
  let best = null;
  const limit = Math.min(rows.length, maxScan);
  const normRows = rows.map((row) => (row || []).map(normCell));
  for (let r = 0; r < limit; r++) {
    // A header row has words in it. Number-only rows (data, totals) never start one.
    if (!normRows[r].some((c) => /[a-z]/.test(c))) continue;
    let last = r;
    while (last - r < MAX_HEADER_ROWS - 1 && last + 1 < normRows.length && isSubHeaderRow(normRows[last + 1])) last++;
    const width = Math.max(0, ...normRows.slice(r, last + 1).map((row) => row.length));
    const cells = [];
    for (let i = 0; i < width; i++) {
      // Only words make up a label; a figure in a header block is not part of it.
      cells.push(
        normRows
          .slice(r, last + 1)
          .map((row) => row[i] || '')
          .filter((c) => /[a-z]/.test(c))
          .join(' '),
      );
    }
    const hits = {};
    for (const [field, test] of Object.entries(matchers)) {
      const idx = [];
      cells.forEach((c, i) => {
        if (c && test(c)) idx.push(i);
      });
      if (idx.length) hits[field] = idx;
    }
    const score = Object.keys(hits).length;
    // On equal score prefer the shorter block, so a title row above the real
    // header is not read as part of the labels.
    const span = last - r;
    if (score && (!best || score > best.score || (score === best.score && span < best.span))) {
      best = { row: last, span, score, hits, cells };
    }
  }
  return best;
}

// Looks across all sheets/tables for the header that matches the most fields,
// requiring the fields in `required`.
export function bestHeader(tables, matchers, required) {
  let best = null;
  tables.forEach((table, t) => {
    const h = findHeader(table.rows, matchers);
    if (!h) return;
    if (!required.every((f) => h.hits[f])) return;
    if (!best || h.score > best.header.score) best = { table, tableIndex: t, header: h };
  });
  return best;
}

export function columnValues(rows, startRow, col, limit = 40) {
  const out = [];
  for (let r = startRow + 1; r < rows.length && out.length < limit; r++) {
    const v = rows[r]?.[col];
    if (v !== undefined && v !== null && String(v).trim() !== '') out.push(v);
  }
  return out;
}

const isUanLike = (v) => digitsOnly(v).length === 12;
const isEsicLike = (v) => digitsOnly(v).length === 10;

// Decides whether a column holds a number-like identifier or an amount.
function majority(values, test) {
  if (!values.length) return false;
  const hit = values.filter(test).length;
  return hit / values.length >= 0.6;
}

// ---------- Field matchers ----------

const NOT_NAME = /bank|father|mother|spouse|nominee|branch|company|vendor|client|site|project|ifsc|account|a\/c|designation|dept|department|file|dob|email|mobile|no\.?$/;

// Employer-side columns ("Employer PF 13%", "Empolyer ESIC 3.25%") are not the
// employee deduction, so they are never read as the PF / ESIC vendor value.
const EMPLOYER = /\bemp\w*r\b|\ber\b/;

export const M = {
  name: (c) => /name/.test(c) && !NOT_NAME.test(c),
  uan: (c) => /\buan\b|universal\s*account/.test(c),
  empId: (c) =>
    (/(emp|employee|staff|worker|associate|keka)\s*(id|code|no\.?|number)\b/.test(c) ||
      /\be\.?\s*code\b/.test(c) ||
      /^(id|emp|sr\.?\s*no\.?)$/.test(c)) &&
    !/uan|esic|\bpf\b|epf|sr/.test(c),
  esicAny: (c) => /\besic\b|\besi\b/.test(c) && !EMPLOYER.test(c),
  pfAny: (c) =>
    (/\bpf\b|\bp\s*\.\s*f\b|\bepf\b|provident/.test(c)) && !/\buan\b|\bno\.?\b|number|account|\bid\b|eps|wages/.test(c) && !EMPLOYER.test(c),
  netPay: (c) => /net\s*(pay|salary|amount|amt|payable|wages?|payment)|take\s*home|in\s*hand|^net$/.test(c) && !/bank/.test(c),
  pfEe: (c) =>
    /ee\s*share|employee\s*share|epf.*(contri|remit)|ee\s*contri|employee\s*contri|ee\s*amount|epf\s*ee|^ee$|\bee\s*\(/.test(c) &&
    !/eps|employer/.test(c),
  ipNo: (c) => /ip\s*(no|number|num)|esic\s*(no|number|num)|insurance\s*(no|number)|\bip\s*id\b/.test(c),
  ipContribution: (c) => /ip\s*contri|employee\s*contri|\bcontri(bution)?\b/.test(c) && !/employer|\ber\b|wage/.test(c),
  account: (c) => /\ba\/?c\b|account|acct/.test(c) && !/name|type|branch|ifsc|uan/.test(c),
  bankAmount: (c) =>
    /total|net\s*(pay|amount|salary|payment)|amount|wages|salary|payable|net/.test(c) &&
    !/\bno\b|count|days|sr|serial|ifsc|account|uan|esic|epf|pf|eps|deduct|bank/.test(c),
};

// Priority for bank amount columns: "Total Wages" is what the user asked for,
// then the net pay, then a plain "Total" / "Amount" column.
function bankAmountPriority(c) {
  if (/total\s*wages/.test(c)) return 5;
  if (/net\s*(pay|amount|salary|payment)/.test(c)) return 4;
  if (/total|amount|payable/.test(c)) return 3;
  return 1;
}

// ---------- Billing (vendor billing excel) ----------

export function parseBilling(tables) {
  const found = bestHeader(tables, M, ['name']);
  if (!found) {
    throw new Error(
      `Billing file: could not find an employee name column. Headers seen: ${previewHeaders(tables)}`,
    );
  }
  const { table, header } = found;
  const rows = table.rows;
  const { hits } = header;
  const col = (f) => (hits[f] ? hits[f][0] : null);

  // The vendor's "ESIC" and "PF" columns can be an ID or an amount. Sniff them.
  let esicNoCol = null;
  let esicAmtCol = null;
  for (const idx of hits.esicAny || []) {
    const vals = columnValues(rows, header.row, idx);
    if (majority(vals, isEsicLike) && esicNoCol === null) esicNoCol = idx;
    else if (esicAmtCol === null) esicAmtCol = idx;
  }
  const pfCol = (hits.pfAny || []).find((idx) => {
    const vals = columnValues(rows, header.row, idx);
    return !majority(vals, isUanLike);
  });

  const records = [];
  for (let r = header.row + 1; r < rows.length; r++) {
    const row = rows[r] || [];
    const name = text(row[col('name')]);
    const uan = col('uan') !== null ? digitsOnly(row[col('uan')]) : '';
    const empId = col('empId') !== null ? text(row[col('empId')]) : '';
    if (!name && !uan && !empId) continue;
    if (/total/i.test(name) || /total/i.test(empId)) continue;
    records.push({
      rowNo: r + 1,
      empId,
      name,
      uan: uan.length === 12 ? uan : '',
      esicNo: esicNoCol !== null ? digitsOnly(row[esicNoCol]) : '',
      pfVendor: pfCol !== undefined && pfCol !== null ? parseAmount(row[pfCol]) : null,
      esicVendor: esicAmtCol !== null ? parseAmount(row[esicAmtCol]) : null,
      netPay: col('netPay') !== null ? parseAmount(row[col('netPay')]) : null,
    });
  }

  return {
    records,
    meta: {
      sheet: table.name,
      headerRow: header.row + 1,
      columns: {
        'Employee name': col('name') !== null ? header.cells[col('name')] : null,
        'Employee ID': col('empId') !== null ? header.cells[col('empId')] : null,
        UAN: col('uan') !== null ? header.cells[col('uan')] : null,
        'ESIC number': esicNoCol !== null ? header.cells[esicNoCol] : null,
        'PF amount (vendor)': pfCol !== undefined && pfCol !== null ? header.cells[pfCol] : null,
        'ESIC amount (vendor)': esicAmtCol !== null ? header.cells[esicAmtCol] : null,
        'Net pay': col('netPay') !== null ? header.cells[col('netPay')] : null,
      },
    },
  };
}

// ---------- PF (EPFO ECR statement) ----------

// Standard ECR order after the member name: gross, EPF wages, EPS wages, EDLI
// wages, EPF contribution (employee share). That is index 4.
const ECR_EE_INDEX = 4;

export function parsePf(tables, { pdf = false } = {}) {
  const found = bestHeader(tables, { uan: M.uan, name: M.name, ee: M.pfEe }, ['uan', 'ee']);
  if (found) {
    const { table, header } = found;
    const rows = table.rows;
    const records = [];
    for (let r = header.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (pdf && row.length !== header.cells.length) {
        const parsed = parseEcrLine(row);
        if (parsed) records.push(parsed);
        continue;
      }
      const uan = digitsOnly(row[header.hits.uan[0]]);
      if (uan.length !== 12) continue;
      records.push({
        uan,
        name: header.hits.name ? text(row[header.hits.name[0]]) : '',
        ee: parseAmount(row[header.hits.ee[0]]),
      });
    }
    return {
      records,
      meta: {
        sheet: table.name,
        headerRow: header.row + 1,
        columns: {
          UAN: header.cells[header.hits.uan[0]],
          'Employee share (EE)': header.cells[header.hits.ee[0]],
        },
      },
    };
  }
  // No header: PDF ECR layout, read each member line by its tokens.
  const records = [];
  for (const table of tables) {
    for (const cells of table.rows) {
      const parsed = parseEcrLine(cells);
      if (parsed) records.push(parsed);
    }
  }
  if (!records.length) {
    throw new Error(`PF file: no UAN rows found. First lines read: ${sampleLines(tables)}`);
  }
  return {
    records,
    meta: { mode: 'positional', columns: { UAN: '12-digit UAN', 'Employee share (EE)': 'EPF contribution (5th amount after name)' } },
  };
}

// The ECR text layer often prints the member name twice ("RAVI KUMAR RAVI KUMAR").
function dedupeName(parts) {
  const n = parts.length;
  if (n >= 2 && n % 2 === 0) {
    const a = parts.slice(0, n / 2).join(' ').toUpperCase();
    const b = parts.slice(n / 2).join(' ').toUpperCase();
    if (a === b) return parts.slice(0, n / 2);
  }
  return parts;
}

function parseEcrLine(cells) {
  const tokens = cells.join(' ').split(/\s+/).filter(Boolean);
  const u = tokens.findIndex((t) => /^\d{12}$/.test(t));
  if (u < 0) return null;
  const nameParts = [];
  let i = u + 1;
  for (; i < tokens.length; i++) {
    if (/^[A-Za-z][A-Za-z.]*$/.test(tokens[i])) nameParts.push(tokens[i]);
    else break;
  }
  const nums = [];
  for (; i < tokens.length; i++) {
    const v = parseAmount(tokens[i]);
    if (v !== null) nums.push(v);
  }
  // A member line always carries amounts. A 12-digit number alone (such as the
  // "Return File Id" in the statement header) is not a member.
  if (!nums.length) return null;
  return { uan: tokens[u], name: dedupeName(nameParts).join(' '), ee: nums.length > ECR_EE_INDEX ? nums[ECR_EE_INDEX] : null };
}

// ---------- ESIC (monthly contribution statement) ----------

const ESIC_IP_INDEX = 2; // IP number, IP name, days, total wages, IP contribution

export function parseEsic(tables, { pdf = false } = {}) {
  const found = bestHeader(tables, { ipNo: M.ipNo, name: M.name, ip: M.ipContribution }, ['ipNo', 'ip']);
  // In a PDF the header labels can line up wrongly with the figures. When the
  // header offers no separate contribution column, read the member lines instead.
  const headerUsable = found && (found.header.hits.ip || []).some((i) => i !== found.header.hits.ipNo[0]);
  if (found && (headerUsable || !pdf)) {
    const { table, header } = found;
    const rows = table.rows;
    const records = [];
    // The IP number and the contribution must be different columns.
    const ipNoCol = header.hits.ipNo[0];
    const ipAmtCol = (header.hits.ip || []).find((i) => i !== ipNoCol) ?? null;
    for (let r = header.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (pdf && row.length !== header.cells.length) {
        const parsed = parseEsicLine(row);
        if (parsed) records.push(parsed);
        continue;
      }
      const ipNo = digitsOnly(row[ipNoCol]);
      if (ipNo.length !== 10) continue;
      records.push({
        ipNo,
        name: header.hits.name ? text(row[header.hits.name[0]]) : '',
        ip: ipAmtCol !== null ? parseAmount(row[ipAmtCol]) : null,
      });
    }
    return {
      records,
      meta: {
        sheet: table.name,
        headerRow: header.row + 1,
        columns: { 'IP number': header.cells[ipNoCol], 'IP contribution': ipAmtCol !== null ? header.cells[ipAmtCol] : null },
      },
    };
  }
  const records = [];
  for (const table of tables) {
    for (const cells of table.rows) {
      const parsed = parseEsicLine(cells);
      if (parsed) records.push(parsed);
    }
  }
  if (!records.length) {
    throw new Error(`ESIC file: no 10-digit IP numbers found. First lines read: ${sampleLines(tables)}`);
  }
  return {
    records,
    meta: { mode: 'positional', columns: { 'IP number': '10-digit IP number', 'IP contribution': 'contribution (3rd amount after name)' } },
  };
}

function parseEsicLine(cells) {
  const tokens = cells.join(' ').split(/\s+/).filter(Boolean);
  const u = tokens.findIndex((t) => /^\d{10}$/.test(t));
  if (u < 0) return null;
  const nameParts = [];
  let i = u + 1;
  for (; i < tokens.length; i++) {
    if (/^[A-Za-z][A-Za-z.]*$/.test(tokens[i])) nameParts.push(tokens[i]);
    else break;
  }
  const nums = [];
  for (; i < tokens.length; i++) {
    const v = parseAmount(tokens[i]);
    if (v !== null) nums.push(v);
  }
  if (!nums.length) return null;
  return { ipNo: tokens[u], name: dedupeName(nameParts).join(' '), ip: nums.length > ESIC_IP_INDEX ? nums[ESIC_IP_INDEX] : null };
}

// ---------- Bank statement (salary credits) ----------

export function parseBank(tables, { pdf = false } = {}) {
  const found = bestHeader(tables, { name: M.name, amount: M.bankAmount, account: M.account }, ['name', 'amount']);
  if (found) {
    const { table, header } = found;
    const rows = table.rows;
    const amountCol = [...header.hits.amount].sort(
      (a, b) => bankAmountPriority(header.cells[b]) - bankAmountPriority(header.cells[a]) || a - b,
    )[0];
    const accountCol = header.hits.account ? header.hits.account[0] : null;
    const records = [];
    for (let r = header.row + 1; r < rows.length; r++) {
      const row = rows[r] || [];
      if (pdf && row.length !== header.cells.length) {
        const parsed = parseBankLine(row);
        if (parsed) records.push(parsed);
        continue;
      }
      const name = text(row[header.hits.name[0]]);
      const amount = parseAmount(row[amountCol]);
      if (!name || amount === null || /total/i.test(name)) continue;
      records.push({
        name,
        account: accountCol !== null ? digitsOnly(row[accountCol]) : '',
        amount,
      });
    }
    return {
      records,
      meta: {
        sheet: table.name,
        headerRow: header.row + 1,
        columns: {
          'Employee name': header.cells[header.hits.name[0]],
          'Amount used': header.cells[amountCol],
          'Account number': accountCol !== null ? header.cells[accountCol] : null,
        },
      },
    };
  }
  // A spreadsheet with no recognisable name and amount header cannot be read
  // reliably by position (the guessed names would not match anyone), so say so.
  if (!pdf) {
    throw new Error(`Bank file: could not find an employee name and a Total Wages (or amount) column. Headers seen: ${previewHeaders(tables)}`);
  }
  const records = [];
  for (const table of tables) {
    for (const cells of table.rows) {
      const parsed = parseBankLine(cells);
      if (parsed) records.push(parsed);
    }
  }
  if (!records.length) {
    throw new Error(`Bank file: no name and amount rows found. First lines read: ${sampleLines(tables)}`);
  }
  return { records, meta: { mode: 'positional', columns: { 'Employee name': 'letters in row', 'Amount used': 'last amount in row (Total wages)' } } };
}

function parseBankLine(cells) {
  const joined = cells.join(' ');
  if (/\btotal\b|grand/i.test(joined)) return null;
  const tokens = joined.split(/\s+/).filter(Boolean);
  // Amount: last number with a decimal, or last whole number of at most 7 digits
  // (so account numbers of 9+ digits are never taken as the amount).
  let amountIdx = -1;
  let amount = null;
  tokens.forEach((t, i) => {
    const v = parseAmount(t);
    if (v === null) return;
    if (t.includes('.') || digitsOnly(t).length <= 7) {
      amountIdx = i;
      amount = v;
    }
  });
  if (amount === null) return null;
  const nameParts = tokens.filter((t, i) => i !== amountIdx && /^[A-Za-z][A-Za-z.]*$/.test(t));
  if (nameParts.join('').replace(/\./g, '').length < 2) return null;
  const account = tokens.find((t) => /^\d{9,18}$/.test(t)) || '';
  return { name: nameParts.join(' '), account, amount };
}

function previewHeaders(tables) {
  const first = tables[0]?.rows?.slice(0, 15).find((r) => r && r.some((c) => String(c ?? '').trim()));
  return first ? first.map((c) => text(c)).filter(Boolean).join(' | ') || '(empty)' : '(empty)';
}

function sampleLines(tables) {
  const lines = tables.flatMap((t) => t.rows).slice(0, 3).map((r) => (r || []).map(text).filter(Boolean).join(' | '));
  return lines.filter(Boolean).join(' / ') || '(no text could be read from the file, even with OCR)';
}

export function parserFor(type) {
  return { billing: parseBilling, pf: parsePf, esic: parseEsic, bank: parseBank }[type];
}

// Parses one source file. PDFs, scans, images and spreadsheets share the same
// record shapes. Text read from PDFs and images may have uneven cells, so those
// use the positional readers.
export async function parseSourceFile(type, filePath, originalName) {
  const { format, scanned, tables } = await readTables(filePath, originalName);
  const parser = parserFor(type);
  const fromText = format === 'PDF' || format === 'IMAGE';
  const result = parser(tables, { pdf: fromText });
  return { ...result, format: scanned ? `${format} (OCR)` : format, fileName: originalName };
}

export function fileNameOf(p) {
  return path.basename(p);
}
