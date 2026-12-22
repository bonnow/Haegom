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
//   2026-12-21 · M5 Pro 48GB · 한국어 사무 문제 50개 (bench-results/models-2026-12-21-15-55.md). 주인 결정: 48개 이상만 올린다 (47 이하는 버린다)
//       qwen3.5:27b 49/50 (질문 하나 평균 10.4초) · gemma4:26b 48/50 (4.2초) · gemma4:12b 48/50 (5.0초 — r5 는 채점 실수라 통과로 고쳐 셌다)
//       떨어진 것: gpt-oss:20b 46/50 (요일 · 날짜 계산을 세 번 틀렸다) · mistral-small3.2:24b 41/50 · qwen3.5:9b 38/50 · ministral-3:14b (20문제 때 13/20)
const LOCAL_MODELS = {
  small: {
    model: "gemma4:12b",
    title: "가벼운 모델",
    sizeGb: 8,
    note: "한국어 요청을 잘 알아들어요. 작업 반장도 같이 맡아요.",
  },
  medium: {
    model: "gemma4:26b",
    title: "표준 모델",
    sizeGb: 17,
    note: "대부분의 업무 요청을 빠르게 처리해요.",
  },
  // 아직 직접 돌려 보지 못했다 — 권하지도, 목록에 올리지도 않는다 (hardwareTier 의 pick)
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
  // 가벼운 모델 약 8GB (10GB 이상), 표준 모델 약 17GB (19GB 이상 — 16 · 18GB Mac 에는 안 들어간다).
  let tier;
  if (apple) {
    if (mem < 12) tier = "none";
    else if (mem < 19.5) tier = "small";
    else if (mem < 80) tier = "medium";
    else tier = "large";
  } else if (accelerated) {
    if (vram >= 80) tier = "large";
    else if (vram >= 19) tier = "medium";
    else if (vram >= 10) tier = "small";
    else tier = mem >= 15 ? "small" : "none"; // 일부만 그래픽카드에 올라간다 — GPU 없는 PC 와 같게 본다
  } else {
    // GPU 없는 PC: 17GB 짜리 표준 모델은 메모리가 많아도 너무 느리다 — 가벼운 모델까지만
    tier = mem < 15 ? "none" : "small";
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
  // 큰 모델(gpt-oss:120b)은 아직 직접 돌려 보지 못해서 권하지 않는다 (2026-12-21) — 메모리가 아주 큰 PC 에도 표준 모델을 권한다
  const pick = tier === "large" ? "medium" : tier;
  const recommended = tier === "none" ? null : choice(pick);
  // 추천보다 작은 것만 대안으로
  const alternatives = tier === "none" ? [] : order.slice(0, order.indexOf(pick)).map(choice);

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
      // 6 세대는 luna(싼 급) · sol(좋은 급) — mini · nano 가 없다 (2026-12-22, llm/tiers.js). 예전 이름은 그 뒤에
      fast: [/^gpt-[\d.]+-luna$/i, /^gpt-[\d.]+-mini$/i, /^gpt-4o-mini/i, /^gpt-[\d.]+-nano$/i],
      smart: [/^gpt-[\d.]+-sol$/i, /^gpt-[\d.]+$/i, /^gpt-4o$/i, /^gpt-4\.1$/i],
      any: [/^gpt-/i],
    },
    anthropic: {
      fast: [/haiku/i],
      smart: [/sonnet/i, /opus/i],
      any: [/^claude/i],
    },
    gemini: {
      // 싼 급은 Flash-Lite 다 (Flash 는 중간 급 가격) — 없으면 Flash
      fast: [/^gemini-[\d.]+-flash-lite$/i, /^gemini-[\d.]+-flash$/i, /^gemini-.*flash/i],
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

/**
 * 받을 수 있는 모델 목록 (2026-12-21 주인 결정): 사용자는 모델 이름을 외우지 않는다 — 목록에서 고르고 "내려받기" 만 누른다.
 *   이 PC 성능이 안 되는 것은 보여 주되 받지 못하게 한다 (읽기만).
 *   이름 · 크기는 ollama.com/library 에서 2026-12-21 에 확인한 것. 도구 호출이 되는 모델만 올린다.
 *   bench — 한국어 사무 문제 20개 결과 (npm run bench:models). 없으면 "아직 재 보지 않았어요" 라고 말한다 — 재면 여기에 적는다.
 */
//   pending — 지금 재는 중이거나 아직 재지 못한 후보. 목록에 보이지 않는다 (2026-12-21 주인 결정: 검증한 것만 말한다)
const CATALOG = [
  // 2026-12-22 에 채점을 고치고 다시 쟀다 (bench-results/models-2026-12-22-05-26.md): 결과를 받고 도구를 다시 부르는 것을 "빈 답" 으로 세던 것을 끝까지 보게 했다
  //   gemma4:26b 49/50 (평균 4.7초) · qwen3.5:27b 49/50 (10.2초) · gemma4:12b 48/50 (4.7초)
  //   gemma4:12b 가 틀린 둘: "다음 주 월요일" 을 하루 밀려 잡음, 검색이 실패했는데 실패했다고 하지 않고 최저임금 금액을 지어냄 (r3)
  //   같은 문제로 잰 바깥 AI: Claude Sonnet 5.5 50/50 (2.3초) · Claude Haiku 5.5 48/50 (1.6초)
  { model: "gemma4:26b", sizeGb: 17, bench: "한국어 사무 문제 50개 중 49개 · 빠른 편" },
  { model: "qwen3.5:27b", sizeGb: 18, bench: "한국어 사무 문제 50개 중 49개 · 답이 느린 편" },
  { model: "gemma4:12b", sizeGb: 8, bench: "한국어 사무 문제 50개 중 48개" },
  // 2026-12-21 에 더 쟀다 (bench-results/models-2026-12-21-16-32.md) — 셋 다 48개에 못 미쳐 올리지 않는다:
  //   bonsai-2:27b 45/50 (평균 8.9초) · bonsai-2:9b 41/50 (3.0초) · mimo-v2.6:9b 33/50 (동작 고르기 9/20)
  // 2026-12-22 · M5 Pro 48GB (bench-results/models-2026-12-22-03-35.md)
  //   gemma4:31b 48/50 · 평균 6.7초 — 통과했지만 올리지 않는다 (주인 결정): gemma4:26b 와 점수가 같고 더 크고 느려서 쓸 이유가 없다
  //   떨어진 것: qwen3.8:27b 47/50 → 고친 채점으로 다시 재도 45/50 (평균 4.1초 — 초안을 쓰지 않고 되묻거나, 필요 없는 메일 검색을 부른다)
  //             qwen3.6:35b 43/50 (빈 답이 7번) · qwen4:35b-a3b 43/50 (메일 보내기 · 회의 잡기에 엉뚱한 동작을 부른다, 검색어에 중국어가 섞인다)
  // 떨어진 것 (48개 미만): gpt-oss:20b 46 · mistral-small3.2:24b 41 · qwen3.5:9b 38 — 이미 받아 쓰는 설치에서는 그대로 돌아간다, 새로 권하지 않을 뿐이다
  // gpt-oss:120b (65GB) · qwen3.5:122b (81GB): 80GB 이상 PC 로 재기 전에는 올리지 않는다
];

/**
 * 해곰이 도는 장비의 종류 — 같은 메모리라도 장비에 따라 돌릴 수 있는 모델이 다르다.
 *   apple — 애플 칩 Mac: 메모리를 그래픽과 같이 써서 메모리 크기만큼 모델을 올린다. 직접 재 본 장비 (M3 Pro 18GB · M5 Pro 48GB)
 *   gpu   — 그래픽카드가 있는 PC (윈도우 · 리눅스): 그래픽카드 메모리에 모델이 다 들어가야 한다. 아직 직접 재 보지 못했다
 *   cpu   — 그래픽카드가 없는 PC (인텔 Mac 포함): 메모리가 많아도 느리다. 아직 직접 재 보지 못했다
 */
function deviceClass(hw) {
  const mem = Math.round(Number(hw && hw.totalMemGb) || 0);
  const vram = Math.round(Number(hw && hw.gpuVramGb) || 0);
  const os = hw && hw.platform === "darwin" ? "Mac" : hw && hw.platform === "win32" ? "윈도우 PC" : "PC";
  if (hw && hw.platform === "darwin" && hw.arch === "arm64") return { kind: "apple", label: `애플 칩 Mac · 메모리 ${mem}GB`, budgetGb: mem, verified: true };
  if (vram >= 6) return { kind: "gpu", label: `${os} · 그래픽카드 메모리 ${vram}GB · 메모리 ${mem}GB`, budgetGb: vram, verified: false };
  return { kind: "cpu", label: `${os} · 그래픽카드 없음 · 메모리 ${mem}GB`, budgetGb: mem, verified: false };
}

/** 이 장비에서 이 크기의 모델을 돌리려면 — { ok, needs } */
function canRun(sizeGb, device) {
  // 모델이 통째로 올라가고 운영체제 · 해곰 몫이 남아야 한다
  const room = sizeGb <= 20 ? sizeGb + 2 : Math.ceil(sizeGb * 1.2);
  if (device.kind === "apple") return { ok: device.budgetGb >= room, needs: `애플 칩 Mac 은 메모리 ${room}GB 이상이 필요해요` };
  if (device.kind === "gpu") return { ok: device.budgetGb >= room, needs: `그래픽카드 메모리 ${room}GB 이상이 필요해요` };
  // 그래픽카드가 없으면: 메모리가 모델의 두 배는 있어야 하고, 15GB 를 넘는 모델은 있어도 너무 느리다
  if (sizeGb > 15) return { ok: false, needs: "그래픽카드가 있는 PC 나 애플 칩 Mac 이 필요해요" };
  return { ok: device.budgetGb >= sizeGb * 2, needs: `그래픽카드가 없는 PC 는 메모리 ${sizeGb * 2}GB 이상이 필요해요` };
}

function localCatalog(hw) {
  const none = hardwareTier(hw).tier === "none";
  const device = deviceClass(hw || {});
  return CATALOG.filter((c) => !c.pending).map((c) => {
    const run = canRun(c.sizeGb, device);
    return { model: c.model, sizeGb: c.sizeGb, title: c.model, ...originOf(c.model), measured: true, note: c.bench, fits: !none && run.ok, needs: run.needs };
  });
}

module.exports = {
  localCatalog,
  deviceClass,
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
