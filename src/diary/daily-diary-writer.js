'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { constants: fsConstants } = require('node:fs');
const path = require('node:path');
const { hasExactFields, isNonEmptyString } = require('../protocol-utils');
const {
  isInside,
  validateDiaryWrite,
  validateWriterOptions,
} = require('./writer-contract');

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function writerError(code, message) {
  return Object.freeze({ code, message });
}

async function safelyUnlink(filesystem, filename) {
  try {
    await filesystem.unlink(filename);
  } catch {
    // Best-effort cleanup of a unique sibling temporary file.
  }
}

async function createVerifiedBackup(filesystem, target, originalBytes, randomUuid) {
  let backup = `${target}.autodiary.bak`;
  while (true) {
    try {
      await filesystem.copyFile(target, backup, fsConstants.COPYFILE_EXCL);
      break;
    } catch (error) {
      if (!error || error.code !== 'EEXIST') {
        return failure('write_failed', 'daily diary backup could not be created');
      }
      backup = `${target}.autodiary.${randomUuid()}.bak`;
    }
  }

  try {
    const backupBytes = await filesystem.readFile(backup);
    if (!backupBytes.equals(originalBytes)) {
      return failure('verification_failed', 'daily diary backup verification failed');
    }
  } catch {
    return failure('verification_failed', 'daily diary backup verification failed');
  }
  return null;
}

function createDailyDiaryWriter(config, dependencies = {}) {
  if (!hasExactFields(config, ['authorized_root'])
      || !isNonEmptyString(config.authorized_root)
      || !path.isAbsolute(config.authorized_root)) {
    throw writerError('invalid_writer_config', 'writer configuration is invalid');
  }

  const filesystem = dependencies.fs_impl || fs;
  const randomUuid = dependencies.random_uuid || crypto.randomUUID;
  const configuredRoot = path.resolve(config.authorized_root);

  return Object.freeze({
    async execute(input, options = {}) {
      if (!validateWriterOptions(options)) {
        return failure('invalid_diary_write', 'writer options are invalid');
      }
      const inputError = validateDiaryWrite(input);
      if (inputError) {
        return failure(
          inputError,
          inputError === 'path_not_authorized'
            ? 'document path is not authorized'
            : 'daily diary write input is invalid',
        );
      }

      const target = path.resolve(configuredRoot, input.document);
      if (!isInside(configuredRoot, target)) {
        return failure('path_not_authorized', 'document path is not authorized');
      }

      let realRoot;
      let realParent;
      try {
        realRoot = await filesystem.realpath(configuredRoot);
      } catch {
        return failure('invalid_writer_config', 'authorized Vault root is unavailable');
      }
      try {
        const parentStat = await filesystem.lstat(path.dirname(target));
        if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
          return failure('path_not_authorized', 'document parent is not authorized');
        }
        realParent = await filesystem.realpath(path.dirname(target));
      } catch {
        return failure('path_not_authorized', 'document parent is not authorized');
      }
      if (!isInside(realRoot, realParent)) {
        return failure('path_not_authorized', 'document path is not authorized');
      }

      const realTarget = path.join(realParent, path.basename(target));
      let originalBytes = null;
      try {
        const stat = await filesystem.lstat(realTarget);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          return failure('path_not_authorized', 'document path is not an authorized file');
        }
        const resolvedTarget = await filesystem.realpath(realTarget);
        if (!isInside(realRoot, resolvedTarget)) {
          return failure('path_not_authorized', 'document path is not authorized');
        }
        originalBytes = await filesystem.readFile(resolvedTarget);
      } catch (error) {
        if (!error || error.code !== 'ENOENT') {
          return failure('write_failed', 'document could not be inspected');
        }
      }

      const expectedBytes = Buffer.from(input.markdown, 'utf8');
      const changed = originalBytes === null || !originalBytes.equals(expectedBytes);
      const result = {
        ok: true,
        changed,
        document: input.document,
      };
      if (options.dry_run === true || !changed) return result;

      const temporary = path.join(
        realParent,
        `.${path.basename(realTarget)}.autodiary.${randomUuid()}.tmp`,
      );
      if (originalBytes !== null) {
        const backupError = await createVerifiedBackup(
          filesystem,
          realTarget,
          originalBytes,
          randomUuid,
        );
        if (backupError) return backupError;
      }

      try {
        await filesystem.writeFile(temporary, expectedBytes, { flag: 'wx' });
        const temporaryBytes = await filesystem.readFile(temporary);
        if (!temporaryBytes.equals(expectedBytes)) {
          await safelyUnlink(filesystem, temporary);
          return failure('verification_failed', 'temporary diary verification failed');
        }

        if (originalBytes !== null) {
          const currentBytes = await filesystem.readFile(realTarget);
          if (!currentBytes.equals(originalBytes)) {
            await safelyUnlink(filesystem, temporary);
            return failure('verification_failed', 'daily diary changed during write');
          }
          await filesystem.rename(temporary, realTarget);
        } else {
          await filesystem.link(temporary, realTarget);
          await safelyUnlink(filesystem, temporary);
        }

        const writtenBytes = await filesystem.readFile(realTarget);
        if (!writtenBytes.equals(expectedBytes)) {
          return failure('verification_failed', 'written diary verification failed');
        }
      } catch {
        await safelyUnlink(filesystem, temporary);
        return failure('write_failed', 'daily diary write failed');
      }

      return result;
    },
  });
}

module.exports = {
  createDailyDiaryWriter,
};
