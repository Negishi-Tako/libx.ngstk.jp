import { z } from "zod";
import { LIMITS } from "../constants";
import { normalizeIsbn } from "../isbn";
import { bookAuthorSchema, bookTitleSchema, idSchema } from "./common";

export const bookSourceSchema = z.enum(["openbd", "ndl", "manual"]);
export type BookSource = z.infer<typeof bookSourceSchema>;

/** 検索結果の候補（D1 に保存しない）。 */
export const bookCandidateSchema = z.object({
	isbn13: z.string().exactOptional(),
	title: z.string(),
	authors: z.array(z.string()),
	publisher: z.string(),
	published_on: z.string(),
	cover_url: z.string().exactOptional(),
});
export type BookCandidate = z.infer<typeof bookCandidateSchema>;

export const bookSchema = z.object({
	id: idSchema,
	isbn13: z.string().exactOptional(),
	title: z.string(),
	authors: z.array(z.string()),
	publisher: z.string(),
	published_on: z.string(),
	cover_url: z.string().exactOptional(),
	source: bookSourceSchema,
});
export type Book = z.infer<typeof bookSchema>;

// GET /books/search
export const bookSearchQuerySchema = z.object({
	q: z
		.string()
		.transform((value) => value.normalize("NFC").trim())
		.pipe(z.string().min(1).max(LIMITS.searchQueryMax)),
	page: z.coerce.number().int().min(1).max(100).default(1),
});
export const bookSearchResponseSchema = z.object({
	items: z.array(bookCandidateSchema),
	next_page: z.number().int().exactOptional(),
});
export type BookSearchResponse = z.infer<typeof bookSearchResponseSchema>;

// GET /books/lookup（ISBN-10/13 を ISBN-13 に正規化して返す）
export const bookLookupQuerySchema = z.object({
	isbn: z
		.string()
		.max(32)
		.transform((raw, ctx) => {
			const isbn13 = normalizeIsbn(raw);
			if (isbn13 === null) {
				ctx.issues.push({ code: "custom", message: "invalid_isbn", input: raw });
				return z.NEVER;
			}
			return isbn13;
		}),
});

// POST /books（手入力）
export const createBookRequestSchema = z.object({
	title: bookTitleSchema,
	authors: z.array(bookAuthorSchema).max(LIMITS.bookAuthorsMax).default([]),
});
export type CreateBookRequest = z.input<typeof createBookRequestSchema>;
