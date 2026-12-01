import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const WORKER_ORIGIN = "http://localhost:8787";

export default defineConfig({
	plugins: [react()],
	build: {
		outDir: "dist",
		// /assets/* には JS・CSS・ラスタ画像だけを置く（HTML と SVG は置かない。verify:build が検査する）
		assetsDir: "assets",
		sourcemap: false,
	},
	server: {
		port: 5173,
		strictPort: true,
		// Worker（wrangler dev）が返す経路をプロキシする（quality.md 2章）
		proxy: {
			"/api": WORKER_ORIGIN,
			"/users": WORKER_ORIGIN,
			"/embed": WORKER_ORIGIN,
			"/og": WORKER_ORIGIN,
			"/healthz": WORKER_ORIGIN,
			"/readyz": WORKER_ORIGIN,
		},
	},
});
