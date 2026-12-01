import type { Book, BookCandidate } from "@libx/shared";
import { LIMITS, parseCoverImageHosts, safeCoverUrl } from "@libx/shared";
import type { Db } from "../db/client";
import type { Bindings } from "../env";
import type { ExternalServices } from "../external";
import { HttpError } from "../lib/http-error";
import { describeError, log } from "../lib/log";
import { uuidv7 } from "../lib/random";
import { addSeconds, toIso } from "../lib/time";
import type { BookRow } from "../repo/books";
import {
	findBookByIsbn,
	insertManualBook,
	markBookFetched,
	upsertCatalogBook,
} from "../repo/books";
import type { ExternalBook } from "./book-normalize";
import { parseNdlResponse } from "./ndl-parse";
import { parseOpenBdResponse } from "./openbd-parse";

/** NDL サーチの1ページの件数。 */
export const SEARCH_PAGE_SIZE = 20;
/** 同じ ISBN の再取得は30日に1回まで（architecture.md 9章）。 */
const REFETCH_SECONDS = 30 * 24 * 60 * 60;

/**
 * 応答用の本。書影 URL は、出力の直前にも許可ホストで検証する（公開系と同じ関数。D1 の値を
 * そのまま信用しない）。
 */
export function toBook(row: BookRow, coverHosts: readonly string[]): Book {
	const coverUrl = safeCoverUrl(row.coverUrl, coverHosts);
	return {
		id: row.id,
		...(row.isbn13 !== null ? { isbn13: row.isbn13 } : {}),
		title: row.title,
		authors: row.authors,
		publisher: row.publisher,
		published_on: row.publishedOn,
		...(coverUrl !== undefined ? { cover_url: coverUrl } : {}),
		source: row.source,
	};
}

function toCandidate(book: ExternalBook): BookCandidate {
	return {
		...(book.isbn13 !== null ? { isbn13: book.isbn13 } : {}),
		title: book.title,
		authors: book.authors,
		publisher: book.publisher,
		published_on: book.publishedOn,
		...(book.coverUrl !== "" ? { cover_url: book.coverUrl } : {}),
	};
}

/** タイトル・著者検索（NDL サーチ）。候補は D1 に保存しない。失敗は `502 upstream_unavailable`。 */
export async function searchBooks(
	external: ExternalServices,
	query: string,
	page: number,
): Promise<{ items: BookCandidate[]; next_page?: number }> {
	let result: ReturnType<typeof parseNdlResponse>;
	try {
		result = parseNdlResponse(
			await external.ndl.search({ query, page, pageSize: SEARCH_PAGE_SIZE }),
		);
	} catch (error) {
		log.warn("ndl_search_failed", describeError(error));
		throw new HttpError("upstream_unavailable");
	}
	const items = result.items.slice(0, SEARCH_PAGE_SIZE).map(toCandidate);
	const lastIndex = (page - 1) * SEARCH_PAGE_SIZE + result.items.length;
	const hasNext =
		result.items.length > 0 && result.total !== null && lastIndex < result.total && page < 100;
	return { items, ...(hasNext ? { next_page: page + 1 } : {}) };
}

type FetchOutcome =
	| { kind: "found"; book: ExternalBook; source: "openbd" | "ndl" }
	| { kind: "not_found" }
	| { kind: "unavailable" };

/** openBD → NDL の順に取得する。 */
async function fetchExternalBook(
	env: Pick<Bindings, "COVER_IMAGE_HOSTS">,
	external: ExternalServices,
	isbn13: string,
): Promise<FetchOutcome> {
	let failed = false;
	try {
		const book = parseOpenBdResponse(
			await external.openbd.fetchByIsbn(isbn13),
			isbn13,
			parseCoverImageHosts(env.COVER_IMAGE_HOSTS),
		);
		if (book !== null) return { kind: "found", book, source: "openbd" };
	} catch (error) {
		failed = true;
		log.warn("openbd_fetch_failed", describeError(error));
	}
	try {
		const result = parseNdlResponse(await external.ndl.fetchByIsbn(isbn13));
		const book = result.items.find((item) => item.isbn13 === isbn13);
		if (book) return { kind: "found", book, source: "ndl" };
	} catch (error) {
		failed = true;
		log.warn("ndl_fetch_failed", describeError(error));
	}
	// どちらかが失敗していれば「無い」とは言い切れない
	return failed ? { kind: "unavailable" } : { kind: "not_found" };
}

/**
 * ISBN で本を取得する。`books` にあれば返す。無ければ外部から取得して保存する。
 * 保存から30日を過ぎた行は取り直す（失敗しても保存済みの内容を返す）。
 * 見つからなければ null（404）。外部の障害で判断できなければ `502 upstream_unavailable`。
 */
export async function lookupBook(
	db: Db,
	env: Pick<Bindings, "COVER_IMAGE_HOSTS">,
	external: ExternalServices,
	isbn13: string,
	now: Date,
): Promise<Book | null> {
	const nowIso = toIso(now);
	const coverHosts = parseCoverImageHosts(env.COVER_IMAGE_HOSTS);
	const existing = await findBookByIsbn(db, isbn13);
	if (existing !== null) {
		const threshold = toIso(addSeconds(now, -REFETCH_SECONDS));
		if (existing.fetchedAt !== null && existing.fetchedAt > threshold)
			return toBook(existing, coverHosts);
	}

	const outcome = await fetchExternalBook(env, external, isbn13);
	if (outcome.kind === "found") {
		const saved = await upsertCatalogBook(db, {
			id: uuidv7(now.getTime()),
			isbn13,
			title: outcome.book.title,
			authors: outcome.book.authors,
			publisher: outcome.book.publisher,
			publishedOn: outcome.book.publishedOn,
			coverUrl: outcome.book.coverUrl,
			source: outcome.source,
			nowIso,
		});
		if (saved !== null) return toBook(saved, coverHosts);
	}
	if (existing !== null) {
		// 取り直せなかった。保存済みの内容を返し、収録が無くなっていた場合は次の再取得を先に送る
		if (outcome.kind === "not_found") await markBookFetched(db, existing.id, nowIso);
		return toBook(existing, coverHosts);
	}
	if (outcome.kind === "unavailable") throw new HttpError("upstream_unavailable");
	return null;
}

/** 手入力本の作成。上限（3,000件）に達していれば `409 book_limit_reached`。 */
export async function createManualBook(
	db: Db,
	userId: string,
	input: { title: string; authors: string[] },
	now: Date,
): Promise<Book> {
	const id = uuidv7(now.getTime());
	const created = await insertManualBook(
		db,
		{ id, title: input.title, authors: input.authors, createdBy: userId, nowIso: toIso(now) },
		LIMITS.manualBooksPerUser,
	);
	if (!created) throw new HttpError("book_limit_reached");
	return {
		id,
		title: input.title,
		authors: input.authors,
		publisher: "",
		published_on: "",
		source: "manual",
	};
}
