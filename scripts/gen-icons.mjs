// Renders the PNG app icons from the SVG mark. Run once: node scripts/gen-icons.mjs
import { chromium } from "playwright";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
mkdirSync(out, { recursive: true });

const mark = (radius, scale) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="${radius}" fill="#12151b"/>
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
    <rect x="96" y="150" width="212" height="34" rx="17" fill="#6ea8fe"/>
    <rect x="144" y="222" width="164" height="34" rx="17" fill="#e4e7ee" opacity=".9"/>
    <rect x="144" y="294" width="224" height="34" rx="17" fill="#34c77b"/>
    <rect x="96" y="366" width="128" height="34" rx="17" fill="#e4e7ee" opacity=".55"/>
    <circle cx="392" cy="239" r="34" fill="#f2585f"/>
  </g>
</svg>`;

const targets = [
  ["icon-192.png", 192, mark(112, 1)],
  ["icon-512.png", 512, mark(112, 1)],
  ["icon-maskable-512.png", 512, mark(0, 0.78)],
  ["apple-touch-icon.png", 180, mark(0, 0.9)],
];

const browser = await chromium.launch();
for (const [name, size, svg] of targets) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  writeFileSync(join(out, name), await page.screenshot({ omitBackground: true }));
  await page.close();
}
await browser.close();
console.log("icons written to", out);
