import type {
	AuthenticationResponseJSON,
	PublicKeyCredentialCreationOptionsJSON,
	PublicKeyCredentialRequestOptionsJSON,
	RegistrationResponseJSON,
} from "@simplewebauthn/browser";
import {
	browserSupportsWebAuthn,
	startAuthentication,
	startRegistration,
} from "@simplewebauthn/browser";

/**
 * ブラウザの WebAuthn の呼び出し。画面はこのインターフェース越しに使う
 * （コンポーネントのテストでは差し替える）。
 */
export interface PasskeyClient {
	isSupported(): boolean;
	create(options: PublicKeyCredentialCreationOptionsJSON): Promise<RegistrationResponseJSON>;
	get(options: PublicKeyCredentialRequestOptionsJSON): Promise<AuthenticationResponseJSON>;
}

export const browserPasskeys: PasskeyClient = {
	isSupported: () => browserSupportsWebAuthn(),
	create: (optionsJSON) => startRegistration({ optionsJSON }),
	get: (optionsJSON) => startAuthentication({ optionsJSON }),
};

/** 認証器・ブラウザが返したエラーを、画面に出す文言にする。該当しなければ null。 */
export function passkeyErrorMessage(error: unknown): string | null {
	if (!(error instanceof Error)) return null;
	switch (error.name) {
		case "NotAllowedError":
		case "AbortError":
			return "パスキーの操作が完了しませんでした（キャンセルされたか、時間切れです）。もう一度お試しください";
		case "InvalidStateError":
			return "このデバイスのパスキーは、すでにこのアカウントに登録されています";
		case "NotSupportedError":
			return "このデバイスまたはブラウザは、パスキーに対応していません";
		case "SecurityError":
			return "このページではパスキーを利用できません";
		default:
			return null;
	}
}
