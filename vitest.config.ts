import { defineConfig } from "vitest/config";

// 単体テスト（Node 上）。workerd 内の統合テストは apps/api/vitest.config.ts（npm run test:workers）。
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "shared",
					include: ["packages/shared/test/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "api-unit",
					include: ["apps/api/src/**/*.test.ts"],
				},
			},
			{
				test: {
					name: "scripts",
					include: ["scripts/**/*.test.ts"],
				},
			},
			"apps/web/vitest.config.ts",
		],
	},
});
