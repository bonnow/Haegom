// 관리자 화면에서 내려받는 커스텀 위젯 시작 템플릿
// 포털이 window.Haegom SDK 를 자동으로 주입하므로 별도 스크립트 로드는 필요 없다.
export const STARTER_TEMPLATE = `<!doctype html>
<html lang="en">
<head>
  <title>Team shortcuts</title>
  <style>
    /* 위젯은 카드 안에 iframe 으로 들어갑니다. 배경은 투명, 여백은 0 이 기본입니다. */
    .wrap { height: 100vh; display: flex; flex-direction: column; gap: 10px; }
    .greeting { margin: 0; font-size: 15px; font-weight: 600; }
    .muted { margin: 0; color: #6b7280; font-size: 13px; }
    .links { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
    button {
      font: inherit; text-align: left; cursor: pointer;
      padding: 10px 12px; border-radius: 10px; border: 1px solid #e5e7eb; background: #f9fafb;
    }
    button:hover { background: #f3f4f6; }
    .ask { margin-top: auto; background: #111827; color: #fff; border-color: #111827; text-align: center; }
    .ask:hover { background: #1f2937; }
    /* 작게 배치됐을 때는 설명을 숨김 */
    body.compact .muted { display: none; }
  </style>
</head>
<body>
  <div class="wrap">
    <p class="greeting" id="greeting">Hello!</p>
    <p class="muted">Shortcuts your team uses every day.</p>
    <div class="links">
      <button data-url="https://intranet.example.com/hr">🏖️ Leave request</button>
      <button data-url="https://intranet.example.com/it">💻 IT help</button>
      <button data-url="https://intranet.example.com/expense">🧾 Expenses</button>
    </div>
    <button class="ask" id="ask">Ask Haegom about my leave balance</button>
  </div>

  <script>
    // 1) 포털이 사용자/크기 정보를 보내주면 화면을 갱신
    Haegom.on("context", function (ctx) {
      document.getElementById("greeting").textContent = "Hello, " + (ctx.user.firstName || "there") + "!";
      applySize(ctx.size);
    });

    // 2) 사용자가 위젯 크기를 바꾸면 호출됨
    Haegom.on("resize", applySize);

    function applySize(size) {
      document.body.classList.toggle("compact", size && size.height < 180);
    }

    // 3) 링크는 Haegom.openUrl 로 새 탭에서 열기 (위젯은 직접 페이지를 이동할 수 없음)
    document.querySelectorAll("[data-url]").forEach(function (el) {
      el.addEventListener("click", function () { Haegom.openUrl(el.dataset.url); });
    });

    // 4) Haegom.startChat 은 홈 화면 입력창에 질문을 채워줌 (전송은 사용자가)
    document.getElementById("ask").addEventListener("click", function () {
      Haegom.startChat("How many days of annual leave do I have left?");
    });
  </script>
</body>
</html>
`;

export function downloadStarterTemplate() {
  const blob = new Blob([STARTER_TEMPLATE], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'haegom-widget-template.html';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
