// ==========================================
// 사무실 밖에서 쓰는 사람 수 — 해곰 Pro 의 단계 (Pro 10 · 25 · 50) 와 맞춘다 (2026-12-15 결정)
//   세는 것: 주인 + 주인이 "밖에서도 쓰기" 를 켜 준 사람 (accounts.outsideAllowed). 사무실 안에서만 쓰는 사람은 세지 않는다.
//   사람을 켤 때 자리가 없으면 중계 서버가 "어느 단계로 · 얼마" 를 돌려준다 → 주인이 확인하면 그때 단계가 오르고 차액이 결제된다.
//   결제 열쇠는 중계 서버에만 있다. 이 PC 는 사람 수를 알리고, 주인의 확인을 전할 뿐이다.
// ==========================================
const store = require("./store");
const accounts = require("./accounts");

const outside = () => require("../system/outsideAccess");

/** 화면에 보여 줄 것: 사람마다 켜야 하는가 · 몇 명 쓰는가 · 지금 단계 */
function view(config) {
  const status = outside().status();
  const billing = status.billing || {};
  return {
    limited: outside().seatLimited(),
    used: accounts.outsideCount(config),
    tier: billing.tier || null,
    pendingTier: billing.pendingTier || null,
    interval: billing.interval || "month",
  };
}

/**
 * 사람 수가 줄었거나(잠금 · 내보내기 · 끄기) 주소 · 코드가 바뀐 뒤에 중계 서버와 맞춘다. 실패해도 던지지 않는다.
 *   지금 단계에 다 들어가지 않으면 (더 작은 단계의 코드로 바꿨다) 주인만 남기고 끈다 — 주인이 다시 켜면서 단계를 정한다.
 */
async function sync(updatedBy = null) {
  try {
    if (!outside().isEnabled()) return;
    await outside().setSeats(accounts.outsideCount(store.readAuthConfig()));
  } catch (err) {
    if (err.code !== "upgrade_needed" && err.code !== "too_many") return; // 닿지 못했다 — 다음에 맞춘다
    await store
      .updateAuthConfig((config) => {
        for (const account of config.localAdmins) delete account.outside;
      }, updatedBy)
      .catch(() => {});
    await outside()
      .setSeats(accounts.outsideCount(store.readAuthConfig()))
      .catch(() => {});
  }
}

/**
 * 초대를 받아 막 들어온 사람은, 지금 단계에 자리가 남아 있으면 묻지 않고 밖에서도 쓰게 켠다 (2026-12-22 주인 결정).
 *   초대 링크로 가입한 사람이 밖에서 막히면 안 된다 — 주인이 한 명씩 다시 켜 줘야 했다.
 *   자리가 없으면 켜지 않는다: 단계를 올리는 것은 돈이 드는 일이라 주인이 확인해야 한다. 대신 "밖에서 쓰기를 요청했어요" 로 남긴다.
 * @returns {Promise<{ allowed: boolean, why?: string }>}
 */
async function autoAllow(username) {
  if (!outside().isEnabled() || !outside().seatLimited()) return { allowed: false, why: "not_limited" };
  const config = store.readAuthConfig();
  const account = accounts.findAccount(config, username);
  if (!account || account.disabled) return { allowed: false, why: "no_account" };
  if (accounts.outsideAllowed(account)) return { allowed: true };
  try {
    await outside().setSeats(accounts.outsideCount(config) + 1);
    await store.updateAuthConfig((next) => {
      const target = accounts.findAccount(next, username);
      if (!target) return;
      target.outside = true;
      delete target.outsideRequestedAt;
    }, "invite");
    return { allowed: true };
  } catch (err) {
    // 자리가 없거나(단계를 올려야 한다) 중계 서버에 닿지 못했다 — 주인이 보고 켜 줄 수 있게 요청으로 남긴다
    await store
      .updateAuthConfig((next) => {
        const target = accounts.findAccount(next, username);
        if (target && !target.outside) target.outsideRequestedAt = new Date().toISOString();
      }, "invite")
      .catch(() => {});
    return { allowed: false, why: err.code || "unreachable" };
  }
}

module.exports = { view, sync, autoAllow };
