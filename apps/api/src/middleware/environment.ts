import { createMiddleware } from "hono/factory";
import type { Bindings, PublicEnv } from "../env";
import { jsonError } from "../lib/http-error";
import { log } from "../lib/log";

const KNOWN_ENVIRONMENTS: ReadonlySet<string> = new Set(["local", "production"]);
/** 鍵（32バイトの乱数を想定）として受け付ける最小の長さ。 */
const MIN_KEY_LENGTH = 32;

/** 設定の不備を返す（問題が無ければ null）。値そのものはログに出さない。 */
export function findConfigurationProblem(env: Bindings): string | null {
	if (!KNOWN_ENVIRONMENTS.has(env.ENVIRONMENT)) return "unknown_environment";
	for (const name of ["FLOW_SIGNING_KEY", "IP_HASH_KEY"] as const) {
		const value: unknown = env[name];
		if (typeof value !== "string" || value.length < MIN_KEY_LENGTH) return `missing_${name}`;
	}
	// 用途の違う鍵を使い回さない（architecture.md 11.2）
	if (env.FLOW_SIGNING_KEY === env.IP_HASH_KEY) return "shared_signing_keys";
	if (typeof env.TURNSTILE_SECRET !== "string" || env.TURNSTILE_SECRET.length === 0) {
		return "missing_TURNSTILE_SECRET";
	}
	for (const name of [
		"RP_ID",
		"ALLOWED_ORIGIN",
		"TURNSTILE_EXPECTED_HOSTNAME",
		// production では Workers Secret。登録し忘れたまま動かさない（登録画面が動かない）
		"TURNSTILE_SITE_KEY",
	] as const) {
		const value: unknown = env[name];
		if (typeof value !== "string" || value.length === 0) return `missing_${name}`;
	}
	if (env.ENVIRONMENT === "production") {
		// production では、Turnstile の action の照合を省略させない。テスト用キーの応答（example.com）を期待値にしない。
		// スタブの指定も認めない
		if (env.TURNSTILE_EXPECTED_ACTION === "" || typeof env.TURNSTILE_EXPECTED_ACTION !== "string") {
			return "missing_TURNSTILE_EXPECTED_ACTION";
		}
		if (env.TURNSTILE_EXPECTED_HOSTNAME === "example.com")
			return "test_TURNSTILE_EXPECTED_HOSTNAME";
		if (!env.ALLOWED_ORIGIN.startsWith("https://")) return "insecure_ALLOWED_ORIGIN";
	}
	return null;
}

/**
 * 設定の検査（architecture.md 11.1）。
 * `ENVIRONMENT` が `local` と `production` のどちらでもない（未設定・綴り違いを含む）場合、
 * すべてのリクエストに 500 を返す。シークレットや認証の設定値が欠けている場合も同じ
 * （鍵が空のまま署名や検証が通ってしまう状態で動かさない）。
 */
export const environmentGuard = createMiddleware<PublicEnv>(async (c, next) => {
	const problem = findConfigurationProblem(c.env);
	if (problem !== null) {
		log.error("invalid_configuration", { problem });
		return jsonError(c, "internal");
	}
	await next();
});
