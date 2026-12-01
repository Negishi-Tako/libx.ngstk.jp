import type { Book, BookSearchResponse } from "@libx/shared";
import {
	bookLookupQuerySchema,
	bookSearchQuerySchema,
	createBookRequestSchema,
	LIMITS,
} from "@libx/shared";
import { Hono } from "hono";
import { getDb } from "../db/client";
import type { AppEnv } from "../env";
import { jsonError, jsonOf } from "../lib/http-error";
import { now } from "../lib/time";
import { dailyLimit } from "../middleware/daily-limit";
import { rateLimitByUser } from "../middleware/rate-limit";
import { requireSession } from "../middleware/session";
import { validate } from "../middleware/validate";
import { createManualBook, lookupBook, searchBooks } from "../services/books";

/**
 * 本（api.md 5.3）。`/api/v1/books` に載る。
 * 外部サービス（openBD、NDL）は `c.var.external` 経由で使う。利用者が指定した URL を
 * サーバーが取得する経路は無い（外向きの通信先は固定ホストだけ）。
 *
 * 回数の制限: 検索と ISBN 取得は 30回/分・300回/日、手入力は 20回/分・300回/日（ユーザー別）。
 */
export const booksRoutes = new Hono<AppEnv>()
	// 認証: 要。タイトル・著者検索（NDL サーチ）。候補は D1 に保存しない
	.get(
		"/search",
		requireSession(),
		rateLimitByUser("RL_BOOKS"),
		validate("query", bookSearchQuerySchema),
		dailyLimit("book_search", LIMITS.bookSearchesPerDay),
		async (c) => {
			const { q, page } = c.req.valid("query");
			return jsonOf<BookSearchResponse>(c, await searchBooks(c.var.external, q, page));
		},
	)
	// 認証: 要。ISBN で取得（books にあれば返す。無ければ openBD → NDL の順に取得して保存）
	.get(
		"/lookup",
		requireSession(),
		rateLimitByUser("RL_BOOKS"),
		validate("query", bookLookupQuerySchema),
		dailyLimit("book_search", LIMITS.bookSearchesPerDay),
		async (c) => {
			const book = await lookupBook(
				getDb(c.env.DB),
				c.env,
				c.var.external,
				c.req.valid("query").isbn,
				now(),
			);
			if (book === null) return jsonError(c, "not_found");
			return jsonOf<Book>(c, book);
		},
	)
	// 認証: 要。手入力（1ユーザー最大3,000件。超過は 409 book_limit_reached）
	.post(
		"/",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("json", createBookRequestSchema),
		dailyLimit("reading_write", LIMITS.writesPerDay),
		async (c) => {
			const book = await createManualBook(
				getDb(c.env.DB),
				c.var.session.userId,
				c.req.valid("json"),
				now(),
			);
			return jsonOf<Book, 201>(c, book, 201);
		},
	);
