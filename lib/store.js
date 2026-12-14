// Small JSON-file database. Writes are serialised and atomic (write to a temp
// file, then rename), so a crash cannot leave a half-written database.

import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(PROJECT_ROOT, 'data'));
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');

let db = null;
let queue = Promise.resolve();

export async function initStore() {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  try {
    db = JSON.parse(await fs.readFile(DB_FILE, 'utf8'));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    db = { vendors: [], workspaces: {} };
    await persist();
  }
  db.vendors ||= [];
  db.workspaces ||= {};
}

async function persist() {
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
  await fs.rename(tmp, DB_FILE);
}

// Runs fn(db) with exclusive access and saves afterwards.
export function mutate(fn) {
  const run = queue.then(async () => {
    const result = await fn(db);
    await persist();
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

export function read() {
  return db;
}

export const newId = () => crypto.randomUUID();

export function workspaceKey(period, vendorId) {
  return `${period}|${vendorId}`;
}

export function getWorkspace(period, vendorId) {
  return db.workspaces[workspaceKey(period, vendorId)] || null;
}

export function ensureWorkspace(d, period, vendorId) {
  const key = workspaceKey(period, vendorId);
  d.workspaces[key] ||= { period, vendorId, files: {}, run: null, updatedAt: new Date().toISOString() };
  return d.workspaces[key];
}
