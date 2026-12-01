/**
 * npm run dev
 * vite（5173。/api・/users・/embed などを 8787 にプロキシ）と wrangler dev（8787）を並行して起動する。
 *
 * wrangler dev は apps/web/dist を静的アセットとして配信するので、初回は先に `npm run build` を
 * 実行しておく。ローカル D1 のマイグレーションは `npm run db:migrate:local -w @libx/api`。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { fromRoot } from "./lib/paths";

if (!fs.existsSync(fromRoot("apps/web/dist/index.html"))) {
	console.error("apps/web/dist がありません。先に npm run build を実行してください。");
	process.exit(1);
}
if (!fs.existsSync(fromRoot("apps/api/.dev.vars"))) {
	console.warn("apps/api/.dev.vars がありません。.dev.vars.example をコピーして作ってください。");
}

const children = [
	spawn(fromRoot("node_modules/.bin/wrangler"), ["dev", "--env", "local", "--port", "8787"], {
		cwd: fromRoot("apps/api"),
		stdio: "inherit",
	}),
	spawn(fromRoot("node_modules/.bin/vite"), [], { cwd: fromRoot("apps/web"), stdio: "inherit" }),
];

let stopping = false;
function stop(code: number): void {
	if (stopping) return;
	stopping = true;
	for (const child of children) child.kill("SIGTERM");
	process.exit(code);
}
for (const child of children) child.on("exit", (code) => stop(code ?? 0));
process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
