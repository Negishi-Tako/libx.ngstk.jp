/**
 * 時刻の取得はここを通す。DB に入れるタイムスタンプは RFC 3339 UTC の固定長
 * （`YYYY-MM-DDTHH:mm:ss.sssZ`）で、文字列のまま大小比較できる。
 */
export function now(): Date {
	return new Date();
}

export function toIso(date: Date): string {
	return date.toISOString();
}

export function nowIso(): string {
	return toIso(now());
}

export function addSeconds(date: Date, seconds: number): Date {
	return new Date(date.getTime() + seconds * 1000);
}

/** 日次カウンタの窓（UTC の YYYY-MM-DD）。 */
export function utcDate(date: Date): string {
	return toIso(date).slice(0, 10);
}
