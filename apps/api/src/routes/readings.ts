import type { Reading, ReadingListResponse } from "@libx/shared";
import {
	createReadingRequestSchema,
	decodeCursor,
	encodeCursor,
	idParamSchema,
	LIMITS,
	parseCoverImageHosts,
	readingListQuerySchema,
	updateReadingRequestSchema,
} from "@libx/shared";
import { Hono } from "hono";
import { getDb } from "../db/client";
import type { AppEnv } from "../env";
import { jsonError, jsonOf } from "../lib/http-error";
import { uuidv7 } from "../lib/random";
import { now, toIso, utcDate } from "../lib/time";
import { dailyLimit } from "../middleware/daily-limit";
import { rateLimitByUser } from "../middleware/rate-limit";
import { requireSession } from "../middleware/session";
import { validate } from "../middleware/validate";
import type { ReadingWithBook } from "../repo/readings";
import {
	deleteOwnReading,
	findOwnReading,
	insertReading,
	isBookUsableBy,
	listOwnReadings,
	updateOwnReading,
} from "../repo/readings";
import { toBook } from "../services/books";

function toReading({ reading, book }: ReadingWithBook, coverHosts: readonly string[]): Reading {
	return {
		id: reading.id,
		book: toBook(book, coverHosts),
		status: reading.status,
		visibility: reading.visibility,
		...(reading.startedOn !== null ? { started_on: reading.startedOn } : {}),
		...(reading.finishedOn !== null ? { finished_on: reading.finishedOn } : {}),
		created_at: reading.createdAt,
		updated_at: reading.updatedAt,
	};
}

function coverHosts(c: { env: { COVER_IMAGE_HOSTS: string } }): string[] {
	return parseCoverImageHosts(c.env.COVER_IMAGE_HOSTS);
}

/** `sort_key`: finished なら finished_on、reading なら started_on。 */
function sortKeyOf(
	status: "reading" | "finished",
	startedOn: string | null,
	finishedOn: string | null,
): string {
	return (status === "finished" ? finishedOn : startedOn) ?? "";
}

/**
 * 読書記録（api.md 5.4）。`/api/v1/me/readings` に載る。
 *
 * - すべてのクエリに `user_id = 現在のユーザー` を含める。他人の ID は 404（api.md 4.2 V8）
 * - 記録に指定できる本は「共有カタログの本か、自分の手入力本」だけ（V9）。他人の手入力本は 404
 * - 作成・更新・削除は、件数の再計算と同じ batch で行う
 * - 合計3,000件、変更 20回/分・300回/日（手入力本の作成と合算）
 * - 日付を省略した場合の「今日」は UTC の日付。画面は利用者の地域の日付を明示して送ること
 */
export const readingsRoutes = new Hono<AppEnv>()
	// 認証: 要。自分の記録（非公開含む）
	.get("/", requireSession(), validate("query", readingListQuerySchema), async (c) => {
		const query = c.req.valid("query");
		let cursor: { sortKey: string; id: string } | undefined;
		if (query.cursor !== undefined) {
			const decoded = decodeCursor(query.cursor);
			if (decoded === null) return jsonError(c, "invalid_cursor");
			cursor = decoded;
		}
		const rows = await listOwnReadings(getDb(c.env.DB), c.var.session.userId, {
			limit: query.limit,
			...(query.status ? { status: query.status } : {}),
			...(cursor ? { cursor } : {}),
		});
		const page = rows.slice(0, query.limit);
		const last = page.at(-1);
		return jsonOf<ReadingListResponse>(c, {
			items: page.map((row) => toReading(row, coverHosts(c))),
			next_cursor:
				rows.length > query.limit && last
					? encodeCursor({ sortKey: last.reading.sortKey, id: last.reading.id })
					: null,
		});
	})
	// 認証: 要。409 already_reading / 409 reading_limit_reached
	.post(
		"/",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("json", createReadingRequestSchema),
		dailyLimit("reading_write", LIMITS.writesPerDay),
		async (c) => {
			const input = c.req.valid("json");
			const current = now();
			const db = getDb(c.env.DB);
			const userId = c.var.session.userId;
			const today = utcDate(current);
			const finishedOn = input.status === "finished" ? (input.finished_on ?? null) : null;
			// reading は開始日が必須（省略時は今日）。finished の開始日は任意
			const startedOn = input.started_on ?? (input.status === "reading" ? today : null);
			const id = uuidv7(current.getTime());

			const outcome = await insertReading(
				db,
				{
					id,
					userId,
					bookId: input.book_id,
					status: input.status,
					visibility: input.visibility ?? "public",
					startedOn,
					finishedOn,
					sortKey: sortKeyOf(input.status, startedOn, finishedOn),
					nowIso: toIso(current),
				},
				LIMITS.readingsPerUser,
			);
			if (outcome === "already_reading") return jsonError(c, "already_reading");
			if (outcome === "not_inserted") {
				// 本が無い（他人の手入力本を含む）のか、上限なのかを見分ける
				const usable = await isBookUsableBy(db, input.book_id, userId);
				return jsonError(c, usable ? "reading_limit_reached" : "not_found");
			}
			const created = await findOwnReading(db, userId, id);
			if (created === null) return jsonError(c, "not_found");
			return jsonOf<Reading, 201>(c, toReading(created, coverHosts(c)), 201);
		},
	)
	// 認証: 要。他人の ID は 404
	.get("/:id", requireSession(), validate("param", idParamSchema), async (c) => {
		const found = await findOwnReading(
			getDb(c.env.DB),
			c.var.session.userId,
			c.req.valid("param").id,
		);
		if (found === null) return jsonError(c, "not_found");
		return jsonOf<Reading>(c, toReading(found, coverHosts(c)));
	})
	// 認証: 要。reading → finished が読了登録
	.patch(
		"/:id",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("param", idParamSchema),
		validate("json", updateReadingRequestSchema),
		dailyLimit("reading_write", LIMITS.writesPerDay),
		async (c) => {
			const input = c.req.valid("json");
			const { id } = c.req.valid("param");
			const current = now();
			const db = getDb(c.env.DB);
			const userId = c.var.session.userId;
			const found = await findOwnReading(db, userId, id);
			if (found === null) return jsonError(c, "not_found");

			// 現在の行に、指定されたフィールドだけを重ねる（null は「値を消す」）
			const today = utcDate(current);
			const status = input.status ?? found.reading.status;
			let startedOn = input.started_on !== undefined ? input.started_on : found.reading.startedOn;
			let finishedOn =
				input.finished_on !== undefined ? input.finished_on : found.reading.finishedOn;
			if (status === "reading") {
				// 読書中に戻す: 読了日は持てない。読了日を明示して指定していたら矛盾
				if (input.finished_on !== undefined && input.finished_on !== null) {
					return jsonError(c, "validation_failed", [{ path: "finished_on", code: "not_allowed" }]);
				}
				finishedOn = null;
				if (startedOn === null) {
					if (input.started_on === null) {
						return jsonError(c, "validation_failed", [{ path: "started_on", code: "required" }]);
					}
					startedOn = today;
				}
			} else if (finishedOn === null) {
				// 読了にする: 読了日は必須（省略時は今日。開始日より前にはしない）
				if (input.finished_on === null) {
					return jsonError(c, "validation_failed", [{ path: "finished_on", code: "required" }]);
				}
				finishedOn = startedOn !== null && startedOn > today ? startedOn : today;
			}
			if (startedOn !== null && finishedOn !== null && finishedOn < startedOn) {
				return jsonError(c, "validation_failed", [
					{ path: "finished_on", code: "before_started_on" },
				]);
			}

			const outcome = await updateOwnReading(db, userId, id, {
				status,
				visibility: input.visibility ?? found.reading.visibility,
				startedOn,
				finishedOn,
				sortKey: sortKeyOf(status, startedOn, finishedOn),
				nowIso: toIso(current),
			});
			if (outcome === "already_reading") return jsonError(c, "already_reading");
			if (outcome === "not_found") return jsonError(c, "not_found");
			const updated = await findOwnReading(db, userId, id);
			if (updated === null) return jsonError(c, "not_found");
			return jsonOf<Reading>(c, toReading(updated, coverHosts(c)));
		},
	)
	// 認証: 要
	.delete(
		"/:id",
		requireSession(),
		rateLimitByUser("RL_WRITE"),
		validate("param", idParamSchema),
		dailyLimit("reading_write", LIMITS.writesPerDay),
		async (c) => {
			const deleted = await deleteOwnReading(
				getDb(c.env.DB),
				c.var.session.userId,
				c.req.valid("param").id,
			);
			if (!deleted) return jsonError(c, "not_found");
			return c.body(null, 204);
		},
	);
