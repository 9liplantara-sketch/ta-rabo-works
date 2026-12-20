#!/usr/bin/env node
/**
 * GitHub Pages is origin/main. Vercel also deploys that branch.
 * If main lacks the VType rewrite, a Pages update rolls production API back.
 */
import { execFileSync } from 'node:child_process';

const API = 'https://ta-rabo-works.vercel.app/api/vtype?action=download-status';

function gitShow(path) {
  try {
    return execFileSync('git', ['show', `origin/main:${path}`], { encoding: 'utf8' });
  } catch {
    return '';
  }
}

const vercel = gitShow('vercel.json');
const students = gitShow('api/students.js');
const mainHasRewrite = vercel.includes('"/api/vtype"') && vercel.includes('/api/students?resource=vtype');
const mainHasHandler = students.includes('handleVtypeRequest') && students.includes("resource === 'vtype'");
const mainHasChecklist = students.includes('handleResearchChecklist');

const response = await fetch(API);
const productionAlive = response.status === 401 || response.status === 403;

const report = {
  mainHasRewrite,
  mainHasHandler,
  mainHasChecklist,
  productionStatus: response.status,
  productionAlive,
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
