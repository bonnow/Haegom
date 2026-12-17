#!/bin/bash
# ==========================================
# 해곰 중계 서버 — 잘 돌고 있는지 한 번에 본다 (서버에서 root 로)
#   sudo bash check.sh haegom.com
#   아무것도 바꾸지 않는다. 마지막 줄이 "모두 정상" 이면 사무실 PC 를 붙여 봐도 된다.
# ==========================================
DOMAIN="${1:?쓰는 법: check.sh <도메인>}"
DIR=/var/lib/haegom-relay
ETC=/etc/haegom-relay
bad=0
ok() { echo "  ✓ $1"; }
no() { echo "  ✗ $1"; [ -n "${2:-}" ] && echo "      → $2"; bad=$((bad + 1)); }

echo "1. 주소 (DNS)"
MYIP="$(curl -4 -fsS --max-time 10 https://checkip.amazonaws.com || true)"
for name in "api.$DOMAIN" "relay.$DOMAIN" "check-$RANDOM.$DOMAIN"; do
  GOT="$(dig +short A "$name" @1.1.1.1 | tail -1)"
  if [ -n "$MYIP" ] && [ "$GOT" = "$MYIP" ]; then ok "$name → $GOT"; else no "$name → ${GOT:-없음} (이 서버는 ${MYIP:-알 수 없음})" "DNS 에 *.$DOMAIN A $MYIP 가 있는지 보세요"; fi
done

echo "2. 켜져 있는 것"
for unit in nginx haegom-registry haegom-relay-sshd; do
  if systemctl is-active --quiet "$unit"; then ok "$unit"; else no "$unit 이(가) 꺼져 있어요" "journalctl -u $unit -n 30 --no-pager"; fi
done

echo "3. 문 (포트)"
for port in 80 443; do
  if ss -ltn "sport = :$port" | grep -q LISTEN; then ok "$port 열림 (서버 안)"; else no "$port 을(를) 듣는 것이 없어요" "nginx -t 로 설정을 보세요"; fi
done
echo "     바깥에서 80 · 443 이 열려 있는지는 서버 회사의 방화벽 화면에서 따로 보세요."

echo "4. 주소 등록 서버"
if curl -fsS --max-time 10 "https://api.$DOMAIN/healthz" >/dev/null; then ok "https://api.$DOMAIN/healthz"; else no "등록 서버가 바깥 주소로 답하지 않아요" "방화벽의 443, 그리고 journalctl -u haegom-registry -n 30 --no-pager"; fi
FREE="$(curl -fsS --max-time 10 "https://api.$DOMAIN/v1/names/check-$RANDOM-test" || true)"
case "$FREE" in *'"available":true'*) ok "이름 확인이 답해요" ;; *) no "이름 확인이 이상해요: ${FREE:-응답 없음}" ;; esac

echo "5. 인증서 (api.$DOMAIN)"
END="$(echo | openssl s_client -servername "api.$DOMAIN" -connect "api.$DOMAIN:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
if [ -n "$END" ]; then
  LEFT=$(( ($(date -d "$END" +%s) - $(date +%s)) / 86400 ))
  if [ "$LEFT" -gt 14 ]; then ok "$LEFT 일 남음"; else no "$LEFT 일밖에 안 남았어요" "certbot renew --dry-run"; fi
else
  no "인증서를 읽지 못했어요"
fi
if certbot renew --dry-run >/tmp/haegom-renew.log 2>&1; then ok "갱신 연습 통과"; else no "갱신 연습 실패" "/tmp/haegom-renew.log 를 보세요"; fi

echo "6. 터널 문 (사무실 PC 가 붙는 곳)"
# 문은 먼저 말을 걸어야 답한다 (nginx 가 첫 글자를 보고 TLS 인지 SSH 인지 가른다) — 그래서 인사를 먼저 보낸다
BANNER="$(timeout 8 bash -c "exec 3<>/dev/tcp/relay.$DOMAIN/443; printf 'SSH-2.0-haegom-check\r\n' >&3; head -c 7 <&3" 2>/dev/null || true)"
if [ "$BANNER" = "SSH-2.0" ]; then ok "relay.$DOMAIN:443 이 SSH 로 답해요"; else no "relay.$DOMAIN:443 이 SSH 로 답하지 않아요 (${BANNER:-응답 없음})" "journalctl -u haegom-relay-sshd -n 30 --no-pager"; fi

echo "7. 자료"
[ -f "$ETC/host_ed25519" ] && ok "서버 열쇠 있음 ($ETC/host_ed25519 — 백업해 두세요)" || no "서버 열쇠가 없어요"
COUNT="$(node -e "try{const o=require('$DIR/offices.json');console.log(Object.keys(o.offices||o).length)}catch{console.log(0)}" 2>/dev/null)"
ok "등록된 사무실 ${COUNT:-0} 곳"
# 이름 → 문지기(127.0.0.2) → 자리: 등록 서버와 nginx 설정의 버전이 어긋나면 사무실 주소가 안 열린다
if grep -q "limits.conf" /etc/nginx/nginx.conf 2>/dev/null; then
  if grep -q " 127\.0\.0\.1:" "$DIR/tenants.map" 2>/dev/null; then no "등록 서버가 예전 버전이에요 (tenants.map 이 문지기를 거치지 않아요)" "sudo bash setup.sh 를 다시 돌리세요"
  elif [ "$(wc -l < "$DIR/tenants.map")" -ne "$(wc -l < "$DIR/limits.conf" 2>/dev/null || echo -1)" ]; then no "사무실 수와 문지기 수가 달라요" "sudo systemctl restart haegom-registry"
  else ok "사무실마다 동시 연결 수 한도가 걸려 있어요 (limits.conf)"; fi
else
  no "nginx 설정이 예전 버전이에요 (동시 연결 수 한도가 없어요)" "sudo bash setup.sh 를 다시 돌리세요"
fi
# 결제 연결 — 등록 서버가 Polar 에 없는 코드를 하나 물어보고 답을 본다 (토큰의 권한이 모자라면 여기서 걸린다)
BILL="$(curl -fsS -m 25 "https://api.$DOMAIN/healthz?fresh=1" 2>/dev/null | sed -n 's/.*"billing":"\([a-z]*\)".*/\1/p')"
case "$BILL" in
  ok) ok "결제 연결 (Polar) 이 답해요" ;;
  off) ok "결제를 받지 않아요 (polar.env 없음) — 누구나 그냥 써요" ;;
  token) no "Polar 가 접근 토큰을 받지 않아요" "토큰이 틀렸거나 권한이 모자라요. 권한 넷: license_keys:write · customers:read · subscriptions:write · products:read → /etc/haegom-relay/polar.env 를 고치고 sudo systemctl restart haegom-registry" ;;
  config) no "Polar 가 조직 · 혜택 번호를 받지 않아요" "POLAR_ORG_ID · POLAR_BENEFIT_ID 가 잘렸는지 보세요 (/etc/haegom-relay/polar.env)" ;;
  *) no "결제 연결을 확인하지 못했어요 (${BILL:-응답 없음})" "journalctl -u haegom-registry -n 30 --no-pager" ;;
esac
MEM="$(free -m | awk '/^Mem:/{print $7}')"
[ "${MEM:-0}" -gt 150 ] && ok "남은 메모리 ${MEM}MB" || no "남은 메모리가 ${MEM}MB 뿐이에요" "서버를 한 단계 키우세요"

echo
if [ "$bad" -eq 0 ]; then echo "모두 정상이에요. 해곰에서 설정 › 접속 › 사무실 밖에서도 쓰기를 켜 보세요."; else echo "고칠 것이 $bad 가지 있어요 (위의 ✗)."; fi
exit "$bad"
