import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "../test/harness";
import { BookCover, BookSpine } from "./BookFigure";
import { ShareButton } from "./ShareButton";
import { Shelf } from "./Shelf";

describe("ShareButton（X 共有ボタンの出し分け）", () => {
	const base = { kind: "finished" as const, bookTitle: "檸檬", username: "test_reader" };

	it("記録が公開・図書館が公開: 図書館の URL つきのリンクを出す", () => {
		render(<ShareButton {...base} profileVisibility="public" readingVisibility="public" />);
		const link = screen.getByRole("link", { name: /X に投稿/ });
		const url = new URL(link.getAttribute("href") ?? "");
		expect(url.origin + url.pathname).toBe("https://x.com/intent/tweet");
		expect(url.searchParams.get("text")).toBe("『檸檬』を読み終わりました #libx");
		expect(url.searchParams.get("url")).toBe("https://libx.ngstk.jp/users/test_reader");
		expect(link.getAttribute("target")).toBe("_blank");
		expect(link.getAttribute("rel")).toBe("noopener noreferrer");
	});

	it("記録が公開・図書館が非公開: URL なしのリンクを出す", () => {
		render(
			<ShareButton
				{...base}
				kind="started"
				profileVisibility="private"
				readingVisibility="public"
			/>,
		);
		const url = new URL(screen.getByRole("link", { name: /X に投稿/ }).getAttribute("href") ?? "");
		expect(url.searchParams.get("text")).toBe("『檸檬』を読み始めました #libx");
		expect(url.searchParams.has("url")).toBe(false);
		expect(screen.getByText(/URL は付きません/)).toBeDefined();
	});

	it("記録が非公開: 図書館が公開でもボタンを出さない", () => {
		const { container } = render(
			<ShareButton {...base} profileVisibility="public" readingVisibility="private" />,
		);
		expect(screen.queryByRole("link")).toBeNull();
		expect(container.textContent).toBe("");
	});
});

describe("BookCover（表紙）", () => {
	it("書影が無い本は、同じ枠に題名と著者を載せた面を出す。色は出版社ごと、ISBN が無ければ無地", () => {
		const { container, rerender } = render(
			<BookCover title="手入力の本" authors={["著者 一郎"]} />,
		);
		expect(container.querySelector("img")).toBeNull();
		const plain = container.querySelector(".cover--plain");
		expect(plain?.textContent).toContain("手入力の本");
		expect(plain?.className).not.toMatch(/tone-\d/);

		rerender(<BookCover title="岩波の本" authors={[]} isbn13="9784003101018" />);
		const toned = container.querySelector(".cover--plain");
		expect(toned?.className).toMatch(/tone-\d/);
	});

	it("許可ホストの書影は、リファラを送らない img で描く", () => {
		const { container } = render(
			<BookCover title="本" authors={[]} coverUrl="https://cover.openbd.jp/9784000000000.jpg" />,
		);
		const image = container.querySelector("img");
		expect(image?.getAttribute("src")).toBe("https://cover.openbd.jp/9784000000000.jpg");
		expect(image?.getAttribute("referrerpolicy")).toBe("no-referrer");
	});

	it("許可していないホストの書影 URL は使わない", () => {
		const { container } = render(
			<BookCover title="本" authors={[]} coverUrl="https://evil.example/x.jpg" />,
		);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector(".cover--plain")).not.toBeNull();
	});

	it("書影の読み込みに失敗したら、書影の無い本と同じ面に切り替える", () => {
		const { container } = render(
			<BookCover title="本" authors={[]} coverUrl="https://cover.openbd.jp/missing.jpg" />,
		);
		const image = container.querySelector("img");
		if (!image) throw new Error("img がありません");
		fireEvent.error(image);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector(".cover--plain")).not.toBeNull();
	});

	it("題名に HTML を入れても、文字として表示される", () => {
		const { container } = render(
			<BookCover
				title={'<img src=x onerror="alert(1)">'}
				authors={["<script>alert(1)</script>"]}
			/>,
		);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(container.textContent).toContain("<img src=x");
	});
});

describe("BookSpine（背）", () => {
	it("同じ出版社の本は同じ色、ISBN の無い本は無地。厚さや高さを変えるクラスは付けない", () => {
		const { container } = render(
			<>
				<BookSpine title="坊っちゃん" authors={["夏目漱石"]} isbn13="9784003101018" />
				<BookSpine title="こころ" authors={["夏目漱石"]} isbn13="9784003101117" />
				<BookSpine title="手入力の本" authors={[]} />
			</>,
		);
		const [first, second, manual] = Array.from(container.querySelectorAll(".spine"));
		expect(first?.className).toMatch(/tone-\d/);
		expect(first?.className).toBe(second?.className);
		expect(manual?.className).toBe("spine");
	});

	it("長い和文の題名は省略し、欧文だけの題名は横倒しの1行にする", () => {
		const { container } = render(
			<>
				<BookSpine title="とても長い題名の本は背表紙の途中で省略される" authors={[]} />
				<BookSpine title="The Left Hand of Darkness" authors={["Ursula K. Le Guin"]} />
			</>,
		);
		const [japanese, latin] = Array.from(container.querySelectorAll(".spine"));
		expect(japanese?.querySelector(".spine__title")?.textContent).toBe(
			"とても長い題名の本は背表紙の途…",
		);
		expect(japanese?.className).not.toContain("spine--latin");
		expect(latin?.className).toContain("spine--latin");
		expect(latin?.querySelector(".spine__author")?.textContent).toBe("Ursul…");
	});
});

describe("Shelf（棚）", () => {
	it("フォーカスした本の題名と著者の全文を、棚の下に出す", () => {
		render(
			<Shelf
				label="棚"
				items={[
					{
						key: "a",
						title: "とても長い題名の本は背表紙の途中で省略される",
						authors: ["著者 一郎"],
						onSelect: () => {},
					},
				]}
			/>,
		);
		const book = screen.getByRole("button", {
			name: "とても長い題名の本は背表紙の途中で省略される（著者 一郎）",
		});
		fireEvent.focus(book);
		expect(
			screen.getByText("とても長い題名の本は背表紙の途中で省略される ／ 著者 一郎"),
		).toBeDefined();
		fireEvent.blur(book);
		expect(
			screen.queryByText("とても長い題名の本は背表紙の途中で省略される ／ 著者 一郎"),
		).toBeNull();
	});
});
