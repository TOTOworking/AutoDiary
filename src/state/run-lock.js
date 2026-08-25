'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { hasExactFields, isCanonicalUuid, isNonEmptyString, isPlainObject, isValidDate } = require('../protocol-utils');

const LOCK_FIELDS = ['schema_version', 'lock_id', 'owner', 'created_at', 'logical_day'];

function failure(error_code, reason) { return { ok: false, error_code, reason }; }
function validTimestamp(value) { return typeof value === 'string' && !Number.isNaN(Date.parse(value)); }
function validLock(value) {
  return hasExactFields(value, LOCK_FIELDS)
    && value.schema_version === 'run-lock.v1'
    && typeof value.lock_id === 'string' && value.lock_id.startsWith('lock_')
    && isCanonicalUuid(value.lock_id.slice(5))
    && value.owner === 'autolog'
    && validTimestamp(value.created_at)
    && isValidDate(value.logical_day);
}

async function readRunLock(lockPath, dependencies = {}) {
  if (!isNonEmptyString(lockPath) || !path.isAbsolute(lockPath)) return failure('invalid_lock_config', 'lock configuration is invalid');
  const filesystem = dependencies.fs_impl || fs;
  let text;
  try { text = await filesystem.readFile(path.resolve(lockPath), 'utf8'); }
  catch (error) { return error && error.code === 'ENOENT' ? failure('lock_not_found', 'run lock does not exist') : failure('lock_corrupt', 'run lock could not be read'); }
  let lock;
  try { lock = JSON.parse(text); } catch { return failure('lock_corrupt', 'run lock is invalid'); }
  return validLock(lock) ? { ok: true, lock } : failure('lock_corrupt', 'run lock is invalid');
}

async function createRunLock(config, dependencies = {}) {
  if (!hasExactFields(config, ['lock_path', 'owner', 'logical_day'])
      || !isNonEmptyString(config.lock_path) || !path.isAbsolute(config.lock_path)
      || config.owner !== 'autolog' || !isValidDate(config.logical_day)) {
    return failure('invalid_lock_config', 'lock configuration is invalid');
  }
  const filesystem = dependencies.fs_impl || fs;
  const uuid = dependencies.random_uuid || crypto.randomUUID;
  const now = dependencies.now || (() => new Date().toISOString());
  const lockPath = path.resolve(config.lock_path);
  const lock = {
    schema_version: 'run-lock.v1',
    lock_id: `lock_${uuid()}`,
    owner: config.owner,
    created_at: now(),
    logical_day: config.logical_day,
  };
  if (!validLock(lock)) return failure('invalid_lock_config', 'lock configuration is invalid');
  try {
    await filesystem.mkdir(path.dirname(lockPath), { recursive: true });
    await filesystem.writeFile(lockPath, `${JSON.stringify(lock)}\n`, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    return error && error.code === 'EEXIST'
      ? failure('lock_exists', 'run lock already exists')
      : failure('lock_create_failed', 'run lock could not be created');
  }
  const verified = await readRunLock(lockPath, { fs_impl: filesystem });
  if (!verified.ok || verified.lock.lock_id !== lock.lock_id) return failure('lock_create_failed', 'run lock verification failed');
  return { ok: true, lock: { lock_path: lockPath, lock_id: lock.lock_id, owner: lock.owner } };
}

async function releaseRunLock(handle, dependencies = {}) {
  if (!isPlainObject(handle)
      || !hasExactFields(handle, ['lock_path', 'lock_id', 'owner'])
      || !isNonEmptyString(handle.lock_path) || !path.isAbsolute(handle.lock_path)
      || typeof handle.lock_id !== 'string' || !handle.lock_id.startsWith('lock_')
      || !isCanonicalUuid(handle.lock_id.slice(5)) || handle.owner !== 'autolog') {
    return failure('invalid_lock_release', 'run lock release identity is invalid');
  }
  const filesystem = dependencies.fs_impl || fs;
  const current = await readRunLock(path.resolve(handle.lock_path), { fs_impl: filesystem });
  if (!current.ok) return current.error_code === 'lock_not_found' ? current : failure('invalid_lock_release', 'run lock release identity is invalid');
  if (current.lock.lock_id !== handle.lock_id || current.lock.owner !== handle.owner) {
    return failure('invalid_lock_release', 'run lock release identity is invalid');
  }
  try { await filesystem.unlink(path.resolve(handle.lock_path)); }
  catch { return failure('lock_release_failed', 'run lock could not be released'); }
  return { ok: true, released: true };
}

module.exports = { createRunLock, readRunLock, releaseRunLock, validLock };
