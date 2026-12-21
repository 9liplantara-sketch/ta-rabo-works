#!/usr/bin/env node
/**
 * Fail the Vercel build when the commit being deployed is missing the
 * Worker-required VType ledger actions. A successful /health check is not enough.
 */
import { readFileSync } from 'node:fs';

function read(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

const handler = read('lib/vtype-handler.js');
const neon = read('lib/vtype-neon.js');
const vercel = read('vercel.json');
const students = read('api/students.js');

const checks = {
  rewrite: vercel.includes('"/api/vtype"') && vercel.includes('/api/students?resource=vtype'),
  handler: students.includes('handleVtypeRequest') && students.includes("resource === 'vtype'"),
  checklist: students.includes('handleResearchChecklist'),
  snapshotAction: handler.includes("action === 'ledgerSnapshot'"),
  flushAction: handler.includes("action === 'ledgerFlush'"),
  snapshotStore: neon.includes('async ledgerSnapshot('),
  flushStore: neon.includes('async applyFlush('),
};

console.log(JSON.stringify(checks, null, 2));

const missing = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name);
if (missing.length) {
  console.error('Refusing to deploy: required VType API is missing:', missing.join(', '));
  process.exit(1);
}

console.log('VType required API is present.');
