/** アイコンはコンポーネントとしてインライン化する（/assets/ に SVG ファイルを置かない）。装飾なので読み上げない。 */

interface IconProps {
	className?: string;
}

function Svg({ className, children }: IconProps & { children: React.ReactNode }) {
	return (
		<svg
			className={className ? `icon ${className}` : "icon"}
			viewBox="0 0 24 24"
			width="1em"
			height="1em"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			{children}
		</svg>
	);
}

export function LockIcon(props: IconProps) {
	return (
		<Svg {...props}>
			<rect x="5" y="11" width="14" height="9" rx="2" />
			<path d="M8 11V8a4 4 0 0 1 8 0v3" />
		</Svg>
	);
}

export function PlusIcon(props: IconProps) {
	return (
		<Svg {...props}>
			<path d="M12 5v14M5 12h14" />
		</Svg>
	);
}

export function ExternalIcon(props: IconProps) {
	return (
		<Svg {...props}>
			<path d="M14 5h5v5M19 5l-8 8M11 7H6a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-5" />
		</Svg>
	);
}

export function BooksIcon(props: IconProps) {
	return (
		<Svg {...props}>
			<path d="M5 4h3v16H5zM10 4h3v16h-3zM15.5 6.2l2.9-.8 3.6 13.5-2.9.8z" />
		</Svg>
	);
}

export function KeyIcon(props: IconProps) {
	return (
		<Svg {...props}>
			<circle cx="8" cy="15" r="4" />
			<path d="M11 12l8-8M16 7l2 2M14 9l2 2" />
		</Svg>
	);
}
