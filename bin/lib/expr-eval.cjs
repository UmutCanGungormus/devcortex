'use strict';

// Safe expression evaluator for pipeline branch/filter conditions.
//
// SECURITY: this NEVER uses eval / Function / require / any dynamic code path.
// It is a hand-written tokenizer + recursive-descent parser + tree-walking
// evaluator over a tiny, fixed grammar. Anything outside the grammar is a
// parse error. The only data it touches is the caller-supplied `item` object,
// and even there prototype-polluting keys (__proto__, prototype, constructor)
// are refused during field resolution.
//
// Grammar (lowest → highest precedence):
//   or      := and ( '||' and )*
//   and     := unary ( '&&' unary )*
//   unary   := '!' unary | comparison
//   comparison := primary ( ('=='|'!='|'>'|'>='|'<'|'<=') primary
//                          | 'in' array )?
//   primary := '(' or ')' | array | number | string | boolean | field
//   array   := '[' ( primary (',' primary)* )? ']'
//   field   := ident ( '.' ident )*        (resolved against `item`)
//   boolean := 'true' | 'false'
//
// ERROR CONTRACT (one clean contract, documented here):
//   • evalExpr(expr, item) -> boolean. It coerces the evaluated result to a
//     boolean (truthiness). On ANY tokenize/parse/eval failure it throws an
//     ExprError (instanceof Error, name === 'ExprError'). Callers that want to
//     treat malformed conditions as "false" should catch ExprError.
//   • tryEval(expr, item) -> { ok, value, error } is the non-throwing
//     convenience wrapper: ok=true/value=boolean on success, or
//     ok=false/error=message (value=false) on failure. It never throws.

class ExprError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExprError';
  }
}

const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

// ---------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------

const TWO_CHAR_OPS = { '==': 'op', '!=': 'op', '>=': 'op', '<=': 'op', '&&': 'and', '||': 'or' };

/**
 * @param {string} src
 * @returns {Array<{type:string, value:*}>}
 */
function tokenize(src) {
  const tokens = [];
  let i = 0;
  const n = src.length;

  const isIdentStart = (c) => /[A-Za-z_$]/.test(c);
  const isIdentPart = (c) => /[A-Za-z0-9_$]/.test(c);
  const isDigit = (c) => c >= '0' && c <= '9';

  // A '-' begins a number literal only in "prefix position" (start, or after an
  // operator / '(' / '[' / ',' ). Otherwise it is unsupported (we have no
  // arithmetic) and will surface as an "unexpected character".
  const prefixPos = () => {
    if (tokens.length === 0) return true;
    const t = tokens[tokens.length - 1].type;
    return t === 'op' || t === 'and' || t === 'or' || t === 'not' ||
      t === 'lparen' || t === 'lbrack' || t === 'comma' || t === 'in';
  };

  while (i < n) {
    const c = src[i];

    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }

    // Two-char operators first.
    const two = src.slice(i, i + 2);
    if (TWO_CHAR_OPS[two]) {
      tokens.push({ type: TWO_CHAR_OPS[two], value: two });
      i += 2;
      continue;
    }

    if (c === '>' || c === '<') { tokens.push({ type: 'op', value: c }); i++; continue; }
    if (c === '!') { tokens.push({ type: 'not', value: '!' }); i++; continue; }
    if (c === '(') { tokens.push({ type: 'lparen', value: c }); i++; continue; }
    if (c === ')') { tokens.push({ type: 'rparen', value: c }); i++; continue; }
    if (c === '[') { tokens.push({ type: 'lbrack', value: c }); i++; continue; }
    if (c === ']') { tokens.push({ type: 'rbrack', value: c }); i++; continue; }
    if (c === ',') { tokens.push({ type: 'comma', value: c }); i++; continue; }

    // String literal (single or double quoted, minimal escapes).
    if (c === '"' || c === "'") {
      const quote = c;
      i++;
      let str = '';
      let closed = false;
      while (i < n) {
        const ch = src[i];
        if (ch === '\\' && i + 1 < n) { str += src[i + 1]; i += 2; continue; }
        if (ch === quote) { closed = true; i++; break; }
        str += ch; i++;
      }
      if (!closed) throw new ExprError('unterminated string literal');
      tokens.push({ type: 'string', value: str });
      continue;
    }

    // Number literal (optional leading '-' in prefix position).
    if (isDigit(c) || (c === '-' && prefixPos() && isDigit(src[i + 1]))) {
      let num = '';
      if (c === '-') { num = '-'; i++; }
      while (i < n && (isDigit(src[i]) || src[i] === '.')) { num += src[i]; i++; }
      const val = Number(num);
      if (Number.isNaN(val)) throw new ExprError(`invalid number literal: ${num}`);
      tokens.push({ type: 'number', value: val });
      continue;
    }

    // Identifier / keyword.
    if (isIdentStart(c)) {
      let id = '';
      while (i < n && isIdentPart(src[i])) { id += src[i]; i++; }
      if (id === 'true') tokens.push({ type: 'boolean', value: true });
      else if (id === 'false') tokens.push({ type: 'boolean', value: false });
      else if (id === 'in') tokens.push({ type: 'in', value: 'in' });
      else tokens.push({ type: 'ident', value: id });
      continue;
    }

    if (c === '.') { tokens.push({ type: 'dot', value: '.' }); i++; continue; }

    throw new ExprError(`unexpected character '${c}' at position ${i}`);
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Parser (recursive descent) → AST
// ---------------------------------------------------------------------------

function parse(tokens) {
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const expect = (type) => {
    const t = tokens[pos];
    if (!t || t.type !== type) throw new ExprError(`expected ${type} but got ${t ? t.type : 'end of input'}`);
    return tokens[pos++];
  };

  function parseOr() {
    let left = parseAnd();
    while (peek() && peek().type === 'or') { next(); left = { t: 'or', l: left, r: parseAnd() }; }
    return left;
  }

  function parseAnd() {
    let left = parseUnary();
    while (peek() && peek().type === 'and') { next(); left = { t: 'and', l: left, r: parseUnary() }; }
    return left;
  }

  function parseUnary() {
    if (peek() && peek().type === 'not') { next(); return { t: 'not', e: parseUnary() }; }
    return parseComparison();
  }

  function parseComparison() {
    const left = parsePrimary();
    const t = peek();
    if (t && t.type === 'op') { next(); return { t: 'cmp', op: t.value, l: left, r: parsePrimary() }; }
    if (t && t.type === 'in') { next(); return { t: 'in', l: left, arr: parseArray() }; }
    return left;
  }

  function parseArray() {
    expect('lbrack');
    const items = [];
    if (peek() && peek().type !== 'rbrack') {
      items.push(parsePrimary());
      while (peek() && peek().type === 'comma') { next(); items.push(parsePrimary()); }
    }
    expect('rbrack');
    return { t: 'arr', items };
  }

  function parsePrimary() {
    const t = peek();
    if (!t) throw new ExprError('unexpected end of input');
    if (t.type === 'lparen') { next(); const e = parseOr(); expect('rparen'); return e; }
    if (t.type === 'lbrack') return parseArray();
    if (t.type === 'number' || t.type === 'string' || t.type === 'boolean') { next(); return { t: 'lit', v: t.value }; }
    if (t.type === 'ident') return parseField();
    throw new ExprError(`unexpected token '${t.value}'`);
  }

  function parseField() {
    const path = [expect('ident').value];
    while (peek() && peek().type === 'dot') { next(); path.push(expect('ident').value); }
    return { t: 'field', path };
  }

  const ast = parseOr();
  if (pos < tokens.length) throw new ExprError(`unexpected trailing token '${tokens[pos].value}'`);
  return ast;
}

// ---------------------------------------------------------------------------
// Evaluator
// ---------------------------------------------------------------------------

function resolveField(item, path) {
  let cur = item;
  for (const key of path) {
    if (BLOCKED_KEYS.has(key)) throw new ExprError(`refused to access unsafe key '${key}'`);
    if (cur == null) return undefined;
    if (typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

function evalNode(node, item) {
  switch (node.t) {
    case 'lit': return node.v;
    case 'field': return resolveField(item, node.path);
    case 'arr': return node.items.map((n) => evalNode(n, item));
    case 'not': return !truthy(evalNode(node.e, item));
    case 'and': return truthy(evalNode(node.l, item)) && truthy(evalNode(node.r, item));
    case 'or': return truthy(evalNode(node.l, item)) || truthy(evalNode(node.r, item));
    case 'in': {
      const l = evalNode(node.l, item);
      const arr = evalNode(node.arr, item);
      return Array.isArray(arr) && arr.some((x) => looseEq(l, x));
    }
    case 'cmp': {
      const l = evalNode(node.l, item);
      const r = evalNode(node.r, item);
      switch (node.op) {
        case '==': return looseEq(l, r);
        case '!=': return !looseEq(l, r);
        case '>': return l > r;
        case '>=': return l >= r;
        case '<': return l < r;
        case '<=': return l <= r;
        default: throw new ExprError(`unknown operator '${node.op}'`);
      }
    }
    default: throw new ExprError(`unknown node type '${node.t}'`);
  }
}

function truthy(v) { return !!v; }

// Loose equality that keeps number/string comparisons intuitive without JS's
// riskier coercions (null/undefined only equal each other).
function looseEq(a, b) {
  if (a == null || b == null) return (a == null) && (b == null);
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
}

/**
 * Safely evaluate an expression against an item's fields.
 * @param {string} exprString
 * @param {object} item
 * @returns {boolean}
 * @throws {ExprError} on any tokenize/parse/eval failure
 */
function evalExpr(exprString, item) {
  if (typeof exprString !== 'string' || exprString.trim() === '') {
    throw new ExprError('expression must be a non-empty string');
  }
  const ast = parse(tokenize(exprString));
  return truthy(evalNode(ast, item || {}));
}

/**
 * Non-throwing wrapper.
 * @param {string} exprString
 * @param {object} item
 * @returns {{ok:boolean, value:boolean, error:(string|null)}}
 */
function tryEval(exprString, item) {
  try {
    return { ok: true, value: evalExpr(exprString, item), error: null };
  } catch (e) {
    return { ok: false, value: false, error: e && e.message ? e.message : String(e) };
  }
}

module.exports = { evalExpr, tryEval, ExprError };
