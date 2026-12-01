/**
 * npm run fix:lockfiles
 *
 * ロックファイルの `resolved` を公式レジストリ（https://registry.npmjs.org/）にそろえる。
 * 手元の npm がミラーやプロキシのレジストリを使う設定になっていると、`npm install` が
 * そのホストを `resolved` に書き込み、`npm run check:lockfiles` が失敗する。その場合に実行する。
 *
 * 置き換えるのは「手元の npm に設定されているレジストリ」の接頭辞だけ。それ以外のホストは触らない
 * （check:lockfiles が失敗するままにする）。`integrity` は変えないので、中身が公式レジストリのものと
 * 違えば `npm ci` が失敗する。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fromRoot } from "./lib/paths";

const OFFICIAL = "https://registry.npmjs.org/";
const LOCKFILES = ["package-lock.json", "deploy/package-lock.json"];

const configured = execFileSync("npm", ["config", "get", "registry"], { encoding: "utf8" }).trim();
const prefix = configured.endsWith("/") ? configured : `${configured}/`;

if (prefix === OFFICIAL) {
	console.log("npm のレジストリは公式のものです。置き換えるものはありません。");
	process.exit(0);
}
if (!prefix.startsWith("https://")) {
	console.error("設定されているレジストリが https ではありません。中止します。");
	process.exit(1);
}

for (const lockfile of LOCKFILES) {
	const file = fromRoot(lockfile);
	if (!fs.existsSync(file)) continue;
	const before = fs.readFileSync(file, "utf8");
	const after = before.replaceAll(`"resolved": "${prefix}`, `"resolved": "${OFFICIAL}`);
	const count = before.split(`"resolved": "${prefix}`).length - 1;
	if (count > 0) fs.writeFileSync(file, after);
	console.log(`${lockfile}: ${count} 件を置き換えました`);
}
