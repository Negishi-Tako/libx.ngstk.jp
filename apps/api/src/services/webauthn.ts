import { base64UrlToBytes, bytesToBase64Url } from "@libx/shared";
import type {
	AuthenticationResponseJSON,
	RegistrationResponseJSON,
	WebAuthnCredential,
} from "@simplewebauthn/server";
import { verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { Bindings } from "../env";
import { log } from "../lib/log";

/**
 * WebAuthn の検証（architecture.md 7.2）。
 *
 * - RP ID と許可オリジンは設定値（vars）の固定値。リクエストの Host から導出しない
 * - `requireUserVerification` は既定値に任せず、呼び出し側が毎回明示する
 *   （登録とログインは false、再認証は true）
 * - 検証の失敗と例外は区別せず null を返す（呼び出し側は `401 authentication_failed`）
 */
type WebAuthnEnv = Pick<Bindings, "RP_ID" | "ALLOWED_ORIGIN">;

export interface VerifiedRegistration {
	credentialId: string;
	/** COSE 公開鍵の base64url */
	publicKey: string;
	counter: number;
	transports: string[];
	deviceType: "singleDevice" | "multiDevice";
	backedUp: boolean;
}

export async function verifyRegistration(
	env: WebAuthnEnv,
	input: {
		response: RegistrationResponseJSON;
		expectedChallenge: string;
		requireUserVerification: boolean;
	},
): Promise<VerifiedRegistration | null> {
	try {
		const result = await verifyRegistrationResponse({
			response: input.response,
			expectedChallenge: input.expectedChallenge,
			expectedOrigin: env.ALLOWED_ORIGIN,
			expectedRPID: env.RP_ID,
			requireUserVerification: input.requireUserVerification,
		});
		if (!result.verified || !result.registrationInfo) return null;
		const { credential, credentialDeviceType, credentialBackedUp } = result.registrationInfo;
		return {
			credentialId: credential.id,
			publicKey: bytesToBase64Url(credential.publicKey),
			counter: credential.counter,
			transports: (credential.transports ?? []).slice(0, 16),
			deviceType: credentialDeviceType,
			backedUp: credentialBackedUp,
		};
	} catch (error) {
		log.info("webauthn_registration_rejected", { reason: classifyRejection(error) });
		return null;
	}
}

export interface VerifiedAuthentication {
	newCounter: number;
	userVerified: boolean;
}

export async function verifyAuthentication(
	env: WebAuthnEnv,
	input: {
		response: AuthenticationResponseJSON;
		expectedChallenge: string;
		requireUserVerification: boolean;
		passkey: { credentialId: string; publicKey: string; counter: number; transports: string[] };
	},
): Promise<VerifiedAuthentication | null> {
	const publicKey = base64UrlToBytes(input.passkey.publicKey);
	if (publicKey === null) return null;
	try {
		const result = await verifyAuthenticationResponse({
			response: input.response,
			expectedChallenge: input.expectedChallenge,
			expectedOrigin: env.ALLOWED_ORIGIN,
			expectedRPID: env.RP_ID,
			requireUserVerification: input.requireUserVerification,
			credential: {
				id: input.passkey.credentialId,
				publicKey: publicKey as Uint8Array<ArrayBuffer>,
				counter: input.passkey.counter,
				transports: input.passkey.transports as NonNullable<WebAuthnCredential["transports"]>,
			},
		});
		if (!result.verified) return null;
		// requireUserVerification が true のときは、ライブラリの検証に加えて結果でも確かめる
		if (input.requireUserVerification && !result.authenticationInfo.userVerified) return null;
		return {
			newCounter: result.authenticationInfo.newCounter,
			userVerified: result.authenticationInfo.userVerified,
		};
	} catch (error) {
		log.info("webauthn_authentication_rejected", { reason: classifyRejection(error) });
		return null;
	}
}

/**
 * 検証失敗の理由を、固定の分類にする。ライブラリの例外メッセージは、期待したチャレンジや
 * 相手が送ってきたオリジンをそのまま含むので、ログには出さない。
 */
export function classifyRejection(error: unknown): string {
	const message = error instanceof Error ? error.message : "";
	if (/challenge/i.test(message)) return "challenge_mismatch";
	if (/origin/i.test(message)) return "origin_mismatch";
	if (/rp ?id/i.test(message)) return "rp_id_mismatch";
	if (/user verif|user could not be verified/i.test(message)) return "user_verification";
	if (/user (was )?not present|user presence/i.test(message)) return "user_presence";
	if (/counter/i.test(message)) return "counter";
	if (/type/i.test(message)) return "type_mismatch";
	return "other";
}
