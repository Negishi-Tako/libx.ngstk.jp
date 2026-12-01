import { defineConfig, devices } from "@playwright/test";

const PORT = process.env.E2E_PORT ?? "8787";
const BASE_URL = `http://localhost:${PORT}`;

/**
 * ブラウザ E2E（quality.md 3.5）。
 * `npm run build` の成果物を `wrangler dev --env local`（workerd、ローカル D1、外部サービスはスタブ）で
 * 起動し、Chromium で実行する。先に `npm run build` を実行しておくこと。
 */
export default defineConfig({
	testDir: "./tests",
	outputDir: "./test-results",
	// 1つのローカル D1 を共有するので直列に実行する
	fullyParallel: false,
	workers: 1,
	forbidOnly: !!process.env.CI,
	retries: 0,
	reporter: process.env.CI
		? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
		: "list",
	use: {
		baseURL: BASE_URL,
		trace: "retain-on-failure",
	},
	projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
	webServer: {
		command: "npm run e2e:server",
		cwd: "..",
		url: `${BASE_URL}/healthz`,
		reuseExistingServer: false,
		timeout: 120_000,
		stdout: "pipe",
		stderr: "pipe",
	},
});
