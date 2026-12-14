// The reconciliation engine. Builds one row per billing employee and checks
// the PF, ESIC and bank figures against the vendor's own billing values.
//
//  PF:   matched by UAN.  Difference = PF (Vendor) - EE share in the PF statement.
//  ESIC: matched by ESIC/IP number. Difference = ESIC (Vendor) - IP contribution.
//  Bank: matched by name (bank statements have no UAN). Difference = bank total
//        wages - Net Pay. Names are fuzzy matched. Anything not certain becomes
//        a review item with candidates, and the user's choice is applied on the
//        next run.

import { nameSimilarity, normName, initialsOf } from './names.js';

const round2 = (n) => Math.round(n * 100) / 100;
const near0 = (n) => Math.abs(n) < 0.005;

const FUZZY_MIN = 0.5; // shown as closest suggestions
const CANDIDATE_MIN = 0.8; // strong enough to be a real option
const AUTO_CORRECT_MIN = 0.92; // only this confident spelling fix is applied automatically

export function reconcile({ billing, pf = null, esic = null, bank = null, resolutions = {}, uploaded = {} }) {
  const pfByUan = new Map();
  const pfDuplicates = new Set();
  for (const p of pf?.records || []) {
    if (pfByUan.has(p.uan)) pfDuplicates.add(p.uan);
    else pfByUan.set(p.uan, p);
  }
  const esicByNo = new Map();
  const esicDuplicates = new Set();
  for (const e of esic?.records || []) {
    if (esicByNo.has(e.ipNo)) esicDuplicates.add(e.ipNo);
    else esicByNo.set(e.ipNo, e);
  }
  const bankList = (bank?.records || []).map((b, idx) => ({ ...b, idx, key: normName(b.name) }));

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

    // ---- PF by UAN
    if (uploaded.pf) {
      if (!b.uan) row.pfStatus = 'no_uan';
      else if (!pfByUan.has(b.uan)) row.pfStatus = 'not_found';
      else {
        row.pfEpfo = pfByUan.get(b.uan).ee;
        if (row.pfEpfo === null) row.pfStatus = 'no_value';
        else {
          row.pfDiff = round2((b.pfVendor ?? 0) - row.pfEpfo);
          row.pfStatus = near0(row.pfDiff) ? 'ok' : 'diff';
        }
      }
    }

    // ---- ESIC by IP number
    if (uploaded.esic) {
      if (!b.esicNo) row.esicStatus = 'no_number';
      else if (!esicByNo.has(b.esicNo)) row.esicStatus = 'not_found';
      else {
        row.esicIp = esicByNo.get(b.esicNo).ip;
        if (row.esicIp === null) row.esicStatus = 'no_value';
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
        row.bankDiff = round2(m.bank.amount - b.netPay);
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
  const missingUan = rows.filter((r) => !r.uan).length;
  if (uploaded.pf && missingUan) warnings.push(`${missingUan} employee(s) have no UAN in the billing file, so PF could not be checked for them.`);
  if (uploaded.esic) {
    const missingEsic = rows.filter((r) => !r.esicNo).length;
    if (missingEsic) warnings.push(`${missingEsic} employee(s) have no ESIC number in the billing file, so ESIC could not be checked for them.`);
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
    pfNotFound: rows.filter((r) => ['not_found', 'no_uan'].includes(r.pfStatus)).length,
    esicDiff: rows.filter((r) => r.esicStatus === 'diff').length,
    esicNotFound: rows.filter((r) => ['not_found', 'no_number'].includes(r.esicStatus)).length,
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
