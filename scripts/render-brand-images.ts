/**
 * OGP 画像と favicon を描き出す（手元で1回実行して、出力をコミットする。ビルドでは実行しない）。
 *
 *   npx tsx scripts/render-brand-images.ts
 *
 * Chromium（Playwright）で HTML を描いて撮影するので、文字の形は実行した環境のフォントに依存する。
 * 出力:
 *   apps/web/public/og/default.png  1200x630（/og/default.png。OGP の og:image）
 *   apps/web/public/favicon.ico     16・32・48px（PNG を入れた ICO）
 */
import fs from "node:fs";
import { chromium } from "@playwright/test";
import { fromRoot } from "./lib/paths";

const SPINES = [
	["#2f4b6e", 150],
	["#8a3b3b", 190],
	["#3d6b4f", 170],
	["#b08a3e", 205],
	["#5a4a7a", 160],
	["#2f4b6e", 185],
	["#7a5a3a", 145],
] as const;

function shelf(scale: number): string {
	return SPINES.map(
		([color, height]) =>
			`<span style="display:inline-block;width:${34 * scale}px;height:${height * scale}px;background:${color};border-radius:${3 * scale}px ${3 * scale}px 0 0;margin-right:${6 * scale}px"></span>`,
	).join("");
}

const OG_HTML = `<!doctype html><html lang="ja"><body style="margin:0">
<div style="width:1200px;height:630px;background:#f5f1e8;display:flex;align-items:center;font-family:'Hiragino Sans','Noto Sans JP',system-ui,sans-serif;color:#1f2328">
  <div style="padding-left:96px;flex:1">
    <div style="font-size:150px;font-weight:800;letter-spacing:-4px;line-height:1">libx</div>
    <div style="font-size:40px;margin-top:28px;line-height:1.5">読んだ本を記録して、<br>自分の図書館として公開する</div>
  </div>
  <div style="padding-right:96px;align-self:flex-end;padding-bottom:150px">
    <div style="display:flex;align-items:flex-end">${shelf(1.5)}</div>
    <div style="height:14px;background:#1f2328;border-radius:4px;margin-top:0;width:100%"></div>
  </div>
</div></body></html>`;

function iconHtml(size: number): string {
	const unit = size / 16;
	const bar = (color: string, x: number, height: number) =>
		`<span style="position:absolute;left:${x * unit}px;bottom:${3 * unit}px;width:${3 * unit}px;height:${height * unit}px;background:${color};border-radius:${0.5 * unit}px ${0.5 * unit}px 0 0"></span>`;
	return `<!doctype html><html><body style="margin:0;background:transparent">
<div style="position:relative;width:${size}px;height:${size}px;background:#f5f1e8;border-radius:${3 * unit}px;overflow:hidden">
${bar("#2f4b6e", 2, 9)}${bar("#8a3b3b", 6, 11)}${bar("#3d6b4f", 10, 8)}
<span style="position:absolute;left:${1.5 * unit}px;right:${1.5 * unit}px;bottom:${2 * unit}px;height:${1.2 * unit}px;background:#1f2328"></span>
</div></body></html>`;
}

/** PNG を入れた ICO ファイルを作る。 */
function buildIco(images: Array<{ size: number; png: Buffer }>): Buffer {
	const header = Buffer.alloc(6);
	header.writeUInt16LE(0, 0);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	const entries: Buffer[] = [];
	let offset = 6 + 16 * images.length;
	for (const { size, png } of images) {
		const entry = Buffer.alloc(16);
		entry.writeUInt8(size >= 256 ? 0 : size, 0);
		entry.writeUInt8(size >= 256 ? 0 : size, 1);
		entry.writeUInt16LE(1, 4);
		entry.writeUInt16LE(32, 6);
		entry.writeUInt32LE(png.length, 8);
		entry.writeUInt32LE(offset, 12);
		entries.push(entry);
		offset += png.length;
	}
	return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}

const browser = await chromium.launch();
try {
	const page = await browser.newPage({
		viewport: { width: 1200, height: 630 },
		deviceScaleFactor: 1,
	});
	await page.setContent(OG_HTML);
	const og = await page.screenshot({ type: "png" });
	fs.writeFileSync(fromRoot("apps/web/public/og/default.png"), og);
	console.log(`og/default.png: ${og.length} bytes`);

	const images: Array<{ size: number; png: Buffer }> = [];
	for (const size of [16, 32, 48]) {
		await page.setViewportSize({ width: size, height: size });
		await page.setContent(iconHtml(size));
		images.push({ size, png: await page.screenshot({ type: "png", omitBackground: true }) });
	}
	const ico = buildIco(images);
	fs.writeFileSync(fromRoot("apps/web/public/favicon.ico"), ico);
	console.log(`favicon.ico: ${ico.length} bytes`);
} finally {
	await browser.close();
}
