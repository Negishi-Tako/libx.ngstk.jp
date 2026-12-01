import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";

/**
 * モーダルダイアログ（ネイティブの `<dialog>`。フォーカスの閉じ込めと Esc はブラウザが行う）。
 * `open` の間だけ中身を描画する。
 */
export function Dialog({
	open,
	title,
	onClose,
	children,
}: {
	open: boolean;
	title: string;
	onClose: () => void;
	children: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const titleId = useId();

	useEffect(() => {
		const dialog = ref.current;
		if (!dialog) return;
		if (open && !dialog.open) {
			if (typeof dialog.showModal === "function") dialog.showModal();
			else dialog.setAttribute("open", "");
		} else if (!open && dialog.open) {
			if (typeof dialog.close === "function") dialog.close();
			else dialog.removeAttribute("open");
		}
	}, [open]);

	return (
		<dialog
			ref={ref}
			className="dialog"
			aria-labelledby={titleId}
			onCancel={(event) => {
				event.preventDefault();
				onClose();
			}}
			onClose={() => {
				if (open) onClose();
			}}
		>
			{open ? (
				<div className="dialog__body">
					<h2 className="dialog__title" id={titleId}>
						{title}
					</h2>
					{children}
				</div>
			) : null}
		</dialog>
	);
}
