const { originOf } = require("../llm/origin");
// ==========================================
// 쉬운 설정 — 판단 규칙 (순수 함수: DB·네트워크 없음 → npm run easy:check)
//   IT 담당자가 없는 사무실은 "어떤 모델을 받을지 / 지금 뭐가 빠졌는지" 를 스스로 정하지 못한다.
//   여기서 PC 사양을 보고 정해 주고, 세부 설정(AI Models 등)에서는 언제든 직접 바꿀 수 있다.
//
//   아래 숫자는 출발값이다. 실제 사무실 PC 로 응답 시간을 재 보고 고친다 (docs/easy-mode.md).
// ==========================================

// 이 컴퓨터에서 돌릴 모델 후보
//   · 도구 호출(tool calling)을 지원하는 모델만 — 어시스턴트가 업무 도구를 부르려면 꼭 필요하다
//   · 나라로 미리 빼지 않는다 (2026-12-09) — 재서 잘되는 것을 올리고, 만든 회사와 나라를 같이 보여 준다 (llm/origin.js).
//     지금 목록은 그때까지 재 본 것(미국 모델)뿐이다. 다른 나라 모델은 재 본 뒤에 올린다 (npm run bench:plan -- --wide)
//   · 한국어 사무실 문제 20개를 통과한 모델만 (npm run bench:models, 결과는 bench-results/)
//       2026-12-02 · M3 Pro 18GB:  gpt-oss:20b 20/20 (질문 하나 평균 6초) · gemma4:12b 18/20 (25초)
//       llama3.2:3b 는 3/20 — 한국어 검색어를 깨뜨리고 인사에도 동작을 불러서 뺐다.
//       gpt-oss:120b 는 아직 재 보지 못했다 (80GB 이상에서만 권한다).
const LOCAL_MODELS = {
  small: {
    model: "gemma4:12b",
    title: "가벼운 모델",
    sizeGb: 8,
    note: "한국어 요청을 잘 알아들어요. 답을 쓰는 데 시간이 걸리는 편이에요.",
  },
  medium: {
    model: "gpt-oss:20b",
    title: "표준 모델",
    sizeGb: 14,
    note: "대부분의 업무 요청을 빠르게 처리해요.",
  },
  large: {
    model: "gpt-oss:120b",
    title: "큰 모델",
    sizeGb: 65,
    note: "긴 내용과 여러 단계 일도 처리해요.",
  },
};

// 검색(벡터)용 모델 — 한국어가 되어야 해서 다국어 모델
const LOCAL_EMBEDDING_MODEL = "snowflake-arctic-embed2";

// 가져온 AI: 화면에 보일 이름과 키를 어디서 받는지
const EXTERNAL_PROVIDERS = {
  openai: {
    type: "openai",
    connectionName: "ChatGPT (OpenAI)",
    title: "ChatGPT (OpenAI)",
    keyHint: "sk-",
    keyUrl: "https://platform.openai.com/api-keys",
  },
  anthropic: {
    type: "anthropic",
    connectionName: "Claude (Anthropic)",
    title: "Claude (Anthropic)",
    keyHint: "sk-ant-",
    keyUrl: "https://console.anthropic.com/settings/keys",
  },
  gemini: {
    type: "gemini",
    connectionName: "Gemini (Google)",
    title: "Gemini (Google)",
    keyHint: "AIza",
    keyUrl: "https://aistudio.google.com/apikey",
  },
  // Grok 은 OpenAI 와 같은 방식의 API 를 쓴다 — 주소만 다르다
  grok: {
    type: "openai",
    baseUrl: "https://api.x.ai/v1",
    connectionName: "Grok (xAI)",
    title: "Grok (xAI)",
    keyHint: "xai-",
    keyUrl: "https://console.x.ai",
  },
  // 그 밖의 AI: OpenAI 와 같은 방식의 API 주소를 직접 넣는다 (주소·모델 이름은 그 AI 회사 안내를 따른다)
  custom: {
    type: "openai",
    custom: true,
    connectionName: "직접 넣은 AI",
    title: "다른 AI (직접 입력)",
    keyHint: "",
    keyUrl: "",
  },
};

const MODES = ["easy", "expert"];

function round1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * PC 사양 → 이 컴퓨터에서 AI 를 돌릴 수 있는 수준
 * @param {{ totalMemGb: number, cpuCount?: number, platform?: string, arch?: string, gpuVramGb?: number }} hw
 * @returns {{ tier: 'none'|'small'|'medium'|'large', accelerated: boolean, label: string, summary: string, recommended: object|null, alternatives: object[] }}
 */
function hardwareTier(hw) {
  const mem = Number(hw && hw.totalMemGb) || 0;
  const vram = Number(hw && hw.gpuVramGb) || 0;
  // 애플 실리콘은 메모리를 그래픽과 같이 써서 GPU 없는 PC 보다 훨씬 빠르다
  const apple = Boolean(hw && hw.platform === "darwin" && hw.arch === "arm64");
  const accelerated = apple || vram >= 6;

  // 모델이 메모리(또는 VRAM)에 다 들어가야 쓸 만하다: 가벼운 모델 약 8GB, 표준 약 14GB, 큰 모델 약 65GB.
  // 운영체제와 해곰이 쓰는 몫을 빼고 남아야 하므로 그보다 넉넉히 잡는다.
  let tier;
  if (apple) {
    if (mem < 12) tier = "none";
    else if (mem < 15.5) tier = "small";
    else if (mem < 80) tier = "medium";
    else tier = "large";
  } else if (accelerated) {
    if (vram >= 80) tier = "large";
    else if (vram >= 16) tier = "medium";
    else if (vram >= 10) tier = "small";
    else tier = mem >= 15 ? "small" : "none"; // 일부만 그래픽카드에 올라간다 — GPU 없는 PC 와 같게 본다
  } else {
    // GPU 없는 일반 사무실 PC: 메모리가 많아도 큰 모델은 느려서 못 쓴다
    if (mem < 15) tier = "none";
    else if (mem < 30) tier = "small";
    else tier = "medium";
  }

  const text = {
    none: {
      label: "이 컴퓨터는 AI 를 직접 돌리기엔 부족해요",
      summary: "한국어를 알아듣는 AI 를 돌리기엔 메모리가 작아요. 쓰고 계신 AI(ChatGPT 등)를 연결하면 이 컴퓨터로도 충분해요.",
    },
    small: {
      label: "가벼운 AI 를 돌릴 수 있어요",
      summary: accelerated
        ? "업무 요청을 이 컴퓨터 안에서 처리할 수 있어요. 대답이 조금 느릴 수 있어요."
        : "이 컴퓨터 안에서 처리할 수 있지만, 그래픽카드가 없어 대답이 많이 느릴 수 있어요. 쓰고 계신 AI 를 같이 연결하는 것을 권해요.",
    },
    medium: {
      label: "표준 AI 를 돌릴 수 있어요",
      summary: accelerated ? "대부분의 업무를 이 컴퓨터 안에서 처리할 수 있어요." : "대부분의 업무를 처리할 수 있지만, 그래픽카드가 없어 대답이 느릴 수 있어요.",
    },
    large: {
      label: "큰 AI 도 돌릴 수 있어요",
      summary: "바깥 AI 없이도 거의 모든 업무를 이 컴퓨터 안에서 처리할 수 있어요.",
    },
  }[tier];

  const order = ["small", "medium", "large"];
  // 누가 만든 모델인지 같이 알려 준다
  const choice = (t) => ({ tier: t, ...LOCAL_MODELS[t], ...originOf(LOCAL_MODELS[t].model) });
  const recommended = tier === "none" ? null : choice(tier);
  // 추천보다 작은 것만 대안으로 — 큰 것은 세부 설정에서 직접 고른다
  const alternatives = tier === "none" ? [] : order.slice(0, order.indexOf(tier)).map(choice);

  return { tier, accelerated, ...text, recommended, alternatives };
}

/** os 모듈 값 → 화면용 사양 요약 */
function describeHardware({ totalMemBytes, cpus, platform, arch, diskFreeBytes, gpuVramGb }) {
  const totalMemGb = round1((Number(totalMemBytes) || 0) / 1024 ** 3);
  const list = Array.isArray(cpus) ? cpus : [];
  const hw = {
    totalMemGb,
    // 16GB PC 는 15.x 로 보이므로 사람이 아는 숫자로 올려서 보여 준다
    memLabel: `${Math.max(1, Math.round(totalMemGb))}GB`,
    cpuCount: list.length,
    cpuModel: list[0] ? String(list[0].model || "").replace(/\s+/g, " ").trim() : "",
    platform: platform || "",
    arch: arch || "",
    diskFreeGb: diskFreeBytes === null || diskFreeBytes === undefined ? null : round1(Number(diskFreeBytes) / 1024 ** 3),
    gpuVramGb: Number(gpuVramGb) || 0,
  };
  return { ...hw, ...hardwareTier(hw) };
}

/**
 * 가져온 AI 의 모델 목록에서 기본으로 쓸 모델 고르기
 *   fast  — 빠르고 저렴한 것 (기본)
 *   smart — 더 똑똑한 것
 * 모델 이름은 계속 바뀌므로 정확한 이름 대신 계열로 찾고, 그 안에서 가장 새 것을 고른다.
 * @returns {string|null}
 */
function pickExternalModel(provider, models, quality = "fast") {
  const names = (Array.isArray(models) ? models : [])
    .filter((m) => m && m.name && (!m.capabilities || m.capabilities.includes("chat")))
    .map((m) => String(m.name));
  // 대화용이 아닌 것 제외
  const usable = names.filter((n) => !/(embed|audio|realtime|image|tts|whisper|transcribe|moderation|search|vision-preview|instruct|live|dall-e|sora|codex|computer-use)/i.test(n));
  const newest = (list) => (list.length ? [...list].sort((a, b) => a.localeCompare(b, "en", { numeric: true })).pop() : null);
  // 날짜가 붙은 판(…-2025-08-07)이나 미리보기 판보다 이름이 짧은 대표 이름을 먼저 쓴다
  const stable = (list) => {
    const plain = list.filter((n) => !/(preview|exp|latest|\d{4}-\d{2}-\d{2}|-\d{8}$|-\d{4}$)/i.test(n));
    return plain.length ? plain : list;
  };
  const first = (patterns) => {
    for (const re of patterns) {
      const hit = newest(stable(usable.filter((n) => re.test(n))));
      if (hit) return hit;
    }
    return null;
  };

  const families = {
    openai: {
      fast: [/^gpt-[\d.]+-mini$/i, /^gpt-4o-mini/i, /^gpt-[\d.]+-nano$/i],
      smart: [/^gpt-[\d.]+$/i, /^gpt-4o$/i, /^gpt-4\.1$/i],
      any: [/^gpt-/i],
    },
    anthropic: {
      fast: [/haiku/i],
      smart: [/sonnet/i, /opus/i],
      any: [/^claude/i],
    },
    gemini: {
      fast: [/^gemini-[\d.]+-flash$/i, /^gemini-.*flash(?!-lite)/i],
      smart: [/^gemini-[\d.]+-pro$/i, /^gemini-.*pro/i],
      any: [/^gemini-/i],
    },
    grok: {
      fast: [/^grok-.*fast/i, /^grok-.*mini/i],
      smart: [/^grok-[\d.]+$/i],
      any: [/^grok-/i],
    },
    // 직접 넣은 AI: 계열을 모르므로 대화용으로 보이는 것 중 아무거나
    custom: { fast: [/./], smart: [/./], any: [/./] },
  }[provider];
  if (!families) return null;

  const wanted = quality === "smart" ? families.smart : families.fast;
  const other = quality === "smart" ? families.fast : families.smart;
  return first(wanted) || first(other) || first(families.any) || null;
}

/**
 * 처음 설정 순서 — 화면 홈의 "다음에 할 일"
 * @param {{ aiReady: boolean, toolsEnabled: number, loginMethods: number, adminCount: number }} s
 */
function buildChecklist(s) {
  const steps = [
    { id: "account", title: "관리자 계정 만들기", done: true, to: "/admin/easy/people" },
    {
      id: "ai",
      title: "AI 준비하기",
      detail: "이 컴퓨터에서 돌리거나, 쓰고 계신 AI 를 연결해요.",
      done: Boolean(s.aiReady),
      to: "/admin/easy/ai",
    },
    {
      id: "tools",
      title: "업무 도구 연결하기",
      detail: "메일·메신저·업무 시스템을 연결하면 해곰이 대신 처리할 수 있어요.",
      done: Number(s.toolsEnabled) > 0,
      to: "/admin/easy/tools",
    },
    {
      id: "people",
      title: "직원 초대하기",
      detail: "혼자 쓰신다면 건너뛰어도 돼요.",
      // 초대해서 들어온 사람이 있거나, 회사 계정 로그인을 연결했으면 끝난 것으로 본다
      done: Number(s.loginMethods) > 0 || Number(s.peopleCount) > 1,
      optional: true,
      to: "/admin/easy/people",
    },
  ];
  const required = steps.filter((x) => !x.optional);
  const next = steps.find((x) => !x.done && !x.optional) || steps.find((x) => !x.done) || null;
  return {
    steps,
    doneCount: steps.filter((x) => x.done).length,
    total: steps.length,
    ready: required.every((x) => x.done),
    nextId: next ? next.id : null,
  };
}

function normalizeMode(value) {
  return MODES.includes(value) ? value : null;
}

// 영어 오류 문장 → 사장님이 읽을 문장. 모르는 오류는 원문을 그대로 붙인다
function friendlyAiError(message) {
  const m = String(message || "");
  // 이 컴퓨터의 AI 엔진 (easy/engine.js)
  if (/^engine_failed/.test(m)) {
    const detail = m.replace(/^engine_failed:?\s*/, "");
    return `AI 엔진을 준비하지 못했어요.${detail ? ` (${detail})` : ""} 인터넷 연결과 저장 공간을 확인한 뒤 다시 눌러 주세요.`;
  }
  if (/^engine_timeout/.test(m)) return "AI 엔진이 켜지지 않았어요. 해곰을 껐다 켠 뒤 다시 눌러 주세요.";
  if (/^engine_offline/.test(m)) return "이 컴퓨터의 AI 엔진(Ollama)이 꺼져 있어요. 켠 다음 다시 눌러 주세요.";
  if (/\b401\b|unauthori[sz]ed|invalid.*api.?key|incorrect api key|authentication|API key not valid|permission denied/i.test(m)) {
    return "키가 맞지 않아요. 복사한 키를 다시 확인해 주세요.";
  }
  if (/\b429\b|quota|rate limit|insufficient|billing|credit/i.test(m)) {
    return "이 키는 사용 한도가 없거나 결제 설정이 안 되어 있어요. AI 회사 사이트에서 결제 설정을 확인해 주세요.";
  }
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|timed? ?out|fetch failed|network|socket/i.test(m)) {
    return "인터넷 연결을 확인해 주세요. AI 회사 서버에 닿지 않아요.";
  }
  if (/not allowed|blocked|allowlist|policy/i.test(m)) {
    return `보안 설정에서 이 주소로 나가는 연결을 막고 있어요. 세부 설정 > Security > Network 에서 허용해 주세요. (${m})`;
  }
  return m ? `연결하지 못했어요. (${m})` : "연결하지 못했어요.";
}

module.exports = {
  LOCAL_MODELS,
  LOCAL_EMBEDDING_MODEL,
  EXTERNAL_PROVIDERS,
  MODES,
  hardwareTier,
  describeHardware,
  pickExternalModel,
  buildChecklist,
  normalizeMode,
  friendlyAiError,
};
