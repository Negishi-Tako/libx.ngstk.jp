import type { Bindings } from "../env";
import { fetchTextLimited } from "../lib/fetch-limited";

/**
 * 国立国会図書館サーチ（OpenSearch）への通信。固定ホストだけに接続する。
 * 応答（XML）は信頼しない入力として扱う（services/ndl-parse.ts）。
 */
export interface NdlClient {
	/** タイトル・著者などのキーワード検索。応答本文（XML のテキスト）。 */
	search(input: { query: string; page: number; pageSize: number }): Promise<string>;
	/** ISBN での検索。 */
	fetchByIsbn(isbn13: string): Promise<string>;
}

export const NDL_ENDPOINT = "https://ndlsearch.ndl.go.jp/api/opensearch";

export function createNdlClient(_env: Bindings): NdlClient {
	const request = (params: Record<string, string>) => {
		const url = new URL(NDL_ENDPOINT);
		for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
		return fetchTextLimited(url.toString(), { headers: { Accept: "application/xml" } });
	};
	return {
		search({ query, page, pageSize }) {
			return request({
				any: query,
				mediatype: "books",
				cnt: String(pageSize),
				idx: String((page - 1) * pageSize + 1),
			});
		},
		fetchByIsbn(isbn13) {
			return request({ isbn: isbn13, mediatype: "books", cnt: "5" });
		},
	};
}
