// ==========================================
// 기본 제공 flow — 일반 업무 (메일 · 일정)
//   ServiceNow · Jira 가 없는 사무실에도 있는 일들. 어느 사무실에서나 날마다 하는 것을 flow 로 정해 둔다:
//   해곰이 순서를 지어내지 않고, 정해진 대로 가져오고, 가져온 것만으로 답한다.
//
//   연결은 종류로 가리킨다 ("kind:mail") — 메일을 주소+비밀번호로 연결했든 Google 로그인으로 연결했든 같은 flow 가 돈다
//   (두 연결은 동작 이름과 결과 모양이 같다: search_mail · read_mail · list_events). 사람마다 자기 계정으로 돈다.
//
//   지금은 읽기만 한다. 보내기 · 일정 넣기가 들어가는 flow(답장 보내기, 회의 잡기)는 받는 사람 주소를 다루는 방식을 정한 뒤에 넣는다.
// ==========================================
const MAIL = "kind:mail";

const tool = (id, label, action, args) => ({ id, type: "tool", label, integration: MAIL, action, arguments: args || {} });
const reply = (id, message, label = "답하기") => ({ id, type: "reply", label, message });
const ifEmpty = (id, label, left, goto) => ({ id, type: "branch", label, when: [{ left, op: "empty", goto }] });

const ONLY_THIS = "아래에 있는 것만으로 답하고, 없는 내용은 덧붙이지 마세요.";

module.exports = [
  {
    id: "office_unread_mail",
    rev: 1,
    label: "안 읽은 메일 정리",
    icon: "📬",
    description: "안 읽은 메일을 정리해 달라고 할 때 쓴다 ('안 읽은 메일 정리해 줘', '새 메일 뭐 왔어?'). 특정 메일을 찾을 때는 메일 찾기를 쓴다.",
    definition: {
      inputs: [{ key: "days", label: "최근 며칠", type: "integer", required: false, fillBy: "ai", default: 3, min: 1, max: 30, description: "며칠 치를 볼지. 말이 없으면 3" }],
      steps: [
        tool("search", "안 읽은 메일 가져오기", "search_mail", { unread: true, days: "{{default(input.days, 3)}}", limit: 15 }),
        ifEmpty("none", "없으면", "{{steps.search.result.messages}}", "empty"),
        reply(
          "say",
          `안 읽은 메일 {{count(steps.search.result.messages)}}통이에요. 급해 보이는 것부터, 한 통에 한 줄씩 (보낸 사람 · 제목 · 무슨 내용인지) 정리해 주세요. ${ONLY_THIS}\n\n{{json(steps.search.result.messages)}}`,
          "정리해서 보여 주기"
        ),
        reply("empty", "최근 {{default(input.days, 3)}}일 동안 안 읽은 메일이 없어요.", "없다고 알리기"),
      ],
    },
  },

  {
    id: "office_find_mail",
    rev: 1,
    label: "메일 찾기",
    icon: "🔎",
    description: "특정 메일을 찾아 달라고 할 때 쓴다 ('견적서 메일 찾아 줘', '김 과장이 보낸 메일'). 안 읽은 메일 전체는 안 읽은 메일 정리를 쓴다.",
    definition: {
      inputs: [
        { key: "query", label: "찾을 말", type: "string", required: false, fillBy: "ai", description: "제목이나 본문에 있을 낱말만. 사람이 말한 그대로, 지어내지 않는다" },
        { key: "from", label: "보낸 사람", type: "string", required: false, fillBy: "ai", description: "보낸 사람을 말했을 때만 — 이름이나 주소 일부" },
        { key: "days", label: "최근 며칠", type: "integer", required: false, fillBy: "ai", default: 30, min: 1, max: 365 },
      ],
      steps: [
        tool("search", "메일 찾기", "search_mail", { query: "{{default(input.query, \"\")}}", from: "{{default(input.from, \"\")}}", days: "{{default(input.days, 30)}}", limit: 10 }),
        ifEmpty("none", "없으면", "{{steps.search.result.messages}}", "empty"),
        reply("say", `찾은 메일이에요. 한 통에 한 줄씩 (보낸 사람 · 제목 · 날짜) 보여 주세요. ${ONLY_THIS}\n\n{{json(steps.search.result.messages)}}`, "찾은 것 보여 주기"),
        reply("empty", "그런 메일을 찾지 못했어요. 다른 낱말이나 보낸 사람으로 다시 찾아볼까요?", "못 찾았다고 알리기"),
      ],
    },
  },

  {
    id: "office_schedule",
    rev: 1,
    label: "일정 보기",
    icon: "🗓️",
    description: "연결한 캘린더의 일정을 물을 때 쓴다 ('오늘 일정 알려 줘', '이번 주 일정'). 일정을 넣거나 바꾸는 데는 쓰지 않는다.",
    definition: {
      inputs: [{ key: "days", label: "며칠 치", type: "integer", required: false, fillBy: "ai", default: 1, min: 1, max: 31, description: "오늘만이면 1, 이번 주면 7" }],
      steps: [
        tool("events", "일정 가져오기", "list_events", { days: "{{default(input.days, 1)}}", limit: 30 }),
        ifEmpty("none", "없으면", "{{steps.events.result.events}}", "empty"),
        reply("say", `일정이에요. 시간 순서대로, 한 줄에 하나씩 (언제 · 무엇 · 어디서) 보여 주세요. ${ONLY_THIS}\n\n{{json(steps.events.result.events)}}`, "일정 보여 주기"),
        reply("empty", "그 기간에는 캘린더에 잡힌 일정이 없어요.", "없다고 알리기"),
      ],
    },
  },

  {
    id: "office_briefing",
    rev: 1,
    label: "오늘 브리핑",
    icon: "☀️",
    description: "하루를 시작하며 챙길 것을 한 번에 물을 때 쓴다 ('오늘 브리핑 해 줘', '오늘 뭐 챙겨야 해?'). 오늘 일정과 안 읽은 메일을 같이 본다.",
    definition: {
      inputs: [],
      steps: [
        tool("events", "오늘 일정 가져오기", "list_events", { days: 1, limit: 20 }),
        tool("mail", "안 읽은 메일 가져오기", "search_mail", { unread: true, days: 2, limit: 10 }),
        reply(
          "say",
          `오늘 챙길 것을 짧게 정리해 주세요. 먼저 오늘 일정(시간 순서), 그다음 안 읽은 메일 중 답해야 할 것. 둘 다 없으면 없다고만 말해 주세요. ${ONLY_THIS}\n\n오늘 일정:\n{{json(steps.events.result.events)}}\n\n안 읽은 메일:\n{{json(steps.mail.result.messages)}}`,
          "브리핑하기"
        ),
      ],
    },
  },
];
