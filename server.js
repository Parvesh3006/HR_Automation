import 'dotenv/config';
import express from 'express';
import session from 'express-session';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  initStore,
  mutate,
  read,
  newId,
  ensureWorkspace,
  getWorkspace,
  workspaceKey,
  UPLOAD_DIR,
} from './lib/store.js';
import {
  entra,
  entraConfigured,
  devBypassEnabled,
  currentUser,
  requireAuth,
  startMicrosoftLogin,
  finishMicrosoftLogin,
  devLogin,
} from './lib/auth.js';
import { ACCEPTED, SOURCE_TYPES, extOf, parseSourceFile } from './lib/tables.js';
import { cachePathFor } from './lib/ocr.js';
import { reconcile } from './lib/reconcile.js';
import {
  reconciliationWorkbook,
  consolidatedWorkbook,
  workbookBuffer,
  REPORT_COLUMNS,
} from './lib/exporter.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3001;
const SLOT_LABELS = {
  billing: 'Billing Excel',
  pf: 'PF statement',
  esic: 'ESIC statement',
  bank: 'Bank statement',
};

const INCOMING_DIR = path.join(UPLOAD_DIR, '.incoming');
const PERIOD_RE = /^(20[2-9]\d|2100)-(0[1-9]|1[0-2])$/;
const httpError = (status, message) => Object.assign(new Error(message), { status });

if (!process.env.SESSION_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('SESSION_SECRET must be set in production.');
}
if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET is not set. A temporary secret is used, so sessions reset on restart.');
}

await initStore();
await fs.mkdir(INCOMING_DIR, { recursive: true });

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(
  session({
    name: 'omnihr.sid',
    secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex'),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      maxAge: 8 * 60 * 60 * 1000,
    },
  }),
);
app.use(express.json({ limit: '1mb' }));

// ---------- Public pages and auth ----------

app.get('/login', (req, res) => {
  if (currentUser(req)) return res.redirect('/');
  res.sendFile(path.join(PUBLIC, 'login.html'));
});
app.get('/auth/microsoft', startMicrosoftLogin);
app.get('/auth/callback', finishMicrosoftLogin);
app.get('/auth/dev', devLogin);
app.post('/auth/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('omnihr.sid');
    res.json({ ok: true });
  });
});
app.get('/api/config', (req, res) => {
  res.json({ entraConfigured, devBypass: devBypassEnabled });
});
app.get('/api/me', requireAuth, (req, res) => res.json(currentUser(req)));

app.get('/', requireAuth, (req, res) => res.sendFile(path.join(PUBLIC, 'app.html')));
app.use('/assets', express.static(path.join(PUBLIC, 'assets'), { index: false, maxAge: 0 }));

// ---------- Protected API ----------

const api = express.Router();
api.use(requireAuth);

const upload = multer({
  storage: multer.diskStorage({ destination: INCOMING_DIR }),
  limits: { fileSize: 25 * 1024 * 1024, files: 1 },
});

// Deletes an uploaded file together with its OCR cache.
async function removeUploadFile(filePath) {
  await fs.rm(filePath, { force: true });
  await fs.rm(cachePathFor(filePath), { force: true });
}

function checkPeriod(period) {
  if (!PERIOD_RE.test(String(period))) throw httpError(400, 'Choose a valid year and month.');
  return period;
}

function publicVendor(v) {
  return { id: v.id, name: v.name, code: v.code, email: v.email, status: v.status, createdAt: v.createdAt, updatedAt: v.updatedAt };
}

function fileInfo(f) {
  if (!f) return null;
  return {
    name: f.name,
    size: f.size,
    format: f.format,
    rows: f.rows,
    columns: f.columns || {},
    mode: f.mode || 'header',
    sheet: f.sheet || null,
    uploadedAt: f.uploadedAt,
    uploadedBy: f.uploadedBy,
  };
}

function runSummary(run) {
  if (!run) return null;
  return { computedAt: run.computedAt, computedBy: run.computedBy, summary: run.summary, warnings: run.warnings };
}

function findVendor(d, id) {
  return d.vendors.find((v) => v.id === id) || null;
}

// ----- Vendors

api.get('/vendors', (req, res) => {
  const all = req.query.all === '1';
  const list = read()
    .vendors.filter((v) => all || v.status === 'active')
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json(list.map(publicVendor));
});

function validateVendorBody(body, d, selfId = null) {
  const name = String(body.name || '').trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) throw httpError(400, 'Vendor name must be between 2 and 80 characters.');
  if (d.vendors.some((v) => v.id !== selfId && v.name.toLowerCase() === name.toLowerCase())) {
    throw httpError(409, `A vendor named "${name}" already exists.`);
  }
  const code = String(body.code || '').trim().toUpperCase();
  if (code && !/^[A-Z0-9-]{2,12}$/.test(code)) throw httpError(400, 'Vendor code can use 2 to 12 letters, numbers or hyphens.');
  if (code && d.vendors.some((v) => v.id !== selfId && v.code === code)) {
    throw httpError(409, `Vendor code ${code} is already used.`);
  }
  const email = String(body.email || '').trim().toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) throw httpError(400, 'Enter a valid contact email address.');
  const status = body.status === 'inactive' ? 'inactive' : 'active';
  return { name, code, email, status };
}

api.post('/vendors', async (req, res) => {
  const vendor = await mutate((d) => {
    const fields = validateVendorBody(req.body || {}, d);
    const now = new Date().toISOString();
    const v = { id: newId(), ...fields, createdAt: now, updatedAt: now, createdBy: currentUser(req).email };
    d.vendors.push(v);
    return v;
  });
  res.status(201).json(publicVendor(vendor));
});

api.put('/vendors/:id', async (req, res) => {
  const vendor = await mutate((d) => {
    const v = findVendor(d, req.params.id);
    if (!v) throw httpError(404, 'Vendor not found.');
    const fields = validateVendorBody({ ...v, ...(req.body || {}) }, d, v.id);
    Object.assign(v, fields, { updatedAt: new Date().toISOString() });
    return v;
  });
  res.json(publicVendor(vendor));
});

// ----- Period overview (vendor list with progress for a month)

function vendorProgress(d, period, vendor) {
  const ws = getWorkspace(period, vendor.id);
  const files = {};
  for (const t of SOURCE_TYPES) files[t] = Boolean(ws?.files?.[t]);
  const run = ws?.run ? runSummary(ws.run) : null;
  return {
    id: vendor.id,
    name: vendor.name,
    code: vendor.code,
    status: vendor.status,
    files,
    run: run
      ? { status: run.summary.status, pending: run.summary.pending, employees: run.summary.employees, computedAt: run.computedAt }
      : null,
  };
}

api.get('/periods/:period/overview', (req, res) => {
  const period = checkPeriod(req.params.period);
  const d = read();
  const vendors = d.vendors
    .filter((v) => v.status === 'active' || req.query.all === '1')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((v) => vendorProgress(d, period, v));
  const active = vendors.filter((v) => v.status === 'active');
  res.json({
    period,
    vendors,
    totals: {
      active: active.length,
      complete: active.filter((v) => v.run && v.run.status === 'complete').length,
      needsReview: active.filter((v) => v.run && v.run.status === 'needs_review').length,
      notRun: active.filter((v) => !v.run).length,
      pendingItems: active.reduce((n, v) => n + (v.run?.pending || 0), 0),
    },
  });
});

// ----- Workspace: files and run

function wsPayload(d, period, vendor) {
  const ws = getWorkspace(period, vendor.id);
  const files = {};
  for (const t of SOURCE_TYPES) files[t] = fileInfo(ws?.files?.[t]);
  return {
    period,
    vendor: publicVendor(vendor),
    files,
    run: runSummary(ws?.run),
    slots: SOURCE_TYPES.map((t) => ({ key: t, label: SLOT_LABELS[t], accept: ACCEPTED[t] })),
  };
}

api.get('/workspaces/:period/:vendorId', (req, res) => {
  const period = checkPeriod(req.params.period);
  const vendor = findVendor(read(), req.params.vendorId);
  if (!vendor) throw httpError(404, 'Vendor not found.');
  res.json(wsPayload(read(), period, vendor));
});

api.get('/workspaces/:period/:vendorId/run', (req, res) => {
  const period = checkPeriod(req.params.period);
  const ws = getWorkspace(period, req.params.vendorId);
  if (!ws?.run) throw httpError(404, 'This vendor has not been run for this month yet.');
  res.json(ws.run);
});

api.post('/workspaces/:period/:vendorId/files/:slot', upload.single('file'), async (req, res) => {
  const period = checkPeriod(req.params.period);
  const { vendorId, slot } = req.params;
  if (!SOURCE_TYPES.includes(slot)) throw httpError(400, 'Unknown upload type.');
  if (!req.file) throw httpError(400, 'Choose a file to upload.');

  const ext = extOf(req.file.originalname);
  if (!ACCEPTED[slot].includes(ext)) {
    await fs.rm(req.file.path, { force: true });
    throw httpError(400, `${SLOT_LABELS[slot]} must be ${ACCEPTED[slot].join(', ').toUpperCase().replace(/\./g, '')}.`);
  }
  const vendor = findVendor(read(), vendorId);
  if (!vendor) {
    await fs.rm(req.file.path, { force: true });
    throw httpError(404, 'Vendor not found.');
  }

  // Store the file first, so any OCR cache is written next to its final path.
  const dir = path.join(UPLOAD_DIR, period, vendorId);
  await fs.mkdir(dir, { recursive: true });
  const stored = path.join(dir, `${slot}-${Date.now()}${ext}`);
  await fs.rename(req.file.path, stored);

  // Parse now so a wrong file is rejected at upload with a clear reason.
  let parsed;
  try {
    parsed = await parseSourceFile(slot, stored, req.file.originalname);
  } catch (err) {
    await removeUploadFile(stored);
    throw httpError(422, err.message);
  }
  if (!parsed.records.length) {
    await removeUploadFile(stored);
    throw httpError(422, `${SLOT_LABELS[slot]}: the file was read, but no employee rows were found.`);
  }

  const user = currentUser(req).email;
  const oldPath = await mutate((d) => {
    const ws = ensureWorkspace(d, period, vendorId);
    const previous = ws.files[slot]?.path || null;
    ws.files[slot] = {
      name: req.file.originalname,
      size: req.file.size,
      path: path.relative(UPLOAD_DIR, stored),
      format: parsed.format,
      rows: parsed.records.length,
      columns: parsed.meta.columns || {},
      mode: parsed.meta.mode || 'header',
      sheet: parsed.meta.sheet || null,
      uploadedAt: new Date().toISOString(),
      uploadedBy: user,
    };
    // Any input change makes the previous run stale.
    ws.run = null;
    ws.updatedAt = new Date().toISOString();
    return previous;
  });
  if (oldPath) await removeUploadFile(path.join(UPLOAD_DIR, oldPath));

  res.status(201).json({
    file: fileInfo(read().workspaces[workspaceKey(period, vendorId)].files[slot]),
    detected: { rows: parsed.records.length, columns: parsed.meta.columns, mode: parsed.meta.mode || 'header', sheet: parsed.meta.sheet || null },
  });
});

api.delete('/workspaces/:period/:vendorId/files/:slot', async (req, res) => {
  const period = checkPeriod(req.params.period);
  const { vendorId, slot } = req.params;
  if (!SOURCE_TYPES.includes(slot)) throw httpError(400, 'Unknown upload type.');
  const oldPath = await mutate((d) => {
    const ws = getWorkspace(period, vendorId);
    if (!ws?.files?.[slot]) throw httpError(404, 'No file to remove.');
    const p = ws.files[slot].path;
    delete ws.files[slot];
    ws.run = null;
    ws.updatedAt = new Date().toISOString();
    return p;
  });
  await removeUploadFile(path.join(UPLOAD_DIR, oldPath));
  res.json({ ok: true });
});

// Builds the reconciliation from the stored files and the saved review choices.
async function computeRun(period, vendorId, resolutions, user) {
  const ws = getWorkspace(period, vendorId);
  if (!ws?.files?.billing) throw httpError(400, 'Upload the billing Excel file before running.');

  const parsed = {};
  for (const type of SOURCE_TYPES) {
    const f = ws.files[type];
    if (!f) continue;
    try {
      parsed[type] = await parseSourceFile(type, path.join(UPLOAD_DIR, f.path), f.name);
    } catch (err) {
      throw httpError(422, `${SLOT_LABELS[type]} (${f.name}): ${err.message}`);
    }
  }

  const result = reconcile({
    billing: parsed.billing,
    pf: parsed.pf || null,
    esic: parsed.esic || null,
    bank: parsed.bank || null,
    resolutions,
    uploaded: { pf: Boolean(parsed.pf), esic: Boolean(parsed.esic), bank: Boolean(parsed.bank) },
  });

  const sources = {};
  for (const type of SOURCE_TYPES) {
    if (!parsed[type]) continue;
    sources[type] = {
      file: ws.files[type].name,
      format: parsed[type].format,
      rows: parsed[type].records.length,
      columns: parsed[type].meta.columns,
      mode: parsed[type].meta.mode || 'header',
      sheet: parsed[type].meta.sheet || null,
    };
  }

  return {
    ...result,
    resolutions,
    sources,
    computedAt: new Date().toISOString(),
    computedBy: user,
  };
}

api.post('/workspaces/:period/:vendorId/run', async (req, res) => {
  const period = checkPeriod(req.params.period);
  const { vendorId } = req.params;
  if (!findVendor(read(), vendorId)) throw httpError(404, 'Vendor not found.');
  const previous = getWorkspace(period, vendorId)?.run;
  const resolutions = previous?.resolutions || {};
  const run = await computeRun(period, vendorId, resolutions, currentUser(req).email);
  await mutate((d) => {
    const ws = ensureWorkspace(d, period, vendorId);
    ws.run = run;
    ws.updatedAt = new Date().toISOString();
  });
  res.json(run);
});

api.post('/workspaces/:period/:vendorId/resolve', async (req, res) => {
  const period = checkPeriod(req.params.period);
  const { vendorId } = req.params;
  const ws = getWorkspace(period, vendorId);
  if (!ws?.run) throw httpError(400, 'Run the reconciliation first.');
  const choices = req.body?.choices;
  if (!choices || typeof choices !== 'object') throw httpError(400, 'No review choices were sent.');

  const byId = new Map(ws.run.issues.map((i) => [i.id, i]));
  const next = { ...ws.run.resolutions };
  for (const [issueId, value] of Object.entries(choices)) {
    const issue = byId.get(issueId);
    if (!issue) throw httpError(400, `Review item ${issueId} is no longer valid. Run the reconciliation again.`);
    if (value === 'NONE') {
      next[issueId] = 'NONE';
      continue;
    }
    const idx = Number(value);
    if (!Number.isInteger(idx) || !issue.candidates.some((c) => c.idx === idx)) {
      throw httpError(400, 'That choice is not one of the options for this employee.');
    }
    next[issueId] = idx;
  }

  const run = await computeRun(period, vendorId, next, currentUser(req).email);
  await mutate((d) => {
    ensureWorkspace(d, period, vendorId).run = run;
  });
  res.json(run);
});

api.get('/workspaces/:period/:vendorId/export', (req, res) => {
  const period = checkPeriod(req.params.period);
  const vendor = findVendor(read(), req.params.vendorId);
  const ws = getWorkspace(period, req.params.vendorId);
  if (!vendor || !ws?.run) throw httpError(404, 'Run the reconciliation before exporting.');
  const buf = workbookBuffer(reconciliationWorkbook({ vendorName: vendor.name, period, run: ws.run }));
  sendXlsx(res, `${safeName(vendor.name)} - Reconciliation ${period}.xlsx`, buf);
});

// ----- Consolidated report across vendors

function consolidatedRows(d, period, vendorFilter) {
  const rows = [];
  for (const v of d.vendors) {
    if (vendorFilter && v.id !== vendorFilter) continue;
    const ws = getWorkspace(period, v.id);
    if (!ws?.run) continue;
    for (const r of ws.run.rows) {
      rows.push({
        ...r,
        vendorId: v.id,
        vendorName: v.name,
        runStatus: ws.run.summary.status,
      });
    }
  }
  return rows;
}

api.get('/report/:period', (req, res) => {
  const period = checkPeriod(req.params.period);
  const d = read();
  const vendorFilter = req.query.vendorId ? String(req.query.vendorId) : null;
  const rows = consolidatedRows(d, period, vendorFilter);
  const vendors = d.vendors
    .map((v) => {
      const ws = getWorkspace(period, v.id);
      return { id: v.id, name: v.name, status: v.status, hasRun: Boolean(ws?.run), runStatus: ws?.run?.summary.status || null };
    })
    .filter((v) => v.hasRun)
    .sort((a, b) => a.name.localeCompare(b.name));
  res.json({ period, columns: REPORT_COLUMNS, vendors, rows });
});

api.get('/report/:period/export', (req, res) => {
  const period = checkPeriod(req.params.period);
  const vendorFilter = req.query.vendorId ? String(req.query.vendorId) : null;
  const rows = consolidatedRows(read(), period, vendorFilter);
  if (!rows.length) throw httpError(404, 'No completed runs for this month yet.');
  const buf = workbookBuffer(consolidatedWorkbook({ period, rows }));
  sendXlsx(res, `Consolidated report ${period}.xlsx`, buf);
});

function safeName(s) {
  return String(s).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function sendXlsx(res, filename, buf) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.send(buf);
}

app.use('/api', api);

// ---------- Errors ----------

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const msg = err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 25 MB.' : 'The upload could not be read.';
    return res.status(413).json({ error: msg });
  }
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  if (req.path.startsWith('/api/')) {
    return res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message });
  }
  res.status(status).type('text/plain').send(err.message);
});

app.listen(PORT, () => {
  console.log(`Omni-HR Automation running at http://localhost:${PORT}`);
  if (!entraConfigured) console.log('Microsoft sign-in is not configured yet (see .env.example).');
  if (devBypassEnabled) console.log('WARNING: AUTH_DEV_BYPASS is on. Do not use this setting in production.');
  if (!entra.allowedDomains.length) console.log('No ALLOWED_EMAIL_DOMAINS set: any Microsoft account in the tenant can sign in.');
});
