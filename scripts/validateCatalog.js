#!/usr/bin/env node
/**
 * Usage:  node scripts/validateCatalog.js [path/to/catalog.json]
 * Exit code 0 = valid (warnings allowed), 1 = errors. Use it before every commit that touches the catalog.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalog } from '../catalog/validateCatalog.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const file = path.resolve(process.argv[2] || path.join(__dirname, '../catalog/catalog.json'));
let data;
try {
  data = JSON.parse(fs.readFileSync(file, 'utf8'));
} catch (e) {
  console.error(`Cannot read/parse ${file}: ${e.message}`);
  process.exit(1);
}
const { errors, warnings } = validateCatalog(data);
const lessons = data.nodes.flatMap((n) => n.lessons || []);
const reviewed = lessons.filter((l) => l.reviewed === true);
console.log(`Catalog v${data.catalogVersion} (${file})`);
console.log(`${data.nodes.length} nodes, ${lessons.length} lessons (${reviewed.length} reviewed)\n`);
if (warnings.length) { console.log(`WARNINGS (${warnings.length})`); warnings.forEach((w) => console.log('  ! ' + w)); console.log(); }
if (errors.length) { console.log(`ERRORS (${errors.length})`); errors.forEach((e) => console.log('  x ' + e)); console.log('\nFAILED'); process.exit(1); }
console.log('PASSED');
