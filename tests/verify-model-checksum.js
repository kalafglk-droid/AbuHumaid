'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const source = fs.readFileSync('main.js', 'utf8');
const model = source.match(/const MODEL_SHA256 = '([a-f0-9]{64})';/);
const mmproj = source.match(/const MMPROJ_SHA256 = '([a-f0-9]{64})';/);
assert.ok(model, 'MODEL_SHA256 constant must exist.');
assert.ok(mmproj, 'MMPROJ_SHA256 constant must exist.');
assert.equal(model[1], '8e30dff3ac4c8434c49a7036fa15564bdbb6044e42bf04550bf1a096ad7e6a52');
assert.equal(mmproj[1], '042cc2561806cd3b5cb5efb25cab76911e3100c43cc09d854904f921924b1429');
assert.match(source, /'--mmproj', mmprojPath/);
assert.match(source, /'--no-mmproj-offload'/);
console.log('Gemma 4 E2B model and multimodal projector checksums match upstream metadata.');
