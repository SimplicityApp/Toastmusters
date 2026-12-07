#!/usr/bin/env node
// Validate content/questions.json and content/tags.json. Exit 1 on any
// problem so CI, the build and the weekly content routine all stop on a bad
// bank. Questions without theme tags are a warning: they still match on their
// text and through the LLM, only the offline quick match misses them.
//
//   node scripts/validate-questions.mjs [questions.json] [tags.json]
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { validateBank, validateTags } from '../src/lib/validate.js';

const here = dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ? resolve(process.argv[2]) : resolve(here, '../content/questions.json');
const tagsFile = process.argv[3] ? resolve(process.argv[3]) : resolve(dirname(file), 'tags.json');

let bank;
try {
  bank = JSON.parse(readFileSync(file, 'utf8'));
} catch (err) {
  console.error(`cannot read ${file}: ${err.message}`);
  process.exit(1);
}

const problems = validateBank(bank);
let tags = {};
if (existsSync(tagsFile)) {
  try {
    tags = JSON.parse(readFileSync(tagsFile, 'utf8'));
  } catch (err) {
    problems.push(`cannot read ${tagsFile}: ${err.message}`);
  }
} else {
  console.warn(`⚠ ${tagsFile} not found: every question is untagged`);
}
const tagCheck = validateTags(tags, bank);
problems.push(...tagCheck.problems.map((p) => `tags: ${p}`));

const total = bank.categories?.reduce((n, c) => n + (c.questions?.length || 0), 0) ?? 0;
if (problems.length) {
  console.error(`✗ ${problems.length} problem(s) in ${file}:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
if (tagCheck.untagged.length) {
  console.warn(`⚠ ${tagCheck.untagged.length} question(s) have no theme tags in ${tagsFile} (see content/GENERATION_PROMPT.md, "Theme tags"):`);
  console.warn(`  ${tagCheck.untagged.join(', ')}`);
}
if (tagCheck.unknown.length) console.log(`ℹ ${tagCheck.unknown.length} tagged id(s) are not in this bank (questions on another branch?); the build ignores them`);
console.log(`✓ ${file}: ${bank.categories.length} categories, ${total} questions, ${total - tagCheck.untagged.length} tagged, no problems`);
