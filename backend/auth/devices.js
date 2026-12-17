// ==========================================
// 등록한 기기 — 사무실 밖(회사.haegom.com)에서는 등록한 기기만 들어온다 (2026-12-15 · 16, 주인 결정)
//
//   왜: 주소가 인터넷에 열려 있다. 비밀번호만으로 열면 새어 나간 비밀번호 하나로 회사 메일 · 일정이 열린다.
//       인증 앱은 IT 를 모르는 사무실에 문턱이 높다 → "이 사람이 받은 링크를 연 기기" 를 두 번째 열쇠로 쓴다.
//
//   기기가 등록되는 길 (모두 밖 주소에서만 — 쿠키는 주소마다 따로라서, 사무실 안 주소에서 받은 쿠키는 밖에서 안 보인다):
//     1. 초대 · 비밀번호 재설정 링크를 연 기기 (관리자가 그 사람에게 보낸 링크다)
//     2. "기기 등록 링크" 를 연 기기 — 본인이 이미 들어온 화면에서 만들거나(10분), 관리자가 만들어 준다(24시간)
//     3. 인증 앱 6자리를 통과한 기기 (인증 앱을 쓰는 사람)
//
//   규칙: 90일 동안 안 쓰면 풀린다 (쓸 때마다 다시 90일). 한 사람에 5대까지.
//   저장: 계정의 devices 배열 [{ id, hash, label, via, createdAt, lastSeenAt }]. 쿠키의 값은 저장하지 않고 해시만 둔다.
//   쿠키 하나(haegom_device)는 "이 브라우저" 를 뜻한다 — 같은 브라우저를 두 사람이 쓰면 각자의 계정에 같은 해시가 들어간다.
// ==========================================
const crypto = require("crypto");

const COOKIE = "haegom_device";
const MAX_DEVICES = 5;
const IDLE_DAYS = 90;
const IDLE_MS = IDLE_DAYS * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 12 * 60 * 60 * 1000; // 마지막으로 쓴 때는 반나절에 한 번만 고쳐 적는다
const SELF_LINK_TTL_MS = 10 * 60 * 1000;
const ADMIN_LINK_TTL_MS = 24 * 60 * 60 * 1000;

const hash = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

/** 요청이 들고 온 "이 브라우저" 의 값. 없거나 모양이 이상하면 null */
function cookieOf(req) {
  const raw = String((req.headers && req.headers.cookie) || "");
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === COOKIE) {
      const value = part.slice(at + 1).trim();
      return /^[A-Za-z0-9_-]{30,80}$/.test(value) ? value : null;
    }
  }
  return null;
}

function setCookie(res, value) {
  res.cookie(COOKIE, value, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: IDLE_MS });
}

/** 살아 있는 기기만 (90일 넘게 안 쓴 것은 등록이 풀린 것으로 본다) */
function alive(account, now = Date.now()) {
  return (Array.isArray(account && account.devices) ? account.devices : []).filter((d) => d && d.hash && now - Date.parse(d.lastSeenAt || d.createdAt) < IDLE_MS);
}

/** 이 요청의 브라우저가 이 계정에 등록된 기기인가 → 그 기기, 아니면 null */
function match(req, account, now = Date.now()) {
  const value = cookieOf(req);
  if (!value) return null;
  const h = hash(value);
  return alive(account, now).find((d) => d.hash === h) || null;
}

/** "갤럭시 · Chrome" 처럼 사람이 알아볼 이름 */
function labelOf(req) {
  const ua = String((req.headers && req.headers["user-agent"]) || "");
  const device = /iPhone/.test(ua) ? "아이폰" : /iPad/.test(ua) ? "아이패드" : /Android/.test(ua) ? (/SM-|Samsung/i.test(ua) ? "갤럭시" : "안드로이드 폰") : /Macintosh|Mac OS X/.test(ua) ? "Mac" : /Windows/.test(ua) ? "윈도우 PC" : /Linux/.test(ua) ? "리눅스 PC" : "기기";
  const browser = /SamsungBrowser/.test(ua) ? "삼성 인터넷" : /Edg\//.test(ua) ? "Edge" : /Whale/.test(ua) ? "웨일" : /KAKAOTALK/i.test(ua) ? "카카오톡" : /NAVER/.test(ua) ? "네이버 앱" : /CriOS|Chrome\//.test(ua) ? "Chrome" : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${device} · ${browser}` : device;
}

class DeviceError extends Error {
  constructor(message, code) {
    super(message);
    this.status = 409;
    this.code = code;
  }
}

/**
 * 이 브라우저를 이 계정의 기기로 등록한다 (draft 의 계정을 고친다 — 문서를 고치는 곳 안에서 부른다).
 *   이미 등록돼 있으면 마지막으로 쓴 때만 고친다. 5대가 찼으면 DeviceError("device_limit").
 * @returns {{ device, value }} value 는 쿠키에 넣을 값
 */
function register(account, req, { via, now = Date.now() } = {}) {
  account.devices = alive(account, now); // 풀린 것은 이참에 지운다
  const value = cookieOf(req) || crypto.randomBytes(32).toString("base64url");
  const h = hash(value);
  const stamp = new Date(now).toISOString();
  let device = account.devices.find((d) => d.hash === h);
  if (device) {
    device.lastSeenAt = stamp;
  } else {
    if (account.devices.length >= MAX_DEVICES) throw new DeviceError(`기기는 ${MAX_DEVICES}대까지 등록할 수 있어요. 안 쓰는 기기를 끊은 뒤 다시 해 주세요.`, "device_limit");
    device = { id: crypto.randomBytes(6).toString("hex"), hash: h, label: labelOf(req), via: via || "link", createdAt: stamp, lastSeenAt: stamp };
    account.devices.push(device);
  }
  delete account.deviceRequestedAt;
  return { device, value };
}

/** 마지막으로 쓴 때를 고쳐 적어야 하는가 (반나절에 한 번) */
const stale = (device, now = Date.now()) => now - Date.parse(device.lastSeenAt || device.createdAt) > TOUCH_EVERY_MS;

function remove(account, id) {
  const before = (account.devices || []).length;
  account.devices = (account.devices || []).filter((d) => d.id !== id);
  return account.devices.length < before;
}

/** 화면에 보여 줄 기기 (해시는 주지 않는다) */
function view(account, req, now = Date.now()) {
  const mine = req ? match(req, account, now) : null;
  return alive(account, now)
    .map((d) => ({
      id: d.id,
      label: d.label || "기기",
      via: d.via || "link",
      createdAt: d.createdAt,
      lastSeenAt: d.lastSeenAt || d.createdAt,
      expiresAt: new Date(Date.parse(d.lastSeenAt || d.createdAt) + IDLE_MS).toISOString(),
      current: Boolean(mine && mine.id === d.id),
    }))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

/** 밖에서 쓰기가 켜져 있는가 — 꺼져 있으면 기기 등록은 화면에 나오지 않는다 */
function active() {
  try {
    return require("../system/outsideAccess").isEnabled();
  } catch {
    return false;
  }
}

/** 밖 주소 (https://회사.haegom.com). 꺼져 있으면 null */
function outsideUrl() {
  try {
    const status = require("../system/outsideAccess").status();
    return status.enabled && status.url ? status.url : null;
  } catch {
    return null;
  }
}

module.exports = { COOKIE, MAX_DEVICES, IDLE_DAYS, SELF_LINK_TTL_MS, ADMIN_LINK_TTL_MS, DeviceError, cookieOf, setCookie, alive, match, register, stale, remove, view, labelOf, active, outsideUrl };
