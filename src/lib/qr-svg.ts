/**
 * Minimal zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level L, Versions 1–10).
 * Supports URLs up to 271 UTF-8 bytes and renders crisp inline SVG with 4-module quiet zone.
 */

// GF(256) with primitive polynomial 0x11d (x^8 + x^4 + x^3 + x^2 + 1)
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function rsGenerator(degree: number): Uint8Array {
  let poly: Uint8Array = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsCompute(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGenerator(ecCount);
  const res = new Uint8Array(ecCount);
  for (const byte of data) {
    const factor = byte ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i++) {
        res[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return res;
}

interface VersionSpec {
  version: number;
  totalCodewords: number;
  ecPerBlock: number;
  blocks: [number, number][]; // [blockCount, dataCodewordsPerBlock]
  align: number[];
}

// ISO/IEC 18004 Table 9 — ECC Level L, Versions 1..10
const VERSIONS_L: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 7, blocks: [[1, 19]], align: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 10, blocks: [[1, 34]], align: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 15, blocks: [[1, 55]], align: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 20, blocks: [[1, 80]], align: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 26, blocks: [[1, 108]], align: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 18, blocks: [[2, 68]], align: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 20, blocks: [[2, 78]], align: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 24, blocks: [[2, 97]], align: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 30, blocks: [[2, 116]], align: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 18, blocks: [[2, 68], [2, 69]], align: [6, 28, 50] },
];

function dataCapacity(spec: VersionSpec): number {
  return spec.blocks.reduce((sum, [n, k]) => sum + n * k, 0);
}

function chooseVersion(byteLen: number): VersionSpec {
  for (const spec of VERSIONS_L) {
    const headerBits = 4 + (spec.version < 10 ? 8 : 16);
    if (headerBits + byteLen * 8 <= dataCapacity(spec) * 8) return spec;
  }
  throw new Error('QR payload exceeds version 10 capacity');
}

function encodeCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const cap = dataCapacity(spec);
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version < 10 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = cap * 8;
  const term = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < term; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(cap);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) byte = (byte << 1) | bits[i * 8 + b];
    data[i] = byte;
  }
  let padIdx = 0;
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8; i < cap; i++) {
    data[i] = padBytes[padIdx++ & 1];
  }

  // Split into blocks & compute Reed-Solomon EC per block
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (const [count, size] of spec.blocks) {
    for (let i = 0; i < count; i++) {
      const slice = data.subarray(offset, offset + size);
      offset += size;
      dataBlocks.push(slice);
      ecBlocks.push(rsCompute(slice, spec.ecPerBlock));
    }
  }

  // Interleave data codewords then EC codewords
  const out = new Uint8Array(spec.totalCodewords);
  let pos = 0;
  const maxDataLen = Math.max(...dataBlocks.map(b => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out[pos++] = blk[i];
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      out[pos++] = blk[i];
    }
  }
  return out;
}

function formatBits(mask: number): number {
  // ECC L = 01
  const data = (0b01 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f25);
  return (version << 12) | rem;
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function buildMatrix(codewords: Uint8Array, spec: VersionSpec): { size: number; matrix: boolean[][] } {
  const size = spec.version * 4 + 17;
  const base: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      base[r][c] = dark;
      isFunc[r][c] = true;
    }
  };

  // Finder patterns + separators
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(tr + dr, tc + dc, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.align;
  for (let i = 0; i < align.length; i++) {
    for (let j = 0; j < align.length; j++) {
      const skip =
        (i === 0 && j === 0)
        || (i === 0 && j === align.length - 1)
        || (i === align.length - 1 && j === 0);
      if (skip) continue;
      const ar = align[i];
      const ac = align[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(ar + dr, ac + dc, dist !== 1);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true); // Dark module

  // Version info (versions >= 7)
  if (spec.version >= 7) {
    const vbits = versionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vbits >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, bit);
      setFunc(a, b, bit);
    }
  }

  // Place data bits in zigzag columns
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunc[r][c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          base[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and select the lowest penalty matrix
  let bestMask = 0;
  let bestScore = Infinity;
  let bestMatrix = base;

  for (let mask = 0; mask < 8; mask++) {
    const m: boolean[][] = base.map((row, r) =>
      row.map((val, c) => (isFunc[r][c] ? val : val !== maskCondition(mask, r, c))),
    );
    applyFormatBits(m, size, formatBits(mask));
    const score = penaltyScore(m, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMatrix = m;
    }
  }
  void bestMask;
  return { size, matrix: bestMatrix };
}

function applyFormatBits(m: boolean[][], size: number, bits: number) {
  for (let i = 0; i <= 5; i++) m[8][i] = ((bits >>> (14 - i)) & 1) === 1;
  m[8][7] = ((bits >>> 8) & 1) === 1;
  m[8][8] = ((bits >>> 7) & 1) === 1;
  m[7][8] = ((bits >>> 6) & 1) === 1;
  for (let i = 0; i <= 5; i++) m[5 - i][8] = ((bits >>> (5 - i)) & 1) === 1;

  for (let i = 0; i <= 7; i++) m[8][size - 1 - i] = ((bits >>> i) & 1) === 1;
  for (let i = 0; i <= 6; i++) m[size - 7 + i][8] = ((bits >>> (14 - i)) & 1) === 1;
}

function penaltyScore(m: boolean[][], size: number): number {
  let score = 0;
  // Rule 1: adjacent same-color modules
  for (let r = 0; r < size; r++) {
    let runR = 1;
    let runC = 1;
    for (let i = 1; i < size; i++) {
      if (m[r][i] === m[r][i - 1]) runR++;
      else {
        if (runR >= 5) score += 3 + (runR - 5);
        runR = 1;
      }
      if (m[i][r] === m[i - 1][r]) runC++;
      else {
        if (runC >= 5) score += 3 + (runC - 5);
        runC = 1;
      }
    }
    if (runR >= 5) score += 3 + (runR - 5);
    if (runC >= 5) score += 3 + (runC - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (m[r][c]) dark++;
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function generateQrCode(text: string): { size: number; matrix: boolean[]; quietZone: number; svgPath: string; viewBoxSize: number } {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseVersion(bytes.length);
  const codewords = encodeCodewords(bytes, spec);
  const { size, matrix } = buildMatrix(codewords, spec);
  const quietZone = 4;
  const flat: boolean[] = [];
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const dark = matrix[r][c];
      flat.push(dark);
      if (dark) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return {
    size,
    matrix: flat,
    quietZone,
    svgPath: parts.join(''),
    viewBoxSize: size + quietZone * 2,
  };
}
