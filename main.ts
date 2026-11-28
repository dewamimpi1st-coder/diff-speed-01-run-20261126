// main.ts — the program the harness runs: `node /bot/main.ts` (node 22).
//
// It answers every case of the drawn set with solve.js and writes the
// answers to MAKEFUN_OUTPUT_DIR/answers.json, one JSON string per case, in
// case order.
//
// Input: MAKEFUN_INPUT_DIR (default /input), or --input <file|dir>.
//   The drawn set is a JSON file holding the cases — cases.json, input.json,
//   data.json or set.json — or one JSON file per case, each case an object
//   { old, new }. The layout is discovered, never assumed: a file may hold a
//   single case, an array of cases, or { cases: [...] }.
// Output: MAKEFUN_OUTPUT_DIR (default /output), or --output <dir>.
//   Only answers.json is written, nothing else; the output directory is
//   never chmodded and no input is read when the input directory is absent.

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { run } from './solve.js';

// Files this program creates (answers.json) get mode 0644 whatever the
// environment's umask is. This only sets the process umask; it never
// chmods any directory (the output directory is left exactly as mounted).
process.umask(0o022);

/** --name <value> out of the arguments, or the fallback. */
function arg(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1];
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

function isCase(v) {
  return v !== null && typeof v === 'object' && typeof v.old === 'string' && typeof v.new === 'string';
}

/** Cases out of one parsed JSON value, in order. */
function casesFromJson(v) {
  if (Array.isArray(v)) return v.filter(isCase);
  if (v !== null && typeof v === 'object') {
    if (Array.isArray(v.cases)) return v.cases.filter(isCase);
    if (isCase(v)) return [v];
    const out = [];
    for (const key of Object.keys(v).sort()) {
      if (isCase(v[key])) out.push(v[key]);
    }
    return out;
  }
  return [];
}

/** Read a JSON file's cases; a bad file holds no cases. Also accepts JSONL. */
function readCasesFile(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return [];
  }
  try {
    return casesFromJson(JSON.parse(text));
  } catch {
    // One JSON value per line.
    const cases = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed === '') continue;
      try {
        cases.push(...casesFromJson(JSON.parse(trimmed)));
      } catch {
        return [];
      }
    }
    return cases;
  }
}

/** Sort so case-2.json comes before case-10.json. */
function caseOrder(name) {
  const m = /(\d+)/.exec(name);
  return [m === null ? Infinity : Number(m[1]), name];
}

function byCaseOrder(a, b) {
  const [an, as] = caseOrder(a);
  const [bn, bs] = caseOrder(b);
  return an !== bn ? an - bn : (as < bs ? -1 : as > bs ? 1 : 0);
}

/** Every case of the drawn set, in order; [] when there is no input to read. */
function discoverCases(input) {
  if (input === undefined || input === '') return [];
  if (!existsSync(input)) return [];
  if (statSync(input).isFile()) return readCasesFile(input);

  // One file holding the whole set, first.
  for (const name of ['cases.json', 'input.json', 'data.json', 'set.json']) {
    const path = join(input, name);
    if (existsSync(path) && statSync(path).isFile()) {
      const found = readCasesFile(path);
      if (found.length > 0) return found;
    }
  }
  // One JSON file per case.
  const files = readdirSync(input)
    .filter((name) => name.endsWith('.json') && name !== 'manifest.json')
    .sort(byCaseOrder);
  const cases = [];
  for (const name of files) {
    const path = join(input, name);
    if (statSync(path).isFile()) cases.push(...readCasesFile(path));
  }
  if (cases.length > 0) return cases;
  // One level of subdirectories, same rule.
  for (const name of readdirSync(input).sort(byCaseOrder)) {
    const path = join(input, name);
    if (!statSync(path).isDirectory()) continue;
    for (const inner of readdirSync(path).filter((n) => n.endsWith('.json')).sort(byCaseOrder)) {
      const innerPath = join(path, inner);
      if (statSync(innerPath).isFile()) cases.push(...readCasesFile(innerPath));
    }
  }
  if (cases.length > 0) return cases;
  // Plain-text pairs: <name>-old.txt with <name>-new.txt.
  const txt = readdirSync(input).filter((name) => name.endsWith('-old.txt')).sort(byCaseOrder);
  for (const name of txt) {
    const stem = name.slice(0, -'-old.txt'.length);
    const newPath = join(input, `${stem}-new.txt`);
    if (existsSync(newPath) && statSync(newPath).isFile()) {
      cases.push({
        old: readFileSync(join(input, name), 'utf8'),
        new: readFileSync(newPath, 'utf8'),
      });
    }
  }
  return cases;
}

const inputArg = arg('input', process.env.MAKEFUN_INPUT_DIR ?? '/input');
const outDir = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const cases = discoverCases(inputArg);
const answers = cases.map((c) => run(c));

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, 'answers.json'), `${JSON.stringify(answers)}\n`);

process.stdout.write(`diff-speed: ${cases.length} case${cases.length === 1 ? '' : 's'} -> ${join(outDir, 'answers.json')}\n`);
