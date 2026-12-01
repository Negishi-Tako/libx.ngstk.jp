import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { call, errorMessage, isApiError } from "../api/call";
import { useApi } from "../app/services";
import { useSession } from "../auth/session";
import { useAction } from "../lib/hooks";
import { Link, useConfirmLeave, useLocation, useNavigate } from "../router/router";
import { ExternalIcon } from "./icons";
import { Button, Notice } from "./ui";

function HeaderNav({ onLogoutError }: { onLogoutError: (error: unknown) => void }) {
	const { state, clear } = useSession();
	const v1 = useApi();
	const navigate = useNavigate();
	const confirmLeave = useConfirmLeave();
	const logout = useAction(async () => {
		if (!confirmLeave()) return;
		onLogoutError(null);
		try {
			await call(v1.auth.logout.$post());
		} catch (error) {
			// 401 は、すでにセッションが無い（ログアウト済みと同じ）。それ以外は失敗として伝える
			if (!isApiError(error, "unauthenticated")) {
				onLogoutError(error);
				return;
			}
		}
		clear();
		navigate("/", { force: true });
	});

	if (state.status === "authenticated") {
		const full = state.me.session_scope === "full";
		return (
			<nav className="site-nav" aria-label="メニュー">
				{full ? (
					<>
						<Link className="site-nav__link" to="/">
							本棚
						</Link>
						<Link className="site-nav__link" to="/add">
							本を追加
						</Link>
						<Link className="site-nav__link" to="/settings">
							設定
						</Link>
					</>
				) : null}
				<Button variant="quiet" small pending={logout.pending} onClick={() => void logout.run()}>
					ログアウト
				</Button>
			</nav>
		);
	}
	if (state.status === "loading") return null;
	return (
		<nav className="site-nav" aria-label="メニュー">
			<Link className="site-nav__link" to="/login">
				ログイン
			</Link>
			<Link className="site-nav__link site-nav__link--strong" to="/signup">
				登録する
			</Link>
		</nav>
	);
}

export function Footer() {
	return (
		<footer className="site-footer">
			<div className="site-footer__inner">
				{/* 規約とポリシーは静的 HTML（JavaScript なしで読める）なので、ページごと読み込む */}
				<ul className="site-footer__links">
					<li>
						<a href="/terms">利用規約</a>
					</li>
					<li>
						<a href="/privacy">プライバシーポリシー</a>
					</li>
				</ul>
				<p className="site-footer__credit">
					書誌情報の検索に
					<a href="https://ndlsearch.ndl.go.jp/" target="_blank" rel="noopener noreferrer">
						国立国会図書館サーチ
						<ExternalIcon />
					</a>
					の API を、書誌情報と書影の取得に
					<a href="https://openbd.jp/" target="_blank" rel="noopener noreferrer">
						openBD
						<ExternalIcon />
					</a>
					を利用しています。
				</p>
			</div>
		</footer>
	);
}

export function Layout({ children }: { children: ReactNode }) {
	const { pathname } = useLocation();
	const main = useRef<HTMLElement>(null);
	const first = useRef(true);
	const [logoutError, setLogoutError] = useState<unknown>(null);

	// 画面が切り替わったら、キーボードと読み上げの位置を本文の先頭に移す
	// biome-ignore lint/correctness/useExhaustiveDependencies: pathname が変わったときに動かす
	useEffect(() => {
		if (first.current) {
			first.current = false;
			return;
		}
		main.current?.focus({ preventScroll: true });
	}, [pathname]);

	return (
		<div className="site">
			<a className="skip-link" href="#main">
				本文へ移動
			</a>
			<header className="site-header">
				<div className="site-header__inner">
					<Link className="site-logo" to="/" aria-label="libx トップ">
						<span className="site-logo__mark" aria-hidden="true" />
						libx
					</Link>
					<HeaderNav onLogoutError={setLogoutError} />
				</div>
			</header>
			{logoutError ? (
				<div className="site-alert">
					<Notice tone="error" role="alert" title="ログアウトできませんでした">
						<p>
							{errorMessage(logoutError)}
							。この端末はまだログインしたままです。共用の端末では、ログアウトできたことを確かめてから離れてください。
						</p>
					</Notice>
				</div>
			) : null}
			<main className="site-main" id="main" tabIndex={-1} ref={main}>
				{children}
			</main>
			<Footer />
		</div>
	);
}
