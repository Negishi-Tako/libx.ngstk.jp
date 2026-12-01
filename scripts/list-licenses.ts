/**
 * 依存パッケージのライセンス一覧を出力する（quality.md 5章の security ジョブ）。
 * ロックファイルに記録されたライセンスを集計するだけで、判定はしない（追加時に実装レビューで確認する）。
 */
import fs from "node:fs";
import { fromRoot } from "./lib/paths";

interface LockPackage {
	version?: string;
	license?: string;
	dev?: boolean;
	link?: boolean;
}

for (const lockfile of ["package-lock.json", "deploy/package-lock.json"]) {
	const lock = JSON.parse(fs.readFileSync(fromRoot(lockfile), "utf8")) as {
		packages: Record<string, LockPackage>;
	};
	const byLicense = new Map<string, string[]>();
	for (const [name, entry] of Object.entries(lock.packages)) {
		if (!name.includes("node_modules/") || entry.link === true) continue;
		const license = `${entry.license ?? "(不明)"}${entry.dev === true ? "" : " [本番依存]"}`;
		const packageName = name.split("node_modules/").pop() ?? name;
		byLicense.set(license, [
			...(byLicense.get(license) ?? []),
			`${packageName}@${entry.version ?? "?"}`,
		]);
	}
	console.log(`\n== ${lockfile}`);
	for (const [license, packages] of [...byLicense].sort(([a], [b]) => a.localeCompare(b))) {
		console.log(`${license}: ${packages.length}`);
		if (license.includes("本番依存") || license.includes("不明")) {
			for (const name of packages.sort()) console.log(`    ${name}`);
		}
	}
}
