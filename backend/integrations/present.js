// ==========================================
// 보여줄 것 (cards · follow-ups)
//
//   도구 결과는 원칙적으로 포털에 내려보내지 않는다 (브라우저가 조작할 수 없어야 하므로).
//   여기는 그 원칙의 **명시적인 예외** 다: 커넥터가 "이건 사람에게 이렇게 보여도 된다" 고
//   직접 선언한 것만, 정해진 모양으로 깎아서 내보낸다.
//
//   - cards      : 레코드 한 건 = 카드 한 장. 모델이 문장으로 나열하는 것보다 항상 같은 모양이 나온다.
//   - followUps  : "이 장비에 문제가 있나요?" 같은 다음 한 걸음. 누르면 그 문장이 다음 질문으로 간다.
//                  (white glove — 답만 주고 끝내지 않는다)
//
//   커넥터가 실수해도 화면이 깨지면 안 되므로, 길이·개수·주소·종류를 전부 여기서 다시 깎는다.
// ==========================================
const { toolName } = require("./toolNames");

const MAX_CARDS = 8; // 한 번의 답변에 붙는 카드 총량
const MAX_FIELDS = 4; // 카드 한 장에 들어가는 항목 수 (그 이상은 카드가 아니라 표다)
const MAX_FOLLOW_UPS = 3;
const TONES = new Set(["neutral", "ok", "warn", "alert"]);

function text(value, max) {
  if (value === null || value === undefined) return "";
  const s = String(typeof value === "object" ? "" : value).replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function safeUrl(url) {
  const s = String(url || "").trim();
  return /^https?:\/\//i.test(s) ? s.slice(0, 500) : null;
}

function normalizeCard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = text(raw.title, 120);
  if (!title) return null; // 제목 없는 카드는 아무것도 말해 주지 않는다
  const fields = [];
  for (const field of Array.isArray(raw.fields) ? raw.fields : []) {
    if (!field || typeof field !== "object") continue;
    const label = text(field.label, 24);
    const value = text(field.value, 120);
    if (!label || !value) continue;
    fields.push({ label, value });
    if (fields.length >= MAX_FIELDS) break;
  }
  const card = { title };
  const icon = text(raw.icon, 8);
  const subtitle = text(raw.subtitle, 160);
  const badge = text(raw.badge, 32);
  const url = safeUrl(raw.url);
  if (icon) card.icon = icon;
  if (subtitle) card.subtitle = subtitle;
  if (badge) card.badge = badge;
  if (fields.length) card.fields = fields;
  if (url) card.url = url;
  if (TONES.has(raw.tone)) card.tone = raw.tone;
  return card;
}

// 액션이 선언한 cards(result) 를 실행해 카드 목록으로 (실패해도 답변은 그대로 나가야 한다)
function cardsFor(entry, result) {
  const build = entry && entry.action && entry.action.cards;
  if (typeof build !== "function") return [];
  let raw;
  try {
    raw = build(result);
  } catch (err) {
    console.warn(`[Haegom][present] ${entry.action.name} 카드 생성 실패: ${err.message}`);
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const cards = [];
  for (const item of raw) {
    const card = normalizeCard(item);
    if (card) cards.push(card);
    if (cards.length >= MAX_CARDS) break;
  }
  return cards;
}

// 액션이 선언한 followUps 중 (1) 지금 상황에 맞고 (2) 그 사람에게 실제로 켜져 있는 것만
function followUpsFor(entry, result, toolset) {
  const list = entry && entry.action && entry.action.followUps;
  if (!Array.isArray(list) || !list.length) return [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const label = text(item.label, 60);
    const prompt = text(item.prompt, 300);
    if (!label || !prompt) continue;
    if (typeof item.when === "function") {
      let ok = false;
      try {
        ok = Boolean(item.when(result));
      } catch {
        ok = false;
      }
      if (!ok) continue;
    }
    // 이 제안이 가리키는 동작이 꺼져 있거나 이 사람에게 허용되지 않으면 권하지 않는다
    const tool = item.requires ? toolName(entry.integration, { name: item.requires }) : null;
    if (tool && toolset && !toolset.byName[tool]) continue;
    // 어느 도구를 쓰려던 제안인지 같이 보낸다 — 다음 질문에서 그 도구를 바로 쥐여 주면
    // 작은 모델이 "어느 시스템을 열어야 하지" 부터 다시 헤매지 않는다
    out.push(tool ? { label, prompt, tool } : { label, prompt });
    if (out.length >= MAX_FOLLOW_UPS) break;
  }
  return out;
}

// 카드로 이미 보여 준 것을 모델이 문장으로 또 나열하면 화면에 같은 내용이 두 번 나온다
function shownNote(count) {
  return (
    `[shown to the person] ${count} record${count === 1 ? "" : "s"} from this result ` +
    "are already displayed as cards with their key details. Do not list those fields again — " +
    "say what they mean, what stands out, or what to do next, in one or two short sentences."
  );
}

// ------------------------------------------
// 출처 (sources)
//   "어디 가서 찾았고 어디서 가져왔는지" 를 답변 아래에 보여 준다.
//   액션이 sources(result, args) 를 선언하면, 여기서 주소·길이를 다시 깎아 번호를 붙인다.
//   번호는 한 답변 안에서 이어지고(검색을 두 번 해도 1, 2, 3 …), 같은 주소는 같은 번호를 쓴다.
//   모델에게도 같은 번호를 알려 줘서 문장 끝에 [1] 처럼 달 수 있게 한다.
// ------------------------------------------
const MAX_SOURCES = 12;
const MAX_SEARCHES = 6;

function siteOf(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

// turn.sources = { searches: [검색한 말], items: [{ n, url, title, site, read }] }
function addSources(turn, entry, args, result) {
  const build = entry && entry.action && entry.action.sources;
  if (typeof build !== "function") return 0;
  let raw;
  try {
    raw = build(result, args);
  } catch (err) {
    console.warn(`[Haegom][present] ${entry.action.name} 출처 생성 실패: ${err.message}`);
    return 0;
  }
  if (!Array.isArray(raw)) return 0;
  if (!turn.sources || typeof turn.sources !== "object") turn.sources = { searches: [], items: [] };
  const book = turn.sources;
  let added = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const query = text(item.query, 120);
    if (query && !book.searches.includes(query) && book.searches.length < MAX_SEARCHES) book.searches.push(query);
    const url = safeUrl(item.url);
    if (!url) continue;
    let source = book.items.find((s) => s.url === url);
    if (!source) {
      if (book.items.length >= MAX_SOURCES) continue;
      source = { n: book.items.length + 1, url, title: text(item.title, 140) || siteOf(url), site: text(item.site, 80) || siteOf(url) };
      book.items.push(source);
    } else if (item.title && (!source.title || source.title === source.site)) {
      source.title = text(item.title, 140);
    }
    // 검색 결과 목록에만 나온 곳과, 본문까지 열어 읽은 곳을 구분한다
    if (item.read) source.read = true;
    added++;
    if (typeof item.mark === "function") {
      try {
        item.mark(source.n);
      } catch {
        /* 번호를 못 달아도 출처 목록은 그대로 나간다 */
      }
    }
  }
  return added;
}

function publicSources(turn) {
  const book = turn && turn.sources;
  if (!book || !Array.isArray(book.items) || (!book.items.length && !(book.searches || []).length)) return null;
  return { searches: (book.searches || []).slice(0, MAX_SEARCHES), items: book.items.slice(0, MAX_SOURCES) };
}

// 출처 목록은 화면이 따로 보여 준다 — 모델은 번호만 달면 된다
function sourcesNote() {
  return (
    "[sources] Each item above has a ref number. Right after a sentence that uses something from an item, put its number in square brackets, like [1] or [2][3]. " +
    "The numbered list of sources (title, site, link) is shown to the person under your answer automatically, so do not paste raw links and do not write a sources list yourself."
  );
}

module.exports = { cardsFor, followUpsFor, shownNote, normalizeCard, addSources, publicSources, sourcesNote, MAX_CARDS, MAX_FIELDS, MAX_FOLLOW_UPS, MAX_SOURCES };
