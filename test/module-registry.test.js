'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {
  MODULE_REGISTRY, MODULE_TYPES, createModuleRegistry,
} = require('../src/router/module-registry');

test('code-defined module registry is closed, frozen, and allowlisted', () => {
  assert.equal(Object.isFrozen(MODULE_REGISTRY), true);
  assert.deepEqual(MODULE_REGISTRY.health_weight, {
    module_id: 'health_weight', document: 'health/weight.md', type: 'value_tracker',
  });
  for (const [key, module] of Object.entries(MODULE_REGISTRY)) {
    assert.equal(key, module.module_id);
    assert.equal(MODULE_TYPES.includes(module.type), true);
    assert.equal(path.isAbsolute(module.document), false);
    assert.equal(module.document.endsWith('.md'), true);
    assert.equal(Object.isFrozen(module), true);
  }
  assert.equal(Object.isFrozen(MODULE_TYPES), true);
  assert.throws(() => MODULE_TYPES.push('unknown'));
});

test('registry rejects duplicate module IDs', () => {
  assert.throws(() => createModuleRegistry({
    first: { module_id: 'first', document: 'a.md', type: 'status' },
    second: { module_id: 'first', document: 'b.md', type: 'status' },
  }), (error) => error.code === 'invalid_module_registry');
});

test('registry rejects unauthorized documents and unknown types', () => {
  for (const entry of [
    { module_id: 'bad', document: '../outside.md', type: 'status' },
    { module_id: 'bad', document: 'C:\\outside.md', type: 'status' },
    { module_id: 'bad', document: 'inside.txt', type: 'status' },
    { module_id: 'bad', document: 'inside.md', type: 'unknown' },
  ]) {
    assert.throws(
      () => createModuleRegistry({ bad: entry }),
      (error) => error.code === 'invalid_module_registry'
        && !Object.prototype.hasOwnProperty.call(error, 'stack'),
    );
  }
});

test('registry rejects prototype-control module IDs', () => {
  for (const moduleId of ['__proto__', 'prototype', 'constructor']) {
    assert.throws(() => createModuleRegistry({
      [moduleId]: { module_id: moduleId, document: 'inside.md', type: 'status' },
    }), (error) => error.code === 'invalid_module_registry');
  }
});
