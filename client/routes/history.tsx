import { createFileRoute, Link, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { EllipsisIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { DateRange } from "react-day-picker";

import type { ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { FilesCarousel } from "@/components/file-display";
import { HistorySearchForm } from "@/components/history-search-form";
import type { OwnerPostType } from "@/components/post-owner-search-field";
import { EditHistoryCategoriesForm, ResultHeader, type PostOwnerRename } from "@/components/result";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
	Pagination,
	PaginationContent,
	PaginationItem,
	PaginationLink,
	PaginationNext,
	PaginationPrevious,
} from "@/components/ui/pagination";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { useUser } from "@/hooks/user-provider";
import { historyFormSchema, historySearchSchema } from "@/lib/schemas";
import { timestampFormat } from "@/lib/utils";
import { defaultPostTypes, inPWA } from "@/lib/utils";

export { HistorySearchForm, historyFormSchema, historySearchSchema };

export const historySearchDefaults = {
	exclusive: false,
	categories: [],
	page: 1n,
	owners: [],
	types: defaultPostTypes,
};

export const Route = createFileRoute("/history")({
	component: History,
	validateSearch: historySearchSchema,
	search: {
		middlewares: [stripSearchParams(historySearchDefaults)],
	},
});

export function HistoryPagination({
	current,
	total,
	onChange,
}: {
	current: bigint;
	total: bigint;
	onChange: (n: bigint) => void;
}) {
	const [pageValue, setPageValue] = useState(current.toString());

	useEffect(() => {
		setPageValue(current.toString());
	}, [current]);

	const commitPageValue = () => {
		if (!/^\d+$/.test(pageValue)) {
			setPageValue(current.toString());
			return;
		}

		const nextPage = BigInt(pageValue);
		if (nextPage < 1n || nextPage > total) {
			setPageValue(current.toString());
			return;
		}

		if (nextPage !== current) {
			onChange(nextPage);
		}
	};

	return total <= 1n ? null : (
		<Pagination className="my-2">
			<PaginationContent>
				{current > 1n && (
					<>
						{current > 2n && (
							<PaginationItem>
								<PaginationLink onClick={() => onChange(1n)}>1</PaginationLink>
							</PaginationItem>
						)}
						<PaginationItem>
							<PaginationPrevious onClick={() => onChange(current - 1n)} />
						</PaginationItem>
					</>
				)}
				<PaginationItem>
					<Input
						aria-label="Current page"
						className="h-8 px-1 text-center"
						onBlur={commitPageValue}
						onChange={(event) => setPageValue(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								commitPageValue();
							}
						}}
						min="1"
						max={total.toString()}
						step="1"
						type="number"
						value={pageValue}
					/>
				</PaginationItem>
				{current < total && (
					<>
						<PaginationItem>
							<PaginationNext onClick={() => onChange(current + 1n)} />
						</PaginationItem>
						{current < total - 1n && (
							<PaginationItem>
								<PaginationLink onClick={() => onChange(total)}>{total}</PaginationLink>
							</PaginationItem>
						)}
					</>
				)}
			</PaginationContent>
		</Pagination>
	);
}

export function HistoryCard({
	history,
	username,
	exclusive,
	linkTarget,
	onRenamed,
}: {
	history: ScrapeResponse;
	username: string | undefined;
	exclusive: boolean;
	linkTarget: string | undefined;
	onRenamed?: (rename: PostOwnerRename) => void | Promise<void>;
}) {
	const { categories: availableCategories } = useUser();
	const { isDemoMode } = useDemoMode();
	const [result, setResult] = useState(history);
	const [open, setOpen] = useState(false);

	// Adopt new history props (e.g. an owner rename or a fresh search result)
	// into the local result used for the category sheet and file URLs. The
	// parent keeps this card mounted across a rename by keying it on
	// type + post only, so the in-flight owner popover and its progress bar
	// are not unmounted while the rename's UI update finishes.
	const [prevHistory, setPrevHistory] = useState(history);
	if (prevHistory !== history) {
		setPrevHistory(history);
		setResult(history);
	}

	return (
		// Keyed without the owner: changing it on rename would remount the card
		// and unmount the in-flight rename popover/progress bar.
		<Card key={`post-${history.postType}-${history.post}`}>
			<CardHeader className="w-full wrap-break-word">
				<div className="flex max-w-full flex-wrap items-center gap-x-1 gap-y-1 leading-none">
					<ResultHeader
						result={history}
						categories={availableCategories}
						exclusive={exclusive}
						showPost
						onRenamed={onRenamed}
					/>
					<label className="basis-full">{timestampFormat(history.postDate!)}</label>
					{!isDemoMode && (
						<span className="inline-flex flex-wrap items-center gap-1">
							{result.categories.map((category) => (
								<Badge
									key={`category-${history.postType}-${history.postOwner}-${history.post}-${category}`}
									variant="secondary"
								>
									<Link
										to="/history"
										search={{
											categories: [category],
											exclusive: exclusive,
											page: 1n,
											owners: [],
											from: undefined,
											types: defaultPostTypes,
										}}
										target={linkTarget}
									>
										{category}
									</Link>
								</Badge>
							))}
							<Sheet open={open} onOpenChange={setOpen}>
								<SheetTrigger>
									<Badge
										className="cursor-pointer hover:bg-secondary/80"
										variant="secondary"
										onClick={() => setOpen(true)}
									>
										<EllipsisIcon />
									</Badge>
								</SheetTrigger>
								<SheetContent side="bottom">
									<EditHistoryCategoriesForm
										availableCategories={availableCategories}
										result={result}
										setResult={(result) => {
											setResult(result);
											setOpen(false);
										}}
									/>
								</SheetContent>
							</Sheet>
						</span>
					)}
				</div>
			</CardHeader>
			<CardContent>
				<FilesCarousel post={result} username={username!} />
			</CardContent>
		</Card>
	);
}

/** Apply a rename to history results in place: every post under the old owner for a rename-all, otherwise only the renamed post. */
export function applyPostOwnerRenameToHistories(
	histories: ScrapeResponse[],
	rename: PostOwnerRename,
): ScrapeResponse[] {
	return histories.map((history) => {
		const matches =
			history.postType === rename.type &&
			history.postOwner === rename.oldOwner &&
			(rename.updateAll || history.post === rename.post);
		return matches ? { ...history, postOwner: rename.newOwner } : history;
	});
}

function uniqueOwnerChips(chips: OwnerPostType[]): OwnerPostType[] {
	return chips.filter(
		(chip, index, all) =>
			all.findIndex((other) => other.owner === chip.owner && other.type === chip.type) === index,
	);
}

/**
 * Update the owner filter chips after a rename. A chip is identified by its
 * owner + type pair (the same pair the search field uses to exclude
 * already-selected owners), so renaming can collapse two chips onto the same
 * pair — e.g. renaming old -> new when a new-owner chip is already present,
 * or undoing a rename back to an owner that is still in the query. Drop those
 * duplicates, keeping the first occurrence.
 */
export function ownerChipsAfterPostOwnerRename(owners: OwnerPostType[], rename: PostOwnerRename): OwnerPostType[] {
	if (rename.updateAll) {
		// Renaming every post under the old owner: update only the chip that
		// exactly matches the renamed owner and post type. Chips with other
		// types or the "any type" wildcard stay: posts of those types are
		// still owned by the old owner.
		return uniqueOwnerChips(
			owners.map((chip) =>
				chip.owner === rename.oldOwner && chip.type === rename.type
					? { ...chip, owner: rename.newOwner }
					: chip,
			),
		);
	}

	// Renaming a single post: only that post leaves the old owner, so the old
	// owner's chip must stay for its remaining posts. Add the new owner as an
	// additional chip so the search query reflects the renamed post (the
	// displayed results are updated in place, without re-running the search).
	return uniqueOwnerChips([...owners, { owner: rename.newOwner, type: rename.type }]);
}

function History() {
	const { types, exclusive, categories, owners, page, from, to } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { username } = useUser();
	const linkTarget = inPWA() ? undefined : "_blank";
	const [totalCount, setTotalCount] = useState(0n);
	const [histories, setHistories] = useState<ScrapeResponse[]>([]);
	const [isSearching, setIsSearching] = useState(false);
	const skipNextAutoSubmitRef = useRef(false);

	useEffect(() => {
		if (username === null) {
			navigate({ to: "/", replace: true });
		}
	}, [navigate, username]);

	const handlePostOwnerRenamed = (rename: PostOwnerRename) => {
		setHistories((previousHistories) => applyPostOwnerRenameToHistories(previousHistories, rename));

		// Keep the owner filter chips in sync with the rename via the URL, but
		// tell the search form not to re-run the search for this owners-only
		// change: the results above were already updated in place.
		skipNextAutoSubmitRef.current = true;
		return navigate({
			search: (previousSearch) => ({
				...previousSearch,
				owners: ownerChipsAfterPostOwnerRename(previousSearch.owners, rename),
			}),
			replace: true,
		});
	};

	const historyPageinationButtons = (
		<>
			{isSearching && <Progress className="pt-2" value={null} />}
			<HistoryPagination
				current={page}
				total={totalCount / 30n + (totalCount % 30n ? 1n : 0n)}
				onChange={(nextPage) => {
					navigate({
						search: (prev) => ({
							...prev,
							page: nextPage,
						}),
						replace: true,
					});
				}}
			/>
		</>
	);

	return (
		<CardContent>
			<HistorySearchForm
				owners={owners}
				categories={categories}
				exclusive={exclusive}
				types={types}
				currentPage={page}
				dates={{ from, to }}
				autoSubmit={true}
				skipNextAutoSubmitRef={skipNextAutoSubmitRef}
				setHistories={setHistories}
				setTotalCount={setTotalCount}
				setHistorySearchPending={setIsSearching}
				onSearchSubmit={async ({ categories, exclusive, ownersSearchValue, types, page, dates }) => {
					const searchDates: DateRange = dates;
					await navigate({
						search: {
							types,
							exclusive,
							categories,
							page,
							from: searchDates.from,
							to: searchDates.to,
							owners: ownersSearchValue,
						},
						replace: true,
					});
				}}
			/>
			{totalCount > 0 && <Label className="my-2 justify-center">{totalCount} results</Label>}
			{historyPageinationButtons}
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
				{histories.map((history) => (
					<HistoryCard
						// Keyed without the owner so renaming a post's owner does not
						// remount the card (and its in-flight rename popover/progress).
						key={`${history.postType}-${history.post}`}
						history={history}
						exclusive={exclusive}
						linkTarget={linkTarget}
						username={username ?? undefined}
						onRenamed={handlePostOwnerRenamed}
					/>
				))}
			</div>
			{histories.length > 0 && historyPageinationButtons}
		</CardContent>
	);
}
