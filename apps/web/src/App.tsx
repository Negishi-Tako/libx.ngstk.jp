import type { ReactNode } from "react";
import type { Services } from "./app/services";
import { defaultServices, ServicesProvider } from "./app/services";
import { ReauthProvider } from "./auth/reauth";
import { SessionProvider, useSession } from "./auth/session";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { Button, ErrorNotice, Loading, Notice, PageHeader } from "./components/ui";
import { useDocumentTitle } from "./lib/hooks";
import { AddBook } from "./pages/AddBook";
import { Landing } from "./pages/Landing";
import { Library } from "./pages/Library";
import { Login } from "./pages/Login";
import { PublicProfile } from "./pages/PublicProfile";
import { ReadingDetail } from "./pages/ReadingDetail";
import { Recovery } from "./pages/Recovery";
import { RecoveryPasskey } from "./pages/RecoveryPasskey";
import { Settings } from "./pages/Settings";
import { Signup } from "./pages/Signup";
import { Link, matchPath, Redirect, RouterProvider, useLocation } from "./router/router";

function NotFound() {
	useDocumentTitle("ページが見つかりません");
	return (
		<div className="page page--narrow">
			<PageHeader title="ページが見つかりません" />
			<p>URL が違っているか、ページが無くなっています。</p>
			<p>
				<Link to="/">トップへ戻る</Link>
			</p>
		</div>
	);
}

/**
 * ログインが要る画面を包む。
 * - 未ログイン: ログイン画面へ（戻り先をクエリ引数で渡す。受け取る側が検証する）
 * - 復旧コードでのログイン中: パスキーの追加画面だけを開ける
 */
function RequireAuth({
	children,
	allowRecovery = false,
}: {
	children: ReactNode;
	allowRecovery?: boolean;
}) {
	const { state, refresh } = useSession();
	const { pathname, search } = useLocation();

	if (state.status === "loading") return <Loading />;
	if (state.status === "unavailable") {
		return (
			<div className="page page--narrow">
				<PageHeader title="読み込めませんでした" />
				<ErrorNotice error={state.error} />
				<Button onClick={() => void refresh()}>もう一度試す</Button>
			</div>
		);
	}
	if (state.status === "anonymous") {
		return <Redirect to={`/login?next=${encodeURIComponent(`${pathname}${search}`)}`} />;
	}
	if (state.me.session_scope === "recovery" && !allowRecovery) {
		return <Redirect to="/recovery/passkey" />;
	}
	return <>{children}</>;
}

function Home() {
	const { state } = useSession();
	const location = useLocation();
	const notice = (location.state as { notice?: unknown } | null)?.notice;

	if (state.status === "loading") return <Loading />;
	if (state.status === "authenticated") {
		return (
			<RequireAuth>
				<Library />
			</RequireAuth>
		);
	}
	return (
		<>
			{notice === "account_deleted" ? (
				<Notice tone="success" role="status" title="アカウントを削除しました">
					<p>ご利用ありがとうございました。</p>
				</Notice>
			) : null}
			<Landing />
		</>
	);
}

function Routes() {
	const { pathname } = useLocation();
	let params: Record<string, string> | null;

	if (pathname === "/") return <Home />;
	if (matchPath("/login", pathname)) return <Login />;
	if (matchPath("/signup", pathname)) return <Signup />;
	if (matchPath("/recovery", pathname)) return <Recovery />;
	if (matchPath("/recovery/passkey", pathname)) {
		return (
			<RequireAuth allowRecovery>
				<RecoveryPasskey />
			</RequireAuth>
		);
	}
	if (matchPath("/add", pathname)) {
		return (
			<RequireAuth>
				<AddBook />
			</RequireAuth>
		);
	}
	params = matchPath("/settings/:area", pathname);
	if (params || matchPath("/settings", pathname)) {
		return (
			<RequireAuth>
				<Settings area={params?.area} />
			</RequireAuth>
		);
	}
	params = matchPath("/readings/:id", pathname);
	if (params?.id) {
		return (
			<RequireAuth>
				<ReadingDetail key={params.id} id={params.id} />
			</RequireAuth>
		);
	}
	params = matchPath("/users/:username", pathname);
	if (params?.username) return <PublicProfile key={params.username} username={params.username} />;
	return <NotFound />;
}

function RoutesWithBoundary() {
	const { pathname } = useLocation();
	return (
		<ErrorBoundary resetKey={pathname}>
			<Routes />
		</ErrorBoundary>
	);
}

export function App({ services = defaultServices }: { services?: Services }) {
	return (
		<ServicesProvider services={services}>
			<RouterProvider>
				<SessionProvider>
					<ReauthProvider>
						<Layout>
							<RoutesWithBoundary />
						</Layout>
					</ReauthProvider>
				</SessionProvider>
			</RouterProvider>
		</ServicesProvider>
	);
}
