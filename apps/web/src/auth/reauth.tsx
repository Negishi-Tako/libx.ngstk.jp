import type { ReactNode } from "react";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { call, isApiError } from "../api/call";
import { useApi, useServices } from "../app/services";
import { Dialog } from "../components/Dialog";
import { Button, ErrorNotice } from "../components/ui";
import { useAction } from "../lib/hooks";

/** 再認証のダイアログを閉じて、操作を取りやめたことを表す。 */
export class ReauthCancelledError extends Error {
	constructor() {
		super("reauth cancelled");
		this.name = "ReauthCancelledError";
	}
}

type WithReauth = <T>(action: () => Promise<T>) => Promise<T>;

const ReauthContext = createContext<WithReauth | null>(null);

interface Pending {
	resolve: () => void;
	reject: (error: unknown) => void;
}

/**
 * 「要(再)」の操作（パスキーの削除、復旧コードの再発行、アカウント削除）を包む。
 *
 * まず操作を実行し、サーバーが `403 reauth_required` を返したら再認証のダイアログを出す。
 * 利用者がパスキーで本人確認を済ませたら、同じ操作をもう一度実行する。
 * 10分以内に認証していれば、ダイアログは出ない。
 */
export function ReauthProvider({ children }: { children: ReactNode }) {
	const v1 = useApi();
	const { passkeys } = useServices();
	const pending = useRef<Pending | null>(null);
	const [open, setOpen] = useState(false);

	const withReauth = useCallback<WithReauth>(async (action) => {
		try {
			return await action();
		} catch (error) {
			if (!isApiError(error, "reauth_required")) throw error;
		}
		await new Promise<void>((resolve, reject) => {
			pending.current?.reject(new ReauthCancelledError());
			pending.current = { resolve, reject };
			setOpen(true);
		});
		return action();
	}, []);

	const confirm = useAction(async () => {
		const options = await call(v1.auth.reauth.options.$post({ json: {} }));
		const response = await passkeys.get(options);
		await call(v1.auth.reauth.verify.$post({ json: { response } }));
		setOpen(false);
		pending.current?.resolve();
		pending.current = null;
	});

	const cancel = () => {
		setOpen(false);
		confirm.clearError();
		pending.current?.reject(new ReauthCancelledError());
		pending.current = null;
	};

	const value = useMemo(() => withReauth, [withReauth]);
	return (
		<ReauthContext.Provider value={value}>
			{children}
			<Dialog
				open={open}
				title="本人確認"
				onClose={cancel}
				description={
					<p>
						この操作を続けるには、パスキーでもう一度本人確認をしてください。確認は10分間有効です。
					</p>
				}
			>
				<ErrorNotice error={confirm.error} />
				<div className="dialog__actions">
					<Button onClick={cancel}>やめる</Button>
					<Button variant="primary" pending={confirm.pending} onClick={() => void confirm.run()}>
						パスキーで確認する
					</Button>
				</div>
			</Dialog>
		</ReauthContext.Provider>
	);
}

export function useReauth(): WithReauth {
	const value = useContext(ReauthContext);
	if (!value) throw new Error("ReauthProvider の外で使われています");
	return value;
}
