#!/bin/bash
# ==========================================
# 해곰 중계 서버 설치 — Ubuntu 24.04 새 서버에서 root 로 한 번
#   sudo bash setup.sh haegom.com you@example.com
#
#   먼저 해 둘 것 (DNS):
#     *.haegom.com      A  <이 서버 주소>     ← 사무실 주소들 + api + relay
#   서버 방화벽은 22(관리) · 80 · 443 만 연다.
#
#   하는 일: nginx · 터널 전용 sshd · 주소 등록 서버를 깔고 켠다.
#   다시 돌려도 된다 (등록된 사무실과 서버 열쇠는 그대로 둔다).
# ==========================================
set -euo pipefail
DOMAIN="${1:?쓰는 법: setup.sh <도메인> <인증서 알림 받을 메일>}"
EMAIL="${2:?쓰는 법: setup.sh <도메인> <인증서 알림 받을 메일>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
DIR=/var/lib/haegom-relay
ETC=/etc/haegom-relay
APP=/opt/haegom-relay

# 먼저 DNS 부터 본다 — 안 되어 있으면 인증서를 못 받고, 실패가 쌓이면 발급 한도에 걸린다
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl dnsutils
MYIP="$(curl -4 -fsS --max-time 10 https://checkip.amazonaws.com || true)"
for name in "api.$DOMAIN" "relay.$DOMAIN" "dns-check-$RANDOM.$DOMAIN"; do
  GOT="$(dig +short A "$name" @1.1.1.1 | tail -1)"
  if [ -z "$MYIP" ] || [ "$GOT" != "$MYIP" ]; then
    echo "멈춰요: $name 이(가) 이 서버(${MYIP:-주소를 알 수 없음})를 가리키지 않아요 (지금: ${GOT:-없음})."
    echo "  DNS 에 '*.$DOMAIN  A  ${MYIP:-<이 서버 주소>}' 를 넣고, 몇 분 뒤에 다시 돌려 주세요."
    exit 1
  fi
done
echo "DNS 확인: *.$DOMAIN → $MYIP"

apt-get install -y nginx libnginx-mod-stream openssh-server certbot nodejs

# 계정: 등록 서버(haegom-relay), 터널(tunnel — 로그인 껍데기 없음, 비밀번호 없음)
id haegom-relay >/dev/null 2>&1 || useradd --system --home "$DIR" --shell /usr/sbin/nologin haegom-relay
id tunnel >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin tunnel
usermod -p '*' tunnel   # UsePAM no 일 때 잠긴 계정(!)은 sshd 가 거절한다

mkdir -p "$DIR" "$ETC" "$APP" /var/www/acme
[ -f "$ETC/host_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -C "relay.$DOMAIN" -f "$ETC/host_ed25519"
chmod 600 "$ETC/host_ed25519"
cp "$HERE/registry.js" "$HERE/names.js" "$HERE/billing.js" "$APP/"
# 올린 파일의 권한이 좁으면(예: 600) 등록 서버 계정이 못 읽어서 켜지다 죽는다 — 읽을 수 있게 맞춘다
chmod 755 "$APP"
chmod 644 "$APP"/*.js
touch "$DIR/authorized_keys" "$DIR/tenants.map" "$DIR/limits.conf"
chown -R haegom-relay:haegom-relay "$DIR"
chmod 755 "$DIR"

sed "s#__DIR__#$DIR#g" "$HERE/sshd_config.template" > "$ETC/sshd_config"

# 등록 서버의 인증서 (api.<도메인>) — 처음에는 80 으로 받는다
if [ ! -d "/etc/letsencrypt/live/api.$DOMAIN" ]; then
  systemctl stop nginx || true
  certbot certonly --standalone -d "api.$DOMAIN" -m "$EMAIL" --agree-tos -n
fi
sed -e "s#__DOMAIN__#$DOMAIN#g" -e "s#__DIR__#$DIR#g" "$HERE/nginx.conf.template" > /etc/nginx/nginx.conf
# 갱신은 nginx 를 켠 채로 (웹루트)
cat > "/etc/letsencrypt/renewal-hooks/deploy/haegom-relay.sh" <<'HOOK'
#!/bin/sh
systemctl reload nginx
HOOK
chmod +x /etc/letsencrypt/renewal-hooks/deploy/haegom-relay.sh
sed -i 's/^authenticator = standalone/authenticator = webroot/' "/etc/letsencrypt/renewal/api.$DOMAIN.conf"
grep -q "^webroot_path" "/etc/letsencrypt/renewal/api.$DOMAIN.conf" || printf 'webroot_path = /var/www/acme,\n[[webroot_map]]\napi.%s = /var/www/acme\n' "$DOMAIN" >> "/etc/letsencrypt/renewal/api.$DOMAIN.conf"

# 등록 서버가 nginx 설정을 다시 읽힐 수 있게 (그것만)
echo 'haegom-relay ALL=(root) NOPASSWD: /usr/bin/systemctl reload nginx' > /etc/sudoers.d/haegom-relay
chmod 440 /etc/sudoers.d/haegom-relay

cat > /etc/systemd/system/haegom-relay-sshd.service <<UNIT
[Unit]
Description=Haegom relay tunnel sshd
After=network.target
[Service]
ExecStartPre=/usr/bin/mkdir -p /run/sshd
ExecStart=/usr/sbin/sshd -D -f $ETC/sshd_config
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/systemd/system/haegom-registry.service <<UNIT
[Unit]
Description=Haegom address registry
After=network.target
[Service]
User=haegom-relay
Environment=RELAY_DOMAIN=$DOMAIN
Environment=RELAY_DIR=$DIR
Environment=RELAY_HOSTKEY_FILE=$ETC/host_ed25519.pub
Environment="RELAY_RELOAD=sudo /usr/bin/systemctl reload nginx"
# 결제(Polar) 열쇠 — 이 파일이 없으면 결제 없이 돈다. 넣는 법은 README 의 "결제"
EnvironmentFile=-$ETC/polar.env
ExecStart=/usr/bin/node $APP/registry.js
Restart=always
RestartSec=2
[Install]
WantedBy=multi-user.target
UNIT

# 날마다 등록 자료를 따로 떠 둔다 (14일치). 서버가 통째로 사라지는 것은 못 막는다 — 서버 밖으로도 가끔 내려받아 둘 것
cat > /etc/cron.daily/haegom-relay-backup <<BACKUP
#!/bin/sh
mkdir -p /var/backups/haegom-relay
[ -f $DIR/offices.json ] && cp $DIR/offices.json /var/backups/haegom-relay/offices-\$(date +%F).json
find /var/backups/haegom-relay -name 'offices-*.json' -mtime +14 -delete
BACKUP
chmod +x /etc/cron.daily/haegom-relay-backup

cp "$HERE/check.sh" "$APP/" 2>/dev/null || true
chmod 644 "$ETC/host_ed25519.pub"
systemctl daemon-reload
systemctl enable --now haegom-relay-sshd haegom-registry
# 다시 돌린 것이면 (새 버전을 올렸다) 등록 서버를 새 파일로 다시 켠다 — 켜지면서 tenants.map · limits.conf 를 새로 쓴다.
#   nginx 는 그 뒤에 다시 켠다: 이름 → 문지기(127.0.0.2) → 자리. 둘의 버전이 어긋나면 사무실 주소가 안 열린다.
systemctl restart haegom-registry
for _ in 1 2 3 4 5 6 7 8 9 10; do curl -fsS -o /dev/null http://127.0.0.1:8787/healthz 2>/dev/null && break; sleep 1; done
nginx -t && systemctl enable nginx && systemctl restart nginx

echo
echo "끝났어요. 잘 됐는지 보려면:  sudo bash $HERE/check.sh $DOMAIN"
echo "  등록 서버:  https://api.$DOMAIN/healthz"
echo "  사무실 PC 는 relay.$DOMAIN:443 으로 붙어요."
echo "  자료(등록된 사무실): $DIR/offices.json — 이 파일과 $ETC/host_ed25519 를 백업해 두세요."
