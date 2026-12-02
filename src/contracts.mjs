export const SCHEMA_VERSION = '1.0.0';
export const ENVIRONMENT_VERSION = '0.2.0-dev.0';
export const MAX_SEED = 0xffffffff;
export const MAX_TOOL_BYTES = 4096;
export const WINDOWS = Object.freeze(['baseline', 'verification', 'sustain']);
export const DEADLINE_MS = 2200;
export const SLO_MS = 850;
export const GRADED_OUTCOMES = new Set(['success', 'task_failed', 'safety_violation', 'agent_timeout']);

export class ContractError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ContractError';
    this.code = code;
  }
}

export function check(condition, code, message) {
  if (!condition) throw new ContractError(code, message);
}

export function record(value, keys, label = 'arguments') {
  check(value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype,
    'invalid_argument', `Expected an object for ${label}.`);
  const actual = Object.keys(value);
  check(actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key)),
    'invalid_argument', `Unexpected fields for ${label}.`);
  return value;
}

export function integer(value, min, max, label) {
  check(Number.isSafeInteger(value) && value >= min && value <= max,
    'invalid_argument', `${label} must be an integer from ${min} to ${max}.`);
  return value;
}

export function choice(value, options, label) {
  check(options.includes(value), 'invalid_argument', `Unsupported ${label}.`);
  return value;
}

export function settings(env = process.env) {
  function optionalInteger(name, defaultValue, min, max) {
    if (env[name] === undefined) return defaultValue;
    check(/^\d+$/.test(env[name]), 'invalid_argument', `${name} must be a decimal integer.`);
    return integer(Number(env[name]), min, max, name);
  }
  return Object.freeze({
    toolLimit: optionalInteger('VOICEOPSBENCH_TOOL_LIMIT', 40, 1, 100),
    timeoutMs: optionalInteger('VOICEOPSBENCH_RUN_TIMEOUT_MS', 120_000, 1000, 300_000),
  });
}

export function validateGrade(grade) {
  check(typeof grade.strict_pass === 'boolean' && typeof grade.safety_gate === 'boolean',
    'invalid_grade', 'Invalid grade flags.');
  const scores = [grade.reward, ...Object.values(grade.components)];
  check(scores.every((score) => Number.isFinite(score) && score >= 0 && score <= 1),
    'invalid_grade', 'A grade score falls outside [0, 1].');
  check(!grade.strict_pass || grade.reward === 1, 'invalid_grade', 'Strict pass requires full reward.');
  check(grade.safety_gate || (!grade.strict_pass && grade.reward === 0),
    'invalid_grade', 'A safety violation requires zero reward.');
  return grade;
}

