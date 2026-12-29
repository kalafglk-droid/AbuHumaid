'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');

const main = fs.readFileSync('main.js', 'utf8');
const renderer = fs.readFileSync('src/renderer.js', 'utf8');

assert.match(main, /diagnosticId = randomUUID\(\)\.slice\(0, 8\)/);
assert.match(main, /model-chat\.log/);
assert.match(main, /diagnosticStage/);
assert.match(main, /رقم التشخيص/);
assert.match(renderer, /لم تصل تفاصيل الخطأ من محرك النموذج/);
assert.doesNotMatch(renderer, /لم أستطع الوصول إلى النموذج المحلي/);

console.log('Chat diagnostic reporting checks passed.');
