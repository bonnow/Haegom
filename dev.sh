#!/bin/bash
# 해곰을 이 컴퓨터에서 한 번에 띄운다 (개발용): DB → AI 엔진 확인 → 서버 → 화면
#   사용: ./dev.sh      끄기: Ctrl+C
cd "$(dirname "$0")" || exit 1

echo "1/4 데이터베이스"
if nc -z 127.0.0.1 5432 2>/dev/null; then
  echo "  이미 켜져 있어요."
elif docker info >/dev/null 2>&1; then
  (cd backend && docker compose -f docker-compose.db.yml up -d) || echo "  Docker 로 켜지 못했어요. 평소 쓰던 방법으로 PostgreSQL 을 켜 주세요."
else
  echo "  PostgreSQL 이 꺼져 있어요. Docker Desktop 을 켜거나 평소 쓰던 방법으로 켠 뒤 다시 실행해 주세요."
  exit 1
fi

echo "2/4 AI 엔진 (Ollama)"
if curl -s -m 2 http://127.0.0.1:11434/api/version >/dev/null; then
  echo "  켜져 있어요."
else
  echo "  꺼져 있어요 — 이 컴퓨터에서 AI 를 돌리려면 Ollama 앱을 켜 주세요. (없어도 화면은 떠요)"
fi

echo "3/4 서버 (http://127.0.0.1:3000)"
(cd backend && npm run dev) &
BACK=$!

echo "4/4 화면 (http://localhost:5173)"
(cd frontend && npm run dev) &
FRONT=$!

trap 'kill $BACK $FRONT 2>/dev/null' INT TERM EXIT
wait
