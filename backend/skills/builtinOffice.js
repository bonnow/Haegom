// ==========================================
// 기본 제공 flow — 일반 업무 (메일 · 일정)
//   ServiceNow · Jira 가 없는 사무실에도 있는 일들. 어느 사무실에서나 날마다 하는 것을 flow 로 정해 둔다:
//   해곰이 순서를 지어내지 않고, 정해진 대로 가져오고, 가져온 것만으로 답한다.
//
//   연결은 종류로 가리킨다 ("kind:mail") — 메일을 주소+비밀번호로 연결했든 Google 로그인으로 연결했든 같은 flow 가 돈다
//   (두 연결은 동작 이름과 결과 모양이 같다: search_mail · read_mail · list_events). 사람마다 자기 계정으로 돈다.
//
//   보내거나 일정을 넣는 flow 는 반드시 확인 카드를 먼저 띄운다 (무엇을 · 누구에게). 승인은 바로 뒤의 동작에만 붙는다.
//   받는 사람은 address() 로 메일 주소만 꺼낸다 — 주소를 못 찾으면 보내는 동작이 멈춘다 (엉뚱한 곳으로 나가지 않는다).
//   해곰 캘린더(일정 넣기 · 보기)는 연결이 아니라 해곰에 들어 있는 동작이다: integration "haegom".
// ==========================================
const MAIL = "kind:mail";

const HAEGOM = "haegom";

const tool = (id, label, action, args, extra = {}) => ({ id, type: "tool", label, integration: MAIL, action, arguments: args || {}, ...extra });
const cal = (id, label, action, args, extra = {}) => ({ id, type: "tool", label, integration: HAEGOM, action, arguments: args || {}, ...extra });
const ai = (id, label, instruction, context) => ({ id, type: "ai", label, instruction, context });
const ask = (id, title, show, extra = {}) => ({ id, type: "confirm", label: "확인받기", title, show, ...extra });
const inp = (key, label, type, opts = {}) => ({ key, label, type, fillBy: "ai", ...opts });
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

  // ------------------------------------------
  // 보내거나 일정을 넣는 일 — 확인 카드가 먼저다
  // ------------------------------------------
  {
    id: "office_reply_mail",
    rev: 1,
    label: "메일 답장 보내기",
    icon: "↩️",
    description:
      "받은 메일에 답장을 써서 보내 달라고 할 때 쓴다 ('김 과장 견적서 메일에 다음 주에 드린다고 답장해 줘'). 어느 메일인지와 무슨 말을 전할지가 있어야 한다. 새 메일을 쓰는 데는 쓰지 않는다.",
    definition: {
      inputs: [
        inp("query", "어느 메일", "string", { required: false, description: "답장할 메일의 제목이나 본문에 있을 낱말. 사람이 말한 그대로" }),
        inp("from", "보낸 사람", "string", { required: false, description: "그 메일을 보낸 사람 — 이름이나 주소 일부" }),
        inp("message", "전할 말", "text", { required: true, description: "답장에 담을 내용. 사람이 말한 것만 — 지어내지 않는다" }),
      ],
      steps: [
        tool("search", "답장할 메일 찾기", "search_mail", { query: "{{default(input.query, \"\")}}", from: "{{default(input.from, \"\")}}", days: 60, limit: 1 }),
        ifEmpty("none", "없으면", "{{steps.search.result.messages}}", "empty"),
        tool("read", "그 메일 읽기", "read_mail", { id: "{{steps.search.result.messages[0].id}}" }),
        ai(
          "draft",
          "답장 쓰기",
          "아래 메일에 대한 답장의 본문만 쓴다. say 에 적힌 말만 전한다 — 약속 · 날짜 · 금액을 덧붙이지 않는다. 받은 메일과 같은 언어, 정중하고 짧게 (인사 · 본론 · 맺음). 제목 · 서명 · 설명은 쓰지 않는다.",
          { mail_from: "{{steps.read.result.from}}", mail_subject: "{{steps.read.result.subject}}", mail_body: "{{truncate(steps.read.result.body, 3000)}}", say: "{{input.message}}" }
        ),
        ask(
          "check",
          "이 답장을 보낼까요?",
          [
            { label: "받는 사람", value: "{{address(steps.read.result.from)}}" },
            { label: "제목", value: "Re: {{steps.read.result.subject}}" },
            { label: "내용", value: "{{steps.draft.result}}" },
          ],
          { note: "보내면 되돌릴 수 없어요. 고치고 싶으면 취소하고 어떻게 바꿀지 말해 주세요.", confirmLabel: "보내기" }
        ),
        tool("send", "답장 보내기", "send_mail", { to: "{{address(steps.read.result.from)}}", subject: "Re: {{steps.read.result.subject}}", body: "{{steps.draft.result}}" }),
        reply("say", "{{address(steps.send.result.to)}} 에게 답장을 보냈어요. (제목: {{steps.send.result.subject}})", "보냈다고 알리기"),
        reply("empty", "답장할 메일을 찾지 못했어요. 보낸 사람이나 제목에 있는 낱말을 알려 주시겠어요?", "못 찾았다고 알리기"),
      ],
    },
  },

  {
    id: "office_meeting",
    rev: 1,
    label: "회의 잡기",
    icon: "🤝",
    description:
      "사무실 사람들 · 거래처와의 회의를 잡아 달라고 할 때 쓴다 ('내일 3시에 주간 회의 잡아 줘, 민지랑 준호한테도 알려 줘'). 해곰 캘린더에 넣고, 참석자 메일 주소가 있으면 안내 메일을 보낸다. 날짜나 시간이 분명하지 않으면 먼저 묻는다.",
    definition: {
      inputs: [
        inp("title", "회의 이름", "string", { required: true, description: "짧게. 예: 주간 회의, 한빛상사 미팅" }),
        inp("start", "시작", "string", { required: true, description: "사무실 시각으로 YYYY-MM-DDTHH:MM. 사람이 말한 날짜와 시간에서 정한다 — 분명하지 않으면 묻는다" }),
        inp("end", "끝", "string", { required: false, description: "같은 모양. 말이 없으면 비운다 (한 시간)" }),
        inp("location", "장소", "string", { required: false }),
        inp("attendees", "참석자 메일", "string", { required: false, description: "안내 메일을 받을 사람들의 메일 주소 (쉼표로). 사람이 준 주소만 — 이름만 들었으면 비운다" }),
        inp("note", "전할 말", "text", { required: false, description: "안내 메일에 덧붙일 말 (준비물, 안건). 사람이 말한 것만" }),
      ],
      steps: [
        ask(
          "check",
          "이 회의를 잡을까요?",
          [
            { label: "회의", field: "title", editable: true },
            { label: "언제", value: "{{when(input.start)}}" },
            { label: "장소", field: "location", editable: true },
            { label: "안내 메일 받는 사람", value: "{{default(address(input.attendees), \"없음 — 캘린더에만 넣어요\")}}" },
            { label: "전할 말", field: "note", editable: true },
          ],
          { note: "해곰 캘린더에 넣고, 받는 사람이 있으면 안내 메일을 보내요.", confirmLabel: "잡기" }
        ),
        cal("add", "해곰 캘린더에 넣기", "calendar_add", { title: "{{input.title}}", start: "{{input.start}}", end: "{{default(input.end, \"\")}}", location: "{{default(input.location, \"\")}}", note: "{{default(input.note, \"\")}}" }),
        tool(
          "mail",
          "참석자에게 알리기",
          "send_mail",
          {
            to: "{{address(input.attendees)}}",
            subject: "[회의 안내] {{input.title}} — {{when(input.start)}}",
            body: "안녕하세요.\n\n아래와 같이 회의를 잡았습니다.\n\n- 회의: {{input.title}}\n- 일시: {{when(input.start)}}\n- 장소: {{default(input.location, \"추후 안내\")}}\n{{default(input.note, \"\")}}\n\n감사합니다.",
          },
          { if: "{{address(input.attendees)}}" }
        ),
        reply("say", "'{{input.title}}' 회의를 {{when(input.start)}} 에 해곰 캘린더에 넣었어요. 안내 메일: {{default(address(steps.mail.result.to), \"보내지 않았어요 (받는 사람 주소가 없어요)\")}}", "잡았다고 알리기"),
      ],
    },
  },

  {
    id: "office_customer_booking",
    rev: 1,
    label: "고객 일정 잡기",
    icon: "📒",
    description:
      "고객 · 거래처와의 상담 · 방문 · 예약이 잡혔다고 할 때 쓴다 ('김영희 님 내일 2시 상담 잡혔어'). 모두가 보는 공용 일정에 넣는다. '고객 일정이 잡히면 이렇게 메일 보내 줘' 라고 저장해 둔 작업이 있으면 그 문구로 확인 메일이 나간다.",
    definition: {
      inputs: [
        inp("customer_name", "고객 이름", "string", { required: true, description: "고객이나 거래처의 이름. 사람이 말한 그대로" }),
        inp("start", "언제", "string", { required: true, description: "사무실 시각으로 YYYY-MM-DDTHH:MM. 분명하지 않으면 묻는다" }),
        inp("what", "무슨 일정", "string", { required: false, default: "일정", description: "상담, 방문, 미팅, 예약 … 한 낱말" }),
        inp("customer_email", "고객 메일", "string", { required: false, description: "사람이 준 주소만" }),
        inp("customer_phone", "고객 전화", "string", { required: false, description: "사람이 준 번호만" }),
        inp("note", "적어 둘 것", "text", { required: false }),
      ],
      steps: [
        ask(
          "check",
          "이 고객 일정을 넣을까요?",
          [
            { label: "고객", field: "customer_name", editable: true },
            { label: "무슨 일정", field: "what", editable: true },
            { label: "언제", value: "{{when(input.start)}}" },
            { label: "고객 메일", value: "{{default(address(input.customer_email), \"없음\")}}" },
            { label: "적어 둘 것", field: "note", editable: true },
          ],
          { note: "모두가 보는 공용 일정에 넣어요. 저장해 둔 확인 메일이 있고 고객 메일이 있으면 그 문구로 나가요.", confirmLabel: "넣기" }
        ),
        cal("add", "공용 일정에 넣기", "calendar_add", {
          title: "{{input.customer_name}} 님 {{default(input.what, \"일정\")}}",
          start: "{{input.start}}",
          where: "shared",
          customer_name: "{{input.customer_name}}",
          customer_email: "{{address(input.customer_email)}}",
          customer_phone: "{{default(input.customer_phone, \"\")}}",
          note: "{{default(input.note, \"\")}}",
        }),
        reply(
          "say",
          "{{input.customer_name}} 님 {{default(input.what, \"일정\")}}을 {{when(input.start)}} 에 공용 일정에 넣었어요. 고객에게 간 메일: {{default(steps.add.result.customer_mail, \"없어요. '고객 일정이 잡히면 이렇게 메일 보내 줘' 라고 문구를 저장해 두면 다음부터 저절로 나가요.\")}}",
          "넣었다고 알리기"
        ),
      ],
    },
  },

  {
    id: "office_weekly",
    rev: 1,
    label: "주간 정리",
    icon: "🧾",
    description: "한 주를 돌아보거나 다음 주를 준비할 때 쓴다 ('이번 주 정리해 줘', '주간 보고 초안'). 앞으로 7일의 일정과 지난 7일 동안 온 메일을 같이 본다.",
    definition: {
      inputs: [],
      steps: [
        cal("events", "해곰 캘린더 보기", "calendar_view", { days: 7 }),
        tool("mail", "지난 7일의 메일 가져오기", "search_mail", { days: 7, limit: 30 }),
        reply(
          "say",
          `주간 정리를 써 주세요. ① 앞으로 7일의 일정 (날짜 순서) ② 지난 7일 동안 온 메일 중 중요한 것 · 아직 답하지 않은 듯한 것. 짧게, 항목으로. ${ONLY_THIS}\n\n일정:\n{{json(steps.events.result.events)}}\n\n메일:\n{{json(steps.mail.result.messages)}}`,
          "정리해서 보여 주기"
        ),
      ],
    },
  },
];
