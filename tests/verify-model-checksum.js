'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
const match = mainSource.match(/const MODEL_SHA256 = '([a-f0-9]{64})';/);
const officialSha256 = 'cd47557a67d7e8f2891d98b5e1dbf2988544569fdf4f1bdb30e92b71aa61b548';

assert.ok(match, 'MODEL_SHA256 constant must exist in main.js');
assert.equal(match[1], officialSha256, 'Qwen3-0.6B Q4_K_M checksum must match the Hugging Face file metadata.');

console.log('Qwen3 model SHA-256 matches the verified upstream checksum.');
