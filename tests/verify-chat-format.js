'use strict';

const fs = require('node:fs');
const assert = require('node:assert/strict');

const source = fs.readFileSync('main.js', 'utf8');
assert.doesNotMatch(source, /response_format\s*:/, 'Do not enable llama.cpp JSON grammar for Qwen3 requests.');
assert.match(source, /function parseJsonObject\(raw\)/, 'JSON parsing helper must be present.');
assert.match(source, /<think>/, 'Parser must tolerate Qwen3 thinking wrappers.');
assert.match(source, /parsed = parseJsonObject\(raw\)/, 'Memory suggestions must use the tolerant JSON parser.');

console.log('Chat request compatibility checks passed.');
