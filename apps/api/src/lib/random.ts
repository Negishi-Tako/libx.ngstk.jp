import { bytesToBase64Url } from "@libx/shared";

/** 乱数はここを通す（`Math.random()` は使わない。quality.md 3.1）。 */
export function randomBytes(length: number): Uint8Array {
	const bytes = new Uint8Array(length);
	crypto.getRandomValues(bytes);
	return bytes;
}

/** 乱数 `length` バイトの base64url。セッショントークン（32）、user handle（32）など。 */
export function randomToken(length: number): string {
	return bytesToBase64Url(randomBytes(length));
}

/** UUIDv7（先頭48ビットがミリ秒の時刻）。ID の採番に使う。 */
export function uuidv7(timestampMs: number = Date.now()): string {
	const bytes = randomBytes(16);
	const time = BigInt(timestampMs);
	for (let i = 0; i < 6; i += 1) {
		bytes[i] = Number((time >> BigInt(8 * (5 - i))) & 0xffn);
	}
	bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x70;
	bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
