import type { ExportResponse } from "@libx/shared";
import { exportResponseSchema } from "@libx/shared";
import type { Db } from "../db/client";
import { loadExportData } from "../repo/account";

/**
 * エクスポート（api.md 4.2 V10）。本人が入力した値と表示用の値だけを入れる。
 * ハッシュ、公開鍵、credential ID、トークン、内部 ID は含めない。
 * 出力は `.strict()` のスキーマで検証する（列を足したときに意図せず漏れないように）。
 */
export async function buildExport(
	db: Db,
	userId: string,
	nowIso: string,
): Promise<ExportResponse | null> {
	const data = await loadExportData(db, userId);
	if (data.user === null) return null;
	const { user } = data;
	return exportResponseSchema.parse({
		exported_at: nowIso,
		user: {
			username: user.username,
			display_name: user.displayName,
			profile_visibility: user.profileVisibility,
			terms_version: user.termsVersion,
			terms_agreed_at: user.termsAgreedAt,
			created_at: user.createdAt,
		},
		passkeys: data.passkeys.map((passkey) => ({
			label: passkey.label,
			created_at: passkey.createdAt,
			last_used_at: passkey.lastUsedAt,
		})),
		readings: data.readings.map(({ reading, book }) => ({
			book: {
				...(book.isbn13 !== null ? { isbn13: book.isbn13 } : {}),
				title: book.title,
				authors: book.authors,
				publisher: book.publisher,
				published_on: book.publishedOn,
				source: book.source,
			},
			status: reading.status,
			visibility: reading.visibility,
			...(reading.startedOn !== null ? { started_on: reading.startedOn } : {}),
			...(reading.finishedOn !== null ? { finished_on: reading.finishedOn } : {}),
			created_at: reading.createdAt,
			updated_at: reading.updatedAt,
		})),
		manual_books: data.manualBooks.map((book) => ({
			title: book.title,
			authors: book.authors,
			created_at: book.createdAt,
		})),
	} satisfies ExportResponse);
}
