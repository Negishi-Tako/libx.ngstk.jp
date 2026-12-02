import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from "react";
import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

/**
 * 最小のルーター（History API）。依存を増やさないために自前で持つ。
 * 画面は十数個で、入れ子のルートやデータローダーは要らない。
 */

export interface RouterLocation {
	pathname: string;
	search: string;
	/** `navigate(to, { state })` で渡した値（登録直後の案内など、1回きりの表示に使う）。 */
	state: unknown;
}

export interface NavigateOptions {
	replace?: boolean;
	state?: unknown;
	/** 離脱の確認（useLeaveGuard）を済ませた後の遷移。もう一度は尋ねない。 */
	force?: boolean;
}

interface RouterValue {
	location: RouterLocation;
	navigate: (to: string, options?: NavigateOptions) => void;
	/** 離脱の確認が要る画面なら利用者に尋ね、移動してよければ true を返す。 */
	confirmLeave: () => boolean;
	/** 離脱の確認を登録する。戻り値で解除する。 */
	addLeaveGuard: (message: string) => () => void;
}

const RouterContext = createContext<RouterValue | null>(null);

function readLocation(): RouterLocation {
	return {
		pathname: window.location.pathname,
		search: window.location.search,
		state: window.history.state as unknown,
	};
}

export function RouterProvider({ children }: { children: ReactNode }) {
	const [location, setLocation] = useState<RouterLocation>(readLocation);
	const guards = useRef(new Set<{ message: string }>());
	const current = useRef<RouterLocation>(location);
	current.current = location;

	const confirmLeave = useCallback(() => {
		const [guard] = guards.current;
		return guard === undefined || window.confirm(guard.message) === true;
	}, []);

	const addLeaveGuard = useCallback((message: string) => {
		const guard = { message };
		guards.current.add(guard);
		return () => {
			guards.current.delete(guard);
		};
	}, []);

	useEffect(() => {
		const onPopState = () => {
			const next = readLocation();
			const leaving = next.pathname !== current.current.pathname;
			if (leaving && !confirmLeave()) {
				// 「戻る」を取りやめたので、元の画面の URL に戻す
				const { pathname, search, state } = current.current;
				window.history.pushState(state, "", `${pathname}${search}`);
				return;
			}
			setLocation(next);
		};
		window.addEventListener("popstate", onPopState);
		return () => window.removeEventListener("popstate", onPopState);
	}, [confirmLeave]);

	const navigate = useCallback(
		(to: string, options: NavigateOptions = {}) => {
			if (!options.force && !confirmLeave()) return;
			const state = options.state ?? null;
			if (options.replace) window.history.replaceState(state, "", to);
			else window.history.pushState(state, "", to);
			setLocation(readLocation());
			if (!options.replace) window.scrollTo?.(0, 0);
		},
		[confirmLeave],
	);

	const value = useMemo(
		() => ({ location, navigate, confirmLeave, addLeaveGuard }),
		[location, navigate, confirmLeave, addLeaveGuard],
	);
	return <RouterContext.Provider value={value}>{children}</RouterContext.Provider>;
}

function useRouter(): RouterValue {
	const value = useContext(RouterContext);
	if (!value) throw new Error("RouterProvider の外で使われています");
	return value;
}

export function useLocation(): RouterLocation {
	return useRouter().location;
}

export function useNavigate(): RouterValue["navigate"] {
	return useRouter().navigate;
}

export function useConfirmLeave(): RouterValue["confirmLeave"] {
	return useRouter().confirmLeave;
}

/**
 * この画面を離れると失われるもの（1度しか表示しない復旧コードなど）があるあいだ、離れる前に確認する。
 * サイト内の移動・「戻る」は確認ダイアログ、再読み込み・タブを閉じる操作はブラウザの警告になる。
 */
export function useLeaveGuard(message: string, active = true): void {
	const { addLeaveGuard } = useRouter();
	useEffect(() => {
		if (!active) return;
		const remove = addLeaveGuard(message);
		const onBeforeUnload = (event: BeforeUnloadEvent) => {
			event.preventDefault();
		};
		window.addEventListener("beforeunload", onBeforeUnload);
		return () => {
			remove();
			window.removeEventListener("beforeunload", onBeforeUnload);
		};
	}, [addLeaveGuard, message, active]);
}

/**
 * `/users/:username` のようなパターンと照合する。合えばパラメータ（デコード済み）、合わなければ null。
 * 末尾のスラッシュは無視する。
 */
export function matchPath(pattern: string, pathname: string): Record<string, string> | null {
	const split = (value: string) => value.split("/").filter((part) => part !== "");
	const patternParts = split(pattern);
	const pathParts = split(pathname);
	if (patternParts.length !== pathParts.length) return null;
	const params: Record<string, string> = {};
	for (const [index, part] of patternParts.entries()) {
		const actual = pathParts[index] ?? "";
		if (part.startsWith(":")) {
			try {
				params[part.slice(1)] = decodeURIComponent(actual);
			} catch {
				return null;
			}
		} else if (part !== actual) {
			return null;
		}
	}
	return params;
}

type LinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
	/** サイト内のパス。コードに直接書いた値だけを渡す（外部由来の値は safeRedirectPath を通してから）。 */
	to: string;
	state?: unknown;
	replace?: boolean;
	/** 「いまの画面」として示すかを指定する（省略時は、パスが一致するとき）。 */
	current?: boolean;
};

/** SPA 内の遷移をする `<a>`。修飾キーつきのクリックや別タブで開く操作はブラウザに任せる。 */
export function Link({ to, state, replace, current, onClick, children, ...rest }: LinkProps) {
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const handleClick = (event: MouseEvent<HTMLAnchorElement>) => {
		onClick?.(event);
		if (
			event.defaultPrevented ||
			event.button !== 0 ||
			event.metaKey ||
			event.ctrlKey ||
			event.shiftKey ||
			event.altKey ||
			(rest.target !== undefined && rest.target !== "_self")
		) {
			return;
		}
		event.preventDefault();
		navigate(to, { state, ...(replace ? { replace } : {}) });
	};
	const isCurrent = current ?? to.split("?")[0] === pathname;
	return (
		<a href={to} onClick={handleClick} aria-current={isCurrent ? "page" : undefined} {...rest}>
			{children}
		</a>
	);
}

/** 描画されたら別のパスへ置き換える（未ログイン時の誘導など）。 */
export function Redirect({ to, state }: { to: string; state?: unknown }) {
	const navigate = useNavigate();
	useEffect(() => {
		navigate(to, { replace: true, state });
	}, [navigate, to, state]);
	return null;
}
