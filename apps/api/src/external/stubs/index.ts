import type { Bindings } from "../../env";
import type { ExternalServices } from "../index";
import { createStubNdlClient } from "./ndl";
import { createStubOpenBdClient } from "./openbd";
import { createStubTurnstileClient } from "./turnstile";

/**
 * 外部サービスのスタブ（local 専用）。
 *
 * - import してよいのは external/resolve.ts の差し替え箇所だけ（Biome の noRestrictedImports）
 * - production のバンドルには含めない。目印の文字列（__LIBX_STUB_MARKER__）が production 用バンドルに
 *   無いことを scripts/verify-build.ts が検査する（architecture.md 11.1）。同じスクリプトが、
 *   スタブを入れたビルド（--env local）では目印が**残る**ことも確かめている（検査の陽性対照）
 */
const STUB_MARKER = "__LIBX_STUB_MARKER__";

export function createStubExternalServices(env: Bindings): ExternalServices {
	const services: ExternalServices = {
		kind: "stub",
		turnstile: createStubTurnstileClient(env),
		openbd: createStubOpenBdClient(env),
		ndl: createStubNdlClient(env),
	};
	// 目印を実行時に使う値にしておく。使われない定数やコメントは、バンドル時に esbuild が消すので、
	// 目印として機能しない（スタブが入っていても、バンドルに文字列が残らない）
	(services as unknown as Record<string, unknown>)[STUB_MARKER] = true;
	return services;
}
