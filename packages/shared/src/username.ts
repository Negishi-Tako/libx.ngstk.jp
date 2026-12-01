/** ユーザーネームの規則と予約語（api.md 3.1）。 */

export const USERNAME_PATTERN = /^[a-z0-9][a-z0-9_]{2,19}$/;
export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 20;

/** 予約語（完全一致で拒否）。api.md 3.1 の一覧と一致させる（テストで固定）。 */
export const RESERVED_USERNAMES: ReadonlySet<string> = new Set(
	`
admin administrator root system support help info contact official staff
security abuse moderator owner noreply postmaster webmaster hostmaster
libx api auth login logout signin signout signup register account accounts
settings me user users u profile public private embed embeds widget oembed
assets static cdn img images css js fonts favicon robots sitemap manifest
healthz readyz status terms privacy legal about docs blog news feed rss atom
book books reading readings library shelf search explore new edit delete
null undefined true false anonymous everyone all none www mail ftp test
twitter x
`
		.trim()
		.split(/\s+/),
);

export type UsernameRejection = "invalid" | "reserved";

export type UsernameCheck =
	| { ok: true; username: string }
	| { ok: false; reason: UsernameRejection };

/**
 * 入力されたユーザーネームを正規化（小文字化）して検証する。
 * ASCII 以外は小文字化の前に拒否する（小文字化で ASCII に化ける文字を通さないため）。
 * 一意性（使用中・削除済み）はここでは見ない。サーバーが DB で判定する。
 */
export function checkUsername(raw: string): UsernameCheck {
	if (typeof raw !== "string" || !/^[A-Za-z0-9_]+$/.test(raw)) {
		return { ok: false, reason: "invalid" };
	}
	const username = raw.toLowerCase();
	if (!USERNAME_PATTERN.test(username)) return { ok: false, reason: "invalid" };
	if (/^[0-9]+$/.test(username)) return { ok: false, reason: "invalid" };
	if (RESERVED_USERNAMES.has(username)) return { ok: false, reason: "reserved" };
	return { ok: true, username };
}
