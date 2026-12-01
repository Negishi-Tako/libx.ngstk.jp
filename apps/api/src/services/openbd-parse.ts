import { LIMITS } from "@libx/shared";
import type { ExternalBook } from "./book-normalize";
import {
	normalizeAuthors,
	normalizeCoverUrl,
	normalizeExternalIsbn,
	normalizePublishedOn,
	sanitizeExternalText,
} from "./book-normalize";

export class UpstreamFormatError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "UpstreamFormatError";
	}
}

/**
 * openBD `GET /get?isbn=` の応答をパースする。
 * 応答は `[ { summary: {...}, onix: {...}, hanmoto: {...} } ]` または `[ null ]`（収録なし）。
 * 使うのは `summary` だけ。形が違えば UpstreamFormatError、収録なしは null。
 * 応答の ISBN が要求した ISBN と違う場合も、収録なしとして扱う。
 */
export function parseOpenBdResponse(
	text: string,
	requestedIsbn13: string,
	coverHosts: readonly string[],
): ExternalBook | null {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new UpstreamFormatError("openBD returned invalid JSON");
	}
	if (!Array.isArray(data)) throw new UpstreamFormatError("openBD returned an unexpected body");
	const entry: unknown = data[0];
	if (entry === null || entry === undefined) return null;
	if (typeof entry !== "object")
		throw new UpstreamFormatError("openBD returned an unexpected entry");
	const summary = (entry as Record<string, unknown>).summary;
	if (typeof summary !== "object" || summary === null) {
		throw new UpstreamFormatError("openBD entry has no summary");
	}
	const record = summary as Record<string, unknown>;

	if (normalizeExternalIsbn(record.isbn) !== requestedIsbn13) return null;
	const title = sanitizeExternalText(record.title, LIMITS.bookTitleMax);
	if (title.length === 0) return null;

	// 著者は「山田玲子／著 水野菜生／英訳」のように空白区切り。「姓,名,生没年」の形もある
	const authorText = typeof record.author === "string" ? record.author.slice(0, 2000) : "";
	const authorParts = authorText.includes("／") ? authorText.split(/[\s　]+/u) : [authorText];

	return {
		isbn13: requestedIsbn13,
		title,
		authors: normalizeAuthors(authorParts),
		publisher: sanitizeExternalText(record.publisher, 100),
		publishedOn: normalizePublishedOn(record.pubdate),
		coverUrl: normalizeCoverUrl(record.cover, coverHosts),
	};
}
