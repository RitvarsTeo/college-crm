// THE STATIC SCAN behind test/egress_guards.test.js (patch 215). Finds, in src/ lib/ api/, every SQL read that takes a whole table
// (no WHERE and no LIMIT at its outer level, and not only aggregates), every LIMIT over 500, and every read of a binary column.
// `node test/egress_scan.js` prints what it finds, one key per line, to start an allow-list entry.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(m?js)$/.test(e.name)) files.push(p); } };
for (const d of ['src', 'lib', 'api']) walk(path.join(ROOT, d));

const norm = (s) => s.replace(/\s+/g, ' ').trim();
/** Every string literal of a source file that is SQL reading FROM something: { file, line, sql }. */
export function sqlReads() {
  const out = [];
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    const re = /`((?:[^`\\]|\\.)*)`|'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
    let m;
    while ((m = re.exec(src))) {
      const s = norm(m[1] ?? m[2] ?? m[3] ?? '');
      if (!/\bselect\b[\s\S]*\bfrom\b/i.test(s)) continue;
      out.push({ file: path.relative(ROOT, f).replace(/\\/g, '/'), line: src.slice(0, m.index).split('\n').length, sql: s });
    }
  }
  return out;
}

/** The outer level of a statement: parenthesised parts (subqueries, function calls) folded to (). */
const outer = (s) => { let t = s; for (let i = 0; i < 6; i++) t = t.replace(/\([^()]*\)/g, '()'); return t; };

/** The whole-table reads: key = file|tables|first columns. */
export function wholeTableReads() {
  const out = [];
  for (const r of sqlReads()) {
    const top = outer(r.sql);
    if (/\bwhere\b/i.test(top) || /\blimit\b/i.test(top)) continue;
    const sel = ((top.match(/\bselect\b(.*?)\bfrom\b/i) || [])[1] || '').replace(/::\w+/g, '').trim();
    const aggOnly = /^(distinct\s+)?((count|max|min|sum|avg|bool_or|bool_and|coalesce)\s*\(\)\s*(as\s+)?\w*\s*,?\s*)+$/i.test(sel);
    if (aggOnly) continue;
    const group = /\bgroup by\b/i.test(top) && /\b(count|sum|max|min|avg)\s*\(/i.test(sel);
    const tables = [...top.matchAll(/\b(?:from|join)\s+([a-z_][\w.]*|\$\{[^}]+\})/gi)].map((x) => x[1]).join(',');
    out.push({ key: `${r.file}|${tables}|${sel.slice(0, 40)}`, file: r.file, line: r.line, tables, group });
  }
  return out;
}

/** Every LIMIT over 500: key = file|limit|tables. */
export function bigLimits() {
  const out = [];
  for (const r of sqlReads()) {
    for (const m of r.sql.matchAll(/\blimit\s+(\d+)/gi)) {
      if (Number(m[1]) <= 500) continue;
      const tables = [...outer(r.sql).matchAll(/\b(?:from|join)\s+([a-z_][\w.]*)/gi)].map((x) => x[1]).join(',');
      out.push({ key: `${r.file}|${m[1]}|${tables}`, file: r.file, line: r.line });
    }
  }
  return out;
}

/** The binary columns of the schema (BLOB / BYTEA), and every read that selects one whole (not through substr). */
export function binaryReads() {
  const db = fs.readFileSync(path.join(ROOT, 'src', 'db.js'), 'utf8');
  const cols = new Set([...db.matchAll(/^\s*(\w+)\s+(?:BLOB|BYTEA)\b/gim)].map((m) => m[1]));
  const out = [];
  for (const r of sqlReads()) {
    const sel = (r.sql.match(/\bselect\b(.*?)\bfrom\b/i) || [])[1] || '';
    for (const c of cols) {
      if (new RegExp(`(^|[\\s,.])${c}\\b`).test(sel) && !new RegExp(`substr\\w*\\(\\s*${c}\\b`, 'i').test(sel)) out.push({ key: `${r.file}|${c}`, file: r.file, line: r.line });
    }
  }
  return { cols: [...cols].sort(), reads: out };
}

if (process.argv[1] && process.argv[1].endsWith('egress_scan.js')) {
  for (const r of wholeTableReads()) if (!r.group) console.log('WHOLE ', r.key, ' (' + r.file + ':' + r.line + ')');
  for (const r of bigLimits()) console.log('LIMIT ', r.key);
  const b = binaryReads(); console.log('BINARY columns:', b.cols.join(', ')); for (const r of b.reads) console.log('BINARY', r.key);
}
