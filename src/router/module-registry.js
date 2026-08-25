'use strict';

const path = require('node:path');
const { hasExactFields, isNonEmptyString, isPlainObject } = require('../protocol-utils');

const MODULE_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MODULE_TYPES = Object.freeze([
  'check_tracker', 'value_tracker', 'inventory',
  'status', 'event_log', 'bounded_text',
]);
const MODULE_TYPE_SET = new Set(MODULE_TYPES);
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function registryError(message) {
  return Object.freeze({ code: 'invalid_module_registry', message });
}

function isSafeDocument(document) {
  if (!isNonEmptyString(document) || document.includes('\0')
      || path.isAbsolute(document) || path.win32.isAbsolute(document)
      || path.posix.isAbsolute(document)
      || path.extname(document).toLowerCase() !== '.md') return false;
  const segments = document.split(/[\\/]/);
  return !segments.some((segment) => segment === '' || segment === '..');
}

function deepFreeze(value) {
  Object.freeze(value);
  for (const nested of Object.values(value)) {
    if (nested && typeof nested === 'object' && !Object.isFrozen(nested)) deepFreeze(nested);
  }
  return value;
}

function createModuleRegistry(definitions) {
  if (!isPlainObject(definitions)) throw registryError('module registry must be an object');
  const registry = Object.create(null);
  const moduleIds = new Set();
  for (const [key, entry] of Object.entries(definitions)) {
    if (!MODULE_ID_PATTERN.test(key) || RESERVED_KEYS.has(key)
        || !hasExactFields(entry, ['module_id', 'document', 'type'])
        || entry.module_id !== key || !MODULE_ID_PATTERN.test(entry.module_id)
        || moduleIds.has(entry.module_id)) {
      throw registryError('module registry contains an invalid or duplicate module ID');
    }
    if (!isSafeDocument(entry.document)) {
      throw registryError('module registry contains an invalid document');
    }
    if (!MODULE_TYPE_SET.has(entry.type)) {
      throw registryError('module registry contains an unknown module type');
    }
    moduleIds.add(entry.module_id);
    registry[key] = { ...entry };
  }
  return deepFreeze(registry);
}

const MODULE_REGISTRY = createModuleRegistry({
  health_weight: {
    module_id: 'health_weight',
    document: 'health/weight.md',
    type: 'value_tracker',
  },
  hydration_tracker: {
    module_id: 'hydration_tracker',
    document: 'health/habits.md',
    type: 'check_tracker',
  },
  exercise_tracker: {
    module_id: 'exercise_tracker',
    document: 'health/exercise.md',
    type: 'event_log',
  },
  inventory: {
    module_id: 'inventory',
    document: 'life/inventory.md',
    type: 'inventory',
  },
  current_status: {
    module_id: 'current_status',
    document: 'daily/status.md',
    type: 'status',
  },
  event_log: {
    module_id: 'event_log',
    document: 'daily/events.md',
    type: 'event_log',
  },
});

module.exports = {
  MODULE_REGISTRY,
  MODULE_TYPES,
  createModuleRegistry,
};
