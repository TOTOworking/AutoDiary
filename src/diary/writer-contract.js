'use strict';

const path = require('node:path');
const {
  hasExactFields,
  isNonEmptyString,
  isPlainObject,
} = require('../protocol-utils');

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === ''
    || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function validateDocumentPath(document) {
  if (!isNonEmptyString(document)
      || document.includes('\0')
      || path.isAbsolute(document)
      || path.win32.isAbsolute(document)
      || path.posix.isAbsolute(document)) {
    return 'path_not_authorized';
  }
  const segments = document.split(/[\\/]/);
  if (segments.some((segment) => segment === '' || segment === '..' || segment === '.')) {
    return 'path_not_authorized';
  }
  return path.extname(document).toLowerCase() === '.md'
    ? null
    : 'invalid_diary_write';
}

function validateDiaryWrite(input) {
  if (!hasExactFields(input, ['document', 'markdown'])
      || typeof input.markdown !== 'string') {
    return 'invalid_diary_write';
  }
  return validateDocumentPath(input.document);
}

function validateWriterOptions(options) {
  return isPlainObject(options)
    && Object.keys(options).every((key) => key === 'dry_run')
    && (options.dry_run === undefined || typeof options.dry_run === 'boolean');
}

module.exports = {
  isInside,
  validateDiaryWrite,
  validateDocumentPath,
  validateWriterOptions,
};
