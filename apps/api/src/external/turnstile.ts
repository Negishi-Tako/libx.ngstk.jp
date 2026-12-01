import type { Bindings } from "../env";
import { ExternalFetchError, fetchTextLimited } from "../lib/fetch-limited";

/**
 * Turnstile の siteverify への通信。
 *
 * 差し替えの単位は「外部との通信」だけ。`success`・`hostname`・`action` を設定値と照合する
 * 検査（architecture.md 7.2）は services/turnstile.ts に置き、スタブでも本物でも同じコードを通す。
 *
 * 通信失敗、タイムアウト（5秒）、HTTP エラー、JSON として読めない応答は例外にする
 * （呼び出し側が不合格として扱う）。
 */
export interface TurnstileSiteverifyResult {
	success: boolean;
	hostname?: string;
	action?: string;
	errorCodes: string[];
}

export interface TurnstileClient {
	siteverify(input: {
		token: string;
		remoteIp: string | null;
		idempotencyKey: string;
	}): Promise<TurnstileSiteverifyResult>;
}

export const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

export function createTurnstileClient(env: Bindings): TurnstileClient {
	return {
		async siteverify({ token, remoteIp, idempotencyKey }) {
			const body = new URLSearchParams({
				secret: env.TURNSTILE_SECRET,
				response: token,
				idempotency_key: idempotencyKey,
			});
			if (remoteIp !== null) body.set("remoteip", remoteIp);
			const text = await fetchTextLimited(TURNSTILE_SITEVERIFY_URL, { method: "POST", body });
			let data: unknown;
			try {
				data = JSON.parse(text);
			} catch {
				throw new ExternalFetchError("siteverify returned invalid JSON");
			}
			if (typeof data !== "object" || data === null) {
				throw new ExternalFetchError("siteverify returned an unexpected body");
			}
			const record = data as Record<string, unknown>;
			if (typeof record.success !== "boolean") {
				throw new ExternalFetchError("siteverify returned an unexpected body");
			}
			const errorCodes = Array.isArray(record["error-codes"])
				? record["error-codes"].filter((code): code is string => typeof code === "string")
				: [];
			return {
				success: record.success,
				...(typeof record.hostname === "string" ? { hostname: record.hostname } : {}),
				...(typeof record.action === "string" ? { action: record.action } : {}),
				errorCodes,
			};
		},
	};
}
