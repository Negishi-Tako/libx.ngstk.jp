import { bytesToBase64Url } from "@libx/shared";

/** SHA-256 の base64url。トークン・復旧コード・チャレンジは、この形でだけ D1 に保存する。 */
export async function sha256Base64Url(value: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
	return bytesToBase64Url(new Uint8Array(digest));
}
