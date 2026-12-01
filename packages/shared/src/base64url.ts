/** base64url（パディングなし）。ブラウザ・workerd・Node のどれでも動く実装。 */

export const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

export function bytesToBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

/** 不正な入力は null。 */
export function base64UrlToBytes(value: string): Uint8Array | null {
	if (typeof value !== "string" || !BASE64URL_PATTERN.test(value) || value.length % 4 === 1) {
		return null;
	}
	const padded = value.replaceAll("-", "+").replaceAll("_", "/");
	try {
		const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
		const bytes = new Uint8Array(binary.length);
		for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
		return bytes;
	} catch {
		return null;
	}
}

export function textToBase64Url(text: string): string {
	return bytesToBase64Url(new TextEncoder().encode(text));
}

/** UTF-8 として不正な場合も null。 */
export function base64UrlToText(value: string): string | null {
	const bytes = base64UrlToBytes(value);
	if (!bytes) return null;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return null;
	}
}
