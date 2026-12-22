#!/usr/bin/env node
// 아이콘 뽑기 — haegom.svg 하나에서 설치 파일 · 앱 · 탭에 쓰는 그림을 만든다 (그림을 고쳤을 때만 돌린다)
//   준비:  npm i --no-save @resvg/resvg-js   그리고 python3 + Pillow (ico · icns 묶기)
//   실행:  node desktop/build/icon/make.js
//   결과:  haegom.ico (윈도우) · Haegom.icns (맥) · haegom-512.png · frontend/public/favicon.svg
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { Resvg } = require("@resvg/resvg-js");

const here = __dirname;
const svg = fs.readFileSync(path.join(here, "haegom.svg"), "utf8");
const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "").replace(/<!--[\s\S]*?-->/g, "");
const png = (source, size) => new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();
// 맥 아이콘은 둘레에 여백을 둔다 (1024 안에 824 — 다른 앱들과 크기가 맞게)
const mac = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024"><g transform="translate(100,100) scale(${824 / 140})">${inner}</g></svg>`;

const tmp = fs.mkdtempSync(path.join(require("os").tmpdir(), "haegom-icon-"));
for (const s of [16, 24, 32, 48, 64, 128, 256]) fs.writeFileSync(path.join(tmp, `win-${s}.png`), png(svg, s));
for (const s of [16, 32, 64, 128, 256, 512, 1024]) fs.writeFileSync(path.join(tmp, `mac-${s}.png`), png(mac, s));
fs.writeFileSync(path.join(here, "haegom-512.png"), png(svg, 512));
fs.writeFileSync(path.join(here, "..", "..", "..", "frontend", "public", "favicon.svg"), svg.replace(/\s*<!--[\s\S]*?-->/g, ""));

const py = `
import sys
from PIL import Image
tmp, out = sys.argv[1], sys.argv[2]
win = [Image.open(f"{tmp}/win-{s}.png").convert("RGBA") for s in (16, 24, 32, 48, 64, 128, 256)]
win[-1].save(f"{out}/haegom.ico", format="ICO", append_images=win[:-1], sizes=[(i.width, i.height) for i in win])
mac = [Image.open(f"{tmp}/mac-{s}.png").convert("RGBA") for s in (16, 32, 64, 128, 256, 512, 1024)]
mac[-1].save(f"{out}/Haegom.icns", format="ICNS", append_images=mac[:-1])
`;
execFileSync("python3", ["-c", py, tmp, here], { stdio: "inherit" });
fs.rmSync(tmp, { recursive: true, force: true });
console.log("✔ haegom.ico · Haegom.icns · haegom-512.png · frontend/public/favicon.svg");
