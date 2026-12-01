import type { Bindings } from "../env";
import type { ExternalServices } from "./index";
import { createExternalServices } from "./index";
import { createStubExternalServices } from "./stubs";

/**
 * 外部サービスの差し替え箇所（architecture.md 11.1）。スタブを import してよいのはこのファイルだけ。
 *
 * - スタブが有効になるのは `ENVIRONMENT === "local" && EXTERNAL_STUBS === "1"` のときだけ（肯定形）。
 *   それ以外の組み合わせでは本物の実装を使う
 * - `__LIBX_STUBS__` はビルド時定数。production のビルドでは false になり、
 *   スタブのモジュールごとバンドルから除去される（scripts/verify-build.ts が検査する）
 */
export function resolveExternalServices(env: Bindings): ExternalServices {
	if (__LIBX_STUBS__) {
		if (env.ENVIRONMENT === "local" && env.EXTERNAL_STUBS === "1") {
			return createStubExternalServices(env);
		}
	}
	return createExternalServices(env);
}
