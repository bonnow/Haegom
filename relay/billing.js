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
// ==========================================
const crypto = require("crypto");

const env = (name, fallback) => (process.env[name] === undefined || process.env[name] === "" ? fallback : process.env[name]);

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
    const { status, json, text } = await call("POST", "/license-keys/validate", { key, organization_id: config.orgId, ...(config.benefitId ? { benefit_id: config.benefitId } : {}) });
    if (status === 404 || status === 422 || status === 400 || status === 403) return { valid: false, reason: "unknown" }; // 없는 코드 · 모양이 틀린 코드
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

  return { enabled, config, checkoutUrl, stateOf, licenseOf, verifyWebhook, officeIdIn, customerIdIn, trialEnds };
}

module.exports = { createBilling };
