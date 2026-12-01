import type { Db } from "../db/client";
import { deleteUserData } from "../repo/account";

/**
 * アカウント削除。呼び出し側（routes/me.ts）が、再認証とユーザーネームの確認を済ませていること。
 * 削除後、そのユーザーのセッション行は CASCADE で消えているので、以前の Cookie は 401 になる。
 */
export async function deleteAccount(db: Db, user: { id: string; username: string }): Promise<void> {
	await deleteUserData(db, user);
}
