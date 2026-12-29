'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const match = mainSource.match(/const MODEL_SHA256 = '([a-f0-9]{64})';/);
const officialSha256 = 'd2387ca2dbfee2ffabce7120d3770dadca0b293052bc2f0e138fdc940d9bc7b5';

assert.ok(match, 'MODEL_SHA256 constant must exist in main.js');
assert.equal(match[1], officialSha256, 'Qwen3-1.7B Q4_K_M checksum must match the Hugging Face file metadata.');

console.log('Qwen3 model SHA-256 matches the verified upstream checksum.');
