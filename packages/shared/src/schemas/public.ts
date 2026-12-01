import { z } from "zod";
import { LIMITS } from "../constants";
import { cursorSchema, dateSchema, pageLimitSchema, readingStatusSchema } from "./common";

/**
 * 公開系の応答（api.md 4.2 V4、5.5）。`.strict()` で出力を検証する。
 * 内部 ID、visibility、作成・更新時刻、非公開記録を含む件数を持たない。
 * 外部サイトが使うので、`/api/v1` の間はフィールドの削除・意味の変更をしない（追加は可）。
 */
export const publicUserSchema = z.strictObject({
	username: z.string(),
	display_name: z.string(),
	counts: z.strictObject({
		reading: z.number().int(),
		finished: z.number().int(),
	}),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

export const publicReadingSchema = z.strictObject({
	book: z.strictObject({
		title: z.string(),
		authors: z.array(z.string()),
		publisher: z.string(),
		isbn13: z.string().exactOptional(),
		cover_url: z.string().exactOptional(),
	}),
	status: readingStatusSchema,
	started_on: dateSchema.exactOptional(),
	finished_on: dateSchema.exactOptional(),
});
export type PublicReading = z.infer<typeof publicReadingSchema>;

export const publicReadingListResponseSchema = z.strictObject({
	items: z.array(publicReadingSchema),
	next_cursor: z.string().nullable(),
});
export type PublicReadingListResponse = z.infer<typeof publicReadingListResponseSchema>;

// GET /api/v1/public/users/{username}/readings
/**
 * `status` を省略した場合は `finished`（本棚）。一覧は必ず状態を1つに絞って引く
 * （インデックスの順に `limit` 件だけ読むため。architecture.md 4章）。
 */
export const publicReadingListQuerySchema = z.object({
	status: readingStatusSchema.default("finished"),
	cursor: cursorSchema.exactOptional(),
	limit: pageLimitSchema,
});

// GET /embed/users/{username}（未知の値は既定値に丸める）
export const embedViewSchema = z.enum(["shelf", "reading"]);
export const embedThemeSchema = z.enum(["light", "dark"]);
export const embedQuerySchema = z.object({
	view: embedViewSchema.catch("shelf"),
	limit: z.coerce.number().int().min(1).max(LIMITS.embedLimitMax).catch(LIMITS.embedLimitDefault),
	theme: embedThemeSchema.catch("light"),
});
export type EmbedQuery = z.infer<typeof embedQuerySchema>;

// GET /healthz
export const healthResponseSchema = z.object({ status: z.literal("ok") });
export type HealthResponse = z.infer<typeof healthResponseSchema>;
