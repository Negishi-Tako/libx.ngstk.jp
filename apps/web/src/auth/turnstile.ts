import { TURNSTILE_ORIGIN } from "@libx/shared";

/** Turnstile のウィジェット API のうち、使う部分だけ。 */
export interface TurnstileApi {
	render(
		container: HTMLElement,
		options: {
			sitekey: string;
			action: string;
			callback: (token: string) => void;
			"error-callback"?: () => void;
			"expired-callback"?: () => void;
			language?: string;
		},
	): string | undefined;
	remove(widgetId: string): void;
}

export type TurnstileLoader = () => Promise<TurnstileApi>;

/** CSP の script-src で許可しているのは、このオリジンのスクリプトだけ。 */
const SCRIPT_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;

let loading: Promise<TurnstileApi> | null = null;

function readGlobal(): TurnstileApi | undefined {
	return (window as unknown as { turnstile?: TurnstileApi }).turnstile;
}

/** Turnstile のスクリプトを1度だけ読み込む。 */
export const loadTurnstile: TurnstileLoader = () => {
	const existing = readGlobal();
	if (existing) return Promise.resolve(existing);
	if (!loading) {
		loading = new Promise<TurnstileApi>((resolve, reject) => {
			const script = document.createElement("script");
			script.src = SCRIPT_URL;
			script.async = true;
			script.addEventListener("load", () => {
				const loaded = readGlobal();
				if (loaded) resolve(loaded);
				else reject(new Error("turnstile unavailable"));
			});
			script.addEventListener("error", () => {
				script.remove();
				reject(new Error("turnstile failed to load"));
			});
			document.head.append(script);
		}).catch((error: unknown) => {
			// 次の試行で読み込み直せるようにする
			loading = null;
			throw error;
		});
	}
	return loading;
};
