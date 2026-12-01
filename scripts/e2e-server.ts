/**
 * E2E 用のサーバーを起動する（Playwright の webServer から呼ばれる）。
 *
 * 1. `npm run build` の成果物（apps/web/dist）があることを確かめる
 * 2. 専用のローカル D1（e2e/.state）を作り直し、マイグレーションを適用する
 * 3. `wrangler dev --env local`（workerd）を 8787 で起動する。外部サービスはスタブ
 *
 * シークレットは .dev.vars.example の値（local 専用のダミー）を `--var` で渡す。
 * 開発者の .dev.vars には依存しない。
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { fromRoot } from "./lib/paths";

const API_DIRECTORY = fromRoot("apps/api");
const STATE_DIRECTORY = fromRoot("e2e/.state");
const PORT = process.env.E2E_PORT ?? "8787";

if (!fs.existsSync(fromRoot("apps/web/dist/index.html"))) {
	console.error("apps/web/dist がありません。先に npm run build を実行してください。");
	process.exit(1);
}

/** .dev.vars 形式（KEY=VALUE）を読む。 */
function readVars(file: string): Record<string, string> {
	const vars: Record<string, string> = {};
	for (const line of fs.readFileSync(file, "utf8").split("\n")) {
		const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
		if (!match?.[1] || line.trim().startsWith("#")) continue;
		vars[match[1]] = (match[2] ?? "").replace(/^"(.*)"$/, "$1");
	}
	return vars;
}

const vars = {
	...readVars(fromRoot(".dev.vars.example")),
	ENVIRONMENT: "local",
	EXTERNAL_STUBS: "1",
	ALLOWED_ORIGIN: `http://localhost:${PORT}`,
};

fs.rmSync(STATE_DIRECTORY, { recursive: true, force: true });

const wrangler = fromRoot("node_modules/.bin/wrangler");
const migrate = spawnSync(
	wrangler,
	["d1", "migrations", "apply", "DB", "--local", "--env", "local", "--persist-to", STATE_DIRECTORY],
	{
		cwd: API_DIRECTORY,
		stdio: "inherit",
		env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
	},
);
if (migrate.status !== 0) process.exit(migrate.status ?? 1);

const server = spawn(
	wrangler,
	[
		"dev",
		"--env",
		"local",
		"--port",
		PORT,
		"--ip",
		"127.0.0.1",
		"--persist-to",
		STATE_DIRECTORY,
		"--show-interactive-dev-session=false",
		...Object.entries(vars).flatMap(([key, value]) => ["--var", `${key}:${value}`]),
	],
	{ cwd: API_DIRECTORY, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } },
);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
	process.on(signal, () => server.kill(signal));
}
server.on("exit", (code) => process.exit(code ?? 0));
