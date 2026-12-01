import { LIMITS } from "@libx/shared";
import { XMLParser } from "fast-xml-parser";
import type { ExternalBook } from "./book-normalize";
import {
	normalizeAuthors,
	normalizeExternalIsbn,
	normalizePublishedOn,
	sanitizeExternalText,
} from "./book-normalize";
import { UpstreamFormatError } from "./openbd-parse";

/**
 * 国立国会図書館サーチ（OpenSearch、RSS 2.0）の応答をパースする。
 *
 * - **実体参照の展開を無効にしてパースする**（`processEntities: false`）。DOCTYPE を含む文書は拒否する
 *   （NDL の応答には無い。実体の定義による展開攻撃の入り口を作らない）
 * - 定義済みの5つの実体（&amp; など）と数値文字参照だけを、パース後に自前で戻す
 * - 取り出した値は book-normalize.ts の規則を通す
 */
const parser = new XMLParser({
	ignoreAttributes: false,
	attributeNamePrefix: "@_",
	processEntities: false,
	htmlEntities: false,
	parseTagValue: false,
	parseAttributeValue: false,
	trimValues: true,
	ignoreDeclaration: true,
	ignorePiTags: true,
	isArray: (name) => name === "item" || name === "dc:creator" || name === "dc:identifier",
});

const PREDEFINED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** 定義済みの実体と数値文字参照だけを戻す。それ以外の `&name;` はそのまま残す。 */
export function decodeXmlText(value: string): string {
	return value.replace(
		/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/g,
		(whole, body: string) => {
			if (body.startsWith("#")) {
				const code = body.startsWith("#x")
					? Number.parseInt(body.slice(2), 16)
					: Number.parseInt(body.slice(1), 10);
				if (
					!Number.isInteger(code) ||
					code <= 0 ||
					code > 0x10ffff ||
					(code >= 0xd800 && code <= 0xdfff)
				) {
					return "";
				}
				return String.fromCodePoint(code);
			}
			return PREDEFINED[body] ?? whole;
		},
	);
}

/** 要素の値（文字列、または属性つきの `{ "#text": ..., "@_...": ... }`）から文字列を取り出す。 */
function textOf(node: unknown): string {
	if (typeof node === "string") return decodeXmlText(node);
	if (typeof node === "number") return String(node);
	if (typeof node === "object" && node !== null) {
		const text = (node as Record<string, unknown>)["#text"];
		if (typeof text === "string") return decodeXmlText(text);
		if (typeof text === "number") return String(text);
	}
	return "";
}

function attributeOf(node: unknown, name: string): string {
	if (typeof node !== "object" || node === null) return "";
	const value = (node as Record<string, unknown>)[`@_${name}`];
	return typeof value === "string" ? value : "";
}

export interface NdlSearchResult {
	items: ExternalBook[];
	/** 検索条件に合う総件数（応答に無ければ null） */
	total: number | null;
}

export function parseNdlResponse(text: string): NdlSearchResult {
	if (/<!DOCTYPE/i.test(text) || /<!ENTITY/i.test(text)) {
		throw new UpstreamFormatError("NDL response contains a DOCTYPE");
	}
	let document: unknown;
	try {
		document = parser.parse(text);
	} catch {
		throw new UpstreamFormatError("NDL returned invalid XML");
	}
	const rss = (document as Record<string, unknown> | null)?.rss;
	const channel = (rss as Record<string, unknown> | undefined)?.channel;
	if (typeof channel !== "object" || channel === null) {
		throw new UpstreamFormatError("NDL returned an unexpected body");
	}
	const record = channel as Record<string, unknown>;
	const rawItems = Array.isArray(record.item) ? record.item : [];
	const totalText = textOf(record["openSearch:totalResults"]);
	const total = /^[0-9]{1,9}$/.test(totalText) ? Number(totalText) : null;

	const items: ExternalBook[] = [];
	for (const raw of rawItems.slice(0, 100)) {
		if (typeof raw !== "object" || raw === null) continue;
		const item = raw as Record<string, unknown>;
		const title = sanitizeExternalText(
			textOf(item["dc:title"]) || textOf(item.title),
			LIMITS.bookTitleMax,
		);
		if (title.length === 0) continue;

		const creators = Array.isArray(item["dc:creator"]) ? item["dc:creator"].map(textOf) : [];
		const fallbackAuthor = creators.length === 0 ? textOf(item.author).split(/[,，]\s*/u) : [];

		let isbn13: string | null = null;
		const identifiers = Array.isArray(item["dc:identifier"]) ? item["dc:identifier"] : [];
		for (const identifier of identifiers) {
			if (!/ISBN/i.test(attributeOf(identifier, "xsi:type"))) continue;
			isbn13 = normalizeExternalIsbn(textOf(identifier));
			if (isbn13 !== null) break;
		}

		items.push({
			isbn13,
			title,
			authors: normalizeAuthors(creators.length > 0 ? creators : fallbackAuthor),
			publisher: sanitizeExternalText(textOf(item["dc:publisher"]), 100),
			publishedOn: normalizePublishedOn(textOf(item["dcterms:issued"]) || textOf(item["dc:date"])),
			// NDL の書影 API（JPRO 提供）は条件未確認のため使わない（architecture.md 9章）
			coverUrl: "",
		});
	}
	return { items, total };
}
