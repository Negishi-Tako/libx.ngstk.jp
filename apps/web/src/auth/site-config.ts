import type { AuthConfigResponse } from "@libx/shared";
import { call } from "../api/call";
import { useApi } from "../app/services";
import type { LoadState } from "../lib/hooks";
import { useLoad } from "../lib/hooks";

/**
 * 登録を始めるのに要る公開の設定値（Turnstile のサイトキー、規約の版）。
 * サイトキーは環境ごとに違う（local は公式のテスト用キー）ので、ビルドに埋め込まずサーバーから受け取る。
 */
export function useAuthConfig(): LoadState<AuthConfigResponse> {
	const v1 = useApi();
	return useLoad(() => call(v1.auth.config.$get()), "auth-config").state;
}
