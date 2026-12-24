// ==========================================
// 챙김 장부의 규칙 — 훑어본 메일에서 "챙길 일" 을 찾는다 (agent/ledger.js 가 부른다)
//
//   AI 를 부르지 않는다. 읽은 메일을 정해진 규칙으로만 본다 — 빠르고, 지어내지 않고, 점검할 수 있다.
//   그래서 놓치는 것이 있다 (돌려 말한 부탁, 그림으로 온 청구서). 잘못 잡는 것보다 놓치는 쪽을 골랐다:
//   틀린 알림이 잦으면 사장님이 장부를 안 보게 된다.
//
//   세 가지를 찾는다
//     reply   답장 빠뜨린 메일 — 사람이 나에게 직접 보낸, 묻거나 부탁하는 메일인데 그 뒤로 내가 그 사람에게 보낸 메일이 없다
//     promise 약속 뒤처리     — 내가 보낸 메일에 "보내드리겠습니다" 가 있는데 그 뒤로 그 사람에게 보낸 것이 없다
//     due     만기            — 갱신 · 만료 · 결제 안내 메일에 적힌 날짜
//
//   들어오는 메일의 모양은 connectors/mail.js · google.js 의 scan_mail 결과다.
// ==========================================
const TZ = "Asia/Seoul";
const DAY = 24 * 60 * 60 * 1000;

const ymdOf = (date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
const addDays = (ymd, days) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const weekdayOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay();
const validYmd = (y, m, d) => {
  const ymd = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return !Number.isNaN(Date.parse(`${ymd}T00:00:00Z`)) && new Date(`${ymd}T00:00:00Z`).toISOString().slice(0, 10) === ymd ? ymd : null;
};
const monthDay = (ymd) => `${Number(ymd.slice(5, 7))}월 ${Number(ymd.slice(8, 10))}일`;
const clip = (text, max) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));

/** 제목에서 "RE:" "FW:" "답장:" 을 떼고 비교할 수 있게 만든다 */
function normSubject(subject) {
  let s = String(subject || "").trim();
  for (let i = 0; i < 6; i += 1) {
    const next = s.replace(/^\s*(re|fw|fwd|답장|회신|전달|답변)\s*(\[\d+\])?\s*[:：]\s*/i, "");
    if (next === s) break;
    s = next;
  }
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** 내가 쓴 부분만 — 아래에 붙은 예전 메일(인용)은 뗀다 */
function ownText(text) {
  const lines = String(text || "").split(/\r?\n/);
  const out = [];
  for (const line of lines) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*-{2,}\s*(original message|원본\s?메일|원본\s?메시지|forwarded message)\s*-{2,}/i.test(line)) break;
    if (/^\s*On .{5,80} wrote:\s*$/i.test(line)) break;
    if (/^\s*\d{4}[년.\-/]\s?\d{1,2}[월.\-/]\s?\d{1,2}.{0,40}(작성|wrote|님이 보낸|썼습니다)\s*[:：]?\s*$/.test(line)) break;
    if (/^\s*(보낸\s?사람|from)\s*[:：].+@/i.test(line) && out.length) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

const isAd = (subject) => /^\s*[(\[（]\s*광고\s*[)\]）]/.test(String(subject || ""));
const nameOf = (person) => String((person && (person.name || person.address)) || "").trim() || "보낸 사람";

// ------------------------------------------
// 1. 답장 빠뜨린 메일
// ------------------------------------------
const ASKS = /(\?|？|부탁\s?드|부탁합니다|요청\s?드|문의\s?드|문의합니다|회신\s?(부탁|바랍|주)|답변\s?(부탁|바랍|주)|알려\s?주(세요|시|십)|확인\s?(부탁|해\s?주)|가능(할까요|한지|하신지|한가요)|보내\s?주(세요|시|십)|견적|please (let|send|confirm|advise|reply)|could you|can you|let me know|get back to)/i;
const REPLY_AFTER_MS = 24 * 60 * 60 * 1000; // 온 지 하루가 지나야 "빠뜨렸다" 고 본다
const REPLY_WINDOW_DAYS = 14;

function unanswered({ inbox, sent, me, now }) {
  // 보낸편지함을 못 읽었으면 답장했는지 알 수 없다 — 아무것도 말하지 않는다
  if (!Array.isArray(sent)) return [];
  const mine = String(me || "").toLowerCase();
  const sentTimes = sent.map((s) => ({ ...s, at: Date.parse(s.date) || 0 }));
  const latest = new Map(); // 보낸 사람 + 제목 → 가장 나중 메일
  for (const m of inbox || []) {
    const at = Date.parse(m.date) || 0;
    const from = (m.from && m.from.address) || "";
    if (!at || !from || m.bulk || isAd(m.subject)) continue;
    if (from === mine) continue;
    // 나에게 직접 온 것만 (참조로만 받은 것은 내가 답할 메일이 아닌 경우가 많다)
    if (mine && Array.isArray(m.to) && m.to.length && !m.to.includes(mine)) continue;
    if (now.getTime() - at < REPLY_AFTER_MS || now.getTime() - at > REPLY_WINDOW_DAYS * DAY) continue;
    if (!ASKS.test(`${m.subject}\n${ownText(m.text)}`)) continue;
    const key = `${from}|${normSubject(m.subject)}`;
    const before = latest.get(key);
    if (!before || before.at < at) latest.set(key, { ...m, at });
  }
  const out = [];
  for (const m of latest.values()) {
    const from = m.from.address;
    // 그 뒤로 그 사람에게 보낸 메일이 하나라도 있으면 챙긴 것으로 본다 (답장이든 새 메일이든)
    const answered = sentTimes.some((s) => s.at > m.at && (s.to.includes(from) || s.cc.includes(from) || (m.messageId && (s.inReplyTo === m.messageId || s.references.includes(m.messageId)))));
    if (answered) continue;
    const ago = Math.max(1, daysBetween(ymdOf(new Date(m.at)), ymdOf(now)));
    out.push({
      kind: "reply",
      key: `reply:${m.messageId || `${from}:${m.id}`}`,
      title: `${nameOf(m.from)} 님 메일에 아직 답장하지 않았어요`,
      detail: `‘${clip(m.subject, 60)}’ · ${ago}일 전에 왔어요`,
      due: null,
      at: new Date(m.at).toISOString(),
      button: "답장 초안 쓰기",
      prompt: `${nameOf(m.from)}(${from}) 님이 보낸 '${clip(m.subject, 80)}' 메일을 읽고 답장 초안 써 줘`,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// ------------------------------------------
// 2. 약속 뒤처리 — 내가 보낸 메일의 "…드리겠습니다"
// ------------------------------------------
// send: 무언가를 보내 주겠다고 했다 → 그 뒤 그 사람에게 첨부나 링크가 있는 메일이 가야 지킨 것
// tell: 연락 · 회신 · 알려 주겠다고 했다 → 그 뒤 그 사람에게 메일이 가면 지킨 것
const WILL = "(드리겠습니다|드리겠어요|드리도록\\s?하겠습니다|드릴게요|드릴께요|하겠습니다|할게요|할께요)";
const SEND = new RegExp(`(보내|전달|송부|공유|첨부|발송|전송)\\s?(해\\s?)?${WILL}`);
const TELL = new RegExp(`(회신|연락|답변|답장|안내|말씀|알려)\\s?(해\\s?)?${WILL}`);
const SEND_EN = /\b(i\s?(will|'ll)|we\s?(will|'ll))\s+(send|share|forward|attach)\b/i;
const TELL_EN = /\b(i\s?(will|'ll)|we\s?(will|'ll))\s+(get back|let you know|follow up|reply|update you)\b/i;
const WEEKDAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

/** 약속한 문장에 적힌 때 ("내일", "금요일까지", "12월 30일까지") → 날짜. 없으면 보낸 날에서 평일 이틀 뒤 */
function promiseDue(sentence, sentYmd) {
  const s = String(sentence);
  const dated = findDates(s, sentYmd)[0];
  if (dated) return dated.ymd;
  if (/오늘|금일|today/i.test(s)) return sentYmd;
  if (/내일|명일|tomorrow/i.test(s)) return addDays(sentYmd, 1);
  if (/모레/.test(s)) return addDays(sentYmd, 2);
  const wd = s.match(/(다음\s?주\s?)?([월화수목금])요일/);
  if (wd) {
    const target = WEEKDAYS_KO.indexOf(wd[2]);
    // "다음 주 금요일" = 다음 월요일로 간 뒤 그 요일까지
    if (wd[1]) return addDays(sentYmd, ((8 - weekdayOf(sentYmd)) % 7 || 7) + (target - 1));
    return addDays(sentYmd, (target - weekdayOf(sentYmd) + 7) % 7);
  }
  if (/다음\s?주|차주|next week/i.test(s)) return addDays(sentYmd, ((5 - weekdayOf(sentYmd) + 7) % 7) + 7); // 다음 주 금요일
  if (/이번\s?주|금주|this week/i.test(s)) return addDays(sentYmd, (5 - weekdayOf(sentYmd) + 7) % 7); // 이번 주 금요일
  let due = sentYmd;
  for (let left = 2; left > 0; ) {
    due = addDays(due, 1);
    if (![0, 6].includes(weekdayOf(due))) left -= 1;
  }
  return due;
}

function promises({ sent, me, now }) {
  if (!Array.isArray(sent)) return [];
  const mine = String(me || "").toLowerCase();
  const today = ymdOf(now);
  const all = sent.map((s) => ({ ...s, at: Date.parse(s.date) || 0 })).filter((s) => s.at);
  const out = [];
  for (const m of all) {
    const others = [...m.to, ...m.cc].filter((a) => a && a !== mine);
    if (!others.length || m.to.every((a) => a === mine)) continue; // 나에게 보낸 메일 (해곰의 알림 포함)
    const body = ownText(m.text);
    const sentences = body.split(/(?<=[.!?。\n])\s*/).map((x) => x.trim()).filter(Boolean);
    let hit = null;
    for (const sentence of sentences) {
      const type = SEND.test(sentence) || SEND_EN.test(sentence) ? "send" : TELL.test(sentence) || TELL_EN.test(sentence) ? "tell" : null;
      if (!type) continue;
      // "첨부해 드리겠습니다" 인데 이 메일에 첨부가 있으면 이미 보낸 것이다
      if (type === "send" && m.attachments > 0 && /첨부|attach/i.test(sentence)) continue;
      hit = { type, sentence };
      break;
    }
    if (!hit) continue;
    const kept = all.some((s) => {
      if (s.at <= m.at || !s.to.concat(s.cc).some((a) => m.to.includes(a))) return false;
      return hit.type === "tell" || s.attachments > 0 || /https?:\/\//.test(ownText(s.text));
    });
    if (kept) continue;
    const sentYmd = ymdOf(new Date(m.at));
    const due = promiseDue(hit.sentence, sentYmd);
    // 약속한 날이 오기 전에는 말하지 않는다 — 아직 늦은 것이 아니다
    if (due > today) continue;
    const who = (m.toNames && m.toNames[0]) || m.to[0];
    out.push({
      kind: "promise",
      key: `promise:${m.messageId || m.id}`,
      title: `${who} 님께 약속한 것을 아직 안 보낸 것 같아요`,
      detail: `${monthDay(sentYmd)} 메일 ‘${clip(m.subject, 40)}’ 에서 “${clip(hit.sentence.replace(/\s+/g, " "), 70)}”`,
      due,
      at: new Date(m.at).toISOString(),
      button: hit.type === "send" ? "보낼 메일 쓰기" : "연락 메일 쓰기",
      prompt: `${who}(${m.to[0]}) 님께 '${clip(normSubject(m.subject) || m.subject, 60)}' 건으로 약속한 것을 보내는 메일 초안 써 줘. 보낼 내용: `,
      fill: true,
    });
  }
  return out.sort((a, b) => String(a.due).localeCompare(String(b.due)));
}

// ------------------------------------------
// 3. 만기 — 갱신 · 만료 · 결제 안내 메일의 날짜
// ------------------------------------------
const DUE_WORDS = /(만료|만기|갱신|연장\s?신청|결제\s?예정|자동\s?결제|정기\s?결제|납부\s?기한|납부기한|납기|납부\s?마감|사용\s?기한|유효\s?기간|마감일|까지\s?(납부|결제|입금|갱신|연장)|expir|renew|due date|payment due|will be charged)/gi;
// 만기처럼 보이지만 챙길 일이 아닌 것 — 쿠폰 · 포인트 · 행사
const NOT_DUE = /(쿠폰|포인트|적립금|마일리지|이벤트|할인|특가|세일|혜택|프로모션|coupon|sale|offer)/i;
const MONTHS_EN = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** 글에서 날짜를 찾는다. 해가 없으면 base(메일을 받은 날) 뒤에 오는 가장 가까운 그날로 본다 */
function findDates(text, baseYmd) {
  const s = String(text || "");
  const out = [];
  const taken = [];
  const push = (ymd, index, length) => {
    if (ymd) out.push({ ymd, index });
    taken.push([index, index + length]);
  };
  for (const m of s.matchAll(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*일?/g)) push(validYmd(m[1], m[2], m[3]), m.index, m[0].length);
  const free = (index) => !taken.some(([a, b]) => index >= a && index < b);
  const baseYear = Number(String(baseYmd).slice(0, 4));
  const nearest = (month, day) => {
    const same = validYmd(baseYear, month, day);
    if (same && same >= addDays(baseYmd, -1)) return same;
    return validYmd(baseYear + 1, month, day);
  };
  for (const m of s.matchAll(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g)) if (free(m.index)) push(nearest(m[1], m[2]), m.index, m[0].length);
  for (const m of s.matchAll(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(20\d{2}))?/gi)) {
    const month = MONTHS_EN.indexOf(m[1].toLowerCase()) + 1;
    push(m[3] ? validYmd(m[3], month, m[2]) : nearest(month, m[2]), m.index, m[0].length);
  }
  return out.sort((a, b) => a.index - b.index);
}

function dues({ inbox, me, now }) {
  const mine = String(me || "").toLowerCase();
  const today = ymdOf(now);
  const best = new Map();
  for (const m of inbox || []) {
    const at = Date.parse(m.date) || 0;
    if (!at || isAd(m.subject) || (m.from && m.from.address === mine)) continue;
    if (NOT_DUE.test(m.subject)) continue;
    const whole = `${m.subject}\n${ownText(m.text)}`;
    const base = ymdOf(new Date(at));
    const dates = findDates(whole, base);
    if (!dates.length) continue;
    let found = null;
    for (const word of whole.matchAll(DUE_WORDS)) {
      // 낱말 바로 뒤(100자)나 바로 앞(40자)에 적힌 날짜 — 가까운 것부터
      const near = dates
        .map((d) => ({ ...d, gap: d.index >= word.index ? d.index - word.index : (word.index - d.index) * 2.5 }))
        .filter((d) => (d.index >= word.index ? d.gap <= 100 : word.index - d.index <= 40))
        .sort((a, b) => a.gap - b.gap)[0];
      if (near && near.ymd >= base && daysBetween(base, near.ymd) <= 400 && (!found || near.gap < found.gap)) found = { ...near, word: word[0] };
    }
    if (!found) continue;
    // 지난 지 사흘이 넘은 것은 이미 늦었다 — 장부에 올리지 않는다
    if (daysBetween(found.ymd, today) > 3) continue;
    const key = `due:${(m.from && m.from.address) || ""}:${normSubject(m.subject).replace(/\d+/g, "#").slice(0, 60)}:${found.ymd}`;
    const before = best.get(key);
    if (before && before.at >= at) continue;
    best.set(key, {
      kind: "due",
      key,
      title: clip(m.subject, 70),
      detail: `${nameOf(m.from)} · ${monthDay(found.ymd)}까지`,
      due: found.ymd,
      at: new Date(at).toISOString(),
      button: "메일 보기",
      prompt: `${nameOf(m.from)} 에서 온 '${clip(m.subject, 80)}' 메일 찾아서 무엇을 언제까지 해야 하는지 알려 줘`,
    });
  }
  return [...best.values()].sort((a, b) => a.due.localeCompare(b.due));
}

/** 훑어본 메일 한 벌에서 챙길 일을 모두 찾는다 */
function fromMail(scan, now = new Date()) {
  const input = { inbox: (scan && scan.inbox) || [], sent: scan && Array.isArray(scan.sent) ? scan.sent : null, me: (scan && scan.address) || "", now };
  return [...unanswered(input), ...promises(input), ...dues(input)];
}

module.exports = { fromMail, unanswered, promises, dues, findDates, normSubject, ownText, promiseDue, _internals: { ymdOf, addDays, daysBetween, monthDay, TZ } };
