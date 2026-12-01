import type { PublicReading, PublicUser } from "@libx/shared";
import { checkUsername, publicReadingSchema, publicUserSchema, safeCoverUrl } from "@libx/shared";
import type { PublicProfile, PublicReadingRow } from "./publicQueries";

/**
 * 公開系の出力の組み立て。応答は専用のスキーマ（`.strict()`）で検証してから返す（api.md 4.2 V4）。
 * 内部 ID、visibility、作成・更新時刻、非公開記録を含む件数を出さない。
 */

/**
 * パスの `{username}` を、DB に問い合わせる値にする。規則に合わない名前は存在しえないので null
 * （呼び出し側は、非公開・不存在と同じ 404 を返す）。
 */
export function normalizePublicUsername(raw: string): string | null {
	const check = checkUsername(raw);
	return check.ok ? check.username : null;
}

export function toPublicUser(profile: PublicProfile): PublicUser {
	return publicUserSchema.parse({
		username: profile.username,
		display_name: profile.displayName,
		counts: { reading: profile.readingCount, finished: profile.finishedCount },
	} satisfies PublicUser);
}

export function toPublicReading(
	row: PublicReadingRow,
	coverHosts: readonly string[],
): PublicReading {
	// 書影 URL は出力の直前にも検証する（許可リスト外のものは出さない）
	const coverUrl = safeCoverUrl(row.coverUrl, coverHosts);
	return publicReadingSchema.parse({
		book: {
			title: row.title,
			authors: row.authors,
			publisher: row.publisher,
			...(row.isbn13 !== null ? { isbn13: row.isbn13 } : {}),
			...(coverUrl !== undefined ? { cover_url: coverUrl } : {}),
		},
		status: row.status,
		...(row.startedOn !== null ? { started_on: row.startedOn } : {}),
		...(row.finishedOn !== null ? { finished_on: row.finishedOn } : {}),
	} satisfies PublicReading);
}
