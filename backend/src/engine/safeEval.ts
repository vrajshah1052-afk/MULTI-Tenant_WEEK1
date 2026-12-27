import jsonLogic from "json-logic-js";

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Safe dot-path lookup refusing prototype-chain traversal.
 */
export function safeGetPath(
  root: Record<string, unknown>,
  pathExpr: string
): unknown {
  const parts = pathExpr.trim().split(".").filter(Boolean);
  let curr: unknown = root;
  for (const part of parts) {
    if (FORBIDDEN_KEYS.has(part)) return undefined;
    if (curr === null || typeof curr !== "object") return undefined;
    curr = (curr as Record<string, unknown>)[part];
  }
  return curr;
}

/**
 * Interpolates {{path.to.value}} placeholders against context safely (no eval/Function).
 */
export function resolveTemplateString(
  template: string,
  context: Record<string, unknown>
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, path: string) => {
    const val = safeGetPath(context, path);
    if (val === undefined || val === null) return "";
    if (typeof val === "object") return JSON.stringify(val);
    return String(val);
  });
}

export function resolveTemplateObject(
  value: unknown,
  context: Record<string, unknown>
): unknown {
  if (typeof value === "string") {
    const fullMatch = /^\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}$/.exec(value.trim());
    if (fullMatch) {
      const resolved = safeGetPath(context, fullMatch[1]);
      return resolved !== undefined ? resolved : null;
    }
    return resolveTemplateString(value, context);
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateObject(item, context));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      out[k] = resolveTemplateObject(v, context);
    }
    return out;
  }
  return value;
}

// ─── Safe Recursive-Descent Expression Evaluator (ZERO eval/Function) ───
type Token =
  | { kind: "op"; value: "||" | "&&" | "!" | "===" | "!==" | "==" | "!=" | ">=" | "<=" | ">" | "<" }
  | { kind: "paren"; value: "(" | ")" }
  | { kind: "bool"; value: boolean }
  | { kind: "null" }
  | { kind: "number"; value: number }
  | { kind: "string"; value: string }
  | { kind: "ident"; value: string };

function tokenize(expr: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    const three = expr.slice(i, i + 3);
    if (three === "===" || three === "!==") {
      tokens.push({ kind: "op", value: three });
      i += 3;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (two === "||" || two === "&&" || two === "==" || two === "!=" || two === ">=" || two === "<=") {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if (ch === ">" || ch === "<" || ch === "!") {
      tokens.push({ kind: "op", value: ch });
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ kind: "paren", value: ch });
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let str = "";
      while (i < expr.length && expr[i] !== quote) {
        if (expr[i] === "\\" && i + 1 < expr.length) {
          i++;
        }
        str += expr[i++];
      }
      if (i >= expr.length) {
        throw new Error(`Unterminated string literal in expression: ${expr}`);
      }
      i++; // skip closing quote
      tokens.push({ kind: "string", value: str });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "-" && /[0-9]/.test(expr[i + 1] ?? ""))) {
      let numStr = ch;
      i++;
      while (i < expr.length && /[0-9.]/.test(expr[i])) {
        numStr += expr[i++];
      }
      tokens.push({ kind: "number", value: Number(numStr) });
      continue;
    }
    if (/[a-zA-Z_$]/.test(ch)) {
      let id = ch;
      i++;
      while (i < expr.length && /[a-zA-Z0-9_$.-]/.test(expr[i])) {
        id += expr[i++];
      }
      if (id === "true") tokens.push({ kind: "bool", value: true });
      else if (id === "false") tokens.push({ kind: "bool", value: false });
      else if (id === "null") tokens.push({ kind: "null" });
      else tokens.push({ kind: "ident", value: id });
      continue;
    }
    throw new Error(`Unsupported character "${ch}" in condition expression.`);
  }
  return tokens;
}

function evalSimpleExpression(
  expr: string,
  data: Record<string, unknown>
): unknown {
  const tokens = tokenize(expr);
  let pos = 0;

  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  function parseOr(): unknown {
    let left = parseAnd();
    while (true) {
      const t = peek();
      if (!t || t.kind !== "op" || t.value !== "||") break;
      consume();
      const right = parseAnd();
      left = Boolean(left) || Boolean(right);
    }
    return left;
  }

  function parseAnd(): unknown {
    let left = parseNot();
    while (true) {
      const t = peek();
      if (!t || t.kind !== "op" || t.value !== "&&") break;
      consume();
      const right = parseNot();
      left = Boolean(left) && Boolean(right);
    }
    return left;
  }

  function parseNot(): unknown {
    const t = peek();
    if (t && t.kind === "op" && t.value === "!") {
      consume();
      return !parseNot();
    }
    return parseComparison();
  }

  function parseComparison(): unknown {
    const left = parsePrimary();
    const t = peek();
    if (
      t?.kind === "op" &&
      ["===", "!==", "==", "!=", ">=", "<=", ">", "<"].includes(t.value)
    ) {
      consume();
      const right = parsePrimary();
      switch (t.value) {
        case "===":
          return left === right;
        case "!==":
          return left !== right;
        case "==":
          return left == right;
        case "!=":
          return left != right;
        case ">=":
          return Number(left) >= Number(right);
        case "<=":
          return Number(left) <= Number(right);
        case ">":
          return Number(left) > Number(right);
        case "<":
          return Number(left) < Number(right);
      }
    }
    return left;
  }

  function parsePrimary(): unknown {
    const t = consume();
    if (!t) throw new Error("Unexpected end of expression.");
    if (t.kind === "bool") return t.value;
    if (t.kind === "null") return null;
    if (t.kind === "number") return t.value;
    if (t.kind === "string") return t.value;
    if (t.kind === "ident") return safeGetPath(data, t.value);
    if (t.kind === "paren" && t.value === "(") {
      const val = parseOr();
      const close = consume();
      if (!close || close.kind !== "paren" || close.value !== ")") {
        throw new Error("Expected closing parenthesis in expression.");
      }
      return val;
    }
    throw new Error(`Unexpected token in expression: ${JSON.stringify(t)}`);
  }

  const result = parseOr();
  if (pos < tokens.length) {
    throw new Error(`Unexpected trailing tokens in expression: ${expr}`);
  }
  return result;
}

/**
 * Safely evaluates a condition expression against workflow execution context.
 * Accepts either a JSON Logic rule (JSON string starting with '{') or our safe comparison DSL.
 * NEVER uses eval() or new Function().
 */
export function evaluateConditionSafe(
  expression: string,
  context: Record<string, unknown>
): boolean {
  const trimmed = expression.trim();
  if (!trimmed) return false;

  if (trimmed.startsWith("{")) {
    const rule = JSON.parse(trimmed);
    return Boolean(jsonLogic.apply(rule, context));
  }
  return Boolean(evalSimpleExpression(trimmed, context));
}
