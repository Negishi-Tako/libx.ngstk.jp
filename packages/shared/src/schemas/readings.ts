import { z } from "zod";
import { bookSchema } from "./books";
import {
	cursorSchema,
	dateSchema,
	idSchema,
	pageLimitSchema,
	readingStatusSchema,
	timestampSchema,
	visibilitySchema,
} from "./common";

export const readingSchema = z.object({
	id: idSchema,
	book: bookSchema,
	status: readingStatusSchema,
	visibility: visibilitySchema,
	started_on: dateSchema.exactOptional(),
	finished_on: dateSchema.exactOptional(),
	created_at: timestampSchema,
	updated_at: timestampSchema,
});
export type Reading = z.infer<typeof readingSchema>;

// GET /me/readings
export const readingListQuerySchema = z.object({
	status: readingStatusSchema.exactOptional(),
	cursor: cursorSchema.exactOptional(),
	limit: pageLimitSchema,
});
export const readingListResponseSchema = z.object({
	items: z.array(readingSchema),
	next_cursor: z.string().nullable(),
});
export type ReadingListResponse = z.infer<typeof readingListResponseSchema>;

// POST /me/readings
/**
 * - `status=reading`: `started_on` は省略可（サーバーが今日の日付を入れる）。`finished_on` は指定不可
 * - `status=finished`: `finished_on` 必須。`started_on` は任意
 * - 両方あるときは `finished_on >= started_on`
 */
export const createReadingRequestSchema = z
	.object({
		book_id: idSchema,
		status: readingStatusSchema,
		started_on: dateSchema.exactOptional(),
		finished_on: dateSchema.exactOptional(),
		visibility: visibilitySchema.exactOptional(),
	})
	.check((ctx) => {
		const value = ctx.value;
		if (value.status === "finished" && value.finished_on === undefined) {
			ctx.issues.push({
				code: "custom",
				message: "required",
				path: ["finished_on"],
				input: value.finished_on,
			});
		}
		if (value.status === "reading" && value.finished_on !== undefined) {
			ctx.issues.push({
				code: "custom",
				message: "not_allowed",
				path: ["finished_on"],
				input: value.finished_on,
			});
		}
		if (
			value.started_on !== undefined &&
			value.finished_on !== undefined &&
			value.finished_on < value.started_on
		) {
			ctx.issues.push({
				code: "custom",
				message: "before_started_on",
				path: ["finished_on"],
				input: value.finished_on,
			});
		}
	});
export type CreateReadingRequest = z.input<typeof createReadingRequestSchema>;

// PATCH /me/readings/{id}
/**
 * 指定したフィールドだけを変える。`started_on` / `finished_on` の null は「値を消す」。
 * 変更後の状態と日付の整合（読了なら読了日が必要、など）は、現在の行と合わせてサーバーが判定する。
 */
export const updateReadingRequestSchema = z
	.object({
		status: readingStatusSchema.exactOptional(),
		started_on: dateSchema.nullable().exactOptional(),
		finished_on: dateSchema.nullable().exactOptional(),
		visibility: visibilitySchema.exactOptional(),
	})
	.check((ctx) => {
		if (Object.values(ctx.value).every((value) => value === undefined)) {
			ctx.issues.push({ code: "custom", message: "empty", input: ctx.value });
		}
	});
export type UpdateReadingRequest = z.input<typeof updateReadingRequestSchema>;
