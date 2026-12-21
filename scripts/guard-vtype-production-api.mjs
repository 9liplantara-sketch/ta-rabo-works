#!/usr/bin/env node
/**
 * GitHub Pages is origin/main. Vercel also deploys that branch.
 * If main lacks the VType rewrite or ledger actions, a site update rolls
 * production API back and dictation fails after the 60s permission cache.
 */
import { execFileSync } from 'node:child_process';

const API = 'https://ta-rabo-works.vercel.app/api/vtype?action=download-status';
const SNAPSHOT = 'https://ta-rabo-works.vercel.app/api/vtype?action=ledgerSnapshot';
const FLUSH = 'https://ta-rabo-works.vercel.app/api/vtype?action=ledgerFlush';

function gitShow(path) {
  try {
    return execFileSync('git', ['show', `origin/main:${path}`], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

const vercel = gitShow('vercel.json');
const students = gitShow('api/students.js');
const handler = gitShow('lib/vtype-handler.js');
const neon = gitShow('lib/vtype-neon.js');
const mainHasRewrite = vercel.includes('"/api/vtype"') && vercel.includes('/api/students?resource=vtype');
const mainHasHandler = students.includes('handleVtypeRequest') && students.includes("resource === 'vtype'");
const mainHasChecklist = students.includes('handleResearchChecklist');
const mainHasLedger = handler.includes("action === 'ledgerSnapshot'")
  && handler.includes("action === 'ledgerFlush'")
  && neon.includes('async ledgerSnapshot(')
  && neon.includes('async applyFlush(');
const mainHasBuildGuard = vercel.includes('assert-vtype-required-api.mjs');

const response = await fetch(API, { headers: { 'User-Agent': 'VType-Lab/compat-check' } });
const snapshot = await fetch(SNAPSHOT, { headers: { 'User-Agent': 'VType-Lab/compat-check' } });
const flush = await fetch(FLUSH, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'User-Agent': 'VType-Lab/compat-check' },
  body: '{}',
});
const productionAlive = response.status === 401 || response.status === 403;
const snapshotAlive = snapshot.status === 401 || snapshot.status === 403;
const flushAlive = flush.status === 401 || flush.status === 403;

const report = {
  mainHasRewrite,
  mainHasHandler,
  mainHasChecklist,
  mainHasLedger,
  mainHasBuildGuard,
  productionStatus: response.status,
  snapshotStatus: snapshot.status,
  flushStatus: flush.status,
  productionAlive,
  snapshotAlive,
  flushAlive,
};

console.log(JSON.stringify(report, null, 2));

if (!productionAlive) {
  console.error('Production /api/vtype is not responding.');
  process.exit(1);
}
if (!mainHasRewrite || !mainHasHandler) {
  console.error('origin/main does not yet contain the VType API. A Pages push would roll production API back.');
  process.exit(2);
}
if (!mainHasChecklist) {
  console.error('origin/main VType wiring must keep the research checklist handler.');
  process.exit(3);
}
if (!snapshotAlive || snapshot.status === 404) {
  console.error('Production ledgerSnapshot is missing. Worker permission refresh will fail after 60s.');
  process.exit(4);
}
if (!flushAlive || flush.status === 404) {
  console.error('Production ledgerFlush is missing. Durable Object usage cannot persist.');
  process.exit(5);
}
if (!mainHasLedger) {
  console.error('origin/main does not contain ledgerSnapshot/ledgerFlush. A Pages push would roll the API back.');
  process.exit(6);
}
if (!mainHasBuildGuard) {
  console.error('origin/main is missing the Vercel build guard for required VType API.');
  process.exit(7);
}
