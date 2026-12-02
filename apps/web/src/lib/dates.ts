/** 端末の現地時間での今日（YYYY-MM-DD）。開始日・読了日の既定値に使う。 */
export function todayLocal(now: Date = new Date()): string {
	const year = String(now.getFullYear()).padStart(4, "0");
	const month = String(now.getMonth() + 1).padStart(2, "0");
	const day = String(now.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

/** `2026-11-30` → `2026年11月30日`。形が違えばそのまま返す。 */
export function formatDate(value: string | undefined | null): string {
	if (!value) return "";
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return value;
	return `${Number(match[1])}年${Number(match[2])}月${Number(match[3])}日`;
}

/** `2026-11-30` → `2026.11.30`（狭い場所用の短い形）。形が違えばそのまま返す。 */
export function formatDateShort(value: string | undefined | null): string {
	if (!value) return "";
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	return match ? `${match[1]}.${match[2]}.${match[3]}` : value;
}

/** `YYYY-MM-DD` の年（本棚の年ごとの見出し用）。 */
export function yearOf(value: string | undefined): string | undefined {
	return value ? /^(\d{4})-/.exec(value)?.[1] : undefined;
}

const dateTimeFormat = new Intl.DateTimeFormat("ja-JP", {
	year: "numeric",
	month: "numeric",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
});

/** RFC 3339 のタイムスタンプを、端末の現地時間で表示する。 */
export function formatTimestamp(value: string | null | undefined): string {
	if (!value) return "";
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? "" : dateTimeFormat.format(date);
}
