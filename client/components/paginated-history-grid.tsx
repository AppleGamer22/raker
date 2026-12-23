import { useRef, useState } from "react";

import type { ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import type { PostOwnerRename } from "@/components/result";
import { HistoryCard, HistoryPagination } from "@/routes/history";

/**
 * A grid of history cards with client-side pagination, used to show a map
 * cluster's posts without overwhelming the sidebar. Defaults to a single
 * column; `columns: 2` or `columns: 3` keep 1 column on mobile and switch to
 * that many columns on desktop. Fills its flex parent and scrolls internally
 * (with the app-wide themed native scrollbar from styles.css): the pagination controls
 * (rendered only when the histories exceed a single page) sit at the start and
 * end of the scroll area, above and below the grid.
 */
export function PaginatedHistoryGrid({
	histories,
	pageSize = 30,
	columns = 1,
	exclusive,
	linkTarget,
	username,
	onRenamed,
}: {
	histories: ScrapeResponse[];
	pageSize?: number;
	columns?: 1 | 2 | 3;
	exclusive: boolean;
	linkTarget: string | undefined;
	username: string | undefined;
	onRenamed?: (rename: PostOwnerRename) => void | Promise<void>;
}) {
	const [page, setPage] = useState<bigint>(1n);
	const gridRef = useRef<HTMLDivElement>(null);
	const pageCount = BigInt(Math.ceil(histories.length / pageSize));
	const currentPage = page > pageCount && pageCount > 0n ? pageCount : page;
	const firstIndex = Number((currentPage - 1n) * BigInt(pageSize));
	// Literal classes per column count so Tailwind can detect them.
	const gridClassName =
		columns === 1
			? "grid grid-cols-1 gap-3"
			: columns === 2
				? "grid grid-cols-1 gap-3 sm:grid-cols-2"
				: "grid grid-cols-1 gap-3 sm:grid-cols-3";

	const handlePageChange = (nextPage: bigint) => {
		setPage(nextPage);
		// Paging replaces the grid contents, so scroll the (new) first page's
		// top back into view.
		gridRef.current?.scrollTo({ top: 0 });
	};

	return (
		<div ref={gridRef} className="min-h-0 flex-1 overflow-y-auto">
			<HistoryPagination current={currentPage} total={pageCount} onChange={handlePageChange} />
			<div className={gridClassName}>
				{histories.slice(firstIndex, firstIndex + pageSize).map((history) => (
					<HistoryCard
						// Keyed without the owner so renaming does not remount the
						// card (and its in-flight rename popover/progress).
						key={`${history.postType}-${history.post}`}
						history={history}
						exclusive={exclusive}
						linkTarget={linkTarget}
						username={username}
						onRenamed={onRenamed}
					/>
				))}
			</div>
			<HistoryPagination current={currentPage} total={pageCount} onChange={handlePageChange} />
		</div>
	);
}
