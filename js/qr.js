/* BARQ QR — a small original QR Code encoder (ISO/IEC 18004), byte mode,
   error-correction level M, versions 1–10, written for the Stage 10
   (v42) e-ticket. Pure JS, no dependencies: works in the browser
   (window.BARQ_QR) and in Node (module.exports) for tests.

   Why hand-rolled: the ticket QR only ever encodes a short BARQ payload
   (≤ 213 bytes), and the app ships zero third-party JS today. The
   encoder is verified in development against the ZXing decoder
   (rendered PNGs of the module matrix decode back to the exact
   payload — see backend/stage10/CONTRACT.md §5) and the node suite
   pins the matrix structure (size, finder/timing patterns, format
   information) for fixed payloads.

   API:
     encode(text)      -> { version, size, modules } (modules = 2D
                          array of 0/1, row-major, NO quiet zone), or
                          null when the text exceeds version 10-M.
     svg(text, scale?) -> an inline <svg> string with a 4-module quiet
                          zone, or '' when the text is too long. */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.BARQ_QR = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---- GF(256) arithmetic (primitive polynomial 0x11d, generator 2) ---- */
  const EXP = new Array(512), LOG = new Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP[i] = x; LOG[x] = i;
      x <<= 1; if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  function gfMul(a, b) { return (a && b) ? EXP[LOG[a] + LOG[b]] : 0; }

  /* Reed–Solomon generator polynomial of the given degree, and the
     error-correction codewords for one data block. */
  function rsGenerator(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];                    // × x term
        next[j + 1] ^= gfMul(poly[j], EXP[i]); // × root term (x − α^i = x + α^i in GF(2))
      }
      poly = next;
    }
    return poly; // coefficients, highest degree first, leading 1
  }
  function rsRemainder(data, degree) {
    const gen = rsGenerator(degree);
    const res = new Array(degree).fill(0);
    for (const b of data) {
      const factor = b ^ res.shift();
      res.push(0);
      for (let i = 0; i < degree; i++) res[i] ^= gfMul(gen[i + 1], factor);
    }
    return res;
  }

  /* ---- Version table, ECC level M (byte mode) ----
     [totalCodewords, ecPerBlock, [[blocks, dataCodewordsEach], ...],
      alignmentCentres, remainderBits] */
  const VERSIONS = [
    null,
    [26, 10, [[1, 16]], [], 0],
    [44, 16, [[1, 28]], [6, 18], 7],
    [70, 26, [[1, 44]], [6, 22], 7],
    [100, 18, [[2, 32]], [6, 26], 7],
    [134, 24, [[2, 43]], [6, 30], 7],
    [172, 16, [[4, 27]], [6, 34], 7],
    [196, 18, [[4, 31]], [6, 22, 38], 0],
    [242, 22, [[2, 38], [2, 39]], [6, 24, 42], 0],
    [292, 22, [[3, 36], [2, 37]], [6, 26, 46], 0],
    [346, 26, [[4, 43], [1, 44]], [6, 28, 50], 0]
  ];

  function utf8Bytes(text) {
    const out = [];
    for (let i = 0; i < text.length; i++) {
      let cp = text.charCodeAt(i);
      if (cp < 0x80) out.push(cp);
      else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      else if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < text.length) {
        const lo = text.charCodeAt(++i);
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
    return out;
  }

  /* Build the full interleaved codeword stream (data + ECC) for a
     version, or return null when the bytes do not fit. */
  function buildCodewords(bytes, version) {
    const spec = VERSIONS[version];
    const totalData = spec[2].reduce((a, g) => a + g[0] * g[1], 0);
    const bits = [];
    const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    push(0x4, 4); // byte mode
    push(bytes.length, version >= 10 ? 16 : 8);
    for (const b of bytes) push(b, 8);
    const capacity = totalData * 8;
    if (bits.length > capacity) return null;
    push(0, Math.min(4, capacity - bits.length)); // terminator
    while (bits.length % 8) bits.push(0);
    const dataBytes = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0; for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      dataBytes.push(b);
    }
    for (let pad = 0xec; dataBytes.length < totalData; pad ^= 0xec ^ 0x11) dataBytes.push(pad);
    /* Split into blocks, compute ECC per block, interleave. */
    const blocks = [];
    let off = 0;
    for (const [count, each] of spec[2]) {
      for (let k = 0; k < count; k++) {
        const data = dataBytes.slice(off, off + each); off += each;
        blocks.push({ data, ecc: rsRemainder(data, spec[1]) });
      }
    }
    const out = [];
    const maxData = Math.max(...blocks.map(b => b.data.length));
    for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
    for (let i = 0; i < spec[1]; i++) for (const b of blocks) out.push(b.ecc[i]);
    return out;
  }

  /* ---- Matrix construction ---- */
  function emptyMatrix(size) {
    return Array.from({ length: size }, () => new Array(size).fill(null));
  }
  function drawFunctionModules(m, version) {
    const size = m.length;
    const set = (r, c, v) => { m[r][c] = v; };
    // Timing first (alignment/finders overwrite their crossings).
    for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0 ? 1 : 0); set(i, 6, i % 2 === 0 ? 1 : 0); }
    // Finder patterns + separators.
    const finder = (r0, c0) => {
      for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr, c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inCore = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        set(r, c, inCore && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)) ? 1 : 0);
      }
    };
    finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
    // Alignment patterns (skip positions overlapping the finders).
    const centres = VERSIONS[version][3];
    for (const r of centres) for (const c of centres) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++)
        set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) === 1 ? 0 : 1);
    }
    // Dark module.
    set(size - 8, 8, 1);
    // Reserve format-information cells (filled after mask choice).
    for (let i = 0; i < 9; i++) { if (m[8][i] === null) m[8][i] = 0; if (m[i][8] === null) m[i][8] = 0; }
    for (let i = 0; i < 8; i++) { if (m[8][size - 1 - i] === null) m[8][size - 1 - i] = 0; if (m[size - 1 - i][8] === null) m[size - 1 - i][8] = 0; }
    m[8][6] = m[8][6] === null ? 0 : m[8][6]; m[6][8] = m[6][8] === null ? 0 : m[6][8];
    // Version information (versions 7+): reserve + fill (mask-independent).
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) { rem = (rem << 1) ^ ((rem >>> 11) & 1 ? 0x1f25 : 0); }
      const bits = (version << 12) | (rem & 0xfff);
      for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1;
        m[Math.floor(i / 3)][size - 11 + (i % 3)] = bit;
        m[size - 11 + (i % 3)][Math.floor(i / 3)] = bit;
      }
    }
  }
  /* Place the data bit stream into the matrix's free cells (function
     modules are already drawn and non-null). Returns a boolean grid
     marking the cells that carry data, so the mask step never touches
     a function module. */
  function placeData(m, codewords, remainderBits) {
    const size = m.length;
    const bits = [];
    for (const b of codewords) for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1);
    for (let i = 0; i < remainderBits; i++) bits.push(0);
    const cells = emptyMatrix(size).map(row => row.map(() => false));
    let idx = 0, upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col = 5; // skip the timing column
      for (let i = 0; i < size; i++) {
        const row = upward ? size - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (m[row][c] === null) { m[row][c] = idx < bits.length ? bits[idx++] : 0; cells[row][c] = true; }
        }
      }
      upward = !upward;
    }
    return cells;
  }
  const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r, c) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];
  function formatBits(mask) {
    // ECC level M indicator = 00; 5 data bits -> BCH(15,5) -> XOR mask.
    const data = mask; // (0b00 << 3) | mask
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) & 1 ? 0x537 : 0);
    return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
  }
  function drawFormat(m, mask) {
    const size = m.length;
    const bits = formatBits(mask);
    const get = i => (bits >>> i) & 1;
    // First copy, around the top-left finder.
    for (let i = 0; i <= 5; i++) m[i][8] = get(i);
    m[7][8] = get(6); m[8][8] = get(7); m[8][7] = get(8);
    for (let i = 9; i < 15; i++) m[8][14 - i] = get(i);
    // Second copy, split along the other two finders.
    for (let i = 0; i < 8; i++) m[8][size - 1 - i] = get(i);
    for (let i = 8; i < 15; i++) m[size - 15 + i][8] = get(i);
    m[size - 8][8] = 1; // dark module
  }
  /* ISO penalty score (rules 1–4) for mask selection. */
  function penalty(m) {
    const size = m.length;
    let score = 0;
    const lines = [];
    for (let i = 0; i < size; i++) { lines.push(m[i]); lines.push(m.map(r => r[i])); }
    for (const line of lines) {
      // Rule 1: runs of >= 5 same-colour modules.
      let run = 1;
      for (let i = 1; i <= size; i++) {
        if (i < size && line[i] === line[i - 1]) run++;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      // Rule 3: finder-like 1:1:3:1:1 patterns with a 4-module light guard.
      for (let i = 0; i + 7 <= size; i++) {
        const pat = line.slice(i, i + 7).join('');
        if (pat === '1011101') {
          const before = i >= 4 && line.slice(i - 4, i).every(v => v === 0);
          const after = i + 11 <= size && line.slice(i + 7, i + 11).every(v => v === 0);
          if (before || after) score += 40;
        }
      }
    }
    // Rule 2: 2x2 blocks of one colour.
    for (let r = 0; r < size - 1; r++) for (let c = 0; c < size - 1; c++)
      if (m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    // Rule 4: deviation of the dark ratio from 50%.
    let dark = 0;
    for (const row of m) for (const v of row) dark += v;
    const total = size * size;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    if (k > 0) score += k * 10;
    return score;
  }

  function encode(text) {
    const bytes = utf8Bytes(String(text == null ? '' : text));
    for (let version = 1; version <= 10; version++) {
      const codewords = buildCodewords(bytes, version);
      if (!codewords) continue;
      const size = 17 + version * 4;
      let best = null, bestScore = Infinity;
      for (let mask = 0; mask < 8; mask++) {
        const m = emptyMatrix(size);
        drawFunctionModules(m, version);
        const dataCells = placeData(m, codewords, VERSIONS[version][4]);
        for (let r = 0; r < size; r++) for (let c = 0; c < size; c++)
          if (dataCells[r][c] && MASKS[mask](r, c)) m[r][c] ^= 1;
        drawFormat(m, mask);
        const s = penalty(m);
        if (s < bestScore) { bestScore = s; best = m; }
      }
      return { version, size, modules: best };
    }
    return null;
  }

  function svg(text, scale) {
    const enc = encode(text);
    if (!enc) return '';
    const quiet = 4, cell = scale || 6;
    const dim = (enc.size + quiet * 2) * cell;
    let d = '';
    for (let r = 0; r < enc.size; r++) for (let c = 0; c < enc.size; c++)
      if (enc.modules[r][c]) d += `M${(c + quiet) * cell} ${(r + quiet) * cell}h${cell}v${cell}h-${cell}z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${dim}" height="${dim}" role="img" aria-label="QR"><rect width="${dim}" height="${dim}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  return { encode, svg, _internals: { utf8Bytes, buildCodewords, formatBits, penalty, VERSIONS } };
});
