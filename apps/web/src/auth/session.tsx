import type { MeResponse } from "@libx/shared";
import type { ReactNode } from "react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { call, isApiError, onApiError } from "../api/call";
import { useApi } from "../app/services";

export type SessionState =
	| { status: "loading" }
	| { status: "anonymous" }
	| { status: "authenticated"; me: MeResponse }
	/** サーバーに届かない・サーバーのエラーなどで、ログイン状態を確かめられなかった */
	| { status: "unavailable"; error: unknown };

interface SessionValue {
	state: SessionState;
	/** `GET /me` を取り直す（ログイン・設定変更・記録の増減の後）。 */
	refresh: () => Promise<SessionState>;
	/** ログアウト・アカウント削除の後に呼ぶ。 */
	clear: () => void;
}

const SessionContext = createContext<SessionValue | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
	const v1 = useApi();
	const [state, setState] = useState<SessionState>({ status: "loading" });
	const latest = useRef(0);

	const refresh = useCallback(async (): Promise<SessionState> => {
		const ticket = ++latest.current;
		let next: SessionState;
		try {
			next = { status: "authenticated", me: await call(v1.me.$get()) };
		} catch (error) {
			next = isApiError(error, "unauthenticated")
				? { status: "anonymous" }
				: { status: "unavailable", error };
		}
		// 後から始めた取得の結果を、先に始めた取得の結果で上書きしない
		if (ticket === latest.current) setState(next);
		return next;
	}, [v1]);

	const clear = useCallback(() => {
		latest.current += 1;
		setState({ status: "anonymous" });
	}, []);

	useEffect(() => {
		void refresh();
	}, [refresh]);

	// どの API でも 401 unauthenticated が返ったら、セッションが切れたものとして扱う
	useEffect(
		() =>
			onApiError((error) => {
				if (error.code === "unauthenticated") clear();
			}),
		[clear],
	);

	const value = useMemo(() => ({ state, refresh, clear }), [state, refresh, clear]);
	return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
	const value = useContext(SessionContext);
	if (!value) throw new Error("SessionProvider の外で使われています");
	return value;
}

/** ログイン済みの画面の中でだけ使う（RequireAuth の内側）。 */
export function useMe(): MeResponse {
	const { state } = useSession();
	if (state.status !== "authenticated") throw new Error("ログインしていません");
	return state.me;
}
