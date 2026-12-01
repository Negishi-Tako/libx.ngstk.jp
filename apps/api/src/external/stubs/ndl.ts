import type { Bindings } from "../../env";
import type { NdlClient } from "../ndl";
import type { StubBook } from "./data";
import { STUB_BOOKS, STUB_EMPTY_QUERY, STUB_FAILING_ISBN, STUB_FAILING_QUERY } from "./data";

function escapeXml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

function item(
	book: Pick<StubBook, "title" | "author" | "publisher" | "pubdate"> & { isbn13?: string },
): string {
	const isbn = book.isbn13
		? `<dc:identifier xsi:type="dcndl:ISBN">${escapeXml(book.isbn13)}</dc:identifier>`
		: "";
	return `<item><title>${escapeXml(book.title)}</title><dc:title>${escapeXml(book.title)}</dc:title><dc:creator>${escapeXml(book.author.replace(/／.*$/u, " 著"))}</dc:creator><dc:publisher>${escapeXml(book.publisher)}</dc:publisher><dcterms:issued>${escapeXml(book.pubdate.slice(0, 4))}</dcterms:issued>${isbn}</item>`;
}

function rss(items: string[], total: number): string {
	return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcndl="http://ndl.go.jp/dcndl/terms/" xmlns:openSearch="http://a9.com/-/spec/opensearchrss/1.0/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><channel><title>stub</title><openSearch:totalResults>${total}</openSearch:totalResults>${items.join("")}</channel></rss>`;
}

/**
 * NDL サーチのスタブ（local 専用）。本物と同じ形の XML を返す。__LIBX_STUB_MARKER__
 *
 * 検索: どの検索語でも、1ページ目に「ISBN のある本2冊 + 検索語を題名に含む ISBN の無い本1冊」、
 * 2ページ目に ISBN の無い本1冊を返す（合計4件）。
 */
export function createStubNdlClient(_env: Bindings): NdlClient {
	return {
		async search({ query, page }) {
			if (query === STUB_FAILING_QUERY) throw new Error("stub: NDL is unavailable");
			if (query === STUB_EMPTY_QUERY) return rss([], 0);
			const total = 4;
			if (page === 1) {
				return rss(
					[
						...STUB_BOOKS.filter((book) => book.isbn13 !== "9784062764131").map(item),
						item({
							title: `${query} の古い本`,
							author: "著者不明",
							publisher: "",
							pubdate: "1950",
						}),
					],
					total,
				);
			}
			if (page === 2) {
				return rss(
					[item({ title: `${query} の続き`, author: "著者不明", publisher: "", pubdate: "1951" })],
					total,
				);
			}
			return rss([], total);
		},
		async fetchByIsbn(isbn13) {
			if (isbn13 === STUB_FAILING_ISBN) throw new Error("stub: NDL is unavailable");
			const book = STUB_BOOKS.find((entry) => entry.source === "ndl" && entry.isbn13 === isbn13);
			return book ? rss([item(book)], 1) : rss([], 0);
		},
	};
}
