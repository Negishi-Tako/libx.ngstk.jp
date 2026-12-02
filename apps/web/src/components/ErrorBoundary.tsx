import type { ReactNode } from "react";
import { Component } from "react";
import { PageHeader } from "./ui";

interface Props {
	/** この値が変わったら、エラーの状態を解く（別の画面へ移ったとき）。 */
	resetKey: string;
	children: ReactNode;
}

interface State {
	failedKey: string | null;
}

/**
 * 描画中の例外で画面全体が白くならないようにする。
 * 例外の内容は画面に出さない（外部由来の値が混ざりうるため）。
 */
export class ErrorBoundary extends Component<Props, State> {
	override state: State = { failedKey: null };

	static getDerivedStateFromError(): Partial<State> {
		return { failedKey: "pending" };
	}

	static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
		if (state.failedKey === "pending") return { failedKey: props.resetKey };
		if (state.failedKey !== null && state.failedKey !== props.resetKey) return { failedKey: null };
		return null;
	}

	override render() {
		if (this.state.failedKey === null) return this.props.children;
		return (
			<div className="page page--narrow" role="alert">
				<PageHeader title="表示できませんでした" />
				<p>画面の表示中に問題が起きました。ページを読み込み直すか、トップへ戻ってください。</p>
				<p>
					<a href="/">トップへ戻る</a>
				</p>
			</div>
		);
	}
}
