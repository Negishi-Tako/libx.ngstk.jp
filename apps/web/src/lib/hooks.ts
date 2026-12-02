import type { RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export type LoadState<T> =
	| { status: "loading" }
	| { status: "ready"; data: T }
	| { status: "error"; error: unknown };

/**
 * 表示用のデータを読み込む。`key` が変わったら読み直す。
 * 古い読み込みの結果が、新しい読み込みの結果を上書きしないようにしている。
 */
export function useLoad<T>(
	load: () => Promise<T>,
	key: string,
): {
	state: LoadState<T>;
	reload: () => void;
	setData: (update: (current: T) => T) => void;
} {
	const [state, setState] = useState<LoadState<T>>({ status: "loading" });
	const [generation, setGeneration] = useState(0);
	const loadRef = useRef(load);
	loadRef.current = load;

	// biome-ignore lint/correctness/useExhaustiveDependencies: key と generation が変わったときだけ読み直す
	useEffect(() => {
		let cancelled = false;
		setState({ status: "loading" });
		loadRef.current().then(
			(data) => {
				if (!cancelled) setState({ status: "ready", data });
			},
			(error: unknown) => {
				if (!cancelled) setState({ status: "error", error });
			},
		);
		return () => {
			cancelled = true;
		};
	}, [key, generation]);

	const reload = useCallback(() => setGeneration((value) => value + 1), []);
	const setData = useCallback((update: (current: T) => T) => {
		setState((current) =>
			current.status === "ready" ? { status: "ready", data: update(current.data) } : current,
		);
	}, []);
	return { state, reload, setData };
}

/**
 * ボタンやフォームの送信で動かす非同期の操作。実行中の二重送信を防ぎ、エラーを保持する。
 * `run` は成功したら true を返す。
 */
export function useAction<A extends unknown[]>(
	action: (...args: A) => Promise<void>,
): {
	run: (...args: A) => Promise<boolean>;
	pending: boolean;
	error: unknown;
	clearError: () => void;
} {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const busy = useRef(false);
	const mounted = useRef(true);
	const actionRef = useRef(action);
	actionRef.current = action;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const run = useCallback(async (...args: A) => {
		if (busy.current) return false;
		busy.current = true;
		setPending(true);
		setError(null);
		try {
			await actionRef.current(...args);
			return true;
		} catch (caught) {
			if (mounted.current) setError(caught ?? new Error("unknown"));
			return false;
		} finally {
			busy.current = false;
			if (mounted.current) setPending(false);
		}
	}, []);

	const clearError = useCallback(() => setError(null), []);
	return { run, pending, error, clearError };
}

/** ページの題名（ブラウザのタブ）を設定する。 */
export function useDocumentTitle(title: string): void {
	useEffect(() => {
		document.title = title === "" ? "libx" : `${title} | libx`;
	}, [title]);
}

/**
 * 行の中の編集欄（「変更」で開き、保存・取りやめで閉じる）。
 * 閉じたときに、開くのに使ったボタンへフォーカスを戻す（編集欄ごと消えるので、
 * 戻さないとフォーカスがページから失われる）。
 */
export function useInlineEditor(): {
	editing: boolean;
	open: () => void;
	close: () => void;
	trigger: RefObject<HTMLButtonElement | null>;
} {
	const [editing, setEditing] = useState(false);
	const trigger = useRef<HTMLButtonElement>(null);
	const wasEditing = useRef(false);
	useEffect(() => {
		if (wasEditing.current && !editing) trigger.current?.focus();
		wasEditing.current = editing;
	}, [editing]);
	const open = useCallback(() => setEditing(true), []);
	const close = useCallback(() => setEditing(false), []);
	return { editing, open, close, trigger };
}
