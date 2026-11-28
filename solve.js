// solve.js — a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns makefun-diff's answer for one case's input { old, new }:
// the patch of the two texts, as one string.
//
// The rule, as specified for this competition:
//  - A text is cut after every \n, the only separator (\r is part of its line);
//    a last line with no \n is a line too. Two lines are equal only when their
//    code units are identical, newline or its absence included.
//  - Edit script: the common prefix of lines is kept, then the common suffix
//    of the lines left; between them Myers's greedy search from the first
//    lines, which keeps on each diagonal the path reaching furthest into the
//    old text and, when a deletion and an insertion reach the same point,
//    takes the deletion's, never moves past either text's end, prunes no edge
//    diagonal, and follows every run of lines equal in both as far as it goes;
//    the first path to reach both ends is the script.
//  - Patch: a line `makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I`,
//    then each hunk's line `@ os ol ns nl` (os one more than the old lines
//    before the hunk, ol the old lines it covers, ns and nl the same in the
//    new text) and one line per line it covers, `=` kept, `-` deleted,
//    `+` inserted; each run of changes lists its deletions before its
//    insertions and shows up to 3 kept lines before and after it; two runs
//    at most 6 kept lines apart share a hunk. A line that ends its text with
//    no newline is written with one and followed by a line `%`. Identical
//    texts are the first line alone.
//  - Every case is answered alone; nothing is cached from one case to the next.
//
// Speed: lines are interned to integer ids once (so the hot Myers loop and
// the snakes compare ints, never strings), the search runs on typed arrays
// with minimal allocation, and the V history is kept flat. For very large
// edit distances the history switches to a checkpointed store so memory
// stays bounded (the search itself is unchanged).

const NEG = -1; // marks a dead diagonal: no valid move reaches it (x >= 0 always)

/** Cut a text into lines after every \n; a last line with no \n is a line too. */
function splitLines(text) {
  const lines = [];
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    lines.push(text.slice(start, idx + 1));
    start = idx + 1;
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

/** Map every distinct line string in the two ranges to a small integer id. */
function intern(oldLines, oStart, oEnd, newLines, nStart, nEnd) {
  const map = new Map();
  const a = new Int32Array(oEnd - oStart);
  const b = new Int32Array(nEnd - nStart);
  let next = 0;
  for (let i = oStart; i < oEnd; i++) {
    const s = oldLines[i];
    let id = map.get(s);
    if (id === undefined) { id = next++; map.set(s, id); }
    a[i - oStart] = id;
  }
  for (let i = nStart; i < nEnd; i++) {
    const s = newLines[i];
    let id = map.get(s);
    if (id === undefined) { id = next++; map.set(s, id); }
    b[i - nStart] = id;
  }
  return { a, b };
}

// ---------------------------------------------------------------------------
// Myers greedy search over the middle region (Int32Array ids a, b).
//
// One level D of the search is an array V of D+1 entries, V[j] holding the
// furthest x reached on diagonal k = 2*j - D. The predecessor level's entry
// for diagonal k-1 (a deletion) is Vprev[j-1] and for diagonal k+1 (an
// insertion) is Vprev[j]. A move is only taken when it stays inside the
// texts: a deletion needs a line of the old text left (x < n), an insertion
// needs a line of the new text left (y < m). When both moves are possible
// the further one wins, and on a tie the deletion does.
// ---------------------------------------------------------------------------

/** Compute level D into Vcur (length D+1) from Vprev (length D, or null at D=0). Returns the j that reaches both ends, or -1. */
function stepLevel(D, Vprev, Vcur, a, b, n, m) {
  for (let j = 0; j <= D; j++) {
    const k = 2 * j - D;
    let x;
    if (D === 0) {
      x = 0;
    } else if (j === 0) {
      // k == -D: only an insertion can reach this diagonal.
      const v = Vprev[0];
      x = (v >= 0 && v - (k + 1) < m) ? v : NEG;
    } else if (j === D) {
      // k == D: only a deletion can reach this diagonal.
      const v = Vprev[D - 1];
      x = (v >= 0 && v < n) ? v + 1 : NEG;
    } else {
      const vDel = Vprev[j - 1];
      const vIns = Vprev[j];
      const delOk = vDel >= 0 && vDel < n;
      const insOk = vIns >= 0 && vIns - (k + 1) < m;
      if (delOk && insOk) {
        const delX = vDel + 1;
        x = vIns > delX ? vIns : delX; // tie: the deletion's
      } else if (delOk) {
        x = vDel + 1;
      } else if (insOk) {
        x = vIns;
      } else {
        x = NEG;
      }
    }
    if (x === NEG) {
      Vcur[j] = NEG;
      continue;
    }
    let y = x - k;
    while (x < n && y < m && a[x] === b[y]) { x++; y++; }
    Vcur[j] = x;
    if (x >= n && x - k >= m) return j;
  }
  return -1;
}

/** Flat V history: level d lives at [d*d, d*d + d]. Grows by doubling. */
class FlatStore {
  constructor() {
    this.buf = new Int32Array(4096);
    this.cap = 4096;
  }
  put(d, v) {
    const need = d * d + d + 1;
    if (need > this.cap) {
      let cap = this.cap;
      while (cap < need) cap *= 2;
      const next = new Int32Array(cap);
      next.set(this.buf);
      this.buf = next;
      this.cap = cap;
    }
    this.buf.set(v, d * d);
  }
  get(d) {
    return this.buf.subarray(d * d, d * d + d + 1);
  }
}

/**
 * V history that starts flat and, once the edit distance grows past
 * FLAT_MAX_D, keeps only checkpoints for the levels after the switch and
 * rebuilds the levels between them on demand, so memory stays bounded.
 * Levels up to the switch stay in the flat history. The search itself is
 * unchanged; a rebuilt level is byte-identical to the original.
 */
class HybridStore {
  constructor(ctx) {
    this.ctx = ctx; // { a, b, n, m }
    this.flat = new FlatStore();
    this.switchD = -1;
    this.checkpoints = new Map();
    this.dFinal = -1;
    this.segStart = -1;
    this.segLevels = null;
  }
  put(d, v) {
    if (this.switchD === -1) {
      this.flat.put(d, v);
      if (d >= FLAT_MAX_D) this.switchD = d;
    } else if ((d - this.switchD) % CHECKPOINT_PERIOD === 0) {
      this.checkpoints.set(d, Int32Array.from(v));
    }
  }
  _rebuild(segStartLevel) {
    const { a, b, n, m } = this.ctx;
    const end = Math.min(segStartLevel + CHECKPOINT_PERIOD - 1, this.dFinal);
    const levels = new Array(end - segStartLevel + 1);
    let vPrev = segStartLevel === this.switchD
      ? this.flat.get(segStartLevel)
      : this.checkpoints.get(segStartLevel);
    levels[0] = vPrev;
    for (let d = segStartLevel + 1; d <= end; d++) {
      const vCur = new Int32Array(d + 1);
      stepLevel(d, vPrev, vCur, a, b, n, m);
      levels[d - segStartLevel] = vCur;
      vPrev = vCur;
    }
    this.segStart = segStartLevel;
    this.segLevels = levels;
  }
  get(d) {
    if (this.switchD === -1 || d <= this.switchD) return this.flat.get(d);
    if ((d - this.switchD) % CHECKPOINT_PERIOD === 0) return this.checkpoints.get(d);
    const seg = this.switchD + Math.floor((d - this.switchD) / CHECKPOINT_PERIOD) * CHECKPOINT_PERIOD;
    if (this.segStart !== seg) this._rebuild(seg);
    return this.segLevels[d - this.segStart];
  }
}

// Flat history up to this edit distance keeps memory under ~150 MB.
const FLAT_MAX_D = 6000;
const CHECKPOINT_PERIOD = 128;

/** Run the greedy search on middle id arrays a, b; returns { dFinal, store }. */
function myersSearch(a, b) {
  const n = a.length;
  const m = b.length;
  const store = new HybridStore({ a, b, n, m });
  let vPrev = null;
  for (let d = 0; ; d++) {
    const vCur = new Int32Array(d + 1);
    const hit = stepLevel(d, vPrev, vCur, a, b, n, m);
    store.put(d, vCur);
    if (hit !== -1) {
      store.dFinal = d;
      return { dFinal: d, store };
    }
    vPrev = vCur;
  }
}

/**
 * Walk the search back from (n, m) at level dFinal to (0, 0), collecting the
 * middle ops in reverse. types: 0 keep, 1 delete, 2 insert. oi/ni are the
 * old/new line indices (an insert has oi -1, a delete ni -1).
 */
function backtrack(a, b, dFinal, store) {
  const n = a.length;
  const m = b.length;
  const types = [];
  const oi = [];
  const ni = [];
  let x = n;
  let y = m;
  for (let d = dFinal; d >= 1; d--) {
    const k = x - y;
    const j = (k + d) >> 1;
    const vPrev = store.get(d - 1);
    // Recompute the move the forward pass took into this diagonal's
    // pre-snake point, with the same rule (tie: the deletion's).
    let x0;
    let isDel;
    if (j === 0) {
      // k == -d: insertion only.
      x0 = vPrev[0];
      isDel = false;
    } else if (j === d) {
      // k == d: deletion only.
      x0 = vPrev[d - 1] + 1;
      isDel = true;
    } else {
      const vDel = vPrev[j - 1];
      const vIns = vPrev[j];
      const delOk = vDel >= 0 && vDel < n;
      const insOk = vIns >= 0 && vIns - (k + 1) < m;
      if (delOk && insOk) {
        const delX = vDel + 1;
        if (vIns > delX) { x0 = vIns; isDel = false; }
        else { x0 = delX; isDel = true; }
      } else if (delOk) {
        x0 = vDel + 1;
        isDel = true;
      } else {
        x0 = vIns;
        isDel = false;
      }
    }
    const y0 = x0 - k;
    // The snake from (x0, y0) to (x, y): kept lines, collected in reverse.
    for (let i = x - 1; i >= x0; i--) {
      types.push(0);
      oi.push(i);
      ni.push(i - k);
    }
    // The move into (x0, y0).
    if (isDel) {
      types.push(1);
      oi.push(x0 - 1);
      ni.push(-1);
      x = x0 - 1;
      y = y0;
    } else {
      types.push(2);
      oi.push(-1);
      ni.push(y0 - 1);
      x = x0;
      y = y0 - 1;
    }
  }
  // Level 0 is one snake from the origin.
  for (let i = x - 1; i >= 0; i--) {
    types.push(0);
    oi.push(i);
    ni.push(i);
  }
  // Reverse to forward order.
  types.reverse();
  oi.reverse();
  ni.reverse();
  return { types, oi, ni };
}

/** The middle edit script for id arrays a, b (already prefix/suffix trimmed). */
function middleOps(a, b) {
  const n = a.length;
  const m = b.length;
  if (n === 0) {
    const types = new Array(m).fill(2);
    const oi = new Array(m).fill(-1);
    const ni = new Array(m);
    for (let i = 0; i < m; i++) ni[i] = i;
    return { types, oi, ni };
  }
  if (m === 0) {
    const types = new Array(n).fill(1);
    const oi = new Array(n);
    const ni = new Array(n).fill(-1);
    for (let i = 0; i < n; i++) oi[i] = i;
    return { types, oi, ni };
  }
  const { dFinal, store } = myersSearch(a, b);
  return backtrack(a, b, dFinal, store);
}

/** Full op lists for the whole texts (prefix keeps + middle + suffix keeps). */
function diffOps(oldLines, newLines) {
  const N = oldLines.length;
  const M = newLines.length;
  // Common prefix and suffix on the line strings themselves; only the
  // middle region is interned, so near-identical texts pay almost nothing.
  let p = 0;
  while (p < N && p < M && oldLines[p] === newLines[p]) p++;
  let s = 0;
  while (s < N - p && s < M - p && oldLines[N - 1 - s] === newLines[M - 1 - s]) s++;
  const { a, b } = intern(oldLines, p, N - s, newLines, p, M - s);
  const mid = middleOps(a, b);
  const types = [];
  const oi = [];
  const ni = [];
  for (let i = 0; i < p; i++) { types.push(0); oi.push(i); ni.push(i); }
  for (let t = 0; t < mid.types.length; t++) {
    types.push(mid.types[t]);
    oi.push(mid.oi[t] === -1 ? -1 : mid.oi[t] + p);
    ni.push(mid.ni[t] === -1 ? -1 : mid.ni[t] + p);
  }
  for (let i = 0; i < s; i++) {
    types.push(0);
    oi.push(N - s + i);
    ni.push(M - s + i);
  }
  return { types, oi, ni };
}

/** Render the patch text from the op lists. */
function buildPatch(oldLines, newLines, ops) {
  const N = oldLines.length;
  const M = newLines.length;
  const { types, oi, ni } = ops;
  const len = types.length;

  // Prefix counts of old/new lines consumed before each op index.
  const oldBefore = new Int32Array(len + 1);
  const newBefore = new Int32Array(len + 1);
  let deleted = 0;
  let inserted = 0;
  for (let i = 0; i < len; i++) {
    oldBefore[i + 1] = oldBefore[i];
    newBefore[i + 1] = newBefore[i];
    if (types[i] === 0) { oldBefore[i + 1]++; newBefore[i + 1]++; }
    else if (types[i] === 1) { oldBefore[i + 1]++; deleted++; }
    else { newBefore[i + 1]++; inserted++; }
  }

  // Change runs: maximal runs of non-keep ops. Runs at most 6 keeps apart
  // share one hunk (3 keeps of context on each side).
  const hunks = [];
  let i = 0;
  while (i < len) {
    if (types[i] === 0) { i++; continue; }
    let hStart = i;
    let hEnd = i;
    while (hEnd < len && types[hEnd] !== 0) hEnd++;
    // Absorb following runs at most 6 keeps away.
    for (;;) {
      let j = hEnd;
      while (j < len && types[j] === 0) j++;
      if (j >= len || j - hEnd > 6) break;
      while (j < len && types[j] !== 0) j++;
      hEnd = j;
    }
    const opStart = Math.max(0, hStart - 3);
    const opEnd = Math.min(len, hEnd + 3);
    hunks.push([opStart, opEnd]);
    i = hEnd;
  }

  const out = [];
  out.push(`makefun-diff/1 old=${N} new=${M} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`);
  for (const [opStart, opEnd] of hunks) {
    const os = 1 + oldBefore[opStart];
    const ol = oldBefore[opEnd] - oldBefore[opStart];
    const ns = 1 + newBefore[opStart];
    const nl = newBefore[opEnd] - newBefore[opStart];
    out.push(`@ ${os} ${ol} ${ns} ${nl}\n`);
    let t = opStart;
    while (t < opEnd) {
      if (types[t] === 0) {
        emitLine(out, '=', oldLines[oi[t]]);
        t++;
        continue;
      }
      // One run of changes: its deletions first, then its insertions.
      let u = t;
      const dels = [];
      const inss = [];
      while (u < opEnd && types[u] !== 0) {
        if (types[u] === 1) dels.push(oi[u]);
        else inss.push(ni[u]);
        u++;
      }
      for (const d of dels) emitLine(out, '-', oldLines[d]);
      for (const v of inss) emitLine(out, '+', newLines[v]);
      t = u;
    }
  }
  return out.join('');
}

/** One patch line: the marker plus the line; a line with no trailing newline gets one, then a `%` line. */
function emitLine(out, marker, line) {
  if (line.endsWith('\n')) out.push(marker + line);
  else out.push(marker + line + '\n%\n');
}

/** Count lines without building the array (identical-text fast path). */
function countLines(text) {
  if (text === '') return 0;
  let n = 0;
  let start = 0;
  for (;;) {
    const idx = text.indexOf('\n', start);
    if (idx === -1) break;
    n++;
    start = idx + 1;
  }
  if (start < text.length) n++;
  return n;
}

/** makefun-diff's patch of one case's input { old, new }, as one string. */
export function diffPatch(oldText, newText) {
  if (oldText === newText) {
    const n = countLines(oldText);
    return `makefun-diff/1 old=${n} new=${n} hunks=0 deleted=0 inserted=0\n`;
  }
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  if (oldLines.length === 0 || newLines.length === 0) {
    // One side empty: every line of the other side is one run of changes.
    const types = [];
    const oi = [];
    const ni = [];
    if (oldLines.length === 0) {
      for (let i = 0; i < newLines.length; i++) { types.push(2); oi.push(-1); ni.push(i); }
    } else {
      for (let i = 0; i < oldLines.length; i++) { types.push(1); oi.push(i); ni.push(-1); }
    }
    return buildPatch(oldLines, newLines, { types, oi, ni });
  }
  return buildPatch(oldLines, newLines, diffOps(oldLines, newLines));
}

/** The entrypoint the harness calls: run(input) -> makefun-diff's answer. */
export function run(input) {
  if (Array.isArray(input)) {
    return diffPatch(input[0] ?? '', input[1] ?? '');
  }
  const oldText = input != null && typeof input.old === 'string' ? input.old : '';
  const newText = input != null && typeof input.new === 'string' ? input.new : '';
  return diffPatch(oldText, newText);
}
