import { defineConfig } from "drizzle-kit";

// マイグレーション SQL の生成だけに使う（npm run db:generate -w @libx/api -- --name <名前>）。
// 適用は wrangler d1 migrations（local も本番も同じ SQL ファイル）。
// 生成後に必ず内容を読み、STRICT / WITHOUT ROWID を手で追記する（migrations/0000_init.sql の冒頭を参照）。
export default defineConfig({
	dialect: "sqlite",
	schema: "./src/db/schema.ts",
	out: "./migrations",
});
