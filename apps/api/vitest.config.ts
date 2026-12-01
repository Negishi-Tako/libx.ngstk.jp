import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// 統合テスト（workerd 内で実行、実 D1）。npm run test:workers。
// 単体テスト（Node）はルートの vitest.config.ts。
export default defineConfig(async () => {
	const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));

	return {
		plugins: [
			cloudflareTest({
				// local の設定（vars、D1、define）を使う。production の設定ではテストしない
				wrangler: { configPath: "./wrangler.jsonc", environment: "local" },
				miniflare: {
					bindings: {
						// test/setup/apply-migrations.ts が D1 に適用する
						TEST_MIGRATIONS: migrations,
						// シークレット（.dev.vars に置く値）。テストでは固定のダミー値で、本物の鍵ではない
						FLOW_SIGNING_KEY: "test-only-flow-signing-key-0000000000000000",
						IP_HASH_KEY: "test-only-ip-hash-key-00000000000000000000",
						TURNSTILE_SECRET: "test-only-turnstile-secret",
					},
				},
			}),
		],
		test: {
			name: "api-workers",
			include: ["test/**/*.test.ts"],
			setupFiles: ["./test/setup/apply-migrations.ts"],
		},
	};
});
