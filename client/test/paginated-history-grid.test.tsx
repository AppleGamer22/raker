import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import { PostType, ScrapeResponseSchema, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { PaginatedHistoryGrid } from "@/components/paginated-history-grid";
import type { PostOwnerRename } from "@/components/result";

vi.mock("@/routes/history", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/routes/history")>();
	return {
		...actual,
		HistoryCard: (props: { history: ScrapeResponse; onRenamed?: (rename: PostOwnerRename) => void }) => (
			<div data-testid="history-card">
				<span>
					{props.history.postOwner}:{props.history.post}
				</span>
				<button
					type="button"
					onClick={() =>
						props.onRenamed?.({
							type: props.history.postType,
							oldOwner: props.history.postOwner,
							newOwner: "renamed-owner",
							post: props.history.post,
							updateAll: false,
						})
					}
				>
					rename
				</button>
			</div>
		),
	};
});

function makeHistory(index: number): ScrapeResponse {
	return create(ScrapeResponseSchema, {
		postType: PostType.VSCO,
		postOwner: "alice",
		post: `post-${index}`,
		postDate: timestampFromDate(new Date(2025, 0, index + 1)),
		files: [`post-${index}.jpg`],
		categories: [],
		incognito: false,
		issueLog: [],
		coordinates: { latitude: 40 + index * 0.01, longitude: 20 + index * 0.01 },
	});
}

function makeHistories(count: number): ScrapeResponse[] {
	return Array.from({ length: count }, (_, index) => makeHistory(index));
}

function renderGrid({
	histories,
	...props
}: Omit<ComponentProps<typeof PaginatedHistoryGrid>, "histories" | "username"> & { histories: ScrapeResponse[] }) {
	return render(<PaginatedHistoryGrid histories={histories} username="tester" {...props} />);
}

describe("PaginatedHistoryGrid", () => {
	it("renders nothing but the grid when the histories fit on one page", () => {
		renderGrid({ histories: makeHistories(30), exclusive: false, linkTarget: "_blank" });

		expect(screen.getAllByTestId("history-card")).toHaveLength(30);
		// The pagination bars render null for a single page.
		expect(screen.queryByLabelText("Current page")).toBeNull();
		expect(screen.queryByLabelText("Go to next page")).toBeNull();
	});

	it("renders no cards or pagination for an empty cluster", () => {
		renderGrid({ histories: [], exclusive: false, linkTarget: "_blank" });

		expect(screen.queryByTestId("history-card")).toBeNull();
		expect(screen.queryByLabelText("Current page")).toBeNull();
	});

	it("slices the first page and puts a pagination bar at the start and end of the grid", () => {
		renderGrid({ histories: makeHistories(45), exclusive: false, linkTarget: "_blank" });

		const cards = screen.getAllByTestId("history-card");
		expect(cards).toHaveLength(30);
		// Newest first: the first page holds the most recent 30 posts.
		expect(screen.getByText("alice:post-44")).toBeTruthy();
		expect(screen.queryByText("alice:post-14")).toBeNull();

		// One bar above the grid and one below it.
		const bars = screen.getAllByLabelText("Current page");
		expect(bars).toHaveLength(2);
		expect(bars[0]!.compareDocumentPosition(cards[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(cards.at(-1)!.compareDocumentPosition(bars[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it("pages forward and backward through the grid", async () => {
		renderGrid({ histories: makeHistories(45), exclusive: false, linkTarget: "_blank" });

		fireEvent.click(screen.getAllByLabelText("Go to next page")[0]!);

		// The second page holds the oldest 15 posts.
		await waitFor(() => expect(screen.getByText("alice:post-14")).toBeTruthy());
		expect(screen.queryByText("alice:post-44")).toBeNull();
		expect(screen.getAllByTestId("history-card")).toHaveLength(15);
		// The last page hides the next control.
		expect(screen.queryByLabelText("Go to next page")).toBeNull();

		fireEvent.click(screen.getAllByLabelText("Go to previous page")[0]!);

		await waitFor(() => expect(screen.getByText("alice:post-44")).toBeTruthy());
		expect(screen.queryByText("alice:post-14")).toBeNull();
	});

	it("jumps to the first page via the numbered link", async () => {
		renderGrid({ histories: makeHistories(75), exclusive: false, linkTarget: "_blank" });

		// The "1" link only appears from the third page onward.
		fireEvent.click(screen.getAllByLabelText("Go to next page")[0]!);
		await waitFor(() => expect(screen.getByText("alice:post-15")).toBeTruthy());
		fireEvent.click(screen.getAllByLabelText("Go to next page")[0]!);
		await waitFor(() => expect(screen.getByText("alice:post-14")).toBeTruthy());

		// The numbered links are anchors without href, so query by text.
		fireEvent.click(screen.getAllByText("1")[0]!);

		await waitFor(() => expect(screen.getByText("alice:post-74")).toBeTruthy());
	});

	it("respects a custom page size", () => {
		renderGrid({ histories: makeHistories(5), pageSize: 2, exclusive: false, linkTarget: "_blank" });

		expect(screen.getAllByTestId("history-card")).toHaveLength(2);
		expect(screen.getAllByLabelText("Current page")).toHaveLength(2);
	});

	it("defaults to a single column and switches to the requested column count on desktop", () => {
		const { container: singleColumn } = renderGrid({
			histories: makeHistories(3),
			exclusive: false,
			linkTarget: "_blank",
		});
		const singleGrid = singleColumn.querySelector("[data-testid='history-card']")!.parentElement!;
		expect(singleGrid.className).toContain("grid-cols-1");
		expect(singleGrid.className).not.toContain("sm:grid-cols-");

		const { container: threeColumns } = renderGrid({
			histories: makeHistories(3),
			columns: 3,
			exclusive: false,
			linkTarget: "_blank",
		});
		const tripleGrid = threeColumns.querySelector("[data-testid='history-card']")!.parentElement!;
		expect(tripleGrid.className).toContain("sm:grid-cols-3");
	});

	it("forwards renames from the cards to the caller", async () => {
		const onRenamed = vi.fn<(rename: PostOwnerRename) => void>();
		renderGrid({ histories: makeHistories(3), exclusive: false, linkTarget: "_blank", onRenamed });

		fireEvent.click(screen.getAllByText("rename")[0]!);

		await waitFor(() =>
			expect(onRenamed).toHaveBeenCalledWith({
				type: PostType.VSCO,
				oldOwner: "alice",
				newOwner: "renamed-owner",
				post: "post-2",
				updateAll: false,
			} satisfies PostOwnerRename),
		);
	});

	it("orders the cluster's posts newest first regardless of input order", () => {
		// Cluster leaves can arrive in supercluster's internal order rather
		// than the search results' post date order.
		renderGrid({
			histories: [makeHistory(0), makeHistory(2), makeHistory(1)],
			exclusive: false,
			linkTarget: "_blank",
		});

		const cards = screen.getAllByTestId("history-card");
		expect(cards.map((card) => card.querySelector("span")!.textContent)).toEqual([
			"alice:post-2",
			"alice:post-1",
			"alice:post-0",
		]);
	});

	it("sorts posts without a post date last", () => {
		const undated = { ...makeHistory(3), postDate: undefined };
		renderGrid({ histories: [undated, makeHistory(1), makeHistory(2)], exclusive: false, linkTarget: "_blank" });

		const cards = screen.getAllByTestId("history-card");
		expect(cards.map((card) => card.querySelector("span")!.textContent)).toEqual([
			"alice:post-2",
			"alice:post-1",
			"alice:post-3",
		]);
	});
});
