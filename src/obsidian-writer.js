'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const { constants: fsConstants } = require('node:fs');
const path = require('node:path');
const { hasExactFields, isNonEmptyString, isPlainObject } = require('./protocol-utils');

const MODULE_ID = /^[A-Za-z0-9_-]+$/;
const MARKER = /<!-- autolog:module id="([^"]*)" -->|<!-- \/autolog:module -->/g;
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function failure(error_code, reason) {
  return { ok: false, error_code, reason };
}

function writerError(code, message) {
  return Object.freeze({ code, message });
}

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function validateDocumentPath(document) {
  if (!isNonEmptyString(document) || document.includes('\0')
      || path.isAbsolute(document) || path.win32.isAbsolute(document)
      || path.posix.isAbsolute(document)) return 'path_not_authorized';
  const segments = document.split(/[\\/]/);
  if (segments.some((segment) => segment === '..' || segment === '')) {
    return 'path_not_authorized';
  }
  return path.extname(document).toLowerCase() === '.md' ? null : 'invalid_write_intent';
}

function validateWriteIntent(intent) {
  if (!hasExactFields(intent, ['document', 'module_id', 'operation', 'content'])
      || !isNonEmptyString(intent.module_id) || !MODULE_ID.test(intent.module_id)
      || intent.operation !== 'replace_module_content'
      || typeof intent.content !== 'string') {
    return 'invalid_write_intent';
  }
  return validateDocumentPath(intent.document);
}

function parseModules(documentText) {
  const modules = [];
  const ids = new Set();
  let open = null;
  MARKER.lastIndex = 0;
  for (let match = MARKER.exec(documentText); match; match = MARKER.exec(documentText)) {
    const isStart = match[1] !== undefined;
    if (isStart) {
      if (!MODULE_ID.test(match[1])) {
        return failure('invalid_module_markers', 'document contains an invalid module marker');
      }
      if (open) {
        return failure(
          open.id === match[1] ? 'duplicate_module' : 'invalid_module_markers',
          open.id === match[1]
            ? 'target module appears more than once'
            : 'document contains nested module markers',
        );
      }
      open = { id: match[1], marker_end: match.index + match[0].length };
    } else {
      if (!open) {
        return failure('invalid_module_markers', 'document contains an unmatched module marker');
      }
      if (ids.has(open.id)) {
        return failure('duplicate_module', 'module ID appears more than once');
      }
      ids.add(open.id);
      modules.push({
        id: open.id,
        content_start: open.marker_end,
        content_end: match.index,
      });
      open = null;
    }
  }
  if (open) {
    return failure('invalid_module_markers', 'document contains an unclosed module marker');
  }
  return { ok: true, modules };
}

function newlineStyle(text) {
  const first = text.match(/\r\n|\n|\r/);
  return first ? first[0] : '\n';
}

function normalizeNewlines(content, newline) {
  return content.replace(/\r\n|\r|\n/g, '\n').replace(/\n/g, newline);
}

function moduleReplacement(documentText, module, content) {
  const raw = documentText.slice(module.content_start, module.content_end);
  const newline = newlineStyle(documentText);
  const leadingMatch = /^(\r\n|\n|\r)/.exec(raw);
  const leading = leadingMatch ? leadingMatch[0] : '';
  const withoutLeading = raw.slice(leading.length);
  const trailingMatch = /(\r\n|\n|\r)$/.exec(withoutLeading);
  const trailing = trailingMatch ? trailingMatch[0] : '';
  const before = withoutLeading.slice(0, withoutLeading.length - trailing.length);
  const after = normalizeNewlines(content, newline);
  const replacement = `${leading}${after}${trailing}`;
  return {
    before,
    after,
    changed: before !== after,
    document_text: documentText.slice(0, module.content_start)
      + replacement + documentText.slice(module.content_end),
  };
}

function decodeDocument(bytes) {
  const hasBom = bytes.length >= 3 && bytes.subarray(0, 3).equals(UTF8_BOM);
  const body = hasBom ? bytes.subarray(3) : bytes;
  return { has_bom: hasBom, text: new TextDecoder('utf-8', { fatal: true }).decode(body) };
}

function encodeDocument(text, hasBom) {
  const body = Buffer.from(text, 'utf8');
  return hasBom ? Buffer.concat([UTF8_BOM, body]) : body;
}

async function safelyUnlink(filesystem, filename) {
  try {
    await filesystem.unlink(filename);
  } catch {
    // Best-effort cleanup of a unique sibling temporary file.
  }
}

function createObsidianWriter(config, dependencies = {}) {
  if (!hasExactFields(config, ['authorized_root'])
      || !isNonEmptyString(config.authorized_root)
      || !path.isAbsolute(config.authorized_root)) {
    throw writerError('invalid_writer_config', 'writer configuration is invalid');
  }
  const filesystem = dependencies.fs_impl || fs;
  const configuredRoot = path.resolve(config.authorized_root);

  return Object.freeze({
    async execute(intent, options = {}) {
      if (!isPlainObject(options)
          || Object.keys(options).some((key) => key !== 'dry_run')
          || options.dry_run !== undefined && typeof options.dry_run !== 'boolean') {
        return failure('invalid_write_intent', 'write options are invalid');
      }
      const intentError = validateWriteIntent(intent);
      if (intentError) {
        return failure(
          intentError,
          intentError === 'path_not_authorized'
            ? 'document path is not authorized' : 'write intent is invalid',
        );
      }
      const target = path.resolve(configuredRoot, intent.document);
      if (!isInside(configuredRoot, target)) {
        return failure('path_not_authorized', 'document path is not authorized');
      }

      let realRoot;
      let realTarget;
      try {
        realRoot = await filesystem.realpath(configuredRoot);
      } catch {
        return failure('invalid_writer_config', 'authorized root is unavailable');
      }
      try {
        const stat = await filesystem.lstat(target);
        if (!stat.isFile() || stat.isSymbolicLink()) {
          return failure('path_not_authorized', 'document path is not an authorized file');
        }
        realTarget = await filesystem.realpath(target);
      } catch (error) {
        return error && error.code === 'ENOENT'
          ? failure('document_not_found', 'document does not exist')
          : failure('write_failed', 'document could not be inspected');
      }
      if (!isInside(realRoot, realTarget)) {
        return failure('path_not_authorized', 'document path is not authorized');
      }

      let originalBytes;
      let decoded;
      try {
        originalBytes = await filesystem.readFile(realTarget);
        decoded = decodeDocument(originalBytes);
      } catch {
        return failure('write_failed', 'document could not be read');
      }
      const parsed = parseModules(decoded.text);
      if (!parsed.ok) return parsed;
      const matches = parsed.modules.filter((module) => module.id === intent.module_id);
      if (matches.length === 0) return failure('module_not_found', 'target module does not exist');
      if (matches.length !== 1) return failure('duplicate_module', 'target module appears more than once');

      const replacement = moduleReplacement(decoded.text, matches[0], intent.content);
      const base = {
        ok: true,
        changed: replacement.changed,
        document: intent.document,
        module_id: intent.module_id,
      };
      if (options.dry_run === true) {
        return { ...base, before: replacement.before, after: replacement.after };
      }
      if (!replacement.changed) return base;

      const expectedBytes = encodeDocument(replacement.document_text, decoded.has_bom);
      const backup = `${realTarget}.autolog.bak`;
      const temporary = path.join(
        path.dirname(realTarget),
        `.${path.basename(realTarget)}.autolog.${crypto.randomUUID()}.tmp`,
      );
      try {
        await filesystem.copyFile(realTarget, backup, fsConstants.COPYFILE_EXCL);
      } catch (error) {
        return error && error.code === 'EEXIST'
          ? failure('backup_exists', 'backup already exists')
          : failure('write_failed', 'backup could not be created');
      }
      try {
        const backupBytes = await filesystem.readFile(backup);
        if (!backupBytes.equals(originalBytes)) {
          return failure('verification_failed', 'backup verification failed');
        }
        await filesystem.writeFile(temporary, expectedBytes, { flag: 'wx' });
        const temporaryBytes = await filesystem.readFile(temporary);
        if (!temporaryBytes.equals(expectedBytes)) {
          await safelyUnlink(filesystem, temporary);
          return failure('verification_failed', 'temporary file verification failed');
        }
        const currentBytes = await filesystem.readFile(realTarget);
        if (!currentBytes.equals(originalBytes)) {
          await safelyUnlink(filesystem, temporary);
          return failure('verification_failed', 'document changed during write');
        }
        await filesystem.rename(temporary, realTarget);
        const writtenBytes = await filesystem.readFile(realTarget);
        if (!writtenBytes.equals(expectedBytes)) {
          return failure('verification_failed', 'written document verification failed');
        }
      } catch {
        await safelyUnlink(filesystem, temporary);
        return failure('write_failed', 'document write failed');
      }
      return base;
    },
  });
}

module.exports = {
  createObsidianWriter,
  validateWriteIntent,
};
