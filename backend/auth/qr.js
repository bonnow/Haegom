// ==========================================
// QR 코드 생성 (바이트 모드, 오류정정 레벨 M, 버전 1~10) → SVG
//   MFA 등록 화면의 otpauth:// 주소를 인증 앱이 읽을 수 있게 그려준다.
//   on-premise 설치 환경(인터넷 없음)을 위해 외부 라이브러리를 쓰지 않는다.
//   참고: ISO/IEC 18004
// ==========================================

// ------------------------------------------
// 버전별 구조 (레벨 M 고정)
//   [오류정정 코드워드/블록, 1그룹 블록수, 1그룹 데이터 코드워드, 2그룹 블록수, 2그룹 데이터 코드워드]
// ------------------------------------------
const VERSIONS = {
  1: [10, 1, 16, 0, 0],
  2: [16, 1, 28, 0, 0],
  3: [26, 1, 44, 0, 0],
  4: [18, 2, 32, 0, 0],
  5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0],
  7: [18, 4, 31, 0, 0],
  8: [22, 2, 38, 2, 39],
  9: [22, 3, 36, 2, 37],
  10: [26, 4, 43, 1, 44],
};

// 정렬 패턴 중심 좌표
const ALIGNMENT_CENTERS = {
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

// 버전별 남는 비트 수 (코드워드 배치 후)
const REMAINDER_BITS = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };

const EC_LEVEL_M_BITS = 0b00;

// ------------------------------------------
// GF(256) 산술 (원시다항식 0x11d)
// ------------------------------------------
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function initGaloisField() {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function gfMultiply(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

/** 오류정정 코드워드 degree 개짜리 생성 다항식 */
function generatorPolynomial(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMultiply(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

/** Reed-Solomon 오류정정 코드워드 */
function errorCorrection(data, ecCount) {
  const generator = generatorPolynomial(ecCount);
  const remainder = new Array(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ remainder[0];
    remainder.shift();
    remainder.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecCount; i += 1) {
        remainder[i] ^= gfMultiply(generator[i + 1], factor);
      }
    }
  }
  return remainder;
}

// ------------------------------------------
// 데이터 비트열
// ------------------------------------------
function totalDataCodewords(version) {
  const [, g1Blocks, g1Data, g2Blocks, g2Data] = VERSIONS[version];
  return g1Blocks * g1Data + g2Blocks * g2Data;
}

function pickVersion(byteLength) {
  for (let version = 1; version <= 10; version += 1) {
    const countBits = version < 10 ? 8 : 16;
    const capacity = totalDataCodewords(version) * 8 - 4 - countBits;
    if (byteLength * 8 <= capacity) return version;
  }
  throw new Error("Text is too long for a version 10 QR code");
}

function buildDataCodewords(bytes, version) {
  const bits = [];
  const push = (value, length) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };

  push(0b0100, 4); // 바이트 모드
  push(bytes.length, version < 10 ? 8 : 16);
  for (const byte of bytes) push(byte, 8);

  const capacityBits = totalDataCodewords(version) * 8;
  // 종료 패턴 (최대 4비트)
  for (let i = 0; i < 4 && bits.length < capacityBits; i += 1) bits.push(0);
  // 코드워드 경계까지 0 채우기
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }
  // 남은 자리는 0xEC / 0x11 반복
  const padBytes = [0xec, 0x11];
  let padIndex = 0;
  while (codewords.length < totalDataCodewords(version)) {
    codewords.push(padBytes[padIndex % 2]);
    padIndex += 1;
  }
  return codewords;
}

/** 블록으로 나눠 오류정정을 붙이고 규격대로 섞는다 */
function interleave(codewords, version) {
  const [ecCount, g1Blocks, g1Data, g2Blocks, g2Data] = VERSIONS[version];
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < g1Blocks; i += 1) {
    blocks.push(codewords.slice(offset, offset + g1Data));
    offset += g1Data;
  }
  for (let i = 0; i < g2Blocks; i += 1) {
    blocks.push(codewords.slice(offset, offset + g2Data));
    offset += g2Data;
  }
  const ecBlocks = blocks.map((block) => errorCorrection(block, ecCount));

  const result = [];
  const maxData = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < maxData; i += 1) {
    for (const block of blocks) if (i < block.length) result.push(block[i]);
  }
  for (let i = 0; i < ecCount; i += 1) {
    for (const block of ecBlocks) result.push(block[i]);
  }
  return result;
}

// ------------------------------------------
// 매트릭스
// ------------------------------------------
function createMatrix(size) {
  return Array.from({ length: size }, () => new Array(size).fill(null));
}

function placeFinder(matrix, row, col) {
  for (let r = -1; r <= 7; r += 1) {
    for (let c = -1; c <= 7; c += 1) {
      const rr = row + r;
      const cc = col + c;
      if (rr < 0 || cc < 0 || rr >= matrix.length || cc >= matrix.length) continue;
      const inSquare = r >= 0 && r <= 6 && c >= 0 && c <= 6;
      const isDark = inSquare && ((r === 0 || r === 6 || c === 0 || c === 6) || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
      matrix[rr][cc] = isDark ? 1 : 0;
    }
  }
}

function placeAlignment(matrix, version) {
  const centers = ALIGNMENT_CENTERS[version];
  for (const row of centers) {
    for (const col of centers) {
      // 파인더 패턴과 겹치는 자리는 건너뛴다
      if (matrix[row][col] !== null) continue;
      for (let r = -2; r <= 2; r += 1) {
        for (let c = -2; c <= 2; c += 1) {
          const isDark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          matrix[row + r][col + c] = isDark ? 1 : 0;
        }
      }
    }
  }
}

function placeTiming(matrix) {
  const size = matrix.length;
  for (let i = 8; i < size - 8; i += 1) {
    const value = i % 2 === 0 ? 1 : 0;
    if (matrix[6][i] === null) matrix[6][i] = value;
    if (matrix[i][6] === null) matrix[i][6] = value;
  }
}

/** 포맷/버전 정보가 들어갈 자리를 미리 막아둔다 */
function reserveInfoAreas(matrix, version) {
  const size = matrix.length;
  for (let i = 0; i <= 8; i += 1) {
    if (matrix[8][i] === null) matrix[8][i] = 0;
    if (matrix[i][8] === null) matrix[i][8] = 0;
  }
  for (let i = 0; i < 8; i += 1) {
    if (matrix[8][size - 1 - i] === null) matrix[8][size - 1 - i] = 0;
    if (matrix[size - 1 - i][8] === null) matrix[size - 1 - i][8] = 0;
  }
  matrix[size - 8][8] = 1; // 항상 검은 모듈
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        matrix[size - 11 + j][i] = 0;
        matrix[i][size - 11 + j] = 0;
      }
    }
  }
}

function bchFormatInfo(data) {
  let value = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((value >>> i) & 1) value ^= 0b10100110111 << (i - 10);
  }
  return ((data << 10) | value) ^ 0b101010000010010;
}

function bchVersionInfo(version) {
  let value = version << 12;
  for (let i = 17; i >= 12; i -= 1) {
    if ((value >>> i) & 1) value ^= 0b1111100100101 << (i - 12);
  }
  return (version << 12) | value;
}

function placeFormatInfo(matrix, mask) {
  const size = matrix.length;
  const bits = bchFormatInfo((EC_LEVEL_M_BITS << 3) | mask);
  for (let i = 0; i < 15; i += 1) {
    const bit = (bits >>> i) & 1;
    // 왼쪽 위
    if (i < 6) matrix[8][i] = bit;
    else if (i === 6) matrix[8][7] = bit;
    else if (i === 7) matrix[8][8] = bit;
    else if (i === 8) matrix[7][8] = bit;
    else matrix[14 - i][8] = bit;
    // 오른쪽 위 / 왼쪽 아래
    if (i < 8) matrix[8][size - 1 - i] = bit;
    else matrix[size - 15 + i][8] = bit;
  }
  matrix[size - 8][8] = 1;
}

function placeVersionInfo(matrix, version) {
  if (version < 7) return;
  const size = matrix.length;
  const bits = bchVersionInfo(version);
  for (let i = 0; i < 18; i += 1) {
    const bit = (bits >>> i) & 1;
    const row = Math.floor(i / 3);
    const col = i % 3;
    matrix[size - 11 + col][row] = bit;
    matrix[row][size - 11 + col] = bit;
  }
}

function placeData(matrix, codewords, version) {
  const size = matrix.length;
  const bits = [];
  for (const byte of codewords) {
    for (let i = 7; i >= 0; i -= 1) bits.push((byte >>> i) & 1);
  }
  for (let i = 0; i < REMAINDER_BITS[version]; i += 1) bits.push(0);

  let index = 0;
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1; // 세로 타이밍 패턴 열은 건너뛴다
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let c = 0; c < 2; c += 1) {
        const col = right - c;
        if (matrix[row][col] !== null) continue;
        matrix[row][col] = index < bits.length ? bits[index] : 0;
        index += 1;
      }
    }
    upward = !upward;
  }
}

const MASK_FUNCTIONS = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

function penalty(matrix) {
  const size = matrix.length;
  let score = 0;

  // 규칙 1: 같은 색 5개 이상 연속
  for (let i = 0; i < size; i += 1) {
    for (const horizontal of [true, false]) {
      let run = 1;
      for (let j = 1; j < size; j += 1) {
        const prev = horizontal ? matrix[i][j - 1] : matrix[j - 1][i];
        const curr = horizontal ? matrix[i][j] : matrix[j][i];
        if (curr === prev) {
          run += 1;
        } else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }

  // 규칙 2: 2x2 같은 색 블록
  for (let i = 0; i < size - 1; i += 1) {
    for (let j = 0; j < size - 1; j += 1) {
      const v = matrix[i][j];
      if (v === matrix[i][j + 1] && v === matrix[i + 1][j] && v === matrix[i + 1][j + 1]) score += 3;
    }
  }

  // 규칙 3: 파인더 패턴을 닮은 배열
  const patternA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const patternB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matches = (line, start, pattern) => pattern.every((bit, k) => line[start + k] === bit);
  for (let i = 0; i < size; i += 1) {
    const row = matrix[i];
    const column = matrix.map((r) => r[i]);
    for (let j = 0; j <= size - 11; j += 1) {
      if (matches(row, j, patternA) || matches(row, j, patternB)) score += 40;
      if (matches(column, j, patternA) || matches(column, j, patternB)) score += 40;
    }
  }

  // 규칙 4: 검은 모듈 비율이 50%에서 벗어난 정도
  let dark = 0;
  for (const row of matrix) for (const cell of row) if (cell) dark += 1;
  const percent = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(percent - 50) / 5) * 10;

  return score;
}

/** 텍스트 → 0/1 2차원 배열 */
function toMatrix(text) {
  const bytes = Buffer.from(String(text), "utf8");
  const version = pickVersion(bytes.length);
  const size = version * 4 + 17;
  const codewords = interleave(buildDataCodewords(bytes, version), version);

  // 기능 패턴만 있는 기준 매트릭스 (마스크 대상 판별용)
  const base = createMatrix(size);
  placeFinder(base, 0, 0);
  placeFinder(base, 0, size - 7);
  placeFinder(base, size - 7, 0);
  placeAlignment(base, version);
  placeTiming(base);
  reserveInfoAreas(base, version);
  const isFunction = base.map((row) => row.map((cell) => cell !== null));

  const filled = base.map((row) => row.slice());
  placeData(filled, codewords, version);

  let best = null;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = filled.map((row, i) =>
      row.map((cell, j) => (isFunction[i][j] ? cell : cell ^ (MASK_FUNCTIONS[mask](i, j) ? 1 : 0)))
    );
    placeFormatInfo(candidate, mask);
    placeVersionInfo(candidate, version);
    const score = penalty(candidate);
    if (!best || score < best.score) best = { score, matrix: candidate };
  }
  return best.matrix;
}

/**
 * QR 을 SVG 문자열로. 화면에 <img src="data:image/svg+xml;..."> 나 dangerouslySetInnerHTML 없이
 * <img> 태그로 넣을 수 있도록 순수 SVG 만 돌려준다.
 */
function toSvg(text, { moduleSize = 6, margin = 4, dark = "#111827", light = "#ffffff" } = {}) {
  const matrix = toMatrix(text);
  const size = matrix.length;
  const dimension = (size + margin * 2) * moduleSize;

  const parts = [];
  for (let i = 0; i < size; i += 1) {
    let j = 0;
    while (j < size) {
      if (!matrix[i][j]) {
        j += 1;
        continue;
      }
      let run = 1;
      while (j + run < size && matrix[i][j + run]) run += 1;
      parts.push(`M${(j + margin) * moduleSize} ${(i + margin) * moduleSize}h${run * moduleSize}v${moduleSize}h-${run * moduleSize}z`);
      j += run;
    }
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dimension}" height="${dimension}" viewBox="0 0 ${dimension} ${dimension}" shape-rendering="crispEdges" role="img" aria-label="QR code">`,
    `<rect width="${dimension}" height="${dimension}" fill="${light}"/>`,
    `<path d="${parts.join("")}" fill="${dark}"/>`,
    `</svg>`,
  ].join("");
}

/** <img src="..."> 에 바로 넣는 data URL */
function toDataUrl(text, options) {
  return `data:image/svg+xml;base64,${Buffer.from(toSvg(text, options), "utf8").toString("base64")}`;
}

module.exports = { toMatrix, toSvg, toDataUrl };
