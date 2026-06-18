'use strict';

/**
 * Devcortex structured error hierarchy.
 *
 * All devcortex errors extend DevcortexError and carry:
 *   - code:     machine-readable error code (e.g. 'STATE_CORRUPT')
 *   - recovery: actionable hint telling the user how to fix it
 *   - context:  optional metadata for debugging
 *
 * Two subclasses split severity:
 *   - RecoverableError: the user can fix this (bad input, missing file, etc.)
 *   - FatalError: unrecoverable (state corruption, blocked regression, etc.)
 */

// ── Error codes ──────────────────────────────────────────────────────────────

const ERROR_CODES = {
  // State errors
  STATE_CORRUPT:          'STATE_CORRUPT',
  STATE_REGRESSION:       'STATE_REGRESSION',
  STATE_MISSING:          'STATE_MISSING',
  STATE_PARSE_FAILED:     'STATE_PARSE_FAILED',
  STATE_WRITE_FAILED:     'STATE_WRITE_FAILED',
  STATE_MIGRATION_FAILED: 'STATE_MIGRATION_FAILED',

  // Phase errors
  PHASE_NOT_FOUND:        'PHASE_NOT_FOUND',
  PHASE_ORDER_VIOLATION:  'PHASE_ORDER_VIOLATION',
  PHASE_INVALID_STATUS:   'PHASE_INVALID_STATUS',
  PHASE_DIR_MISSING:      'PHASE_DIR_MISSING',

  // Pipeline errors
  PIPELINE_GATE_FAILED:   'PIPELINE_GATE_FAILED',
  PIPELINE_SKIP_BLOCKED:  'PIPELINE_SKIP_BLOCKED',

  // Config errors
  CONFIG_PARSE_FAILED:    'CONFIG_PARSE_FAILED',
  CONFIG_INVALID:         'CONFIG_INVALID',

  // File I/O errors
  FILE_READ_FAILED:       'FILE_READ_FAILED',
  FILE_WRITE_FAILED:      'FILE_WRITE_FAILED',
  FILE_NOT_FOUND:         'FILE_NOT_FOUND',
  FILE_PARSE_FAILED:      'FILE_PARSE_FAILED',

  // Session errors
  SESSION_NOT_FOUND:      'SESSION_NOT_FOUND',
  SESSION_CORRUPT:        'SESSION_CORRUPT',

  // Lock errors
  LOCK_HELD:              'LOCK_HELD',
  LOCK_STALE:             'LOCK_STALE',

  // Command errors
  COMMAND_INVALID_ARGS:   'COMMAND_INVALID_ARGS',
  COMMAND_PRECONDITION:   'COMMAND_PRECONDITION',

  // Budget errors
  BUDGET_EXCEEDED:        'BUDGET_EXCEEDED',

  // Git errors
  GIT_FAILED:             'GIT_FAILED',

  // Generic
  UNKNOWN:                'UNKNOWN',
};

// ── Recovery hints registry ──────────────────────────────────────────────────

const RECOVERY_HINTS = {
  [ERROR_CODES.STATE_CORRUPT]:
    'Run: devcortex health --fix   to repair state',
  [ERROR_CODES.STATE_REGRESSION]:
    'Use --force flag to override, or run: devcortex recover',
  [ERROR_CODES.STATE_MISSING]:
    'Run: devcortex init   to initialize a new project',
  [ERROR_CODES.STATE_PARSE_FAILED]:
    'Run: devcortex health --fix   to diagnose and repair devcortex.json',
  [ERROR_CODES.STATE_WRITE_FAILED]:
    'Check disk space and file permissions on .devcortex/ directory',
  [ERROR_CODES.STATE_MIGRATION_FAILED]:
    'Restore from backup: cp .devcortex/devcortex.json.backup .devcortex/devcortex.json',
  [ERROR_CODES.PHASE_NOT_FOUND]:
    'Run: devcortex progress   to see available phases',
  [ERROR_CODES.PHASE_ORDER_VIOLATION]:
    'Complete earlier phases first, or use --force to skip order validation',
  [ERROR_CODES.PHASE_INVALID_STATUS]:
    'Run: devcortex health   to validate phase statuses',
  [ERROR_CODES.PHASE_DIR_MISSING]:
    'Run: devcortex plan   to create phase directory structure',
  [ERROR_CODES.PIPELINE_GATE_FAILED]:
    'Follow the pipeline gate instruction, or use --force to bypass',
  [ERROR_CODES.PIPELINE_SKIP_BLOCKED]:
    'Use --force flag to skip this pipeline gate, or complete the required step first',
  [ERROR_CODES.CONFIG_PARSE_FAILED]:
    'Run: devcortex config --reset   to restore default configuration',
  [ERROR_CODES.CONFIG_INVALID]:
    'Run: devcortex config   to see current configuration and valid options',
  [ERROR_CODES.FILE_READ_FAILED]:
    'Check file exists and has read permissions',
  [ERROR_CODES.FILE_WRITE_FAILED]:
    'Check disk space and write permissions',
  [ERROR_CODES.FILE_NOT_FOUND]:
    'Verify the file path and check the .devcortex/ directory structure',
  [ERROR_CODES.FILE_PARSE_FAILED]:
    'Check the file for valid JSON/YAML/Markdown syntax',
  [ERROR_CODES.SESSION_NOT_FOUND]:
    'Run: devcortex pause   to create a session snapshot first',
  [ERROR_CODES.SESSION_CORRUPT]:
    'Run: devcortex health --fix   to repair session data',
  [ERROR_CODES.LOCK_HELD]:
    'Another devcortex process may be running. Wait or run: devcortex health --fix',
  [ERROR_CODES.LOCK_STALE]:
    'Run: devcortex health --fix   to clean up stale lock',
  [ERROR_CODES.COMMAND_INVALID_ARGS]:
    'Run: devcortex <command> --help   for usage information',
  [ERROR_CODES.COMMAND_PRECONDITION]:
    'Check prerequisites for this command',
  [ERROR_CODES.BUDGET_EXCEEDED]:
    'Increase budget with: devcortex config budget.ceiling_usd <amount>',
  [ERROR_CODES.GIT_FAILED]:
    'Ensure you are in a git repository and git is installed',
  [ERROR_CODES.UNKNOWN]:
    'Run: devcortex health   to diagnose the issue',
};

// ── Error classes ────────────────────────────────────────────────────────────

class DevcortexError extends Error {
  /**
   * @param {string} message - Human-readable error message
   * @param {object} opts
   * @param {string} opts.code     - Error code from ERROR_CODES
   * @param {string} [opts.recovery] - Recovery hint (auto-populated from registry if omitted)
   * @param {object} [opts.context]  - Additional debugging context
   */
  constructor(message, { code = ERROR_CODES.UNKNOWN, recovery, context } = {}) {
    super(message);
    this.name = 'DevcortexError';
    this.code = code;
    this.recovery = recovery || RECOVERY_HINTS[code] || RECOVERY_HINTS[ERROR_CODES.UNKNOWN];
    this.context = context || {};
  }

  /**
   * Return the standard error response envelope for CLI output.
   * @returns {{ action: string, code: string, error: string, recovery: string, context: object }}
   */
  toEnvelope() {
    return {
      action: 'error',
      code: this.code,
      error: this.message,
      recovery: this.recovery,
      context: this.context,
    };
  }

  /**
   * Format for stderr display with recovery hint.
   * @returns {string}
   */
  toUserMessage() {
    return `${this.message}\n  Recovery: ${this.recovery}`;
  }
}

class RecoverableError extends DevcortexError {
  constructor(message, opts = {}) {
    super(message, opts);
    this.name = 'RecoverableError';
  }
}

class FatalError extends DevcortexError {
  constructor(message, opts = {}) {
    super(message, opts);
    this.name = 'FatalError';
  }
}

// ── Helper: wrap catch blocks ────────────────────────────────────────────────

/**
 * Handle an error in a catch block with proper logging and optional re-throw.
 * Use this to replace empty catch {} blocks.
 *
 * @param {Error} err - The caught error
 * @param {string} code - Error code from ERROR_CODES
 * @param {string} operationDesc - What was being attempted (e.g. "reading devcortex.json")
 * @param {object} [opts]
 * @param {boolean} [opts.fatal=false] - If true, re-throws as FatalError
 * @param {boolean} [opts.silent=false] - If true, logs to stderr but doesn't throw
 * @param {object}  [opts.context] - Additional context
 * @returns {null} Always returns null for easy `catch(e) { return handleError(e, ...) }` patterns
 */
function handleError(err, code, operationDesc, opts = {}) {
  const { fatal = false, silent = false, context = {} } = opts;
  const recovery = RECOVERY_HINTS[code] || RECOVERY_HINTS[ERROR_CODES.UNKNOWN];

  if (fatal) {
    throw new FatalError(`Failed ${operationDesc}: ${err.message}`, {
      code,
      recovery,
      context: { ...context, originalError: err.message },
    });
  }

  if (!silent) {
    process.stderr.write(`[devcortex] ${operationDesc}: ${err.message}. ${recovery}\n`);
  }

  return null;
}

/**
 * Format a DevcortexError (or plain Error) for CLI output via core.output().
 * Returns the standard envelope if it's a DevcortexError, wraps plain errors.
 *
 * @param {Error} err
 * @param {string} [fallbackCode] - Code to use if err is not a DevcortexError
 * @returns {{ action: string, code: string, error: string, recovery: string, context: object }}
 */
function toErrorEnvelope(err, fallbackCode = ERROR_CODES.UNKNOWN) {
  if (err instanceof DevcortexError) {
    return err.toEnvelope();
  }
  return {
    action: 'error',
    code: fallbackCode,
    error: err.message || String(err),
    recovery: RECOVERY_HINTS[fallbackCode] || RECOVERY_HINTS[ERROR_CODES.UNKNOWN],
    context: {},
  };
}

module.exports = {
  DevcortexError,
  RecoverableError,
  FatalError,
  ERROR_CODES,
  RECOVERY_HINTS,
  handleError,
  toErrorEnvelope,
};
