import type { PasskeyItem } from "@libx/shared";
import { call } from "../api/call";
import { useApi, useServices } from "../app/services";

/** この端末の種類から、パスキーの名前の初期値を作る（利用者が書き換えられる）。 */
export function defaultPasskeyLabel(
	userAgent: string = globalThis.navigator?.userAgent ?? "",
): string {
	if (/iPhone/.test(userAgent)) return "iPhone";
	if (/iPad/.test(userAgent)) return "iPad";
	if (/Android/.test(userAgent)) return "Android";
	if (/Macintosh|Mac OS X/.test(userAgent)) return "Mac";
	if (/Windows/.test(userAgent)) return "Windows";
	if (/CrOS/.test(userAgent)) return "Chromebook";
	if (/Linux/.test(userAgent)) return "Linux";
	return "パスキー";
}

/** パスキーの追加（設定画面と、復旧コードでログインした後の画面で使う）。 */
export function useAddPasskey(): (label: string) => Promise<PasskeyItem> {
	const v1 = useApi();
	const { passkeys } = useServices();
	return async (label) => {
		const options = await call(v1.me.passkeys.options.$post({ json: {} }));
		const response = await passkeys.create(options);
		const result = await call(v1.me.passkeys.verify.$post({ json: { label, response } }));
		return result.passkey;
	};
}
