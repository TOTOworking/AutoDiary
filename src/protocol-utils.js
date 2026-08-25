'use strict';

const crypto = require('node:crypto');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\s\S])/i;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?![\s\S])/;
const DATETIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\+08:00(?![\s\S])/;
const SHA256_PATTERN = /^[0-9a-f]{64}(?![\s\S])/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasExactFields(value, fields) {
  if (!isPlainObject(value)) return false;
  const actual = Object.keys(value).sort();
  const expected = [...fields].sort();
  return actual.length === expected.length
    && actual.every((field, index) => field === expected[index]);
}

function hasOnlyFields(value, allowed) {
  return isPlainObject(value)
    && Object.keys(value).every((field) => allowed.includes(field));
}

function isCanonicalUuid(value) {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

function isSha256(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value);
}

function isValidCalendarDate(year, month, day) {
  if (month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day <= days[month - 1];
}

function parseDate(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_PATTERN.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  return isValidCalendarDate(...parts) ? parts : null;
}

function parseDateTime(value) {
  if (typeof value !== 'string') return null;
  const match = DATETIME_PATTERN.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  if (!isValidCalendarDate(year, month, day)
      || hour > 23 || minute > 59 || second > 59) return null;
  return { year, month, day, hour, minute, second, fraction: match[7] || '' };
}

function isValidDate(value) {
  return parseDate(value) !== null;
}

function isValidDateTime(value) {
  return parseDateTime(value) !== null;
}

function compareDateTimes(left, right) {
  const a = parseDateTime(left);
  const b = parseDateTime(right);
  if (!a || !b) return null;
  for (const field of ['year', 'month', 'day', 'hour', 'minute', 'second']) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  const width = Math.max(a.fraction.length, b.fraction.length);
  const aFraction = a.fraction.padEnd(width, '0');
  const bFraction = b.fraction.padEnd(width, '0');
  if (aFraction === bFraction) return 0;
  return aFraction < bFraction ? -1 : 1;
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    )).join(',')}}`;
  }
  return JSON.stringify(value);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

module.exports = {
  canonicalJson,
  compareDateTimes,
  hasExactFields,
  hasOnlyFields,
  isCanonicalUuid,
  isNonEmptyString,
  isPlainObject,
  isSha256,
  isValidDate,
  isValidDateTime,
  sha256,
};
