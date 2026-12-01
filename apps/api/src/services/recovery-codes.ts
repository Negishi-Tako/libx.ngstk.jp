import { LIMITS } from "@libx/shared";
import { sha256Base64Url } from "../lib/hash";
import { randomBytes } from "../lib/random";

/**
 * 復旧コード（architecture.md 7.4）。128ビットの乱数 × 8個。
 * 表示は16進32文字を4文字ごとに区切ったもの（例: 0f3a-9c41-...）。D1 には SHA-256 だけを入れる。
 */
const CODE_PATTERN = /^[0-9a-f]{32}$/;

export function formatRecoveryCode(bytes: Uint8Array): string {
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return hex.match(/.{4}/g)?.join("-") ?? hex;
}

/** 入力されたコードを正規化する（空白とハイフンを除き、小文字にする）。形が違えば null。 */
export function normalizeRecoveryCode(input: string): string | null {
	const compact = input.replace(/[\s-]/g, "").toLowerCase();
	return CODE_PATTERN.test(compact) ? compact : null;
}

export async function hashRecoveryCode(normalized: string): Promise<string> {
	return sha256Base64Url(`recovery-code:${normalized}`);
}

export async function generateRecoveryCodes(): Promise<{ codes: string[]; hashes: string[] }> {
	const codes: string[] = [];
	const hashes: string[] = [];
	for (let i = 0; i < LIMITS.recoveryCodeCount; i += 1) {
		const code = formatRecoveryCode(randomBytes(16));
		const normalized = normalizeRecoveryCode(code);
		if (normalized === null) throw new Error("generated an invalid recovery code");
		codes.push(code);
		hashes.push(await hashRecoveryCode(normalized));
	}
	return { codes, hashes };
}
