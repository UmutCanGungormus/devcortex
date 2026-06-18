'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { RecoverableError, ERROR_CODES } = require('./errors.cjs');

/**
 * Atomic write: write to temp file, then rename.
 * Prevents corruption on crash.
 * @param {string} filePath - Target file path
 * @param {string} content - Content to write
 */
function atomicWriteSync(filePath, content) {
  const dir = path.dirname(filePath);
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmpPath); } catch { /* cleanup: temp file may not exist */ }
    throw new RecoverableError(`Failed to write ${path.basename(filePath)}: ${err.message}`, {
      code: ERROR_CODES.FILE_WRITE_FAILED,
      context: { path: filePath },
    });
  }
}

/**
 * Read and parse a JSON file with error context.
 * @param {string} filePath - Path to JSON file
 * @param {object} [opts]
 * @param {*} [opts.fallback=null] - Value to return if file doesn't exist
 * @param {boolean} [opts.required=false] - If true, throws when file not found
 * @returns {*} Parsed JSON data or fallback
 */
function readJSON(filePath, opts = {}) {
  const { fallback = null, required = false } = opts;

  if (!fs.existsSync(filePath)) {
    if (required) {
      throw new RecoverableError(`Required file not found: ${path.basename(filePath)}`, {
        code: ERROR_CODES.FILE_NOT_FOUND,
        context: { path: filePath },
      });
    }
    return fallback;
  }

  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new RecoverableError(`Failed to parse ${path.basename(filePath)}: ${err.message}`, {
      code: ERROR_CODES.FILE_PARSE_FAILED,
      context: { path: filePath },
    });
  }
}

/**
 * Write JSON data to a file atomically with optional backup.
 * @param {string} filePath - Target file path
 * @param {*} data - Data to serialize
 * @param {object} [opts]
 * @param {boolean} [opts.backup=false] - Create .backup before overwriting
 * @param {number} [opts.indent=2] - JSON indentation
 */
function writeJSON(filePath, data, opts = {}) {
  const { backup = false, indent = 2 } = opts;

  if (backup && fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, filePath + '.backup');
    } catch (err) {
      process.stderr.write(`[devcortex] Warning: backup failed for ${path.basename(filePath)}: ${err.message}\n`);
    }
  }

  atomicWriteSync(filePath, JSON.stringify(data, null, indent));
}

/**
 * Read a text file with error context.
 * @param {string} filePath
 * @param {object} [opts]
 * @param {string} [opts.fallback=''] - Value if file doesn't exist
 * @param {boolean} [opts.required=false]
 * @returns {string}
 */
function readText(filePath, opts = {}) {
  const { fallback = '', required = false } = opts;

  if (!fs.existsSync(filePath)) {
    if (required) {
      throw new RecoverableError(`Required file not found: ${path.basename(filePath)}`, {
        code: ERROR_CODES.FILE_NOT_FOUND,
        context: { path: filePath },
      });
    }
    return fallback;
  }

  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new RecoverableError(`Failed to read ${path.basename(filePath)}: ${err.message}`, {
      code: ERROR_CODES.FILE_READ_FAILED,
      context: { path: filePath },
    });
  }
}

/**
 * Ensure a directory exists, creating it recursively if needed.
 * @param {string} dirPath
 */
function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

module.exports = { atomicWriteSync, readJSON, writeJSON, readText, ensureDir };
