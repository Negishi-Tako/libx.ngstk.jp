import type { SessionItem } from "@libx/shared";
import { call } from "../../api/call";
import { useApi } from "../../app/services";
import { Button, ErrorNotice, Loading, Section } from "../../components/ui";
import { formatTimestamp } from "../../lib/dates";
import { useAction, useLoad } from "../../lib/hooks";

function SessionRow({ session, onRevoked }: { session: SessionItem; onRevoked: () => void }) {
	const v1 = useApi();
	const revoke = useAction(async () => {
		await call(v1.me.sessions[":id"].$delete({ param: { id: session.id } }));
		onRevoked();
	});
	const name = session.user_agent_summary === "" ? "不明な端末" : session.user_agent_summary;
	return (
		<li className="row row--item">
			<div className="row__value">
				<p className="user-text">
					{name}
					{session.current ? <span className="tag">この端末</span> : null}
				</p>
				<p className="row__meta">
					{session.auth_method === "passkey" ? "パスキーでログイン" : "復旧コードでログイン"}
					{` ・ ${formatTimestamp(session.created_at)} ・ 最後の利用 ${formatTimestamp(session.last_seen_at)}`}
				</p>
			</div>
			<div className="row__actions">
				{session.current ? null : (
					<Button
						small
						pending={revoke.pending}
						onClick={() => void revoke.run()}
						aria-label={`${name}（${formatTimestamp(session.created_at)}）をログアウトさせる`}
					>
						ログアウトさせる
					</Button>
				)}
			</div>
			{revoke.error ? (
				<div className="row__panel">
					<ErrorNotice error={revoke.error} />
				</div>
			) : null}
		</li>
	);
}

export function SessionsSection() {
	const v1 = useApi();
	const sessions = useLoad(() => call(v1.me.sessions.$get()), "sessions");
	const revokeOthers = useAction(async () => {
		await call(v1.me.sessions.$delete());
		sessions.reload();
	});
	const items = sessions.state.status === "ready" ? sessions.state.data.items : [];

	return (
		<Section title="ログイン中の端末" id="sessions">
			{sessions.state.status === "loading" ? <Loading /> : null}
			{sessions.state.status === "error" ? <ErrorNotice error={sessions.state.error} /> : null}
			{sessions.state.status === "ready" ? (
				<ul className="rows" aria-label="ログイン中の端末">
					{items.map((session) => (
						<SessionRow key={session.id} session={session} onRevoked={sessions.reload} />
					))}
				</ul>
			) : null}
			<ErrorNotice error={revokeOthers.error} />
			{items.some((session) => !session.current) ? (
				<div className="button-row">
					<Button pending={revokeOthers.pending} onClick={() => void revokeOthers.run()}>
						この端末以外をすべてログアウトさせる
					</Button>
				</div>
			) : null}
		</Section>
	);
}
