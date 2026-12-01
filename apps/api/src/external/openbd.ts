import type { Bindings } from "../env";
import { fetchTextLimited } from "../lib/fetch-limited";

/**
 * openBD（ISBN → 書誌・書影 URL）への通信。固定ホストだけに接続する。
 * 応答は信頼しない入力として扱う。パースと検証（services/openbd-parse.ts）は
 * スタブでも本物でも同じコードを通す。
 */
export interface OpenBdClient {
	/** `GET /v1/get?isbn=` の応答本文（JSON のテキスト）。通信失敗・タイムアウト・大きすぎる応答は例外。 */
	fetchByIsbn(isbn13: string): Promise<string>;
}

export const OPENBD_ENDPOINT = "https://api.openbd.jp/v1/get";

export function createOpenBdClient(_env: Bindings): OpenBdClient {
	return {
		fetchByIsbn(isbn13) {
			const url = new URL(OPENBD_ENDPOINT);
			url.searchParams.set("isbn", isbn13);
			return fetchTextLimited(url.toString(), { headers: { Accept: "application/json" } });
		},
	};
}
