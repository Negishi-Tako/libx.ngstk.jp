/**
 * ロックファイルの検査（quality.md 5章の security ジョブ）。
 * `package-lock.json` と `deploy/package-lock.json` の `resolved` が、すべて
 * `https://registry.npmjs.org/` で始まることを確かめる（外部の PR がロックファイルで
 * 別の配布元を指すのを防ぐ）。`integrity` が無いエントリも失敗にする。
 * 加えて、`resolved` が「そのパッケージ名と版の tarball」の URL と完全に一致することを確かめる
 * （公式レジストリ上の別のパッケージに差し替えられていないこと）。
 *
 * 手元の npm がミラーのレジストリを使う設定で失敗した場合は `npm run fix:lockfiles`。
 */
import fs from "node:fs";
import path from "node:path";

// CI では依存をインストールする前に、Node だけで実行する（node scripts/check-lockfiles.ts）。
// そのため、このファイルは他のモジュールを import しない。
const fromRoot = (file: string) => path.resolve(import.meta.dirname, "..", file);

const REGISTRY = "https://registry.npmjs.org/";
const LOCKFILES = ["package-lock.json", "deploy/package-lock.json"];

/** 別名（npm: 指定）で入れることを認めたパッケージ。"node_modules/<別名> -> <実体の名前>" の形で書く。 */
const ALLOWED_ALIASES: ReadonlySet<string> = new Set([]);

interface LockPackage {
	/** 別名（npm: 指定）で入れた場合の、実体のパッケージ名 */
	name?: string;
	resolved?: string;
	integrity?: string;
	link?: boolean;
	version?: string;
}

const problems: string[] = [];

for (const lockfile of LOCKFILES) {
	const file = fromRoot(lockfile);
	if (!fs.existsSync(file)) {
		problems.push(`${lockfile}: ファイルがありません`);
		continue;
	}
	const lock = JSON.parse(fs.readFileSync(file, "utf8")) as {
		lockfileVersion?: number;
		packages?: Record<string, LockPackage>;
	};
	if (lock.lockfileVersion !== 3 || !lock.packages) {
		problems.push(`${lockfile}: lockfileVersion 3 ではありません`);
		continue;
	}
	let checked = 0;
	for (const [name, entry] of Object.entries(lock.packages)) {
		// ルートと workspace 自身（node_modules の外）、workspace へのリンクには resolved が無い
		if (name === "" || !name.includes("node_modules/")) continue;
		if (entry.link === true) {
			if (entry.resolved !== undefined && /^[a-z][a-z0-9+.-]*:/i.test(entry.resolved)) {
				problems.push(`${lockfile}: ${name} のリンク先が外部を指しています（${entry.resolved}）`);
			}
			continue;
		}
		checked += 1;
		// パッケージ名と版から決まる URL と完全に一致すること。配布元が公式レジストリでも、
		// 別のパッケージの tarball（integrity もその tarball のもの）に差し替えられていれば検出する
		const packageName =
			entry.name ?? name.slice(name.lastIndexOf("node_modules/") + "node_modules/".length);
		const baseName = packageName.includes("/")
			? packageName.slice(packageName.indexOf("/") + 1)
			: packageName;
		const expected = `${REGISTRY}${packageName}/-/${baseName}-${String(entry.version)}.tgz`;
		if (!/^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/.test(packageName)) {
			problems.push(`${lockfile}: ${name} のパッケージ名が不正です（${packageName}）`);
		} else if (
			typeof entry.version !== "string" ||
			!/^[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$/.test(entry.version)
		) {
			problems.push(`${lockfile}: ${name} の version が不正です（${String(entry.version)}）`);
		} else if (entry.resolved !== expected) {
			problems.push(
				`${lockfile}: ${name} の resolved が、パッケージ名と版から決まる URL と一致しません（期待: ${expected}、実際: ${String(entry.resolved)}）`,
			);
		}
		if (entry.name !== undefined && !ALLOWED_ALIASES.has(`${name} -> ${entry.name}`)) {
			problems.push(
				`${lockfile}: ${name} は別名（${entry.name}）のパッケージです。意図したものなら ALLOWED_ALIASES に足してください`,
			);
		}
		if (typeof entry.resolved !== "string" || !entry.resolved.startsWith(REGISTRY)) {
			problems.push(
				`${lockfile}: ${name} の resolved が ${REGISTRY} で始まりません（${String(entry.resolved)}）`,
			);
		}
		if (typeof entry.integrity !== "string" || !entry.integrity.startsWith("sha512-")) {
			problems.push(`${lockfile}: ${name} に sha512 の integrity がありません`);
		}
	}
	console.log(`${lockfile}: ${checked} パッケージを検査`);
}

// ルートと deploy/ の wrangler の版をそろえる（ビルドに使う版と、デプロイに使う版がずれないように）
{
	const versions = LOCKFILES.map((lockfile) => {
		const file = fromRoot(lockfile);
		if (!fs.existsSync(file)) return undefined;
		const lock = JSON.parse(fs.readFileSync(file, "utf8")) as {
			packages?: Record<string, LockPackage>;
		};
		return lock.packages?.["node_modules/wrangler"]?.version;
	});
	if (versions[0] === undefined || versions[0] !== versions[1]) {
		problems.push(
			`wrangler の版が、ルート（${String(versions[0])}）と deploy/（${String(versions[1])}）で違います。両方を同じ版にしてください`,
		);
	}
}

if (problems.length > 0) {
	console.error("\nロックファイルの検査に失敗しました:");
	for (const problem of problems) console.error(`  - ${problem}`);
	process.exit(1);
}
console.log("check-lockfiles: OK");
