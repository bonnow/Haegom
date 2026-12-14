# 해곰 중계 서버 (`회사.haegom.com`)

사무실 밖에서 해곰을 열 수 있게 해 주는 서버다. 사무실 PC 가 아니라 **우리가 운영하는 서버 한 대**에서 돈다.
해곰 쪽 짝은 `backend/system/outsideAccess.js` (설정 › 직원 › 사무실 밖에서도 쓰기).

```
방문자 ──TLS──▶ nginx :443 (이름만 읽고 그대로 넘김) ──▶ 127.0.0.1:<그 사무실의 자리>
                    │                                          ▲ SSH 역방향 포워딩
                    └─ TLS 가 아니면 ─▶ sshd ◀── 사무실 PC 가 먼저 건 연결 (같은 443 으로)
```

- 이 서버에는 사무실 주소의 인증서도 비밀 열쇠도 없다. 암호는 사무실 PC 에서 풀린다.
- 이 서버가 아는 것: 주소 이름, 그 PC 의 공개 열쇠, 자리 번호, 등록한 날 (`offices.json`).
- 사무실마다 열쇠 하나 · 자리 하나. 그 열쇠로는 자기 자리를 여는 것 말고 아무것도 못 한다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `registry.js` | 주소 등록 서버. 이름 확인 · 등록 · 이름 바꾸기 · 돌려주기 · 되찾기. nginx · sshd 가 읽는 파일 두 개를 만든다 |
| `names.js` | 쓸 수 있는 이름 규칙 (3~30자, 못 쓰는 이름, 남의 회사 이름) |
| `billing.js` | 결제 (Polar 구독): 결제 화면 주소, 알림 서명 확인, 구독 상태 묻기 |
| `nginx.conf.template` · `sshd_config.template` | 중계 설정의 틀 |
| `setup.sh` | Ubuntu 24.04 서버에 한 번에 까는 스크립트 |
| `check.sh` | 깐 뒤에 잘 도는지 보는 스크립트 (아무것도 바꾸지 않는다) |

## 서버 세우기

1. **서버를 하나 빌린다.** Ubuntu 24.04, 메모리 1GB 면 사무실 100~150곳. 한국 사용자가 대상이면 서울 지역.
   - **고정 주소(공인 IP)를 꼭 붙인다** (AWS Lightsail 의 "고정 IP", EC2 의 "탄력적 IP"). 안 붙이면 서버를 껐다 켤 때 주소가 바뀌어 모든 사무실이 끊긴다.
   - 방화벽(서버 회사 화면)은 22 (관리 — 가능하면 내 주소에서만) · 80 · 443 만 연다.
2. **DNS 에 한 줄을 넣는다**: `*.haegom.com  A  <서버의 고정 주소>` (`api.` · `relay.` · 사무실 주소가 전부 이것 하나로 된다).
   `haegom.com` 자체(점 없는 주소)는 건드리지 않는다.
3. **이 폴더를 서버에 올리고 돌린다**:
   ```
   scp -r relay ubuntu@<서버 주소>:~/
   ssh ubuntu@<서버 주소>
   sudo bash relay/setup.sh haegom.com 메일@주소
   ```
   DNS 가 아직 안 되어 있으면 아무것도 바꾸지 않고 멈춘다. 다시 돌려도 된다.
4. **확인한다**: `sudo bash relay/check.sh haegom.com` — 주소 · 켜짐 · 문 · 등록 서버 · 인증서 · 터널 문 · 자료를 보고, 마지막 줄에 "모두 정상" 이 나와야 한다.
5. **해곰에서 붙여 본다**: 설정 › 접속 › 사무실 밖에서도 쓰기 → 이름 고르기 → 휴대폰(와이파이 끄고)에서 `https://이름.haegom.com`.
6. **백업한다**: `/etc/haegom-relay/host_ed25519` (한 번만 — 이 열쇠가 바뀌면 이미 등록한 사무실 PC 가 "다른 서버" 로 보고 붙지 않는다) 와
   `/var/lib/haegom-relay/offices.json` (서버 안에는 날마다 `/var/backups/haegom-relay/` 에 14일치가 쌓인다. 서버 밖으로도 가끔 내려받는다).

해곰은 기본으로 `https://api.haegom.com` 에 묻는다. 다른 곳을 쓰려면 해곰을 켤 때 `HAEGOM_RELAY_API` 로 알려 준다.

## 규칙

- 이름: 영어 소문자 · 숫자 · 하이픈, 3~30자. `www` `admin` `api` 같은 이름과 널리 알려진 회사 이름은 못 쓴다.
- PC 하나에 주소 하나. 요청마다 그 PC 의 열쇠로 서명한다 (비밀번호를 우리가 보관하지 않는다).
- 이름을 바꾸거나 돌려주면 예전 이름은 90일 동안 남에게 주지 않는다 (예전 주인은 되찾을 수 있다).
- PC 가 망가지면: 등록할 때 한 번 보여 준 되찾기 코드로 새 PC 에 옮긴다. 코드는 해시만 저장한다.
- 한 주소에서 이름 확인은 분당 60번, 등록은 시간당 10번, 되찾기는 시간당 5번.
- 사무실 수 한도 `RELAY_MAX_OFFICES` (기본 150 — 사무실 하나가 메모리 약 5MB).

## 결제 — 해곰 Pro (Polar)

사무실 밖 접속은 **해곰 Pro** 의 기능이다. 사무실 한 곳에 월 9,900원, 직원 수와 상관없이 (2026-12-14 결정).
Pro 기능은 **구독한 뒤에만** 열린다 — 해곰은 코드를 넣기 전에는 사무실 밖 접속 화면을 아예 보여 주지 않는다 (2026-12-14 결정).
써 보기를 주고 싶으면 Polar 상품에 체험 기간을 건다 (그러면 체험 시작 때 코드가 나간다). `RELAY_TRIAL_DAYS` 로 코드 없이 써 볼 날수를 줄 수도 있지만 기본은 0 이다.

사람이 보는 흐름: 웹 페이지에서 Pro 를 구독한다 → Polar 가 **코드**(라이선스 키)를 메일로 보낸다 → 해곰의 설정 › 해곰 Pro 에 코드를 넣는다.
이 서버는 코드가 살아 있는지를 Polar 에 물어서 정한다 (`billing.js`). 카드 번호는 이 서버도 해곰도 보지 않는다.

1. polar.sh 에서 조직을 만들고 **구독 상품** "해곰 Pro" 를 만든다. 상품에 **License Keys 혜택**을 붙인다 (살 때마다 코드가 하나씩 나간다). 처음에는 시험용 환경(sandbox)에서 한다.
2. 그 상품의 **결제 링크**(Checkout Link)를 만들어 소개 페이지의 "Pro 구독하기" 단추에 건다.
3. **접근 토큰**(Organization Access Token)을 만든다 — 코드 확인 권한(`license_keys:write`).
4. **알림 주소**(Webhooks)를 넣는다: `https://api.haegom.com/v1/polar/webhook`, 받을 일은 `benefit_grant.*` · `subscription.*` · `customer.state_changed`. 만들어진 비밀 열쇠를 적어 둔다.
5. 서버에 열쇠 파일을 만든다 (이 파일이 없으면 결제 없이 돈다):
   ```
   sudo tee /etc/haegom-relay/polar.env >/dev/null <<'ENV'
   POLAR_ACCESS_TOKEN=polar_oat_…
   POLAR_ORG_ID=…
   POLAR_WEBHOOK_SECRET=…
   POLAR_BUY_URL=https://…          # 2번의 결제 링크 (또는 소개 페이지 주소)
   # POLAR_BENEFIT_ID=…             # 다른 상품의 코드를 걸러 내려면
   # POLAR_API=https://sandbox-api.polar.sh/v1   # 시험용 환경일 때만
   ENV
   sudo chmod 600 /etc/haegom-relay/polar.env
   sudo systemctl restart haegom-registry && journalctl -u haegom-registry -n 3 --no-pager
   ```
   기록에 "결제 켜짐" 이 보이면 된 것이다.

- 사무실의 상태: `trial`(써 보는 중) · `active`(Pro) · `expired`(기간 끝 — 중계에서 빠진다. 코드를 넣으면 같은 주소로 돌아온다) · `stopped`(우리가 손으로 멈춤).
- 코드 하나는 사무실 하나에만 붙는다. PC 를 바꿀 때는 되찾기 코드로 사무실째 옮기면 Pro 도 따라간다.
- 구독을 끊으면 Polar 가 코드를 거두고, 알림을 받은 이 서버가 다시 물어서 Pro 를 끈다. 알림을 놓쳐도 하루에 한 번 다시 묻는다.
- Polar 가 잠깐 죽어 있으면 상태를 바꾸지 않는다 (돈 낸 사무실을 끊지 않는다).
- 앱이 나오면 앱 사용은 따로 추가한다 (2026-12-14 결정 — 아직 없다).

## 아직 없는 것

- 서버 두 대 이상 (한 대가 죽으면 모든 사무실이 밖에서 안 열린다. 사무실 안 접속은 그대로 된다).
- 사칭 신고를 받아 주소를 회수하는 절차, 오래 안 쓰는 주소 회수, 관리 화면.
- Let's Encrypt 발급 한도: 한 도메인 아래 일주일에 새 인증서 50장. 사무실이 수십 곳을 넘기 전에 한도 상향을 신청해야 한다.

## 점검

`cd backend && npm run outside:check` — 등록 규칙 12건 + 결제 · Pro 코드 19건(가짜 Polar) + (nginx · sshd · Pebble 이 있으면) 끝에서 끝까지 11건.
