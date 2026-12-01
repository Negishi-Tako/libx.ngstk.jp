import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// すべてのテストファイルの前に、本番と同じマイグレーション SQL を D1 に適用する。
// 適用済みのものは飛ばされるので、何度呼んでもよい。
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
