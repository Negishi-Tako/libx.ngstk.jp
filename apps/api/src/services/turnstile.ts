import type { Bindings } from "../env";
import type { TurnstileClient, TurnstileSiteverifyResult } from "../external/turnstile";
import { describeError, log } from "../lib/log";
import { randomToken } from "../lib/random";

/**
 * Turnstile の検証（architecture.md 7.2）。
 *
 * 合格は、siteverify の結果が次の**すべて**を満たしたときだけ:
 *   success === true、hostname === TURNSTILE_EXPECTED_HOSTNAME、action === TURNSTILE_EXPECTED_ACTION
 * 期待値は設定値から読む。**コードの中で環境を見て検査を省略しない。**
 * `TURNSTILE_EXPECTED_ACTION` が空文字のときに限り、action の照合を省略する
 * （公式のテスト用キーの応答は action を含まないため。local 用）。
 *
 * 通信失敗・タイムアウト・JSON 不正・`internal-error` は不合格（fail closed）。
 * 再試行は、同じ `idempotency_key` を付けて1回まで。
 */
export async function verifyTurnstile(
	env: Pick<Bindings, "TURNSTILE_EXPECTED_HOSTNAME" | "TURNSTILE_EXPECTED_ACTION">,
	client: TurnstileClient,
	token: string,
	remoteIp: string | null,
): Promise<boolean> {
	const idempotencyKey = randomToken(16);
	let result: TurnstileSiteverifyResult | null = null;

	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			result = await client.siteverify({ token, remoteIp, idempotencyKey });
		} catch (error) {
			log.warn("turnstile_siteverify_failed", { attempt, ...describeError(error) });
			result = null;
			continue;
		}
		// internal-error は一時的な障害。1回だけやり直す
		if (!result.success && result.errorCodes.includes("internal-error")) {
			result = null;
			continue;
		}
		break;
	}

	if (result === null) return false;
	if (result.success !== true) return false;
	if (result.hostname !== env.TURNSTILE_EXPECTED_HOSTNAME) return false;
	if (env.TURNSTILE_EXPECTED_ACTION !== "" && result.action !== env.TURNSTILE_EXPECTED_ACTION) {
		return false;
	}
	return true;
}
