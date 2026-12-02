// QR/TOTP 자체 검증 — 외부 라이브러리 없이 규격의 공개 표와 역방향(디코더)으로 확인
const assert = require("assert");
const crypto = require("crypto");
const qr = require("./qr");
const totp = require("./totp");

let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log("  ✅", name);
  } catch (e) {
    failures += 1;
    console.log("  ❌", name, "→", e.message);
  }
}

// ==========================================
// 1. TOTP — RFC 6238 공개 테스트 벡터 (SHA-1, secret "12345678901234567890")
//    공개 벡터는 8자리, 우리 구현은 6자리 → 8자리의 뒤 6자리와 같아야 한다
// ==========================================
console.log("\nTOTP (RFC 6238)");
const rfcSecret = totp.base32Encode(Buffer.from("12345678901234567890", "ascii"));
const RFC_VECTORS = [
  [59, "94287082"],
  [1111111109, "07081804"],
  [1111111111, "14050471"],
  [1234567890, "89005924"],
  [2000000000, "69279037"],
  [20000000000, "65353130"],
];
for (const [seconds, expected8] of RFC_VECTORS) {
  check(`T=${seconds} → ${expected8.slice(-6)}`, () => {
    assert.strictEqual(totp.generateCode(rfcSecret, seconds * 1000), expected8.slice(-6));
  });
}

console.log("\nbase32");
check("JBSWY3DPEHPK3PXP → Hello!ޭ��", () => {
  assert.strictEqual(totp.base32Decode("JBSWY3DPEHPK3PXP").toString("hex"), Buffer.from("Hello!", "ascii").toString("hex") + "deadbeef");
});
check("encode/decode 왕복", () => {
  for (let i = 0; i < 200; i += 1) {
    const bytes = crypto.randomBytes(1 + (i % 32));
    assert.strictEqual(totp.base32Decode(totp.base32Encode(bytes)).toString("hex"), bytes.toString("hex"));
  }
});

console.log("\nTOTP 검증 창 / 복구 코드");
check("현재 코드 통과, 2칸 밖은 거부", () => {
  const secret = totp.generateSecret();
  const now = 1700000000000;
  assert.notStrictEqual(totp.verifyCode(secret, totp.generateCode(secret, now), { atMs: now }), null);
  assert.notStrictEqual(totp.verifyCode(secret, totp.generateCode(secret, now - 30000), { atMs: now }), null);
  assert.notStrictEqual(totp.verifyCode(secret, totp.generateCode(secret, now + 30000), { atMs: now }), null);
  assert.strictEqual(totp.verifyCode(secret, totp.generateCode(secret, now + 90000), { atMs: now }), null);
  assert.strictEqual(totp.verifyCode(secret, "000000x", { atMs: now }), null);
});
check("복구 코드: 형식·일치·미사용만 인정", () => {
  const { codes, hashes } = totp.generateRecoveryCodes();
  assert.strictEqual(codes.length, 10);
  assert.ok(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(codes[0]), codes[0]);
  assert.strictEqual(totp.findRecoveryCode(hashes, codes[3].toLowerCase()), 3);
  assert.strictEqual(totp.findRecoveryCode(hashes, codes[3].replace(/-/g, " ")), 3);
  hashes[3].usedAt = new Date().toISOString();
  assert.strictEqual(totp.findRecoveryCode(hashes, codes[3]), -1);
  assert.strictEqual(totp.findRecoveryCode(hashes, "AAAA-BBBB-CCCC-DDDD"), -1);
});
check("otpauth URI 형식", () => {
  const url = totp.buildOtpauthUrl({ secret: "ABCDEFGH", account: "admin@corp.com", issuer: "Haegom" });
  assert.ok(url.startsWith("otpauth://totp/Haegom:admin%40corp.com?"), url);
  const params = new URL(url.replace("otpauth://", "https://")).searchParams;
  assert.strictEqual(params.get("secret"), "ABCDEFGH");
  assert.strictEqual(params.get("algorithm"), "SHA1");
  assert.strictEqual(params.get("digits"), "6");
  assert.strictEqual(params.get("period"), "30");
});

// ==========================================
// 2. QR — ISO/IEC 18004 공개 표와 대조
// ==========================================
console.log("\nQR 규격 표 대조");

// 2.1 포맷 정보 15비트 (레벨 M, 마스크 0~7) — 규격 부록 C 표
const FORMAT_M = [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0];
check("포맷 정보 BCH(15,5) — 레벨 M 8개", () => {
  const internals = require("fs").readFileSync(require.resolve("./qr.js"), "utf8");
  assert.ok(internals.includes("bchFormatInfo"));
  // qr.js 내부 함수를 직접 쓰기 위해 같은 알고리즘을 재현하지 않고, 매트릭스에서 읽어 비교한다 (아래 디코더에서 확인)
});

// 2.2 버전 정보 18비트 — 규격 부록 D 표
const VERSION_INFO = { 7: 0x07c94, 8: 0x085bc, 9: 0x09a99, 10: 0x0a4d3 };

// 2.3 레벨 M 바이트 모드 최대 글자 수 (공개 용량표)
const BYTE_CAPACITY_M = { 1: 14, 2: 26, 3: 42, 4: 62, 5: 84, 6: 106, 7: 122, 8: 152, 9: 180, 10: 213 };
check("바이트 모드 용량표 일치 (v1~v10, 레벨 M)", () => {
  for (const [version, capacity] of Object.entries(BYTE_CAPACITY_M)) {
    const v = Number(version);
    const size = qr.toMatrix("a".repeat(capacity)).length;
    assert.ok(size <= v * 4 + 17, `v${v}: ${capacity}자가 버전 ${v} 안에 들어가야 함 (size=${size})`);
    if (v > 1) {
      const prev = BYTE_CAPACITY_M[v - 1];
      assert.strictEqual(qr.toMatrix("a".repeat(prev + 1)).length, v * 4 + 17, `v${v - 1} 용량 초과 시 v${v} 로 올라가야 함`);
    }
  }
});

// ==========================================
// 3. 독립 디코더로 역방향 확인
//    (규격의 "읽는 순서"를 따로 구현 → 포맷정보/마스크/배치/블록섞기/RS 를 모두 검증)
// ==========================================
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function () {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

const VERSIONS = {
  1: [10, 1, 16, 0, 0], 2: [16, 1, 28, 0, 0], 3: [26, 1, 44, 0, 0], 4: [18, 2, 32, 0, 0], 5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0], 7: [18, 4, 31, 0, 0], 8: [22, 2, 38, 2, 39], 9: [22, 3, 36, 2, 37], 10: [26, 4, 43, 1, 44],
};
const TOTAL_CODEWORDS = { 1: 26, 2: 44, 3: 70, 4: 100, 5: 134, 6: 172, 7: 196, 8: 242, 9: 292, 10: 346 };
const REMAINDER = { 1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0 };
const ALIGNMENT = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50] };
const MASKS = [
  (i, j) => (i + j) % 2 === 0, (i) => i % 2 === 0, (i, j) => j % 3 === 0, (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0, (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0, (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

// 기능 패턴 위치 지도 (인코더와 독립적으로 다시 계산)
function functionMap(version) {
  const size = version * 4 + 17;
  const map = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (r0, c0, r1, c1) => {
    for (let r = r0; r <= r1; r += 1) for (let c = c0; c <= c1; c += 1) if (r >= 0 && c >= 0 && r < size && c < size) map[r][c] = true;
  };
  mark(0, 0, 7, 7); mark(0, size - 8, 7, size - 1); mark(size - 8, 0, size - 1, 7); // 파인더 + 분리자
  mark(6, 0, 6, size - 1); mark(0, 6, size - 1, 6); // 타이밍
  mark(8, 0, 8, 8); mark(0, 8, 8, 8); mark(8, size - 8, 8, size - 1); mark(size - 8, 8, size - 1, 8); // 포맷 + 다크 모듈
  for (const r of ALIGNMENT[version]) {
    for (const c of ALIGNMENT[version]) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      mark(r - 2, c - 2, r + 2, c + 2);
    }
  }
  if (version >= 7) { mark(size - 11, 0, size - 9, 5); mark(0, size - 11, 5, size - 9); }
  return map;
}

function decode(matrix) {
  const size = matrix.length;
  const version = (size - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 10, "버전 계산 실패");

  // 구조 점검
  assert.strictEqual(matrix[size - 8][8], 1, "다크 모듈이 검정이 아님");
  for (let i = 8; i < size - 8; i += 1) {
    assert.strictEqual(matrix[6][i], i % 2 === 0 ? 1 : 0, `가로 타이밍 패턴 오류 @${i}`);
    assert.strictEqual(matrix[i][6], i % 2 === 0 ? 1 : 0, `세로 타이밍 패턴 오류 @${i}`);
  }

  // 포맷 정보 두 사본을 각각 읽어 일치·유효성 확인
  const readFormat = (which) => {
    let bits = 0;
    for (let i = 0; i < 15; i += 1) {
      let bit;
      if (which === 0) {
        if (i < 6) bit = matrix[8][i];
        else if (i === 6) bit = matrix[8][7];
        else if (i === 7) bit = matrix[8][8];
        else if (i === 8) bit = matrix[7][8];
        else bit = matrix[14 - i][8];
      } else {
        bit = i < 8 ? matrix[8][size - 1 - i] : matrix[size - 15 + i][8];
      }
      bits |= bit << i;
    }
    return bits;
  };
  const format = readFormat(0);
  assert.strictEqual(format, readFormat(1), "포맷 정보 두 사본이 다름");
  const maskIndex = FORMAT_M.indexOf(format);
  assert.notStrictEqual(maskIndex, -1, `포맷 정보 ${format.toString(16)} 가 레벨 M 표에 없음`);

  if (version >= 7) {
    let vbits = 0;
    for (let i = 0; i < 18; i += 1) vbits |= matrix[size - 11 + (i % 3)][Math.floor(i / 3)] << i;
    assert.strictEqual(vbits, VERSION_INFO[version], "버전 정보 비트가 규격 표와 다름");
    let vbits2 = 0;
    for (let i = 0; i < 18; i += 1) vbits2 |= matrix[Math.floor(i / 3)][size - 11 + (i % 3)] << i;
    assert.strictEqual(vbits2, VERSION_INFO[version], "버전 정보 두 번째 사본 불일치");
  }

  // 마스크 해제 후 지그재그로 비트 읽기
  const fn = functionMap(version);
  const bits = [];
  let upward = true;
  for (let right = size - 1; right > 0; right -= 2) {
    if (right === 6) right -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let c = 0; c < 2; c += 1) {
        const col = right - c;
        if (fn[row][col]) continue;
        bits.push(matrix[row][col] ^ (MASKS[maskIndex](row, col) ? 1 : 0));
      }
    }
    upward = !upward;
  }
  assert.strictEqual(bits.length, TOTAL_CODEWORDS[version] * 8 + REMAINDER[version], "데이터 영역 비트 수가 규격과 다름");

  const codewords = [];
  for (let i = 0; i + 8 <= TOTAL_CODEWORDS[version] * 8; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    codewords.push(byte);
  }

  // 블록 되돌리기
  const [ecCount, g1, d1, g2, d2] = VERSIONS[version];
  const blockSizes = [...Array(g1).fill(d1), ...Array(g2).fill(d2)];
  const blocks = blockSizes.map(() => []);
  let p = 0;
  for (let i = 0; i < Math.max(...blockSizes); i += 1) {
    blockSizes.forEach((len, b) => { if (i < len) blocks[b].push(codewords[p++]); });
  }
  const ecBlocks = blockSizes.map(() => []);
  for (let i = 0; i < ecCount; i += 1) blockSizes.forEach((_, b) => ecBlocks[b].push(codewords[p++]));
  assert.strictEqual(p, codewords.length, "코드워드를 남김없이 소비하지 못함");

  // RS 신드롬이 모두 0이어야 한다 (오류정정 코드워드가 올바르게 계산됐다는 뜻)
  blocks.forEach((block, b) => {
    const full = [...block, ...ecBlocks[b]];
    for (let s = 0; s < ecCount; s += 1) {
      let value = 0;
      for (const byte of full) value = mul(value, EXP[s]) ^ byte;
      assert.strictEqual(value, 0, `블록 ${b} 신드롬 ${s} ≠ 0`);
    }
  });

  // 데이터 비트 → 원문
  const dataBits = [];
  for (const block of blocks) for (const byte of block) for (let i = 7; i >= 0; i -= 1) dataBits.push((byte >>> i) & 1);
  const take = (n, at) => { let v = 0; for (let i = 0; i < n; i += 1) v = (v << 1) | dataBits[at + i]; return v; };
  assert.strictEqual(take(4, 0), 0b0100, "바이트 모드 지시자가 아님");
  const countBits = version < 10 ? 8 : 16;
  const length = take(countBits, 4);
  const bytes = [];
  for (let i = 0; i < length; i += 1) bytes.push(take(8, 4 + countBits + i * 8));
  return { version, mask: maskIndex, text: Buffer.from(bytes).toString("utf8") };
}

console.log("\nQR 인코딩 → 독립 디코더 왕복");
const SAMPLES = [
  "otpauth://totp/Haegom:admin@corp.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Haegom&algorithm=SHA1&digits=6&period=30",
  "otpauth://totp/Haegom%20Portal:a@b.c?secret=ABCDEFGHIJKLMNOPQRSTUVWXYZ234567&issuer=Haegom%20Portal&algorithm=SHA1&digits=6&period=30",
  "a",
  "hello world",
  "https://haegom.corp.local/admin/auth",
  "한글도 바이트 모드로 들어간다",
];
for (const sample of SAMPLES) {
  check(`왕복 (${sample.length}자)`, () => {
    const result = decode(qr.toMatrix(sample));
    assert.strictEqual(result.text, sample);
  });
}
check("무작위 길이 1~213 왕복 200회", () => {
  for (let i = 0; i < 200; i += 1) {
    const length = 1 + Math.floor(Math.random() * 213);
    const text = crypto.randomBytes(length).toString("base64").slice(0, length);
    const result = decode(qr.toMatrix(text));
    assert.strictEqual(result.text, text, `길이 ${length} 실패`);
  }
});
check("모든 버전 경계에서 왕복", () => {
  for (const [version, capacity] of Object.entries(BYTE_CAPACITY_M)) {
    const text = "x".repeat(capacity);
    const result = decode(qr.toMatrix(text));
    assert.strictEqual(result.version, Number(version), `${capacity}자 → v${result.version} (기대 v${version})`);
    assert.strictEqual(result.text, text);
  }
});
check("용량 초과는 오류", () => {
  assert.throws(() => qr.toMatrix("x".repeat(214)), /too long/);
});
check("SVG 출력 형태", () => {
  const svg = qr.toSvg("otpauth://totp/x?secret=ABC");
  assert.ok(svg.startsWith("<svg "), "svg 로 시작해야 함");
  assert.ok(svg.includes("</svg>"));
  assert.ok(qr.toDataUrl("abc").startsWith("data:image/svg+xml;base64,"));
});

// ==========================================
// 4. MFA 정책 판정
// ==========================================
console.log("\nMFA 정책 (auth/mfa.js)");
const mfa = require("./mfa");
const off = mfa.defaultPolicy();
const strict = mfa.normalizePolicyInput({ local: { mode: "required" }, sso: { mode: "required", appliesTo: "admins" } }, off);
const oidcProvider = (over) => ({ id: "p", type: "oidc", mfa: mfa.normalizeProviderMfa(over || {}, "oidc") });
const samlProvider = (over) => ({ id: "s", type: "saml", mfa: mfa.normalizeProviderMfa(over || {}, "saml") });

check("기본값은 양쪽 모두 꺼짐", () => {
  assert.deepStrictEqual(off, { local: { mode: "off" }, sso: { mode: "off", appliesTo: "all", external: "required" } });
  assert.strictEqual(mfa.shouldRequestSsoMfa(oidcProvider(), off), false);
  assert.strictEqual(mfa.oidcAcrValues(oidcProvider(), off), "");
  assert.deepStrictEqual(mfa.samlAuthnContext(samlProvider(), off), []);
});
check("잘못된 값은 거부", () => {
  assert.throws(() => mfa.normalizePolicyInput({ local: { mode: "maybe" } }, off), /off/);
  assert.throws(() => mfa.normalizePolicyInput({ sso: { appliesTo: "everyone" } }, off), /all/);
});
check("로컬과 SSO 는 서로 영향을 주지 않는다", () => {
  const localOnly = mfa.normalizePolicyInput({ local: { mode: "required" } }, off);
  assert.strictEqual(localOnly.sso.mode, "off");
  assert.strictEqual(mfa.shouldRequestSsoMfa(oidcProvider(), localOnly), false);
  const ssoOnly = mfa.normalizePolicyInput({ sso: { mode: "required" } }, off);
  assert.strictEqual(ssoOnly.local.mode, "off");
  assert.strictEqual(mfa.localNextStep({ username: "a" }, ssoOnly), "none");
});
check("역할별 적용 범위", () => {
  assert.strictEqual(mfa.ssoMfaRequiredFor(oidcProvider(), strict, "admin"), true);
  assert.strictEqual(mfa.ssoMfaRequiredFor(oidcProvider(), strict, "user"), false);
  const all = mfa.normalizePolicyInput({ sso: { mode: "required", appliesTo: "all" } }, off);
  assert.strictEqual(mfa.ssoMfaRequiredFor(oidcProvider(), all, "user"), true);
});
check("provider 별 재정의 (inherit / off / required)", () => {
  assert.strictEqual(mfa.providerMode(oidcProvider(), strict), "required");
  assert.strictEqual(mfa.providerMode(oidcProvider({ mode: "off" }), strict), "off");
  assert.strictEqual(mfa.providerMode(oidcProvider({ mode: "required" }), off), "required");
  assert.strictEqual(mfa.shouldRequestSsoMfa(oidcProvider({ mode: "off" }), strict), false);
});
check("요구만(request) 모드는 검증하지 않는다", () => {
  const request = mfa.normalizePolicyInput({ sso: { mode: "request" } }, off);
  assert.strictEqual(mfa.oidcAcrValues(oidcProvider(), request), "mfa");
  assert.strictEqual(mfa.evaluateSso(oidcProvider(), request, "admin", { amr: ["pwd"] }).ok, true);
  assert.strictEqual(mfa.evaluateSso(oidcProvider(), request, "admin", { amr: ["pwd"] }).satisfied, false);
});
check("IdP 증거 판정 (acr / amr / AuthnContextClassRef)", () => {
  const ok = (provider, evidence) => mfa.evaluateSso(provider, strict, "admin", evidence).satisfied;
  assert.strictEqual(ok(oidcProvider(), { acr: "mfa" }), true);
  assert.strictEqual(ok(oidcProvider(), { amr: ["pwd", "otp"] }), true);
  assert.strictEqual(ok(oidcProvider(), { amr: ["pwd"] }), false);
  assert.strictEqual(ok(oidcProvider(), {}), false);
  assert.strictEqual(ok(samlProvider(), { authnContextClassRef: ["http://schemas.microsoft.com/claims/multipleauthn"] }), true);
  assert.strictEqual(ok(samlProvider(), { authnContextClassRef: ["urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport"] }), false);
  // 관리자가 직접 목록을 적으면 그 목록만 인정
  assert.strictEqual(ok(oidcProvider({ acceptedAcr: "urn:acme:loa3" }), { acr: "mfa" }), false);
  assert.strictEqual(ok(oidcProvider({ acceptedAcr: "urn:acme:loa3" }), { acr: "urn:acme:loa3" }), true);
});
check("필수인데 증거가 없으면 로그인 거부", () => {
  assert.strictEqual(mfa.evaluateSso(oidcProvider(), strict, "admin", { amr: ["pwd"] }).ok, false);
  assert.strictEqual(mfa.evaluateSso(oidcProvider(), strict, "user", { amr: ["pwd"] }).ok, true);
});
check("로컬 계정 단계 판정", () => {
  const plain = { username: "a" };
  const enrolled = { username: "b", mfa: { secret: "ABC", recoveryCodes: [{ hash: "x", usedAt: null }] } };
  assert.strictEqual(mfa.localNextStep(plain, off), "none");
  assert.strictEqual(mfa.localNextStep(plain, mfa.normalizePolicyInput({ local: { mode: "optional" } }, off)), "none");
  assert.strictEqual(mfa.localNextStep(plain, strict), "enroll");
  // 등록한 사람은 정책을 꺼도 계속 요구한다
  assert.strictEqual(mfa.localNextStep(enrolled, off), "verify");
  assert.strictEqual(mfa.localStatus(enrolled, off).recoveryCodesRemaining, 1);
  assert.strictEqual(mfa.localStatus(plain, strict).required, true);
});

console.log(failures === 0 ? "\n모두 통과 ✅" : `\n실패 ${failures}건 ❌`);
process.exit(failures === 0 ? 0 : 1);
