// ==========================================
// 쉬운 설정 판단 규칙 점검 (npm run easy:check) — DB·네트워크 없이 돈다
// ==========================================
const assert = require("assert");
const p = require("./profile");

let passed = 0;
function check(name, fn) {
  fn();
  passed++;
  console.log(`  ✓ ${name}`);
}
const GB = 1024 ** 3;
const tierOf = (hw) => p.hardwareTier(hw).tier;

console.log("쉬운 설정 — 사양 판정");
check("8GB 사무실 PC 는 로컬 AI 를 권하지 않는다", () => {
  const t = p.hardwareTier({ totalMemGb: 7.8, platform: "win32", arch: "x64" });
  assert.strictEqual(t.tier, "none");
  assert.strictEqual(t.recommended, null);
});
check("16GB · GPU 없음 → 가벼운 모델", () => {
  const t = p.hardwareTier({ totalMemGb: 15.7, platform: "win32", arch: "x64" });
  assert.strictEqual(t.tier, "small");
  assert.strictEqual(t.recommended.model, p.LOCAL_MODELS.small.model);
  assert.strictEqual(t.accelerated, false);
  assert.deepStrictEqual(t.alternatives, []);
});
check("GPU 없으면 메모리가 많아도 큰 모델을 권하지 않는다", () => {
  assert.strictEqual(tierOf({ totalMemGb: 63, platform: "linux", arch: "x64" }), "small");
  assert.strictEqual(tierOf({ totalMemGb: 24, platform: "win32", arch: "x64" }), "small");
});
check("애플 실리콘은 메모리만큼 올라간다", () => {
  // 8GB 맥에는 한국어가 되는 가장 작은 모델(약 8GB)도 안 들어간다
  assert.strictEqual(tierOf({ totalMemGb: 8, platform: "darwin", arch: "arm64" }), "none");
  // 표준 모델(gemma4:26b, 약 17GB)은 16 · 18GB 에 안 들어간다 — 가벼운 모델
  assert.strictEqual(tierOf({ totalMemGb: 16, platform: "darwin", arch: "arm64" }), "small");
  assert.strictEqual(tierOf({ totalMemGb: 18, platform: "darwin", arch: "arm64" }), "small");
  assert.strictEqual(tierOf({ totalMemGb: 24, platform: "darwin", arch: "arm64" }), "medium");
  assert.strictEqual(tierOf({ totalMemGb: 48, platform: "darwin", arch: "arm64" }), "medium");
  // 64GB 로는 큰 모델(약 65GB)이 넘친다 — 표준 모델을 권한다
  assert.strictEqual(tierOf({ totalMemGb: 64, platform: "darwin", arch: "arm64" }), "medium");
  assert.strictEqual(tierOf({ totalMemGb: 96, platform: "darwin", arch: "arm64" }), "large");
});
check("그래픽카드(VRAM) 가 있으면 가속으로 본다", () => {
  const t = p.hardwareTier({ totalMemGb: 32, platform: "win32", arch: "x64", gpuVramGb: 24 });
  assert.strictEqual(t.accelerated, true);
  assert.strictEqual(t.tier, "medium");
  assert.deepStrictEqual(t.alternatives.map((a) => a.tier), ["small"]);
  // 모델이 VRAM 안에 다 들어가야 한다: 12GB · 16GB 는 가벼운 모델까지
  assert.strictEqual(tierOf({ totalMemGb: 32, platform: "win32", arch: "x64", gpuVramGb: 16 }), "small");
  assert.strictEqual(tierOf({ totalMemGb: 32, platform: "win32", arch: "x64", gpuVramGb: 12 }), "small");
  // 4GB 짜리 그래픽카드는 가속으로 치지 않는다 → 메모리 기준
  assert.strictEqual(p.hardwareTier({ totalMemGb: 16, platform: "win32", arch: "x64", gpuVramGb: 4 }).accelerated, false);
});
check("화면용 사양 요약: 15.7GB 는 16GB 로 보인다", () => {
  const hw = p.describeHardware({ totalMemBytes: 15.7 * GB, cpus: [{ model: "Intel(R)  Core(TM) i5" }, {}], platform: "win32", arch: "x64", diskFreeBytes: 100 * GB });
  assert.strictEqual(hw.memLabel, "16GB");
  assert.strictEqual(hw.cpuCount, 2);
  assert.strictEqual(hw.cpuModel, "Intel(R) Core(TM) i5");
  assert.strictEqual(hw.diskFreeGb, 100);
  assert.strictEqual(hw.tier, "small");
});
check("추천 모델에 중국산 모델이 없다", () => {
  const names = [...Object.values(p.LOCAL_MODELS).map((m) => m.model), p.LOCAL_EMBEDDING_MODEL].join(" ");
  assert.ok(!/qwen|deepseek|bge|glm|yi-|baichuan|internlm|minicpm/i.test(names), names);
});

console.log("쉬운 설정 — 가져온 AI 모델 고르기");
const m = (...names) => names.map((name) => ({ name }));
check("OpenAI: 빠른 것은 mini, 똑똑한 것은 본 모델", () => {
  const list = m("gpt-4o", "gpt-4o-mini", "gpt-5", "gpt-5-mini", "gpt-5-mini-2025-08-07", "text-embedding-3-small", "gpt-4o-audio-preview", "whisper-1", "gpt-5-codex");
  assert.strictEqual(p.pickExternalModel("openai", list, "fast"), "gpt-5-mini");
  assert.strictEqual(p.pickExternalModel("openai", list, "smart"), "gpt-5");
});
check("OpenAI: 버전 숫자는 숫자로 비교한다 (5.10 > 5.6)", () => {
  assert.strictEqual(p.pickExternalModel("openai", m("gpt-5.6-mini", "gpt-5.10-mini", "gpt-5-mini"), "fast"), "gpt-5.10-mini");
});
check("Anthropic: haiku / sonnet 계열에서 가장 새 것", () => {
  const list = m("claude-3-5-haiku-20241022", "claude-haiku-4-5-20251001", "claude-sonnet-4-5-20250929", "claude-opus-4-1-20250805");
  assert.strictEqual(p.pickExternalModel("anthropic", list, "fast"), "claude-haiku-4-5-20251001");
  assert.strictEqual(p.pickExternalModel("anthropic", list, "smart"), "claude-sonnet-4-5-20250929");
});
check("OpenAI 6 세대 이름(luna · terra · sol · astra)을 알아본다 — mini · nano 가 없어도 싼 급과 좋은 급을 가린다", () => {
  const six = m("gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra", "gpt-6-cyber");
  assert.strictEqual(p.pickExternalModel("openai", six, "fast"), "gpt-6-luna");
  assert.strictEqual(p.pickExternalModel("openai", six, "smart"), "gpt-6.2-sol");
  const tiers = require("../llm/tiers");
  assert.deepStrictEqual(["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"].map(tiers.gradeOf), ["fast", "mid", "smart", "top"]);
  assert.deepStrictEqual(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2"].map(tiers.gradeOf), ["fast", "smart", "top", "top"]);
  assert.deepStrictEqual(["gemini-3.1-flash-lite", "gemini-3.5-flash", "gemini-3.1-pro-preview", "gpt-5-mini", "gpt-5", "acme-chat-1"].map(tiers.gradeOf), ["fast", "mid", "smart", "fast", "smart", null]);
  // 간단한 일에는 싼 급이, 어려운 일에는 좋은 급이 먼저 — 가장 비싼 급은 어느 쪽에서도 맨 앞이 아니다
  const order = (level) => ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"].sort((a, b) => tiers.rank(b, level) - tiers.rank(a, level));
  assert.deepStrictEqual(order(0), ["gpt-6-luna", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6.3-astra"]);
  assert.strictEqual(order(2)[0], "gpt-6.2-sol");
});
check("Gemini: 대화가 되는 flash, 임베딩·이미지 모델 제외", () => {
  const list = [
    { name: "gemini-2.5-flash", capabilities: ["chat"] },
    { name: "gemini-2.5-flash-lite", capabilities: ["chat"] },
    { name: "gemini-2.5-pro", capabilities: ["chat"] },
    { name: "gemini-2.5-flash-image", capabilities: ["chat"] },
    { name: "gemini-embedding-001", capabilities: ["embedding"] },
  ];
  // 싼 급은 Flash-Lite 다 (Flash 는 중간 급 가격) — 2026-12-22
  assert.strictEqual(p.pickExternalModel("gemini", list, "fast"), "gemini-2.5-flash-lite");
  assert.strictEqual(p.pickExternalModel("gemini", m("gemini-3.5-flash", "gemini-3.1-pro-preview"), "fast"), "gemini-3.5-flash");
  assert.strictEqual(p.pickExternalModel("gemini", list, "smart"), "gemini-2.5-pro");
});
check("Grok: fast 계열 / 본 모델", () => {
  const list = m("grok-4", "grok-4-fast", "grok-3-mini", "grok-2-image");
  assert.strictEqual(p.pickExternalModel("grok", list, "fast"), "grok-4-fast");
  assert.strictEqual(p.pickExternalModel("grok", list, "smart"), "grok-4");
});
check("직접 넣은 AI: 대화용으로 보이는 것 중에서 고른다", () => {
  assert.strictEqual(p.pickExternalModel("custom", m("some-embed-model", "acme-chat-1"), "fast"), "acme-chat-1");
});
check("원하는 계열이 없으면 있는 것 중에서 고르고, 아무것도 없으면 null", () => {
  assert.strictEqual(p.pickExternalModel("openai", m("gpt-4o"), "fast"), "gpt-4o");
  assert.strictEqual(p.pickExternalModel("openai", m("text-embedding-3-small"), "fast"), null);
  assert.strictEqual(p.pickExternalModel("unknown", m("x"), "fast"), null);
  assert.strictEqual(p.pickExternalModel("openai", null, "fast"), null);
});

console.log("쉬운 설정 — 다음에 할 일");
check("처음 설치: AI 가 다음 할 일", () => {
  const c = p.buildChecklist({ aiReady: false, toolsEnabled: 0, loginMethods: 0, adminCount: 1 });
  assert.strictEqual(c.nextId, "ai");
  assert.strictEqual(c.ready, false);
  assert.strictEqual(c.doneCount, 1);
});
check("직원 로그인은 선택 — 없어도 준비 완료", () => {
  const c = p.buildChecklist({ aiReady: true, toolsEnabled: 2, loginMethods: 0, adminCount: 1 });
  assert.strictEqual(c.ready, true);
  assert.strictEqual(c.nextId, "people");
});
check("전부 끝나면 다음 할 일이 없다", () => {
  const c = p.buildChecklist({ aiReady: true, toolsEnabled: 1, loginMethods: 1, adminCount: 1 });
  assert.strictEqual(c.nextId, null);
  assert.strictEqual(c.doneCount, c.total);
});

console.log("쉬운 설정 — 그 밖");
check("모드는 easy / expert 만", () => {
  assert.strictEqual(p.normalizeMode("easy"), "easy");
  assert.strictEqual(p.normalizeMode("expert"), "expert");
  assert.strictEqual(p.normalizeMode("admin"), null);
  assert.strictEqual(p.normalizeMode(undefined), null);
});
check("오류 문장을 쉬운 말로", () => {
  assert.match(p.friendlyAiError("OpenAI returned 401: Incorrect API key provided"), /키가 맞지 않아요/);
  assert.match(p.friendlyAiError("429 You exceeded your current quota"), /한도/);
  assert.match(p.friendlyAiError("fetch failed: ENOTFOUND api.openai.com"), /인터넷/);
  assert.match(p.friendlyAiError("something odd"), /something odd/);
});

console.log(`\n${passed} checks passed`);
