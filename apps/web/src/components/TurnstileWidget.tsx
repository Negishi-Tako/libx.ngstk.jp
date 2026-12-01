import { useEffect, useRef, useState } from "react";
import { useServices } from "../app/services";
import { Button, Notice } from "./ui";

/** Turnstile に設定するアクション。サーバーは siteverify の `action` をこの値と照合する。 */
export const TURNSTILE_ACTION = "register";

/**
 * Turnstile のウィジェット（登録のときだけ使う）。トークンが得られたら `onToken` に渡し、
 * 期限切れ・エラーのときは null を渡す。
 */
export function TurnstileWidget({
	siteKey,
	onToken,
}: {
	siteKey: string;
	onToken: (token: string | null) => void;
}) {
	const { loadTurnstile } = useServices();
	const container = useRef<HTMLDivElement>(null);
	const onTokenRef = useRef(onToken);
	onTokenRef.current = onToken;
	const [failed, setFailed] = useState(false);
	const [attempt, setAttempt] = useState(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: attempt が変わったら読み込み直す
	useEffect(() => {
		let cancelled = false;
		let cleanup: (() => void) | undefined;
		setFailed(false);
		loadTurnstile().then(
			(turnstile) => {
				if (cancelled || !container.current) return;
				const widgetId = turnstile.render(container.current, {
					sitekey: siteKey,
					action: TURNSTILE_ACTION,
					language: "ja",
					callback: (token) => onTokenRef.current(token),
					"expired-callback": () => onTokenRef.current(null),
					"error-callback": () => {
						onTokenRef.current(null);
						setFailed(true);
					},
				});
				if (widgetId) cleanup = () => turnstile.remove(widgetId);
			},
			() => {
				if (!cancelled) setFailed(true);
			},
		);
		return () => {
			cancelled = true;
			cleanup?.();
			onTokenRef.current(null);
		};
	}, [loadTurnstile, siteKey, attempt]);

	return (
		<div className="turnstile">
			<div ref={container} className="turnstile__widget" />
			{failed ? (
				<Notice tone="error" role="alert">
					<p>
						自動登録を防ぐための確認を読み込めませんでした。通信状況や、コンテンツをブロックする拡張機能を確かめてください。
					</p>
					<Button small onClick={() => setAttempt((value) => value + 1)}>
						読み込み直す
					</Button>
				</Notice>
			) : null}
		</div>
	);
}
