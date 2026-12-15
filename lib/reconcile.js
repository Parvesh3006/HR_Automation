// The reconciliation engine. Builds one row per billing employee and checks
// the PF, ESIC and bank figures against the vendor's own billing values.
//
//  Net salary   = Net Salary column in the billing Excel.
//  PF:   PF (Vendor) = employee PF column in the billing Excel.
//        PF (Income Tax) = employee share (EE) in the PF statement.
//        Difference = PF (Vendor) - PF (Income Tax).
//  ESIC: ESIC (Vendor) = employee ESIC column in the billing Excel.
//        ESIC (IP Contribution) = IP contribution in the ESIC statement.
//        Difference = ESIC (Vendor) - ESIC (IP Contribution).
//  Total Wages = amount from the bank statement.
//        Difference = Net salary - Total Wages (billing minus statement, like PF and ESIC).
//
// PF and ESIC are matched by UAN / IP number when the billing file has it. When
// the billing file has no UAN or IP number for an employee, the name is used,
// but only if it identifies exactly one statement entry.
// Bank statements have no UAN, so they are matched by name. Names are fuzzy
// matched. Anything not certain becomes a review item with candidates, and the
// user's choice is applied on the next run.

import { nameSimilarity, normName, initialsOf } from './names.js';

const round2 = (n) => Math.round(n * 100) / 100;
const near0 = (n) => Math.abs(n) < 0.005;

const FUZZY_MIN = 0.5; // shown as closest suggestions
const CANDIDATE_MIN = 0.8; // strong enough to be a real option
const AUTO_CORRECT_MIN = 0.92; // only this confident spelling fix is applied automatically

// Finds the one entry in `list` (with a `key` = normalised name) that matches.
// Exact first; otherwise a single entry that is a confident spelling match.
function matchByName(key, list) {
  if (!key) return { rec: null, state: 'none' };
  const exact = list.filter((p) => p.key === key);
  if (exact.length === 1) return { rec: exact[0], state: 'matched' };
  if (exact.length > 1) return { rec: null, state: 'ambiguous' };
  const close = list
    .map((p) => ({ p, s: nameSimilarity(key, p.key) }))
    .filter((c) => c.s >= AUTO_CORRECT_MIN)
    .sort((a, b) => b.s - a.s);
  if (close.length === 1) return { rec: close[0].p, state: 'matched' };
  if (close.length > 1) return { rec: null, state: 'ambiguous' };
  return { rec: null, state: 'none' };
}

// Looks up one billing employee in a statement. Returns { rec, how, state }.
function matchStatement({ id, name }, byId, list) {
  if (id) {
    const rec = byId.get(id);
    return rec ? { rec, how: 'id', state: 'matched' } : { rec: null, how: 'id', state: 'not_found' };
  }
  const byName = matchByName(normName(name), list);
  return byName.state === 'matched'
    ? { rec: byName.rec, how: 'name', state: 'matched' }
    : { rec: null, how: 'name', state: byName.state };
}

export function reconcile({ billing, pf = null, esic = null, bank = null, resolutions = {}, uploaded = {} }) {
  const pfByUan = new Map();
  const pfDuplicates = new Set();
  const pfList = [];
  for (const p of pf?.records || []) {
    if (pfByUan.has(p.uan)) pfDuplicates.add(p.uan);
    else pfByUan.set(p.uan, p);
    pfList.push({ ...p, key: normName(p.name) });
  }
  const esicByNo = new Map();
  const esicDuplicates = new Set();
  const esicList = [];
  for (const e of esic?.records || []) {
    if (esicByNo.has(e.ipNo)) esicDuplicates.add(e.ipNo);
    else esicByNo.set(e.ipNo, e);
    esicList.push({ ...e, key: normName(e.name) });
  }
  const bankList = (bank?.records || []).map((b, idx) => ({ ...b, idx, key: normName(b.name) }));

  // Billing files without the column at all (as opposed to a blank cell) are
  // reported, so a missing column is not shown as a PF or ESIC difference.
  const billingCols = billing.meta?.columns;
  const noPfColumn = Boolean(billingCols) && !billingCols['PF amount (vendor)'];
  const noEsicColumn = Boolean(billingCols) && !billingCols['ESIC amount (vendor)'];

  const nameCount = new Map();
  for (const b of billing.records) {
    const key = normName(b.name);
    if (key) nameCount.set(key, (nameCount.get(key) || 0) + 1);
  }

  const issues = [];
  const rows = billing.records.map((b) => {
    const id = `R${b.rowNo}`;
    const key = normName(b.name);
    const row = {
      id,
      rowNo: b.rowNo,
      empId: b.empId,
      name: b.name,
      uan: b.uan,
      esicNo: b.esicNo,
      netPay: b.netPay,
      pfVendor: b.pfVendor,
      pfEpfo: null,
      pfDiff: null,
      pfStatus: 'not_uploaded',
      esicVendor: b.esicVendor,
      esicIp: null,
      esicDiff: null,
      esicStatus: 'not_uploaded',
      bankName: null,
      bankAccount: null,
      bankWages: null,
      bankDiff: null,
      bankStatus: 'not_uploaded',
      bankScore: null,
    };

    // ---- PF: UAN, or the name when the billing file has no UAN
    if (uploaded.pf) {
      const hit = matchStatement({ id: b.uan, name: b.name }, pfByUan, pfList);
      row.pfMatch = hit.state === 'matched' ? hit.how : null;
      if (hit.state !== 'matched') {
        row.pfStatus = { not_found: 'not_found', ambiguous: 'name_ambiguous', none: b.uan ? 'not_found' : 'no_uan' }[hit.state];
      } else {
        row.pfEpfo = hit.rec.ee;
        if (row.pfEpfo === null) row.pfStatus = 'no_value';
        else if (noPfColumn) row.pfStatus = 'no_billing_column';
        else {
          row.pfDiff = round2((b.pfVendor ?? 0) - row.pfEpfo);
          row.pfStatus = near0(row.pfDiff) ? 'ok' : 'diff';
        }
      }
    }

    // ---- ESIC: IP number, or the name when the billing file has no IP number
    if (uploaded.esic) {
      const hit = matchStatement({ id: b.esicNo, name: b.name }, esicByNo, esicList);
      row.esicMatch = hit.state === 'matched' ? hit.how : null;
      if (hit.state !== 'matched') {
        row.esicStatus = { not_found: 'not_found', ambiguous: 'name_ambiguous', none: b.esicNo ? 'not_found' : 'no_number' }[hit.state];
      } else {
        row.esicIp = hit.rec.ip;
        if (row.esicIp === null) row.esicStatus = 'no_value';
        else if (noEsicColumn) row.esicStatus = 'no_billing_column';
        else {
          row.esicDiff = round2((b.esicVendor ?? 0) - row.esicIp);
          row.esicStatus = near0(row.esicDiff) ? 'ok' : 'diff';
        }
      }
    }

    // ---- Bank by name
    if (uploaded.bank) {
      const m = resolveBank({ id, b, key, bankList, nameCount, resolutions, issues, row });
      if (m.bank) {
        row.bankIdx = m.bank.idx;
        row.bankName = m.bank.name;
        row.bankAccount = m.bank.account || null;
        row.bankWages = m.bank.amount;
        row.bankScore = m.score;
      }
      if (m.state === 'pending') row.bankStatus = 'pending';
      else if (!m.bank) row.bankStatus = 'not_in_bank';
      else if (b.netPay === null) row.bankStatus = 'no_net';
      else {
        row.bankDiff = round2(b.netPay - m.bank.amount);
        row.bankStatus = near0(row.bankDiff) ? 'ok' : 'diff';
      }
    }
    return row;
  });

  // Warnings that do not block the run.
  const warnings = [];
  const skipped = [['pf', 'PF'], ['esic', 'ESIC'], ['bank', 'Bank']].filter(([k]) => !uploaded[k]).map(([, label]) => label);
  if (skipped.length) {
    warnings.push(`${skipped.join(', ')} ${skipped.length === 1 ? 'file was' : 'files were'} not uploaded, so ${skipped.length === 1 ? 'that check was' : 'those checks were'} skipped.`);
  }
  const pfByName = rows.filter((r) => r.pfMatch === 'name').length;
  if (pfByName) warnings.push(`${pfByName} employee(s) were matched to the PF statement by name, because the billing file has no UAN for them. Check these carefully.`);
  const esicByName = rows.filter((r) => r.esicMatch === 'name').length;
  if (esicByName) warnings.push(`${esicByName} employee(s) were matched to the ESIC statement by name, because the billing file has no ESIC number for them. Check these carefully.`);
  if (noPfColumn && uploaded.pf) warnings.push('The billing file has no PF column, so the PF difference could not be calculated.');
  if (noEsicColumn && uploaded.esic) warnings.push('The billing file has no ESIC column, so the ESIC difference could not be calculated.');
  if (uploaded.bank && billingCols && !billingCols['Net pay']) {
    warnings.push('The billing file has no Net salary column, so the bank difference could not be calculated.');
  }
  if (pfDuplicates.size) warnings.push(`The PF file lists ${pfDuplicates.size} UAN(s) more than once. The first entry was used.`);
  if (esicDuplicates.size) warnings.push(`The ESIC file lists ${esicDuplicates.size} IP number(s) more than once. The first entry was used.`);

  const claimed = new Map();
  for (const r of rows) {
    if (r.bankIdx !== undefined && r.bankIdx !== null) {
      claimed.set(r.bankIdx, (claimed.get(r.bankIdx) || 0) + 1);
    }
  }
  for (const [idx, n] of claimed) {
    if (n > 1) {
      const entry = bankList[idx];
      warnings.push(`Bank entry "${entry.name}" is used for ${n} employees. Check that these are the same person.`);
    }
  }

  const pending = issues.filter((i) => i.pending).length;
  const summary = {
    employees: rows.length,
    pfDiff: rows.filter((r) => r.pfStatus === 'diff').length,
    pfNotFound: rows.filter((r) => ['not_found', 'no_uan', 'name_ambiguous'].includes(r.pfStatus)).length,
    esicDiff: rows.filter((r) => r.esicStatus === 'diff').length,
    esicNotFound: rows.filter((r) => ['not_found', 'no_number', 'name_ambiguous'].includes(r.esicStatus)).length,
    bankDiff: rows.filter((r) => r.bankStatus === 'diff').length,
    bankNotInBank: rows.filter((r) => r.bankStatus === 'not_in_bank').length,
    pending,
    corrected: issues.filter((i) => i.kind === 'corrected' && !i.pending).length,
  };
  summary.status = pending > 0 ? 'needs_review' : 'complete';

  return { rows, issues, summary, warnings };
}

function scoreCandidate(key, cand) {
  return cand.key === key ? 1 : nameSimilarity(key, cand.key);
}

function describe(cand, score) {
  return {
    idx: cand.idx,
    name: cand.name,
    account: cand.account || '',
    amount: cand.amount,
    initials: initialsOf(cand.name),
    score: Math.round(score * 100),
  };
}

// Works out which bank entry belongs to a billing employee. Returns
// { bank, score, state } where state is 'matched' or 'pending'. Also pushes a
// review issue when a human decision is needed.
function resolveBank({ id, b, key, bankList, nameCount, resolutions, issues, row }) {
  if (!key) return { bank: null, state: 'none' };

  const sameNameInBilling = (nameCount.get(key) || 0) > 1;
  const exact = bankList.filter((x) => x.key === key);
  const scored = bankList
    .map((x) => ({ x, s: scoreCandidate(key, x) }))
    .filter((c) => c.s >= FUZZY_MIN)
    .sort((p, q) => q.s - p.s);

  let kind = null;
  let candidates = [];
  let defaultChoice = null;
  let reason = '';

  if (sameNameInBilling || exact.length > 1) {
    kind = 'duplicate';
    const list = exact.length ? exact.map((x) => ({ x, s: 1 })) : scored.slice(0, 6);
    candidates = list.map((c) => describe(c.x, c.s));
    reason = sameNameInBilling
      ? `The name "${b.name}" appears more than once in the billing file. Choose the bank entry that belongs to this UAN.`
      : `The name "${b.name}" appears more than once in the bank statement. Choose the correct entry.`;
  } else if (exact.length === 1) {
    return { bank: exact[0], score: 1, state: 'matched' };
  } else {
    const strong = scored.filter((c) => c.s >= CANDIDATE_MIN);
    candidates = scored.slice(0, 5).map((c) => describe(c.x, c.s));
    if (!scored.length) return { bank: null, state: 'none' };
    if (strong.length === 1 && strong[0].s >= AUTO_CORRECT_MIN && (!scored[1] || scored[1].s < CANDIDATE_MIN)) {
      kind = 'corrected';
      defaultChoice = strong[0].x.idx;
      reason = `Spelling differs between files. "${b.name}" was matched to "${strong[0].x.name}".`;
    } else {
      kind = 'mismatch';
      reason = `No exact name match for "${b.name}" in the bank statement. Choose the correct name, or select "Not in bank statement".`;
    }
  }

  const issue = {
    id,
    kind,
    rowNo: b.rowNo,
    empId: b.empId,
    uan: b.uan,
    name: b.name,
    reason,
    candidates,
    defaultChoice,
    chosen: null,
    pending: false,
    bankIdx: null,
  };

  const override = resolutions[id];
  const effective = override !== undefined ? override : defaultChoice;
  issue.chosen = override !== undefined ? override : null;
  issue.pending = effective === null;
  issues.push(issue);

  if (effective === null) return { bank: null, state: 'pending' };
  if (effective === 'NONE') return { bank: null, state: 'matched' };
  const entry = bankList[Number(effective)];
  if (!entry) return { bank: null, state: 'matched' };
  row.bankIdx = entry.idx;
  issue.bankIdx = entry.idx;
  const picked = candidates.find((c) => c.idx === entry.idx);
  return { bank: entry, score: picked ? picked.score / 100 : 1, state: 'matched' };
}
