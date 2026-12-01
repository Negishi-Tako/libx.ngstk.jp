import type { Bindings } from "../../env";
import type { OpenBdClient } from "../openbd";
import { STUB_BOOKS, STUB_FAILING_ISBN } from "./data";

/** openBD のスタブ（local 専用）。本物と同じ形の JSON を返す。__LIBX_STUB_MARKER__ */
export function createStubOpenBdClient(_env: Bindings): OpenBdClient {
	return {
		async fetchByIsbn(isbn13) {
			if (isbn13 === STUB_FAILING_ISBN) throw new Error("stub: openBD is unavailable");
			const book = STUB_BOOKS.find((entry) => entry.source === "openbd" && entry.isbn13 === isbn13);
			if (!book) return JSON.stringify([null]);
			return JSON.stringify([
				{
					summary: {
						isbn: book.isbn13,
						title: book.title,
						volume: "",
						series: "",
						publisher: book.publisher,
						pubdate: book.pubdate,
						cover: book.cover,
						author: book.author,
					},
				},
			]);
		},
	};
}
