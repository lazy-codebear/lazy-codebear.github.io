(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BendanQR = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const EXP_TABLE = new Uint8Array(512);
  const LOG_TABLE = new Uint8Array(256);
  {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      EXP_TABLE[i] = x;
      LOG_TABLE[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      EXP_TABLE[i] = EXP_TABLE[i - 255];
    }
  }

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP_TABLE[LOG_TABLE[a] + LOG_TABLE[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = EXP_TABLE[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeEcc(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      for (let j = 0; j < ecCount - 1; j++) {
        res[j] = res[j + 1] ^ gfMul(gen[j + 1], factor);
      }
      res[ecCount - 1] = gfMul(gen[ecCount], factor);
    }
    return Array.from(res);
  }

  const VERSION_SPECS_L = {
    1: { totalData: 19, ecPerBlock: 7, blocks: [[1, 19]] },
    2: { totalData: 34, ecPerBlock: 10, blocks: [[1, 34]] },
    3: { totalData: 55, ecPerBlock: 15, blocks: [[1, 55]] },
    4: { totalData: 80, ecPerBlock: 20, blocks: [[1, 80]] },
    5: { totalData: 108, ecPerBlock: 26, blocks: [[1, 108]] },
    6: { totalData: 136, ecPerBlock: 18, blocks: [[2, 68]] },
    7: { totalData: 156, ecPerBlock: 20, blocks: [[2, 78]] },
    8: { totalData: 194, ecPerBlock: 24, blocks: [[2, 97]] },
    9: { totalData: 232, ecPerBlock: 30, blocks: [[2, 116]] },
    10: { totalData: 274, ecPerBlock: 18, blocks: [[2, 68], [2, 69]] },
  };

  const ALIGNMENT_PATTERNS = {
    1: [],
    2: [6, 18],
    3: [6, 22],
    4: [6, 26],
    5: [6, 30],
    6: [6, 34],
    7: [6, 22, 38],
    8: [6, 24, 42],
    9: [6, 26, 46],
    10: [6, 28, 50],
  };

  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(text));
    }
    return Array.from(Buffer.from(text, 'utf8'));
  }

  function selectVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const countBits = v < 10 ? 8 : 16;
      const capacityBits = VERSION_SPECS_L[v].totalData * 8;
      if (4 + countBits + byteLen * 8 <= capacityBits) return v;
    }
    throw new Error('QR payload too long');
  }

  function encodeDataCodewords(bytes, version) {
    const spec = VERSION_SPECS_L[version];
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
    };
    pushBits(0b0100, 4);
    pushBits(bytes.length, version < 10 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.totalData * 8;
    pushBits(0, Math.min(4, maxBits - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      codewords.push(byte);
    }
    const padBytes = [0xec, 0x11];
    let padIdx = 0;
    while (codewords.length < spec.totalData) {
      codewords.push(padBytes[padIdx % 2]);
      padIdx++;
    }
    return codewords;
  }

  function interleaveBlocks(codewords, version) {
    const spec = VERSION_SPECS_L[version];
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, dataLen] of spec.blocks) {
      for (let i = 0; i < count; i++) {
        const slice = codewords.slice(offset, offset + dataLen);
        offset += dataLen;
        dataBlocks.push(slice);
        ecBlocks.push(rsComputeEcc(slice, spec.ecPerBlock));
      }
    }
    const out = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const block of dataBlocks) {
        if (i < block.length) out.push(block[i]);
      }
    }
    for (let i = 0; i < spec.ecPerBlock; i++) {
      for (const block of ecBlocks) out.push(block[i]);
    }
    return out;
  }

  function createMatrix(size) {
    return Array.from({ length: size }, () => new Int8Array(size));
  }

  function setFinder(mat, reserved, r, c) {
    const size = mat.length;
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const rr = r + dr;
        const cc = c + dc;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        reserved[rr][cc] = 1;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const isCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        mat[rr][cc] = inOuter && (isBorder || isCenter) ? 1 : -1;
      }
    }
  }

  function setAlignment(mat, reserved, r, c) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const rr = r + dr;
        const cc = c + dc;
        reserved[rr][cc] = 1;
        const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
        mat[rr][cc] = dark ? 1 : -1;
      }
    }
  }

  function reserveFormatAndVersion(mat, reserved, version) {
    const size = mat.length;
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        reserved[8][i] = 1;
        reserved[i][8] = 1;
      }
    }
    for (let i = 0; i < 8; i++) {
      reserved[8][size - 1 - i] = 1;
      reserved[size - 1 - i][8] = 1;
    }
    reserved[size - 8][8] = 1;
    mat[size - 8][8] = 1;

    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) {
        rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
      }
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (bits >> i) & 1 ? 1 : -1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        reserved[a][b] = 1;
        mat[a][b] = bit;
        reserved[b][a] = 1;
        mat[b][a] = bit;
      }
    }
  }

  function writeFormatInfo(mat, maskPattern) {
    const data = (0b01 << 3) | maskPattern;
    let rem = data;
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    const bits = ((data << 10) | rem) ^ 0x5412;
    const size = mat.length;
    const getBit = (i) => ((bits >> i) & 1 ? 1 : -1);

    for (let i = 0; i <= 5; i++) mat[8][i] = getBit(14 - i);
    mat[8][7] = getBit(8);
    mat[8][8] = getBit(7);
    mat[7][8] = getBit(6);
    for (let i = 0; i <= 5; i++) mat[5 - i][8] = getBit(5 - i);
    for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = getBit(14 - i);
    for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = getBit(7 - i);
  }

  function maskBit(mask, r, c) {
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

  function penaltyScore(mat) {
    const n = mat.length;
    let score = 0;
    for (let r = 0; r < n; r++) {
      let run = 1;
      for (let c = 1; c < n; c++) {
        if (mat[r][c] === mat[r][c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < n; c++) {
      let run = 1;
      for (let r = 1; r < n; r++) {
        if (mat[r][c] === mat[r - 1][c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = mat[r][c];
        if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) score += 3;
      }
    }
    return score;
  }

  function generateQrMatrix(text) {
    const bytes = utf8Bytes(text);
    const version = selectVersion(bytes.length);
    const size = version * 4 + 17;
    const finalCodewords = interleaveBlocks(encodeDataCodewords(bytes, version), version);

    const bitStream = [];
    for (const cw of finalCodewords) {
      for (let i = 7; i >= 0; i--) bitStream.push((cw >> i) & 1);
    }

    const baseMat = createMatrix(size);
    const reserved = createMatrix(size);

    setFinder(baseMat, reserved, 0, 0);
    setFinder(baseMat, reserved, 0, size - 7);
    setFinder(baseMat, reserved, size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      const val = i % 2 === 0 ? 1 : -1;
      if (!reserved[6][i]) { reserved[6][i] = 1; baseMat[6][i] = val; }
      if (!reserved[i][6]) { reserved[i][6] = 1; baseMat[i][6] = val; }
    }

    for (const r of ALIGNMENT_PATTERNS[version]) {
      for (const c of ALIGNMENT_PATTERNS[version]) {
        if (!reserved[r][c]) setAlignment(baseMat, reserved, r, c);
      }
    }

    reserveFormatAndVersion(baseMat, reserved, version);

    let bitIdx = 0;
    let upward = true;
    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col--;
      for (let step = 0; step < size; step++) {
        const row = upward ? size - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = col - dc;
          if (reserved[row][c]) continue;
          baseMat[row][c] = bitIdx < bitStream.length && bitStream[bitIdx++] ? 1 : -1;
          if (bitIdx >= bitStream.length && baseMat[row][c] === 0) baseMat[row][c] = -1;
        }
      }
      upward = !upward;
    }

    let bestScore = Infinity;
    let bestMat = null;
    for (let m = 0; m < 8; m++) {
      const cand = baseMat.map((row) => Int8Array.from(row));
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!reserved[r][c] && maskBit(m, r, c)) cand[r][c] = -cand[r][c];
        }
      }
      writeFormatInfo(cand, m);
      const s = penaltyScore(cand);
      if (s < bestScore) { bestScore = s; bestMat = cand; }
    }
    return bestMat;
  }

  function generateQrSvg(text, options) {
    const opts = options || {};
    const mat = generateQrMatrix(text);
    const n = mat.length;
    const quiet = opts.quietZone ?? 3;
    const darkColor = opts.darkColor || '#1C1815';
    const lightColor = opts.lightColor || '#F3EBD9';
    const viewSize = n + quiet * 2;
    let path = '';
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c] === 1) path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges" role="img" aria-label="房间二维码">` +
      `<rect width="${viewSize}" height="${viewSize}" fill="${lightColor}" rx="2"/>` +
      `<path d="${path}" fill="${darkColor}"/>` +
      `</svg>`
    );
  }

  return { generateQrMatrix, generateQrSvg };
});
