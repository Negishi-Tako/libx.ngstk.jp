import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import "../test/harness";
import { BookFigure } from "./BookFigure";
import { ShareButton } from "./ShareButton";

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

describe("BookFigure", () => {
	it("書影が無い本は、題名と著者の入った背表紙で描く", () => {
		const { container } = render(<BookFigure title="手入力の本" authors={["著者 一郎"]} />);
		expect(container.querySelector("img")).toBeNull();
		const spine = container.querySelector(".book--spine");
		expect(spine?.textContent).toContain("手入力の本");
		expect(spine?.className).toMatch(/spine--tone-\d spine--w-\d spine--h-\d/);
	});

	it("許可ホストの書影は、リファラを送らない img で描く", () => {
		const { container } = render(
			<BookFigure title="本" authors={[]} coverUrl="https://cover.openbd.jp/9784000000000.jpg" />,
		);
		const image = container.querySelector("img");
		expect(image?.getAttribute("src")).toBe("https://cover.openbd.jp/9784000000000.jpg");
		expect(image?.getAttribute("referrerpolicy")).toBe("no-referrer");
	});

	it("許可していないホストの書影 URL は使わず、背表紙にする", () => {
		const { container } = render(
			<BookFigure title="本" authors={[]} coverUrl="https://evil.example/x.jpg" />,
		);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector(".book--spine")).not.toBeNull();
	});

	it("書影の読み込みに失敗したら、背表紙に切り替える", () => {
		const { container } = render(
			<BookFigure title="本" authors={[]} coverUrl="https://cover.openbd.jp/missing.jpg" />,
		);
		const image = container.querySelector("img");
		if (!image) throw new Error("img がありません");
		fireEvent.error(image);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector(".book--spine")).not.toBeNull();
	});

	it("題名に HTML を入れても、文字として表示される", () => {
		const { container } = render(
			<BookFigure
				title={'<img src=x onerror="alert(1)">'}
				authors={["<script>alert(1)</script>"]}
			/>,
		);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector("script")).toBeNull();
		expect(container.textContent).toContain("<img src=x");
	});
});
