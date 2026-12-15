// Omni-HR Automation · front end (vanilla JS, no build step)

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const YEARS = [2024, 2025, 2026, 2027, 2028, 2029, 2030];
const SLOT_ORDER = ['billing', 'pf', 'esic', 'bank'];
const SLOT_SHORT = { billing: 'B', pf: 'PF', esic: 'ES', bank: 'BK' };

const money = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtMoney = (n) => (n === null || n === undefined || Number.isNaN(n) ? '' : money.format(n));
const fmtDiff = (n) => `${n > 0 ? '+' : ''}${money.format(n)}`;

const state = {
  period: loadPeriod(),
  user: null,
  vendorSearch: '',
  showInactive: false,
  uploadErrors: {},
  run: null,
  runTab: 'recon',
  runFilter: 'all',
  runSearch: '',
  choices: {},
  report: { vendorId: '', search: '' },
  report_data: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const main = () => $('#main');

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, { method = 'GET', json, form } = {}) {
  const opts = { method, credentials: 'same-origin', headers: {} };
  if (json !== undefined) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(json);
  }
  if (form) opts.body = form;
  const res = await fetch(`/api${path}`, opts);
  if (res.status === 401) {
    location.href = '/login';
    throw new ApiError('Please sign in again.', 401);
  }
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const data = isJson ? await res.json() : null;
  if (!res.ok) throw new ApiError(data?.error || `Request failed (${res.status})`, res.status);
  return data;
}

async function download(path, fallbackName) {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (res.status === 401) return (location.href = '/login');
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    return toast(data.error || 'Export failed.', 'error');
  }
  const blob = await res.blob();
  const cd = res.headers.get('content-disposition') || '';
  const match = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const name = match ? decodeURIComponent(match[1]) : fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function toast(message, kind = 'ok') {
  const box = $('#toasts');
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast${kind === 'error' ? ' error' : ''}`;
  el.textContent = message;
  box.appendChild(el);
  setTimeout(() => el.remove(), kind === 'error' ? 7000 : 3800);
}

function loadPeriod() {
  try {
    const saved = localStorage.getItem('omnihr.period');
    if (saved && /^\d{4}-(0[1-9]|1[0-2])$/.test(saved)) return saved;
  } catch (_) { /* storage may be blocked */ }
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function savePeriod(p) {
  state.period = p;
  try {
    localStorage.setItem('omnihr.period', p);
  } catch (_) { /* ignore */ }
}

const monthLabel = (p = state.period) => {
  const [y, m] = p.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
};

function setHeader({ eyebrow, title, actions = '' }) {
  $('#eyebrow').textContent = eyebrow;
  $('#page-title').textContent = title;
  $('#page-actions').innerHTML = actions;
  document.title = `${title} · Omni-HR Automation`;
}

function setNav(name) {
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === name));
}

// ---------- Period picker ----------

function buildPeriodPicker() {
  const [y, m] = state.period.split('-').map(Number);
  const months = MONTHS.map((name, i) => `<option value="${String(i + 1).padStart(2, '0')}" ${i + 1 === m ? 'selected' : ''}>${name}</option>`);
  const years = YEARS.map((yr) => `<option value="${yr}" ${yr === y ? 'selected' : ''}>${yr}</option>`);
  if (!YEARS.includes(y)) years.unshift(`<option value="${y}" selected>${y}</option>`);
  $('#period-month').innerHTML = months.join('');
  $('#period-year').innerHTML = years.join('');
}

$('#period-month').addEventListener('change', (e) => changePeriod(`${$('#period-year').value}-${e.target.value}`));
$('#period-year').addEventListener('change', (e) => changePeriod(`${e.target.value}-${$('#period-month').value}`));

function changePeriod(p) {
  savePeriod(p);
  buildPeriodPicker();
  route();
}

// ---------- Router ----------

const routes = [
  { re: /^\/?$/, nav: 'overview', view: viewOverview },
  { re: /^\/vendors\/?$/, nav: 'vendors', view: viewVendors },
  { re: /^\/vendors\/([^/]+)\/run\/?$/, nav: 'vendors', view: viewRun },
  { re: /^\/vendors\/([^/]+)\/?$/, nav: 'vendors', view: viewWorkspace },
  { re: /^\/report\/?$/, nav: 'report', view: viewReport },
];

let routeToken = 0;

async function route() {
  const token = ++routeToken;
  const path = (location.hash.replace(/^#/, '') || '/').split('?')[0];
  const match = routes.map((r) => ({ r, m: path.match(r.re) })).find((x) => x.m);
  const isCurrent = () => token === routeToken;
  setNav(match ? match.r.nav : '');
  main().dataset.vendor = '';
  if (!match) {
    setHeader({ eyebrow: 'Not found', title: 'Page not found' });
    main().innerHTML = `<div class="card empty"><h3>This page does not exist</h3><p>Use the menu on the left to continue.</p><a class="btn btn-primary" href="#/">Go to overview</a></div>`;
    return;
  }
  main().innerHTML = '<div class="loading">Loading…</div>';
  try {
    await match.r.view({ isCurrent }, ...match.m.slice(1).map(decodeURIComponent));
  } catch (err) {
    if (!isCurrent() || err.status === 401) return;
    setHeader({ eyebrow: 'Something went wrong', title: 'Could not load this page' });
    main().innerHTML = `<div class="card empty"><h3>Could not load this page</h3><p>${esc(err.message)}</p><button class="btn btn-secondary" data-action="reload">Try again</button></div>`;
  }
}

window.addEventListener('hashchange', route);

// ---------- Shared renderers ----------

function filesDots(files) {
  return `<span class="pill-files" title="Billing · PF · ESIC · Bank">${SLOT_ORDER.map(
    (k) => `<span class="${files[k] ? 'on' : ''}" title="${esc(k)}">${SLOT_SHORT[k]}</span>`,
  ).join('')}</span>`;
}

function runChip(run) {
  if (!run) return '<span class="chip neutral">Not run</span>';
  if (run.status === 'complete') return '<span class="chip ok">Complete</span>';
  return `<span class="chip warn">Needs review · ${run.pending}</span>`;
}

function vendorTable(list, { edit = false } = {}) {
  if (!list.length) {
    return `<div class="card empty"><h3>No vendors to show</h3><p>Add a vendor to start collecting billing, PF, ESIC and bank files for this month.</p>
      <button class="btn btn-primary" data-action="add-vendor">+ Add vendor</button></div>`;
  }
  const rows = list
    .map((v) => {
      const code = (v.code || v.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 3).toUpperCase() || '??';
      return `<tr class="clickable" data-href="#/vendors/${esc(v.id)}">
        <td style="width:50%"><div class="hstack" style="gap:12px;flex-wrap:nowrap">
          <span class="avatar-code ${v.status === 'inactive' ? 'inactive' : ''}">${esc(code)}</span>
          <div style="min-width:0"><div style="font-size:15.5px;color:var(--green-900)">${esc(v.name)}</div>
          <div class="cell-sub">${esc(v.code ? v.code : '')}${v.code && v.email ? ' · ' : ''}${esc(v.email || '')}${!v.code && !v.email ? 'No code or contact added' : ''}</div></div>
        </div></td>
        <td>${v.status === 'active' ? '<span class="chip ok">Active</span>' : '<span class="chip neutral">Inactive</span>'}</td>
        <td>${filesDots(v.files)}</td>
        <td>${runChip(v.run)}</td>
        <td class="num" style="width:1%">
          <div class="hstack" style="justify-content:flex-end;flex-wrap:nowrap">
            ${edit ? `<button class="btn btn-ghost btn-sm" data-action="edit-vendor" data-id="${esc(v.id)}">Edit</button>` : ''}
            <a class="btn btn-secondary btn-sm" href="#/vendors/${esc(v.id)}">Open →</a>
          </div>
        </td></tr>`;
    })
    .join('');
  return `<div class="card table-wrap" style="overflow:auto">
    <table class="grid" style="font-size:15px">
      <thead><tr><th>Vendor</th><th>Status</th><th>Files for ${esc(monthLabel())}</th><th>Reconciliation</th><th></th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
}

function kpi(label, value, note, tone = '') {
  return `<div class="card kpi ${tone}"><div class="kpi-label">${esc(label)}</div><div class="kpi-value">${esc(value)}</div><div class="kpi-note">${esc(note)}</div></div>`;
}

// ---------- Overview ----------

async function viewOverview(ctx) {
  setHeader({ eyebrow: `Reconciliation · ${monthLabel()}`, title: 'Overview' });
  const data = await api(`/periods/${state.period}/overview`);
  if (!ctx.isCurrent()) return;
  const t = data.totals;
  const active = data.vendors.filter((v) => v.status === 'active');
  const complete = active.filter((v) => v.run?.status === 'complete').length;
  const review = active.filter((v) => v.run?.status === 'needs_review').length;
  const notRun = active.length - complete - review;
  const pct = (n) => (active.length ? (n / active.length) * 100 : 0);

  main().innerHTML = `
    <div class="stack">
      <section class="grid-kpi">
        ${kpi('Active vendors', t.active, 'Vendors reconciled each month')}
        ${kpi('Complete', t.complete, 'Run with nothing left open', t.complete ? 'good' : '')}
        ${kpi('Needs review', t.needsReview, 'Runs waiting for decisions', t.needsReview ? 'warn' : '')}
        ${kpi('Not run yet', t.notRun, 'Upload files and run', '')}
        ${kpi('Open decisions', t.pendingItems, 'Name choices still to make', t.pendingItems ? 'warn' : '')}
      </section>

      <section class="card card-pad">
        <div class="row-between" style="margin-bottom:14px">
          <div>
            <h2 class="section-title">Month progress</h2>
            <div class="section-sub">${esc(monthLabel())} · ${complete} of ${active.length} vendors complete</div>
          </div>
          <a class="btn btn-secondary btn-sm" href="#/vendors">Manage vendors</a>
        </div>
        <div class="bar" aria-hidden="true">
          <span class="b-ok" style="width:${pct(complete)}%"></span>
          <span class="b-warn" style="width:${pct(review)}%"></span>
        </div>
        <div class="legend">
          <span><i style="background:var(--green-700)"></i>Complete · ${complete}</span>
          <span><i style="background:var(--yellow)"></i>Needs review · ${review}</span>
          <span><i style="background:var(--cream-deep);border:1px solid var(--line)"></i>Not run · ${notRun}</span>
        </div>
      </section>

      <section>
        <div class="section-head">
          <div><h2 class="section-title">Vendors this month</h2><div class="section-sub">Select a vendor to upload its files and run the reconciliation</div></div>
        </div>
        ${vendorTable(active)}
      </section>
    </div>`;
}

// ---------- Vendors ----------

async function viewVendors(ctx) {
  setHeader({
    eyebrow: `Vendors · ${monthLabel()}`,
    title: 'Vendors',
    actions: '<button class="btn btn-primary" data-action="add-vendor">+ Add vendor</button>',
  });
  const data = await api(`/periods/${state.period}/overview?all=1`);
  if (!ctx.isCurrent()) return;
  const all = data.vendors;

  const draw = () => {
    const q = state.vendorSearch.trim().toLowerCase();
    const list = all.filter((v) => (state.showInactive || v.status === 'active'))
      .filter((v) => !q || `${v.name} ${v.code || ''} ${v.email || ''}`.toLowerCase().includes(q));
    const activeCount = all.filter((v) => v.status === 'active').length;
    main().innerHTML = `
      <div class="toolbar">
        <label class="search" aria-label="Search vendors">
          <span class="muted">⌕</span>
          <input id="vendor-search" type="search" placeholder="Search by name, code or email" value="${esc(state.vendorSearch)}" autocomplete="off">
        </label>
        <div class="seg" role="group" aria-label="Vendor status">
          <button type="button" class="${state.showInactive ? '' : 'on'}" data-action="toggle-inactive" data-value="0">Active <span class="count">${activeCount}</span></button>
          <button type="button" class="${state.showInactive ? 'on' : ''}" data-action="toggle-inactive" data-value="1">All vendors <span class="count">${all.length}</span></button>
        </div>
      </div>
      ${vendorTable(list, { edit: true })}`;
    const input = $('#vendor-search');
    if (input) {
      input.addEventListener('input', (e) => {
        state.vendorSearch = e.target.value;
        draw();
        const again = $('#vendor-search');
        again.focus();
        again.setSelectionRange(again.value.length, again.value.length);
      });
    }
  };
  state.redrawVendors = draw;
  draw();
}

function openVendorModal(vendor = null) {
  const dlg = $('#modal');
  $('#modal-title').textContent = vendor ? 'Edit vendor' : 'Add vendor';
  $('#modal-submit').textContent = vendor ? 'Save changes' : 'Add vendor';
  $('#modal-error').hidden = true;
  $('#modal-body').innerHTML = `
    <div class="field">
      <label for="v-name">Vendor name<span class="req">*</span></label>
      <input class="input" id="v-name" maxlength="80" autocomplete="off" placeholder="e.g. Aruna Staffing" value="${esc(vendor?.name || '')}">
      <div class="field-error" id="v-name-err" hidden></div>
    </div>
    <div class="row-2">
      <div class="field">
        <label for="v-code">Vendor code</label>
        <input class="input" id="v-code" maxlength="12" autocomplete="off" placeholder="e.g. ARUNA" value="${esc(vendor?.code || '')}" style="text-transform:uppercase">
        <span class="hint">Letters, numbers or hyphens</span>
      </div>
      <div class="field">
        <label for="v-status">Status</label>
        <select id="v-status">
          <option value="active" ${vendor?.status !== 'inactive' ? 'selected' : ''}>Active</option>
          <option value="inactive" ${vendor?.status === 'inactive' ? 'selected' : ''}>Inactive</option>
        </select>
        <span class="hint">Inactive vendors are hidden from the list</span>
      </div>
    </div>
    <div class="field">
      <label for="v-email">Contact email</label>
      <input class="input" id="v-email" type="email" autocomplete="off" placeholder="billing@vendor.com" value="${esc(vendor?.email || '')}">
      <span class="hint">Optional. For reference only.</span>
    </div>`;

  const form = $('#modal-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = $('#v-name').value.trim();
    const nameErr = $('#v-name-err');
    if (name.length < 2) {
      nameErr.textContent = 'Enter the vendor name (at least 2 characters).';
      nameErr.hidden = false;
      $('#v-name').setAttribute('aria-invalid', 'true');
      $('#v-name').focus();
      return;
    }
    nameErr.hidden = true;
    $('#v-name').removeAttribute('aria-invalid');
    const payload = {
      name,
      code: $('#v-code').value.trim().toUpperCase(),
      email: $('#v-email').value.trim(),
      status: $('#v-status').value,
    };
    const submit = $('#modal-submit');
    submit.disabled = true;
    try {
      if (vendor) await api(`/vendors/${vendor.id}`, { method: 'PUT', json: payload });
      else await api('/vendors', { method: 'POST', json: payload });
      dlg.close();
      toast(vendor ? 'Vendor updated.' : `${payload.name} added.`);
      route();
    } catch (err) {
      $('#modal-error').textContent = err.message;
      $('#modal-error').hidden = false;
    } finally {
      submit.disabled = false;
    }
  };
  dlg.showModal();
  setTimeout(() => $('#v-name').focus(), 30);
}

$('#modal').addEventListener('click', (e) => {
  if (e.target.closest('[data-close]')) $('#modal').close();
});

// ---------- Vendor workspace (files and run) ----------

const fileExt = (name) => (String(name).split('.').pop() || '').toUpperCase();
const fileIcoClass = (name) => (/\.pdf$/i.test(name) ? 'pdf' : /\.(xlsx|xls|csv)$/i.test(name) ? 'xl' : '');
const sizeText = (b) => (b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);

function whenText(iso) {
  const d = new Date(iso);
  return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

const COLUMN_LABELS = {
  'Employee name': 'name',
  'Employee ID': 'employee ID',
  UAN: 'UAN',
  'ESIC number': 'ESIC no.',
  'PF amount (vendor)': 'PF amount',
  'ESIC amount (vendor)': 'ESIC amount',
  'Net pay': 'net pay',
  'Employee share (EE)': 'EE share',
  'IP number': 'IP number',
  'IP contribution': 'IP contribution',
  'Amount used': 'total wages',
  'Account number': 'account no.',
};

function detectHtml(file) {
  if (!file) return '';
  const cols = Object.entries(file.columns || {}).filter(([, v]) => v);
  if (file.mode === 'positional') {
    return `<div class="detect" style="color:var(--yellow-ink)">No column headers were found, so rows were read by layout. Check the results carefully.</div>`;
  }
  if (!cols.length) return '';
  return `<div class="detect">Columns read: ${cols
    .map(([k, v]) => `<b>${esc(COLUMN_LABELS[k] || k)}</b> ← “${esc(v)}”`)
    .join(' · ')}</div>`;
}

function uploadCard(slot, file, error) {
  const required = slot.key === 'billing';
  const accept = slot.accept.join(',');
  const acceptText = slot.accept.map((e) => e.replace('.', '').toUpperCase()).join(', ');
  const status = file
    ? '<span class="chip ok">Uploaded</span>'
    : required
      ? '<span class="chip warn">Required</span>'
      : '<span class="chip neutral">Optional</span>';
  const body = file
    ? `<div class="filebox">
         <div class="file-ico ${fileIcoClass(file.name)}">${esc(fileExt(file.name))}</div>
         <div class="file-main">
           <div class="file-name" title="${esc(file.name)}">${esc(file.name)}</div>
           <div class="file-meta">${sizeText(file.size)} · ${file.rows} employee rows · ${esc(file.uploadedBy || '')} · ${esc(whenText(file.uploadedAt))}</div>
           <div class="file-actions">
             <label class="btn btn-secondary btn-sm">Replace file
               <input class="sr-only" type="file" accept="${esc(accept)}" data-upload="${esc(slot.key)}">
             </label>
             <button class="btn btn-danger btn-sm" data-action="remove-file" data-slot="${esc(slot.key)}">Remove</button>
           </div>
         </div>
       </div>
       ${detectHtml(file)}`
    : `<label class="dropzone" data-drop="${esc(slot.key)}">
         <input class="sr-only" type="file" accept="${esc(accept)}" data-upload="${esc(slot.key)}">
         <div><strong>Drop ${esc(slot.label.toLowerCase())} here</strong>
         <span>or <span class="link">browse your computer</span> · ${esc(acceptText)} · up to 25 MB</span></div>
       </label>`;
  const err = error ? `<div class="form-error">${esc(error)}</div>` : '';
  return `<section class="card up" aria-label="${esc(slot.label)}">
    <div class="up-head">
      <div><h3 class="up-title">${esc(slot.label)}</h3>
        <div class="up-desc">${required ? 'Vendor billing sheet · the base list of employees' : 'Used to check the figures against the billing sheet'}</div></div>
      ${status}
    </div>
    ${err}
    ${body}
  </section>`;
}

async function viewWorkspace(ctx, vendorId) {
  const data = await api(`/workspaces/${state.period}/${vendorId}`);
  if (!ctx.isCurrent()) return;
  const v = data.vendor;
  const files = data.files;
  const run = data.run;
  const hasBilling = Boolean(files.billing);
  const doneCount = SLOT_ORDER.filter((k) => files[k]).length;

  setHeader({
    eyebrow: `${monthLabel()} · Vendor`,
    title: v.name,
    actions: `<a class="btn btn-secondary" href="#/vendors">← All vendors</a>${
      run ? `<a class="btn btn-secondary" href="#/vendors/${esc(vendorId)}/run">View results</a>` : ''
    }`,
  });

  const steps = data.slots
    .map(
      (s, i) => `<div class="step ${files[s.key] ? 'done' : ''}">
        <div class="step-n">${files[s.key] ? '✓' : i + 1}</div>
        <div><div class="step-t">${esc(s.label)}</div><div class="step-s">${files[s.key] ? 'Uploaded' : s.key === 'billing' ? 'Required' : 'Optional'}</div></div>
      </div>`,
    )
    .join('');

  const runPanel = run
    ? `<section class="card run-card">
         <div>
           <h3>Reconciliation</h3>
           <p>${runStatusLine(run)}</p>
         </div>
         <div class="actions">
           <button class="btn btn-secondary" data-action="run" ${hasBilling ? '' : 'disabled'}>Run again</button>
           <a class="btn btn-primary" href="#/vendors/${esc(vendorId)}/run">Open results →</a>
         </div>
       </section>`
    : `<section class="card run-card">
         <div>
           <h3>Ready to reconcile</h3>
           <p>${hasBilling ? `Billing file is in place. ${doneCount === 1 ? 'Add the PF, ESIC and bank files for a full check, or run now with what is uploaded.' : `${doneCount} of 4 files added. Run the reconciliation when you are ready.`}` : 'Upload the billing Excel first. It is the base list that the other files are checked against.'}</p>
         </div>
         <div class="actions">
           <button class="btn btn-primary" data-action="run" ${hasBilling ? '' : 'disabled'}>Run reconciliation</button>
         </div>
       </section>`;

  main().innerHTML = `
    <div class="stack">
      <section class="steps" aria-label="Progress">${steps}</section>
      <section class="uploads" data-vendor="${esc(vendorId)}">
        ${data.slots.map((s) => uploadCard(s, files[s.key], state.uploadErrors[s.key])).join('')}
      </section>
      ${runPanel}
    </div>`;
  main().dataset.vendor = vendorId;
}

function runStatusLine(run) {
  const s = run.summary;
  if (s.status === 'complete') return `Complete · ${s.employees} employees checked, nothing left open. Last run ${esc(whenText(run.computedAt))}.`;
  return `${s.pending} review ${s.pending === 1 ? 'item' : 'items'} still open. Choose the correct bank entries on the results page, then save.`;
}

// ---------- Results ----------

const ATTENTION = {
  pf: ['diff', 'not_found', 'no_uan', 'no_value', 'name_ambiguous', 'no_billing_column'],
  esic: ['diff', 'not_found', 'no_number', 'no_value', 'name_ambiguous', 'no_billing_column'],
  bank: ['diff', 'pending', 'not_in_bank', 'no_net'],
};

function needsAttention(r) {
  return ATTENTION.pf.includes(r.pfStatus) || ATTENTION.esic.includes(r.esicStatus) || ATTENTION.bank.includes(r.bankStatus);
}
const hasDiff = (r) => r.pfStatus === 'diff' || r.esicStatus === 'diff' || r.bankStatus === 'diff';
const notFound = (r) => ['not_found', 'no_uan', 'no_number', 'not_in_bank'].some((s) => [r.pfStatus, r.esicStatus, r.bankStatus].includes(s));

const FILTERS = [
  { key: 'all', label: 'All', test: () => true },
  { key: 'attention', label: 'Needs attention', test: needsAttention },
  { key: 'diff', label: 'Differences', test: hasDiff },
  { key: 'pending', label: 'Pending decision', test: (r) => r.bankStatus === 'pending' },
  { key: 'missing', label: 'Not found', test: notFound },
];

const STATE_TEXT = {
  not_found: 'Not in file',
  no_uan: 'No UAN',
  no_number: 'No ESIC no.',
  no_value: 'No value',
  not_uploaded: 'Not uploaded',
  pending: 'Pending choice',
  not_in_bank: 'Not in bank',
  no_net: 'No net pay',
  name_ambiguous: 'Name ambiguous',
  no_billing_column: 'Not in billing file',
};

function diffCell(value, status) {
  if (value !== null && value !== undefined) {
    if (Math.abs(value) < 0.005) return `<span class="money ok"><span class="tick">✓</span> ${fmtMoney(0)}</span>`;
    return `<span class="money ${value > 0 ? 'diff-pos' : 'diff-neg'}">${fmtDiff(value)}</span>`;
  }
  const label = STATE_TEXT[status] || '—';
  if (status === 'pending') return `<span class="state warn">${label}</span>`;
  if (status === 'not_uploaded') return '<span class="state">—</span>';
  return `<span class="state bad">${esc(label)}</span>`;
}

function moneyCell(value, text = null) {
  if (value === null || value === undefined) return `<span class="state">${esc(text || '—')}</span>`;
  return `<span class="money">${fmtMoney(value)}</span>`;
}

function reconRow(r) {
  const bankNote =
    r.bankName && r.bankName.replace(/\s/g, '').toUpperCase() !== r.name.replace(/\s/g, '').toUpperCase()
      ? `<span class="cell-sub">Bank name: ${esc(r.bankName)}</span>`
      : '';
  const bankCell =
    r.bankStatus === 'pending'
      ? '<span class="chip warn">Choose name</span>'
      : r.bankWages === null
        ? `<span class="state ${r.bankStatus === 'not_in_bank' ? 'bad' : ''}">${r.bankStatus === 'not_in_bank' ? 'Not in bank' : r.bankStatus === 'not_uploaded' ? 'Not uploaded' : '—'}</span>`
        : `<span class="money">${fmtMoney(r.bankWages)}</span>`;
  return `<tr>
    <td class="sticky-1">${esc(r.empId)}</td>
    <td class="sticky-2"><div style="color:var(--green-900)">${esc(r.name)}</div>${bankNote}</td>
    <td>${esc(r.uan || '—')}</td>
    <td>${esc(r.esicNo || '—')}</td>
    <td class="num">${moneyCell(r.pfVendor)}</td>
    <td class="num">${moneyCell(r.pfEpfo, STATE_TEXT[r.pfStatus] || '—')}</td>
    <td class="num">${diffCell(r.pfDiff, r.pfStatus)}</td>
    <td class="num">${moneyCell(r.esicVendor)}</td>
    <td class="num">${moneyCell(r.esicIp, STATE_TEXT[r.esicStatus] || '—')}</td>
    <td class="num">${diffCell(r.esicDiff, r.esicStatus)}</td>
    <td class="num">${moneyCell(r.netPay)}</td>
    <td class="num">${bankCell}</td>
    <td class="num">${diffCell(r.bankDiff, r.bankStatus)}</td>
  </tr>`;
}

function reconTable(rows) {
  const th = (label, cls = '') => `<th class="${cls}">${esc(label)}</th>`;
  const totals = rows.reduce(
    (t, r) => {
      t.pfVendor += r.pfVendor || 0;
      t.pfEpfo += r.pfEpfo || 0;
      t.esicVendor += r.esicVendor || 0;
      t.esicIp += r.esicIp || 0;
      t.netPay += r.netPay || 0;
      t.bank += r.bankWages || 0;
      return t;
    },
    { pfVendor: 0, pfEpfo: 0, esicVendor: 0, esicIp: 0, netPay: 0, bank: 0 },
  );
  return `<div class="card table-wrap">
    <table class="grid">
      <thead>
        <tr>
          <th colspan="4" class="th-group" style="text-align:center">Employee</th>
          <th colspan="3" class="th-group" style="text-align:center">PF</th>
          <th colspan="3" class="th-group" style="text-align:center">ESIC</th>
          <th colspan="3" class="th-group" style="text-align:center">Net salary and total wages</th>
        </tr>
        <tr>
          ${th('Employee Id', 'sticky-1')}${th('Employee Name', 'sticky-2')}${th('UAN')}${th('ESIC')}
          ${th('PF (Vendor)', 'num')}${th('PF (Income Tax)', 'num')}${th('Difference', 'th-diff num')}
          ${th('ESIC (Vendor)', 'num')}${th('ESIC (IP Contribution)', 'num')}${th('Difference', 'th-diff num')}
          ${th('Net Salary', 'num')}${th('Total Wages', 'num')}${th('Difference', 'th-diff num')}
        </tr>
      </thead>
      <tbody>${rows.map(reconRow).join('') || `<tr><td colspan="13"><div class="empty" style="padding:30px">No employees match this filter.</div></td></tr>`}</tbody>
      <tfoot>
        <tr>
          <td class="sticky-1">Total</td><td class="sticky-2">${rows.length} employees</td><td></td><td></td>
          <td class="num">${fmtMoney(totals.pfVendor)}</td><td class="num">${fmtMoney(totals.pfEpfo)}</td><td></td>
          <td class="num">${fmtMoney(totals.esicVendor)}</td><td class="num">${fmtMoney(totals.esicIp)}</td><td></td>
          <td class="num">${fmtMoney(totals.netPay)}</td><td class="num">${fmtMoney(totals.bank)}</td><td></td>
        </tr>
      </tfoot>
    </table>
  </div>`;
}

function optionLabel(c, issue) {
  return `<span class="opt-name">${esc(c.name)}</span>
    <div class="opt-sub">Account ${c.account ? `••••${esc(c.account.slice(-4))}` : 'not listed'} · initials ${esc(c.initials)} · ${c.score >= 100 ? 'exact name' : `${c.score}% name match`}</div>`;
}

function effectiveChoice(issue) {
  const v = state.choices[issue.id] !== undefined ? state.choices[issue.id] : issue.chosen ?? issue.defaultChoice;
  return v === null || v === undefined ? null : String(v);
}

function reviewCard(issue) {
  const current = effectiveChoice(issue);
  const tone = issue.kind === 'corrected' ? 'info' : 'warn';
  const kindLabel = { corrected: 'Spelling corrected', mismatch: 'Name mismatch', duplicate: 'Repeated name' }[issue.kind];
  const headline =
    issue.kind === 'duplicate'
      ? `${esc(issue.name)} appears more than once`
      : issue.kind === 'corrected'
        ? `${esc(issue.name)} → ${esc(issue.candidates.find((c) => c.idx === issue.defaultChoice)?.name || '')}`
        : `${esc(issue.name)} · choose the bank name`;
  const opts = issue.candidates
    .map((c) => {
      const val = String(c.idx);
      const on = current === val;
      return `<label class="opt ${on ? 'on' : ''}">
        <input type="radio" name="${esc(issue.id)}" value="${val}" ${on ? 'checked' : ''} data-choice="${esc(issue.id)}">
        <div style="min-width:0;flex:1">${optionLabel(c, issue)}</div>
        <div class="money" style="font-size:15px;color:var(--green-900);white-space:nowrap">${fmtMoney(c.amount)}</div>
        ${issue.defaultChoice === c.idx && issue.kind === 'corrected' ? '<span class="opt-tag">Suggested</span>' : ''}
      </label>`;
    })
    .join('');
  const none = `<label class="opt none ${current === 'NONE' ? 'on' : ''}">
      <input type="radio" name="${esc(issue.id)}" value="NONE" ${current === 'NONE' ? 'checked' : ''} data-choice="${esc(issue.id)}">
      <div><div class="opt-name">Not in bank statement</div><div class="opt-sub">Leave the bank figure blank for this employee</div></div>
    </label>`;
  return `<article class="card rv" data-issue="${esc(issue.id)}">
    <div class="rv-head">
      <div style="min-width:0">
        <div class="hstack" style="gap:10px"><span class="chip ${tone}">${kindLabel}</span>
          ${issue.pending ? '<span class="chip dark">Decision needed</span>' : '<span class="chip ok">Resolved</span>'}</div>
        <div class="rv-title" style="margin-top:10px">${headline}</div>
        <div class="rv-meta">Employee ID ${esc(issue.empId || '—')} · UAN ${esc(issue.uan || '—')} · Row ${issue.rowNo} in billing</div>
        <div class="rv-reason">${esc(issue.reason)}</div>
      </div>
    </div>
    <div class="rv-body">${opts}${none}</div>
  </article>`;
}

function reviewPanel(run) {
  if (!run.issues.length) {
    return `<div class="card empty"><h3>Nothing to review</h3><p>Every employee name matched the bank statement without a decision needed.</p></div>`;
  }
  const order = { pending: 0, mismatch: 1, duplicate: 1, corrected: 2 };
  const sorted = [...run.issues].sort((a, b) => {
    const pa = effectiveChoice(a) === null ? 0 : 1;
    const pb = effectiveChoice(b) === null ? 0 : 1;
    return pa - pb || (order[a.kind] ?? 3) - (order[b.kind] ?? 3) || a.rowNo - b.rowNo;
  });
  const open = openCount(run);
  return `<div class="review-list">${sorted.map(reviewCard).join('')}</div>
    <div class="review-bar" id="review-bar">
      <div class="msg" id="review-msg">${reviewMsg(run)}</div>
      <button class="btn btn-primary" data-action="save-choices" id="save-choices" ${changedCount() ? '' : 'disabled'}>Save decisions</button>
    </div>`;
}

function openCount(run) {
  return run.issues.filter((i) => effectiveChoice(i) === null).length;
}

function changedCount() {
  return Object.keys(state.choices).length;
}

function reviewMsg(run) {
  const open = openCount(run);
  const changes = changedCount();
  const parts = [];
  parts.push(open ? `<b>${open}</b> decision${open === 1 ? '' : 's'} still open` : 'All decisions made');
  if (changes) parts.push(`${changes} unsaved change${changes === 1 ? '' : 's'}`);
  return parts.join(' · ');
}

async function viewRun(ctx, vendorId) {
  const [ws, run] = await Promise.all([
    api(`/workspaces/${state.period}/${vendorId}`),
    api(`/workspaces/${state.period}/${vendorId}/run`).catch((err) => {
      if (err.status === 404) return null;
      throw err;
    }),
  ]);
  if (!ctx.isCurrent()) return;
  if (!run) {
    toast('Run the reconciliation first.', 'error');
    return (location.hash = `#/vendors/${vendorId}`);
  }
  state.run = run;
  state.vendorId = vendorId;
  main().dataset.vendor = vendorId;
  state.choices = {};

  const s = run.summary;
  setHeader({
    eyebrow: `${monthLabel()} · Reconciliation`,
    title: ws.vendor.name,
    actions: `<a class="btn btn-secondary" href="#/vendors/${esc(vendorId)}">Files</a>
      <button class="btn btn-secondary" data-action="run">Re-run</button>
      <button class="btn btn-primary" data-action="export">Export Excel</button>`,
  });
  renderRun();
}

function renderRun() {
  const run = state.run;
  const s = run.summary;
  const attention = run.rows.filter(needsAttention).length;
  const tabs = `<div class="tabs" role="tablist">
    <button role="tab" class="${state.runTab === 'recon' ? 'on' : ''}" data-action="tab" data-tab="recon" aria-selected="${state.runTab === 'recon'}">Reconciliation <span class="count" style="background:var(--cream-deep);color:var(--ink-2)">${run.rows.length}</span></button>
    <button role="tab" class="${state.runTab === 'review' ? 'on' : ''}" data-action="tab" data-tab="review" aria-selected="${state.runTab === 'review'}">Review decisions ${openCount(run) ? `<span class="count">${openCount(run)} open</span>` : `<span class="count" style="background:var(--green-100);color:var(--green-900)">${run.issues.length}</span>`}</button>
  </div>`;

  const strip = `<section class="card strip">
      <div><div class="v">${s.employees}</div><div class="l">Employees</div></div>
      <div><div class="v ${s.pfDiff ? 'bad' : 'good'}">${s.pfDiff}</div><div class="l">PF differences</div></div>
      <div><div class="v ${s.esicDiff ? 'bad' : 'good'}">${s.esicDiff}</div><div class="l">ESIC differences</div></div>
      <div><div class="v ${s.bankDiff ? 'bad' : 'good'}">${s.bankDiff}</div><div class="l">Bank differences</div></div>
      <div><div class="v ${s.bankNotInBank ? 'bad' : ''}">${s.bankNotInBank}</div><div class="l">Not in bank</div></div>
      <div><div class="v ${s.pending ? 'warn' : 'good'}">${s.pending}</div><div class="l">Open decisions</div></div>
    </section>`;

  const sources = Object.entries(run.sources || {})
    .map(([k, v]) => `${esc(SLOT_LABEL[k])}: ${esc(v.file)}`)
    .join(' · ');
  const warnings = run.warnings?.length
    ? `<div class="alert warn" style="margin-bottom:16px"><div><b style="font-weight:500">Please check</b><ul>${run.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div></div>`
    : '';
  const statusBar = `<div class="row-between" style="margin-bottom:14px">
      <div class="hstack">${s.status === 'complete' ? '<span class="chip ok">Complete</span>' : '<span class="chip warn">Needs review</span>'}
        <span class="muted" style="font-size:13.5px">Last run ${esc(whenText(run.computedAt))} by ${esc(run.computedBy || '')}</span></div>
      <span class="muted" style="font-size:13px">${sources}</span>
    </div>`;

  let body = '';
  if (state.runTab === 'recon') {
    const q = state.runSearch.trim().toLowerCase();
    const filter = FILTERS.find((f) => f.key === state.runFilter) || FILTERS[0];
    const rows = run.rows.filter(filter.test).filter(
      (r) => !q || `${r.name} ${r.empId} ${r.uan} ${r.esicNo}`.toLowerCase().includes(q),
    );
    const counts = Object.fromEntries(FILTERS.map((f) => [f.key, run.rows.filter(f.test).length]));
    body = `
      <div class="toolbar">
        <label class="search" aria-label="Search employees"><span class="muted">⌕</span>
          <input id="run-search" type="search" placeholder="Search name, employee ID, UAN or ESIC" value="${esc(state.runSearch)}" autocomplete="off"></label>
        <div class="seg" role="group" aria-label="Filter">
          ${FILTERS.map((f) => `<button type="button" class="${f.key === filter.key ? 'on' : ''}" data-action="filter" data-filter="${f.key}">${f.label} <span class="count">${counts[f.key]}</span></button>`).join('')}
        </div>
      </div>
      ${reconTable(rows)}`;
  } else {
    body = reviewPanel(run);
  }

  main().innerHTML = `<div class="stack">${strip}${warnings}${statusBar}${tabs}<div id="run-body">${body}</div></div>`;
  if (state.runTab === 'recon') {
    const input = $('#run-search');
    input.addEventListener('input', (e) => {
      state.runSearch = e.target.value;
      renderRun();
      const again = $('#run-search');
      again.focus();
      again.setSelectionRange(again.value.length, again.value.length);
    });
  }
}

const SLOT_LABEL = { billing: 'Billing', pf: 'PF', esic: 'ESIC', bank: 'Bank' };

// ---------- Consolidated report ----------

async function viewReport(ctx) {
  setHeader({
    eyebrow: `Consolidated · ${monthLabel()}`,
    title: 'Consolidated report',
    actions: '<button class="btn btn-primary" data-action="export-report">Export Excel</button>',
  });
  const data = await api(`/report/${state.period}`);
  if (!ctx.isCurrent()) return;
  state.report_data = data;
  drawReport();
}

function drawReport() {
  const data = state.report_data;
  const q = state.report.search.trim().toLowerCase();
  const vendorFilter = state.report.vendorId;
  const rows = data.rows.filter((r) => !vendorFilter || r.vendorId === vendorFilter).filter(
    (r) => !q || `${r.name} ${r.empId} ${r.uan} ${r.esicNo} ${r.vendorName}`.toLowerCase().includes(q),
  );
  const sum = (key) => rows.reduce((t, r) => t + (typeof r[key] === 'number' ? r[key] : 0), 0);
  const diffCount = (key) => rows.filter((r) => Math.abs(r[key] || 0) >= 0.005).length;
  const pendingRows = rows.filter((r) => r.bankStatus === 'pending').length;

  const vendorOptions = [
    '<option value="">All vendors with a run</option>',
    ...data.vendors.map(
      (v) => `<option value="${esc(v.id)}" ${vendorFilter === v.id ? 'selected' : ''}>${esc(v.name)}${v.runStatus === 'needs_review' ? ' · needs review' : ''}</option>`,
    ),
  ].join('');

  const body = !data.vendors.length
    ? `<div class="card empty"><h3>No completed runs for ${esc(monthLabel())}</h3><p>Run a vendor reconciliation for this month and the consolidated view will fill in here.</p><a class="btn btn-primary" href="#/vendors">Go to vendors</a></div>`
    : `
      <section class="card strip" style="margin-bottom:18px">
        <div><div class="v">${rows.length}</div><div class="l">Employees</div></div>
        <div><div class="v ${diffCount('pfDiff') ? 'bad' : 'good'}">${diffCount('pfDiff')}</div><div class="l">PF differences</div></div>
        <div><div class="v ${diffCount('esicDiff') ? 'bad' : 'good'}">${diffCount('esicDiff')}</div><div class="l">ESIC differences</div></div>
        <div><div class="v ${diffCount('bankDiff') ? 'bad' : 'good'}">${diffCount('bankDiff')}</div><div class="l">Bank differences</div></div>
        <div><div class="v">${fmtMoney(sum('netPay'))}</div><div class="l">Total net pay</div></div>
        <div><div class="v ${pendingRows ? 'warn' : ''}">${pendingRows}</div><div class="l">Pending choice</div></div>
      </section>
      <div class="toolbar">
        <label class="search" aria-label="Search employees"><span class="muted">⌕</span>
          <input id="report-search" type="search" placeholder="Search name, ID, UAN, ESIC or vendor" value="${esc(state.report.search)}" autocomplete="off"></label>
        <select class="select-plain" id="report-vendor" aria-label="Vendor">${vendorOptions}</select>
      </div>
      ${consolidatedTable(rows, sum)}`;

  main().innerHTML = body;
  const search = $('#report-search');
  if (search) {
    search.addEventListener('input', (e) => {
      state.report.search = e.target.value;
      drawReport();
      const again = $('#report-search');
      again.focus();
      again.setSelectionRange(again.value.length, again.value.length);
    });
  }
  const vsel = $('#report-vendor');
  if (vsel) vsel.addEventListener('change', (e) => {
    state.report.vendorId = e.target.value;
    drawReport();
  });
}

function consolidatedTable(rows, sum) {
  const th = (label, cls = '') => `<th class="${cls}">${esc(label)}</th>`;
  const body = rows
    .map((r) => `<tr>
      <td class="sticky-1 auto"><div style="color:var(--green-900)">${esc(r.vendorName)}</div>${r.runStatus === 'needs_review' ? '<span class="cell-sub" style="color:var(--yellow-ink)">Needs review</span>' : ''}</td>
      <td>${esc(r.empId)}</td>
      <td>${esc(r.name)}</td>
      <td>${esc(r.uan || '—')}</td>
      <td>${esc(r.esicNo || '—')}</td>
      <td class="num">${moneyCell(r.pfVendor)}</td>
      <td class="num">${moneyCell(r.pfEpfo, STATE_TEXT[r.pfStatus] || '—')}</td>
      <td class="num">${diffCell(r.pfDiff, r.pfStatus)}</td>
      <td class="num">${moneyCell(r.esicVendor)}</td>
      <td class="num">${moneyCell(r.esicIp, STATE_TEXT[r.esicStatus] || '—')}</td>
      <td class="num">${diffCell(r.esicDiff, r.esicStatus)}</td>
      <td class="num">${moneyCell(r.netPay)}</td>
      <td class="num">${r.bankStatus === 'pending' ? '<span class="chip warn">Choose name</span>' : moneyCell(r.bankWages, STATE_TEXT[r.bankStatus] || '—')}</td>
      <td class="num">${diffCell(r.bankDiff, r.bankStatus)}</td>
    </tr>`)
    .join('');
  return `<div class="card table-wrap">
    <table class="grid">
      <thead><tr>
        ${th('Vendor', 'sticky-1 auto')}${th('Employee Id')}${th('Employee Name')}${th('UAN')}${th('ESIC')}
        ${th('PF (Vendor)', 'num')}${th('PF (Income Tax)', 'num')}${th('Difference', 'th-diff num')}
        ${th('ESIC (Vendor)', 'num')}${th('ESIC (IP Contribution)', 'num')}${th('Difference', 'th-diff num')}
        ${th('Net Salary', 'num')}${th('Total Wages', 'num')}${th('Difference', 'th-diff num')}
      </tr></thead>
      <tbody>${body || `<tr><td colspan="14"><div class="empty" style="padding:30px">No employees match your search.</div></td></tr>`}</tbody>
      <tfoot><tr>
        <td class="sticky-1 auto">Total</td><td></td><td>${rows.length} employees</td><td></td><td></td>
        <td class="num">${fmtMoney(sum('pfVendor'))}</td><td class="num">${fmtMoney(sum('pfEpfo'))}</td><td class="num">${fmtMoney(sum('pfDiff'))}</td>
        <td class="num">${fmtMoney(sum('esicVendor'))}</td><td class="num">${fmtMoney(sum('esicIp'))}</td><td class="num">${fmtMoney(sum('esicDiff'))}</td>
        <td class="num">${fmtMoney(sum('netPay'))}</td><td class="num">${fmtMoney(sum('bankWages'))}</td><td class="num">${fmtMoney(sum('bankDiff'))}</td>
      </tr></tfoot>
    </table>
  </div>`;
}

// ---------- Actions and delegated events ----------

async function uploadFile(vendorId, slot, file) {
  if (!file) return;
  state.uploadErrors[slot] = '';
  const form = new FormData();
  form.append('file', file);
  try {
    const res = await api(`/workspaces/${state.period}/${vendorId}/files/${slot}`, { method: 'POST', form });
    toast(`${file.name} added · ${res.detected.rows} employee rows read.`);
    route();
  } catch (err) {
    state.uploadErrors[slot] = err.message;
    toast(err.message, 'error');
    route();
  }
}

async function runReconciliation(vendorId) {
  const btns = document.querySelectorAll('[data-action="run"]');
  btns.forEach((b) => (b.disabled = true));
  try {
    toast('Running reconciliation…');
    const run = await api(`/workspaces/${state.period}/${vendorId}/run`, { method: 'POST' });
    toast(run.summary.status === 'complete' ? 'Reconciliation complete.' : `Run finished · ${run.summary.pending} decision(s) to make.`);
    location.hash = `#/vendors/${vendorId}/run`;
    if (location.hash === `#/vendors/${vendorId}/run`) route();
  } catch (err) {
    toast(err.message, 'error');
    btns.forEach((b) => (b.disabled = false));
  }
}

const actions = {
  'add-vendor': () => openVendorModal(),
  'edit-vendor': (el) => {
    const id = el.dataset.id;
    api('/vendors?all=1').then((list) => openVendorModal(list.find((v) => v.id === id) || null)).catch((e) => toast(e.message, 'error'));
  },
  'toggle-inactive': (el) => {
    state.showInactive = el.dataset.value === '1';
    state.redrawVendors?.();
    document.querySelectorAll('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.value === el.dataset.value));
  },
  'remove-file': async (el) => {
    const vendorId = $('.uploads')?.dataset.vendor || main().dataset.vendor;
    const label = el.closest('.up')?.querySelector('.up-title')?.textContent || 'this file';
    if (!confirm(`Remove ${label}? The current run will be cleared.`)) return;
    try {
      await api(`/workspaces/${state.period}/${vendorId}/files/${el.dataset.slot}`, { method: 'DELETE' });
      toast('File removed.');
      route();
    } catch (err) {
      toast(err.message, 'error');
    }
  },
  run: () => runReconciliation(main().dataset.vendor || state.vendorId),
  tab: (el) => {
    state.runTab = el.dataset.tab;
    renderRun();
  },
  filter: (el) => {
    state.runFilter = el.dataset.filter;
    renderRun();
  },
  'save-choices': async (el) => {
    const choices = { ...state.choices };
    el.disabled = true;
    try {
      const run = await api(`/workspaces/${state.period}/${state.vendorId}/resolve`, { method: 'POST', json: { choices } });
      state.run = run;
      state.choices = {};
      toast(run.summary.status === 'complete' ? 'All decisions saved. The run is complete.' : `Decisions saved · ${run.summary.pending} still open.`);
      renderRun();
    } catch (err) {
      toast(err.message, 'error');
      el.disabled = false;
    }
  },
  export: async () => {
    const vendorId = state.vendorId;
    await download(`/workspaces/${state.period}/${vendorId}/export`, `Reconciliation ${state.period}.xlsx`);
  },
  'export-report': async () => {
    const v = state.report.vendorId ? `?vendorId=${encodeURIComponent(state.report.vendorId)}` : '';
    await download(`/report/${state.period}/export${v}`, `Consolidated report ${state.period}.xlsx`);
  },
  reload: () => route(),
};

// Actions live in the page header as well as the page body, so listen on the whole shell.
$('#app').addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el && !el.disabled) {
    e.preventDefault();
    actions[el.dataset.action]?.(el, e);
    return;
  }
  const row = e.target.closest('tr[data-href]');
  if (row && !e.target.closest('a,button,input,label')) location.hash = row.dataset.href;
});

main().addEventListener('change', (e) => {
  const input = e.target;
  if (input.dataset.upload) {
    const vendorId = main().dataset.vendor;
    uploadFile(vendorId, input.dataset.upload, input.files?.[0]);
    input.value = '';
    return;
  }
  if (input.dataset.choice) {
    const id = input.dataset.choice;
    const issue = state.run.issues.find((i) => i.id === id);
    const saved = issue ? issue.chosen ?? issue.defaultChoice : null;
    const savedValue = saved === null || saved === undefined ? null : String(saved);
    if (input.value === savedValue) delete state.choices[id];
    else state.choices[id] = input.value === 'NONE' ? 'NONE' : Number(input.value);
    const card = input.closest('.rv');
    card.querySelectorAll('.opt').forEach((o) => o.classList.toggle('on', o.querySelector('input').checked));
    const msg = $('#review-msg');
    if (msg) msg.innerHTML = reviewMsg(state.run);
    const save = $('#save-choices');
    if (save) save.disabled = !changedCount();
    renderReviewBadge();
  }
});

function renderReviewBadge() {
  const tab = document.querySelector('[data-tab="review"] .count');
  if (tab && state.run) {
    const open = openCount(state.run);
    tab.textContent = open ? `${open} open` : `${state.run.issues.length}`;
  }
}

main().addEventListener('dragover', (e) => {
  const zone = e.target.closest('[data-drop]');
  if (zone) {
    e.preventDefault();
    zone.classList.add('drag');
  }
});
main().addEventListener('dragleave', (e) => {
  e.target.closest?.('[data-drop]')?.classList.remove('drag');
});
main().addEventListener('drop', (e) => {
  const zone = e.target.closest('[data-drop]');
  if (!zone) return;
  e.preventDefault();
  zone.classList.remove('drag');
  const file = e.dataTransfer.files?.[0];
  uploadFile(main().dataset.vendor, zone.dataset.drop, file);
});

// Stop the browser from opening a file dropped outside a drop zone.
['dragover', 'drop'].forEach((evt) =>
  window.addEventListener(evt, (e) => {
    if (!e.target.closest?.('[data-drop]')) e.preventDefault();
  }),
);

$('#logout').addEventListener('click', async () => {
  await fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' });
  location.href = '/login';
});

// ---------- Boot ----------

async function boot() {
  buildPeriodPicker();
  try {
    state.user = await api('/me');
    $('#me-name').textContent = state.user.name;
    $('#me-mail').textContent = state.user.email;
    const initials = (state.user.name || state.user.email || '?')
      .split(/[\s.@]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join('');
    $('#me-avatar').textContent = initials || '·';
  } catch (_) {
    return;
  }
  if (!location.hash) location.hash = '#/';
  route();
}

boot();
