import type { Bindings } from "../../env";
import type { TurnstileClient } from "../turnstile";

/**
 * Turnstile の siteverify のスタブ（local 専用）。__LIBX_STUB_MARKER__
 *
 * 公式のテスト用キーと同じ応答（`success: true`、`hostname: "example.com"`、`action` なし）を返す。
 * トークンが `stub:` で始まる場合は、指定された応答を返す（統合テスト用）:
 *
 *   stub:fail                    → success: false
 *   stub:hostname=evil.example   → hostname を差し替える
 *   stub:action=login            → action を付ける
 *   stub:http-error              → 通信失敗（例外）
 *   stub:timeout                 → タイムアウト（例外）
 *   stub:internal-error          → success: false、error-codes: ["internal-error"]
 *   stub:flaky                   → 1回目は例外、同じ idempotency_key の2回目は合格
 */
export function createStubTurnstileClient(_env: Bindings): TurnstileClient {
	const seen = new Set<string>();
	return {
		async siteverify({ token, idempotencyKey }) {
			const base = { success: true, hostname: "example.com", errorCodes: [] as string[] };
			if (!token.startsWith("stub:")) return base;
			const directive = token.slice("stub:".length);
			if (directive === "fail") {
				return { success: false, errorCodes: ["invalid-input-response"] };
			}
			if (directive === "http-error") throw new Error("stub: siteverify responded with 500");
			if (directive === "timeout") {
				throw new DOMException("stub: The operation timed out", "TimeoutError");
			}
			if (directive === "internal-error") {
				return { success: false, errorCodes: ["internal-error"] };
			}
			if (directive === "flaky") {
				if (seen.has(idempotencyKey)) return base;
				seen.add(idempotencyKey);
				throw new Error("stub: first attempt failed");
			}
			if (directive.startsWith("hostname=")) {
				return { ...base, hostname: directive.slice("hostname=".length) };
			}
			if (directive.startsWith("action=")) {
				return { ...base, action: directive.slice("action=".length) };
			}
			return { success: false, errorCodes: ["invalid-input-response"] };
		},
	};
}
