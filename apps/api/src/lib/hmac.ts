import { base64UrlToBytes, bytesToBase64Url } from "@libx/shared";

const encoder = new TextEncoder();

async function importKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		[usage],
	);
}

/** HMAC-SHA256 の base64url。 */
export async function hmacSha256Base64Url(secret: string, message: string): Promise<string> {
	const key = await importKey(secret, "sign");
	const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
	return bytesToBase64Url(new Uint8Array(signature));
}

/** 署名の検証。比較は `crypto.subtle.verify`（定数時間）で行う。 */
export async function verifyHmacSha256(
	secret: string,
	message: string,
	signatureBase64Url: string,
): Promise<boolean> {
	const signature = base64UrlToBytes(signatureBase64Url);
	if (signature === null || signature.length !== 32) return false;
	const key = await importKey(secret, "verify");
	return crypto.subtle.verify("HMAC", key, signature, encoder.encode(message));
}
