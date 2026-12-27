import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const choir = readFileSync(new URL('../src/choir-runtime.ts', import.meta.url), 'utf8');

test('B\'s page report is journaled only as far as it is compared', () => {
  const start = choir.indexOf("case 'choir-secondary-page': {");
  const handler = choir.slice(start, choir.indexOf('default: {', start));
  assert.match(handler, /const report = json\.slice\(0, 600\);/);
  assert.match(handler, /page: json\.length <= 600 \? payload\.page \?\? null : `\$\{report\}…`/);
});
