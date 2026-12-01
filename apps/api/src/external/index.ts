import type { Bindings } from "../env";
import type { NdlClient } from "./ndl";
import { createNdlClient } from "./ndl";
import type { OpenBdClient } from "./openbd";
import { createOpenBdClient } from "./openbd";
import type { TurnstileClient } from "./turnstile";
import { createTurnstileClient } from "./turnstile";

/**
 * 外部サービス（openBD、NDL、Turnstile）。ルートとサービスは `c.var.external` 経由で使う。
 * どれを使うか（本物かスタブか）は external/resolve.ts の1か所で決まる。
 */
export interface ExternalServices {
	/** どちらの実装か。SEC-21 のテストとログ用 */
	readonly kind: "real" | "stub";
	readonly turnstile: TurnstileClient;
	readonly openbd: OpenBdClient;
	readonly ndl: NdlClient;
}

export function createExternalServices(env: Bindings): ExternalServices {
	return {
		kind: "real",
		turnstile: createTurnstileClient(env),
		openbd: createOpenBdClient(env),
		ndl: createNdlClient(env),
	};
}
