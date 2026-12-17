// ==========================================
// 결제 — 해곰 Pro (Polar 구독 + 코드)
//
//   사람이 보는 흐름: 웹 페이지에서 "해곰 Pro" 를 구독한다 → Polar 가 코드(라이선스 키)를 메일로 보낸다
//   → 해곰의 설정 › 해곰 Pro 에 코드를 넣는다 → 이 서버가 Polar 에 "이 코드가 살아 있는가" 를 묻는다.
//   코드 하나는 사무실 하나에만 붙는다 (registry.js 가 지킨다).
//
//   주소(회사.haegom.com)를 쓰려면 구독이 있어야 한다. (RELAY_TRIAL_DAYS 를 주면 그 날수만큼 코드 없이 써 볼 수 있다 — 기본 0)
//   - 결제 화면은 Polar 가 띄운다. 카드 번호는 이 서버를 지나가지 않는다.
//   - "이 사무실이 돈을 냈는가" 는 Polar 에 직접 물어서 정한다 (고객 상태). 알림(웹훅)은 "다시 물어볼 때" 를 알려 줄 뿐이다
//     → 알림 순서가 뒤바뀌거나 빠져도 틀린 상태로 남지 않는다.
//   - Polar 쪽 고객 번호(external_customer_id)는 사무실의 id 다. 이름은 바꿀 수 있어서 쓰지 않는다.
//
//   환경 변수: POLAR_ACCESS_TOKEN 과 POLAR_ORG_ID(코드 방식) 가 있어야 결제가 켜진다 (없으면 누구나 쓴다).
//             POLAR_BUY_URL (구독하는 웹 페이지 주소 — 해곰이 "Pro 구독하기" 단추에 건다)
//             POLAR_PRODUCT_ID (코드 없이 결제 화면을 바로 만들어 주는 예전 방식 · 다른 상품의 코드를 걸러 낼 때)
//             POLAR_WEBHOOK_SECRET (알림 서명 확인), POLAR_API (시험: https://sandbox-api.polar.sh/v1)
//
//   단계 (2026-12-15 결정) — 기능은 같고, 사무실 밖에서 쓰는 사람 수만 다르다:
//     Pro 10 (10명 · 월 9,900원) · Pro 25 (25명 · 19,900원) · Pro 50 (50명 · 29,900원). 연 결제는 열 달 값.
//     Polar 에 상품 여섯 개(단계 셋 × 월 · 연)를 만들고 그 번호를 알려 준다:
//       POLAR_PRO10_MONTH · POLAR_PRO10_YEAR · POLAR_PRO25_MONTH · POLAR_PRO25_YEAR · POLAR_PRO50_MONTH · POLAR_PRO50_YEAR
//     하나도 없으면 단계가 꺼진다 (예전처럼 사람 수를 세지 않는다).
//     여섯 상품에는 "같은" License Keys 혜택을 붙인다 — 그래야 단계를 바꿔도 코드가 그대로다.
//     단계를 바꾸려면 접근 토큰에 customers:read · subscriptions:write · products:read 권한이 더 있어야 한다.
//     통화: 상품마다 여러 통화의 값을 둘 수 있다 (예: 한국은 원화, 그 밖은 달러 — 2026-12-16 결정: 한국에는 더 싸게).
//       화면에 보여 주는 값과 차액 어림은 "그 구독의 통화" 로, Polar 의 상품 값을 읽어서 만든다 (아래 표는 원화 값을 못 읽었을 때만 쓴다).
//       여섯 상품 모두에 같은 통화들의 값을 넣어야 한다 — 빠진 통화로 구독한 사무실은 그 단계로 바꿀 수 없다.
//     POLAR_BENEFIT_ID (해곰 Pro 의 License Keys 혜택 번호) 는 단계를 켜면 꼭 있어야 한다:
//       같은 Polar 조직에 다른 상품이 있으면, 그 상품의 코드로 해곰 Pro 가 열리는 것을 이것이 막는다.
// ==========================================
const crypto = require("crypto");

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === "" ? fallback : process.env[name]);

// 단계 표 — 사람 수와 값. 상품 번호는 환경 변수(또는 options.plans)로 받는다
const PLAN_TABLE = [
  { id: "pro10", name: "Pro 10", seats: 10, price: 9900, yearPrice: 99000 },
  { id: "pro25", name: "Pro 25", seats: 25, price: 19900, yearPrice: 199000 },
  { id: "pro50", name: "Pro 50", seats: 50, price: 29900, yearPrice: 299000 },
];

function plansFromEnv() {
  return PLAN_TABLE.map((plan) => ({
    ...plan,
    month: env(`POLAR_${plan.id.toUpperCase()}_MONTH`, ""),
    year: env(`POLAR_${plan.id.toUpperCase()}_YEAR`, ""),
  }));
}

// 작은 단위(센트)가 없는 통화 — 값이 그대로 원 · 엔이다
const ZERO_DECIMAL = new Set(["krw", "jpy", "vnd", "clp", "pyg", "ugx", "xaf", "xof", "kmf", "gnf", "rwf", "bif", "djf", "mga", "vuv", "xpf"]);

/** 요청이 Polar 까지 갔지만 거절당했다 — code 로 까닭을 알린다 (payment_failed · plan_locked · plan_refused · plan_currency) */
class BillingRefused extends Error {
  constructor(code, detail) {
    super(`${code}${detail ? `: ${detail}` : ""}`);
    this.code = code;
  }
}

/**
 * 결제 쪽 설정이 틀렸다 (토큰이 틀렸거나 권한이 모자라다) — 손님의 코드가 틀린 것이 아니다.
 *   이것을 "맞지 않는 코드" 로 말하면 돈 낸 사람이 헤맨다 (2026-12-17 진짜 서버에서 겪었다: 토큰에 license_keys:write 가 없었다).
 */
class BillingSetup extends Error {
  constructor(detail) {
    super(`billing_setup: ${detail}`);
    this.code = "billing_setup";
  }
}

function createBilling(options = {}) {
  const config = {
    token: options.token !== undefined ? options.token : env("POLAR_ACCESS_TOKEN", ""),
    productId: options.productId !== undefined ? options.productId : env("POLAR_PRODUCT_ID", ""),
    orgId: options.orgId !== undefined ? options.orgId : env("POLAR_ORG_ID", ""),
    benefitId: options.benefitId !== undefined ? options.benefitId : env("POLAR_BENEFIT_ID", ""),
    buyUrl: options.buyUrl !== undefined ? options.buyUrl : env("POLAR_BUY_URL", ""),
    webhookSecret: options.webhookSecret !== undefined ? options.webhookSecret : env("POLAR_WEBHOOK_SECRET", ""),
    api: String(options.api || env("POLAR_API", "https://api.polar.sh/v1")).replace(/\/+$/, ""),
    version: options.version || env("POLAR_VERSION", "2026-10"),
    // 코드 없이 써 볼 수 있는 날수. 기본은 0 — Pro 기능은 구독한 뒤에만 열린다 (2026-12-14 결정). 써 보기를 주려면 Polar 상품의 체험 기간을 쓴다
    trialDays: Number(options.trialDays !== undefined ? options.trialDays : env("RELAY_TRIAL_DAYS", "0")),
    fetch: options.fetch || globalThis.fetch,
    now: options.now || (() => Date.now()),
  };
  const enabled = Boolean(config.token && (config.orgId || config.productId));

  // ------------------------------------------
  // 단계
  // ------------------------------------------
  const plans = (options.plans || plansFromEnv())
    .map((plan) => ({ ...plan, month: plan.month || "", year: plan.year || "" }))
    .filter((plan) => plan.month || plan.year)
    .sort((a, b) => a.seats - b.seats);
  const plansEnabled = enabled && plans.length > 0;
  const planOf = (id) => plans.find((plan) => plan.id === id) || null;
  /** 이 상품은 어느 단계의 월 · 연 상품인가 */
  function planOfProduct(productId) {
    for (const plan of plans) {
      if (productId && plan.month === productId) return { plan, interval: "month" };
      if (productId && plan.year === productId) return { plan, interval: "year" };
    }
    return null;
  }
  /** 이 사람 수가 들어가는 가장 작은 단계 (없으면 null — 문의) */
  const planForSeats = (count) => plans.find((plan) => plan.seats >= count) || null;
  const tablePrice = (plan, interval) => (interval === "year" ? plan.yearPrice : plan.price);
  const productOf = (plan, interval) => (plan ? plan[interval === "year" ? "year" : "month"] : "");

  // ------------------------------------------
  // 값 — Polar 의 상품에서 읽는다 (통화마다). 한 시간 동안 기억해 둔다
  //   값의 단위는 그 통화의 가장 작은 단위다 (달러는 센트, 원화는 원).
  // ------------------------------------------
  const priceCache = new Map(); // 상품 번호 → { at, prices: { krw: 9900, usd: 990 } }
  async function pricesOfProduct(productId) {
    const hit = priceCache.get(productId);
    if (hit && config.now() - hit.at < 3600 * 1000) return hit.prices;
    const { status, json, text } = await call("GET", `/products/${encodeURIComponent(productId)}`);
    if (status < 200 || status >= 300 || !json) throw new Error(`polar product ${status}: ${String(text).slice(0, 200)}`);
    const prices = {};
    for (const price of json.prices || []) {
      if (price.is_archived || price.amount_type !== "fixed" || !Number.isFinite(price.price_amount)) continue;
      prices[String(price.price_currency || "").toLowerCase()] = price.price_amount;
    }
    priceCache.set(productId, { at: config.now(), prices });
    return prices;
  }
  /** 기억해 둔 값 (없으면 null). 원화는 못 읽었어도 표의 값을 쓴다 */
  function knownPrice(plan, interval, currency) {
    const hit = priceCache.get(productOf(plan, interval));
    if (hit && hit.prices[currency] !== undefined) return hit.prices[currency];
    if (!hit && currency === "krw") return tablePrice(plan, interval);
    return null;
  }
  /** 이 단계 · 주기 · 통화의 값. 그 통화의 값이 상품에 없으면 plan_currency — 그 구독은 그 단계로 바꿀 수 없다 */
  async function priceIn(plan, interval, currency) {
    const productId = productOf(plan, interval);
    if (!productId) throw new BillingRefused("plan_refused", "그 단계의 상품 번호가 없다");
    let prices = null;
    try {
      prices = await pricesOfProduct(productId);
    } catch (err) {
      if (currency === "krw") return tablePrice(plan, interval); // 못 읽었다 — 원화는 표의 값으로
      throw new BillingRefused("plan_refused", `값을 읽지 못했다: ${err.message}`);
    }
    if (prices[currency] === undefined) throw new BillingRefused("plan_currency", `${plan.id} ${interval} 에 ${currency} 값이 없다`);
    return prices[currency];
  }
  /** 모든 단계 상품의 값을 미리 읽어 둔다 (화면에 보여 줄 값). 실패는 넘어간다 */
  async function warmPrices() {
    for (const plan of plans) for (const id of [plan.month, plan.year]) if (id) await pricesOfProduct(id).catch(() => {});
  }
  /** 화면에 보여 줄 단계. currency 를 주면 그 통화의 값으로 (모르면 null) */
  const planView = (plan, currency = "krw") =>
    plan ? { id: plan.id, name: plan.name, seats: plan.seats, price: knownPrice(plan, "month", currency), yearPrice: knownPrice(plan, "year", currency), currency } : null;

  async function call(method, pathName, body) {
    const res = await config.fetch(`${config.api}${pathName}`, {
      method,
      headers: { Authorization: `Bearer ${config.token}`, "Polar-Version": config.version, "Content-Type": "application/json", Accept: "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, json, text };
  }

  /** 결제 화면 주소를 만든다 (24시간 동안 쓸 수 있다) */
  async function checkoutUrl(office, successUrl) {
    const { status, json, text } = await call("POST", "/checkouts/", {
      products: [config.productId],
      external_customer_id: office.id,
      metadata: { office_id: office.id, name: office.name },
      ...(successUrl ? { success_url: successUrl } : {}),
    });
    if (status < 200 || status >= 300 || !json || !json.url) throw new Error(`polar checkout ${status}: ${String(text).slice(0, 200)}`);
    return json.url;
  }

  /** Polar 에 직접 묻는다: 이 사무실에 살아 있는 구독이 있는가 */
  async function stateOf(officeId) {
    const { status, json, text } = await call("GET", `/customers/external/${encodeURIComponent(officeId)}/state`);
    if (status === 404) return { paid: false, until: null }; // 아직 결제한 적이 없는 사무실
    if (status < 200 || status >= 300 || !json) throw new Error(`polar state ${status}: ${String(text).slice(0, 200)}`);
    // 목록에는 active · trialing 인 것만 온다. 우리 상품의 것만 센다
    const subs = (json.active_subscriptions || []).filter((s) => !s.product_id || s.product_id === config.productId);
    const ends = subs.map((s) => s.current_period_end).filter(Boolean).sort();
    return { paid: subs.length > 0, until: ends.length ? ends[ends.length - 1] : null, cancels: subs.length > 0 && subs.every((s) => s.cancel_at_period_end === true) };
  }

  /**
   * 코드(라이선스 키)가 살아 있는지 Polar 에 묻는다.
   *   살아 있다 = 내준 상태(granted)이고 끝나는 날이 안 지났다. 구독을 끊으면 Polar 가 코드를 거둔다(revoked).
   *   Polar 가 죽어 있으면 던진다 — 그때는 상태를 바꾸지 않는다 (돈 낸 사무실을 끊지 않는다).
   */
  async function licenseOf(key) {
    if (!config.orgId) throw new Error("POLAR_ORG_ID 가 없어요");
    // 단계를 켠 서버는 해곰 Pro 의 혜택에서 나온 코드만 받는다 (같은 조직의 다른 상품 코드를 막는다)
    if (plansEnabled && !config.benefitId) throw new Error("POLAR_BENEFIT_ID 가 없어요 — 단계를 켜면 해곰 Pro 의 License Keys 혜택 번호가 꼭 있어야 해요");
    const { status, json, text } = await call("POST", "/license-keys/validate", { key, organization_id: config.orgId, ...(config.benefitId ? { benefit_id: config.benefitId } : {}) });
    // 토큰을 안 받아 줬다 — 우리 설정 문제다. 코드가 틀렸다고 말하지 않는다
    if (status === 401 || status === 403) {
      const why = String((json && (json.error_description || json.error || json.detail)) || text || "").slice(0, 200);
      console.error(`[billing] Polar 가 접근 토큰을 받지 않았어요 (${status}): ${why} — POLAR_ACCESS_TOKEN 과 그 권한(license_keys:write · customers:read · subscriptions:write · products:read)을 확인하세요`);
      throw new BillingSetup(`${status} ${why}`);
    }
    if (status === 404) return { valid: false, reason: "unknown" }; // 없는 코드 (또는 이 조직 · 이 혜택의 코드가 아니다)
    if (status === 422 || status === 400) {
      // 코드의 모양이 틀렸을 수도, 우리 조직 · 혜택 번호의 모양이 틀렸을 수도 있다 — 뒤의 경우를 알아보게 적어 둔다
      console.warn(`[billing] Polar 가 코드 확인 요청의 모양을 받지 않았어요 (${status}): ${String(text).slice(0, 200)} — 코드가 이상하거나, POLAR_ORG_ID · POLAR_BENEFIT_ID 가 잘렸을 수 있어요`);
      return { valid: false, reason: "unknown" };
    }
    if (status < 200 || status >= 300 || !json) throw new Error(`polar license ${status}: ${String(text).slice(0, 200)}`);
    const expired = json.expires_at && new Date(json.expires_at).getTime() <= config.now();
    const granted = !json.status || json.status === "granted";
    return {
      valid: granted && !expired,
      reason: !granted ? "revoked" : expired ? "expired" : null,
      until: json.expires_at || null,
      customerId: json.customer_id || (json.customer && json.customer.id) || null,
    };
  }

  /**
   * 결제 연결이 살아 있는지 스스로 본다 — 없는 코드를 하나 물어봐서 "없다(404)" 는 답이 오면 토큰과 권한이 맞는 것이다.
   *   켤 때와 점검(check.sh → /healthz)에서 부른다. @returns "off" | "ok" | "token" | "config" | "unreachable"
   */
  async function health() {
    if (!enabled) return "off";
    if (!config.orgId) return "config";
    try {
      const { status } = await call("POST", "/license-keys/validate", { key: "HAEGOM-SELF-CHECK-0000", organization_id: config.orgId, ...(config.benefitId ? { benefit_id: config.benefitId } : {}) });
      if (status === 401 || status === 403) return "token";
      if (status === 422 || status === 400) return "config"; // 조직 · 혜택 번호의 모양이 틀렸다
      return status === 404 || (status >= 200 && status < 300) ? "ok" : "unreachable";
    } catch {
      return "unreachable";
    }
  }

  /**
   * 이 고객의 살아 있는 구독 가운데 우리 단계 상품의 것을 찾는다.
   *   한 고객이 사무실 여러 곳을 구독했을 수 있다 — 다른 사무실이 이미 쓰는 구독(taken)은 건너뛴다.
   *   없으면 null. Polar 가 죽어 있으면 던진다.
   */
  async function subscriptionOf(customerId, { taken = [], prefer = null } = {}) {
    const { status, json, text } = await call("GET", `/customers/${encodeURIComponent(customerId)}/state`);
    if (status === 404) return null;
    if (status < 200 || status >= 300 || !json) throw new Error(`polar customer ${status}: ${String(text).slice(0, 200)}`);
    const subs = (json.active_subscriptions || []).filter((sub) => planOfProduct(sub.product_id) && (sub.id === prefer || !taken.includes(sub.id)));
    const sub = subs.find((one) => one.id === prefer) || subs[0];
    if (!sub) return null;
    const found = planOfProduct(sub.product_id);
    return {
      id: sub.id,
      productId: sub.product_id,
      planId: found.plan.id,
      interval: found.interval,
      periodStart: sub.current_period_start || null,
      periodEnd: sub.current_period_end || null,
      cancels: sub.cancel_at_period_end === true,
      currency: String(sub.currency || "krw").toLowerCase(),
    };
  }

  /**
   * 구독을 다른 단계의 상품으로 바꾼다.
   *   when "now"  — 바로 바꾸고 남은 기간의 차액을 지금 청구한다 (올릴 때). 결제가 안 되면 Polar 가 바꾸지 않는다.
   *   when "next" — 다음 결제부터 바꾼다 (내릴 때). 돌려주는 계산이 없다.
   */
  async function changePlan(subscriptionId, planId, interval, when) {
    const plan = planOf(planId);
    const productId = plan && plan[interval === "year" ? "year" : "month"];
    if (!productId) throw new BillingRefused("plan_refused", "그 단계의 상품 번호가 없다");
    const { status, json, text } = await call("PATCH", `/subscriptions/${encodeURIComponent(subscriptionId)}`, { product_id: productId, proration_behavior: when === "next" ? "next_period" : "invoice" });
    if (status === 402) throw new BillingRefused("payment_failed", String(text).slice(0, 200));
    if (status === 409) throw new BillingRefused("plan_locked", String(text).slice(0, 200));
    if (status === 403 || status === 404 || status === 422) throw new BillingRefused("plan_refused", `${status} ${String(text).slice(0, 200)}`);
    if (status < 200 || status >= 300 || !json) throw new Error(`polar subscription ${status}: ${String(text).slice(0, 200)}`);
    return { productId: json.product_id || productId, periodStart: json.current_period_start || null, periodEnd: json.current_period_end || null };
  }

  /** 다음 결제부터 바꾸기로 해 둔 것을 없앤다 (없었으면 아무 일도 없다) */
  async function clearPending(subscriptionId) {
    const { status, text } = await call("PATCH", `/subscriptions/${encodeURIComponent(subscriptionId)}`, { pending_update: null });
    if ((status >= 200 && status < 300) || status === 409 || status === 422) return; // 409 · 422: 걸어 둔 것이 없다
    if (status === 403 || status === 404) throw new BillingRefused("plan_refused", `${status} ${String(text).slice(0, 200)}`);
    throw new Error(`polar subscription ${status}: ${String(text).slice(0, 200)}`);
  }

  /**
   * 지금 올리면 대략 얼마가 더 나가나 — 남은 기간만큼의 차액 (Polar 는 초 단위로 계산한다. 이것은 어림값이다).
   */
  function estimateUpgrade(fromAmount, toAmount, periodStart, periodEnd, currency = "krw") {
    const gap = toAmount - fromAmount;
    const start = new Date(periodStart || 0).getTime();
    const end = new Date(periodEnd || 0).getTime();
    if (!(end > start) || gap <= 0) return Math.max(0, gap);
    const left = Math.min(1, Math.max(0, (end - config.now()) / (end - start)));
    // 원화는 십 원 단위로, 그 밖은 가장 작은 단위(센트)로
    return currency === "krw" ? Math.round((gap * left) / 10) * 10 : Math.round(gap * left);
  }

  /**
   * 알림(웹훅)이 Polar 가 보낸 것이 맞는지 본다 — Standard Webhooks.
   *   서명할 글: "{webhook-id}.{webhook-timestamp}.{본문}", HMAC-SHA256, base64, 머리말 "v1,"
   *   열쇠는 만든 때에 따라 두 가지다 (2026-09-08 이후: whsec_ 뒤를 base64 로 푼 것 / 그 전: 글자 전체). 둘 다 대 본다.
   */
  function verifyWebhook(headers, rawBody) {
    if (!config.webhookSecret) return false;
    const id = String(headers["webhook-id"] || "");
    const time = String(headers["webhook-timestamp"] || "");
    const given = String(headers["webhook-signature"] || "")
      .split(" ")
      .map((part) => part.trim())
      .filter((part) => part.startsWith("v1,"))
      .map((part) => part.slice(3));
    if (!id || !/^\d+$/.test(time) || !given.length) return false;
    if (Math.abs(config.now() / 1000 - Number(time)) > 5 * 60) return false;
    const secret = config.webhookSecret;
    const keys = [Buffer.from(secret, "utf8")];
    const tail = secret.replace(/^[a-z_]*whs(ec)?_/i, "");
    if (/^[A-Za-z0-9+/=_-]+$/.test(tail)) keys.push(Buffer.from(tail, "base64"));
    const signed = `${id}.${time}.${rawBody}`;
    for (const key of keys) {
      const want = crypto.createHmac("sha256", key).update(signed).digest();
      for (const sig of given) {
        const got = Buffer.from(sig, "base64");
        if (got.length === want.length && crypto.timingSafeEqual(got, want)) return true;
      }
    }
    return false;
  }

  /** 알림에서 어느 사무실 이야기인지 꺼낸다 (없으면 null) */
  function officeIdIn(event) {
    const d = (event && event.data) || {};
    return d.external_id || (d.customer && d.customer.external_id) || (d.metadata && d.metadata.office_id) || null;
  }
  /** 알림에서 Polar 쪽 고객 번호를 꺼낸다 — 코드로 붙은 사무실은 이것으로 찾는다 */
  function customerIdIn(event) {
    const d = (event && event.data) || {};
    return d.customer_id || (d.customer && d.customer.id) || (d.external_id !== undefined && d.id) || null;
  }

  /** 써 볼 수 있는 기간이 언제 끝나는가 */
  function trialEnds(office) {
    return new Date(new Date(office.createdAt).getTime() + config.trialDays * 86400000).toISOString();
  }

  return {
    enabled, config, checkoutUrl, stateOf, licenseOf, health, verifyWebhook, officeIdIn, customerIdIn, trialEnds,
    plans, plansEnabled, planOf, planOfProduct, planForSeats, planView, priceIn, warmPrices, subscriptionOf, changePlan, clearPending, estimateUpgrade,
  };
}

module.exports = { createBilling, BillingRefused, BillingSetup, PLAN_TABLE, ZERO_DECIMAL };
