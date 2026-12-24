// 가짜 런처 — windows-app 점검에서 진짜 런처 자리에 놓는다. DB 없이 주소 하나만 응답한다
//   앱 창이 화면을 정말 불러왔는지는, 화면의 스크립트가 /seen 을 불러 알려 준다
const fs = require("fs");
const http = require("http");
const path = require("path");
const home = process.env.HAEGOM_HOME;
fs.mkdirSync(home, { recursive: true });
const stop = path.join(home, "stop.request");
if (process.argv.includes("--stop")) {
  fs.writeFileSync(stop, "");
  process.exit(0);
}
fs.rmSync(stop, { force: true });
const note = (line) => fs.appendFileSync(path.join(home, "seen.txt"), `${line}\n`);
if (process.env.HAEGOM_CHECK_FAIL) {
  note("failed");
  fs.writeSync(1, `HAEGOM_FAILED ${JSON.stringify({ reason: "점검용 실패" })}\n`);
  process.exit(1);
}
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/seen")) note(`${decodeURIComponent(req.url)} UA=${req.headers["user-agent"]}`);
  res.setHeader("Content-Type", "text/html");
  res.end(`<script>fetch('/seen?at=' + encodeURIComponent(location.pathname + location.search))</script>`);
});
server.listen(4911, "127.0.0.1", () => console.log(`HAEGOM_READY ${JSON.stringify({ url: "http://localhost:4911/setup?code=abc", setupRequired: true })}`));
setInterval(() => {
  if (!fs.existsSync(stop)) return;
  fs.rmSync(stop);
  note("stopped");
  process.exit(0);
}, 200);
