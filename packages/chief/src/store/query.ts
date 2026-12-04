import { existsSync, realpathSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chiefRoot, dbPath } from "../paths.ts";

/** How many rows a query returns. The rest is counted and not sent. */
const MAX_ROWS = 200;
const MAX_CELL = 500;
const MAX_SQL = 10_000;

/** PRAGMAs that only describe the database. Anything that changes a setting is refused. */
const READ_PRAGMA = new Set([
  "table_list", "table_info", "table_xinfo", "database_list", "index_list", "index_info",
  "foreign_key_list", "function_list", "module_list", "collation_list", "compile_options",
]);

export class QueryError extends Error {}

export interface QueryResult {
  database: string;
  columns: string[];
  rows: Record<string, string | null>[];
  truncated: boolean;
}

const under = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

/** Both spellings of Chief's directory (`/var` is `/private/var` on macOS). */
function chiefRoots(): string[] {
  const given = chiefRoot();
  let real = given;
  try { real = realpathSync(given); } catch { /* not there yet */ }
  return [...new Set([given, real])];
}

/** A database file inside Chief's directory, or the default `chief.db`. */
export function resolveChiefDatabase(database?: string): string {
  const roots = chiefRoots();
  const given = database?.trim() ? resolve(database.trim()) : dbPath();
  let real = given;
  try { real = realpathSync(given); } catch { real = given; }
  if (!roots.some((r) => under(real, r))) throw new QueryError(`${given} is outside Chief's directory. A query may only read a database there (${roots[0]}).`);
  if (!existsSync(real)) throw new QueryError(`${given}: no such database`);
  if (!statSync(real).isFile()) throw new QueryError(`${given}: not a file`);
  return real;
}

/**
 * One read against a database in Chief's directory. The connection is opened read-only, and the statement is
 * checked first: SELECT, WITH, EXPLAIN, or a describing PRAGMA, and nothing that attaches another file.
 */
export function queryReadonly(sql: string, database?: string): QueryResult {
  const statement = oneRead(sql);
  const path = resolveChiefDatabase(database);
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    const st = db.prepare(statement);
    const columns = st.columns().map((c) => String(c.name));
    const rows: Record<string, string | null>[] = [];
    let truncated = false;
    for (const row of st.iterate()) {
      if (rows.length === MAX_ROWS) { truncated = true; break; }
      const out: Record<string, string | null> = {};
      for (const key of Object.keys(row)) out[key] = cell(row[key]);
      rows.push(out);
    }
    return { database: path, columns, rows, truncated };
  } catch (e) {
    if (e instanceof QueryError) throw e;
    throw new QueryError(e instanceof Error ? e.message : String(e));
  } finally {
    db.close();
  }
}

function cell(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array) return `<${v.byteLength} bytes>`;
  const s = typeof v === "string" ? v : String(v);
  return s.length > MAX_CELL ? `${s.slice(0, MAX_CELL)}…` : s;
}

/** A single read statement, quotes and line comments respected, or a reason it is not one. */
function oneRead(sql: string): string {
  const trimmed = sql.trim();
  if (!trimmed) throw new QueryError("the query is empty");
  if (trimmed.length > MAX_SQL) throw new QueryError(`the query is longer than ${MAX_SQL} characters`);
  let body = "";
  let quote: "'" | "\"" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (quote) {
      body += c;
      if (c === quote) {
        if (trimmed[i + 1] === quote) { body += trimmed[++i]; continue; }
        quote = null;
      }
      continue;
    }
    if (c === "'" || c === "\"") { quote = c; body += c; continue; }
    if (c === "-" && trimmed[i + 1] === "-") { while (i < trimmed.length && trimmed[i] !== "\n") i++; continue; }
    if (c === ";") {
      if (trimmed.slice(i + 1).trim()) throw new QueryError("one statement only");
      break;
    }
    body += c;
  }
  if (quote) throw new QueryError("the query has an unclosed quote");
  body = body.trim();
  const head = /^(select|with|explain|pragma)\b/i.exec(body);
  if (!head) throw new QueryError("only a read is allowed: SELECT, WITH, EXPLAIN, or a read-only PRAGMA");
  if (/\b(attach|detach|load_extension)\b/i.test(body)) throw new QueryError("that statement is not a read");
  if (head[1].toLowerCase() === "pragma") {
    if (/=/.test(body)) throw new QueryError("a PRAGMA that changes a setting is not a read");
    const name = /^pragma\s+([a-z_]+)/i.exec(body)?.[1]?.toLowerCase();
    if (!name || !READ_PRAGMA.has(name)) throw new QueryError(`PRAGMA ${name ?? "?"} is not a read`);
  }
  return body;
}
