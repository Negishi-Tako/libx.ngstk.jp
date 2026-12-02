import type { ReactNode } from "react";
import { useEffect, useId, useRef } from "react";

/**
 * モーダルダイアログ（ネイティブの `<dialog>`。フォーカスの閉じ込めと Esc はブラウザが行う）。
 * `open` の間だけ中身を描画する。
 *
 * `description` は、その操作の前に必ず伝える告知（元に戻せない、など）。`aria-describedby` で
 * ダイアログに結ぶので、開いたときにスクリーンリーダーが題名に続けて読み上げる
 * （開くとフォーカスは入力欄やボタンに移るため、結ばないと告知を聞かずに操作できてしまう）。
 */
export function Dialog({
	open,
	title,
	description,
	onClose,
	children,
}: {
	open: boolean;
	title: string;
	description?: ReactNode;
	onClose: () => void;
	children?: ReactNode;
}) {
	const ref = useRef<HTMLDialogElement>(null);
	const titleId = useId();
	const descriptionId = useId();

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
			aria-describedby={open && description ? descriptionId : undefined}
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
					{description ? (
						<div className="dialog__description" id={descriptionId}>
							{description}
						</div>
					) : null}
					{children}
				</div>
			) : null}
		</dialog>
	);
}
