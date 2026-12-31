import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { useMutation } from "@connectrpc/connect-query";
import { useForm } from "@tanstack/react-form";
import { createFileRoute, Link, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { endOfDay, startOfDay } from "date-fns";
import { EllipsisIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { DateRange } from "react-day-picker";
import { z } from "zod";

import { searchHistory } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { PostType, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { FilesCarousel } from "@/components/file-display";
import { PostOwnerSearchField, type OwnerPostType } from "@/components/post-owner-search-field";
import {
	EditHistoryCategoriesForm,
	PostOwnerContextMenuContent,
	PostTypeIconLabel,
	ResultHeader,
	type PostOwnerRename,
} from "@/components/result";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePickerRange } from "@/components/ui/calendar";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { FieldGroup, FieldLegend, Field, FieldSet, FieldLabel, FieldContent, FieldTitle } from "@/components/ui/field";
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
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { InstagramIcon } from "@/components/ui/svgs/instagram";
import { SnapchatIcon } from "@/components/ui/svgs/snapchat";
import { ThreadsIcon } from "@/components/ui/svgs/threads";
import { TikTokIcon } from "@/components/ui/svgs/tiktok";
import { VSCOIcon } from "@/components/ui/svgs/vsco";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { useUser } from "@/hooks/user-provider";
import { formatDateOnly, timestampFormat, Toaster } from "@/lib/utils";
import { defaultPostTypes, inPWA } from "@/lib/utils";

export const historySearchDefaults = {
	exclusive: false,
	onlyVideo: false,
	categories: [],
	page: 1n,
	owners: [],
	types: defaultPostTypes,
};

export const historySearchSchema = z.object({
	types: z.array(z.enum(PostType)).catch(historySearchDefaults.types),
	exclusive: z.boolean().catch(historySearchDefaults.exclusive),
	onlyVideo: z.boolean().catch(historySearchDefaults.onlyVideo),
	categories: z.array(z.string()).catch(historySearchDefaults.categories),
	from: z.coerce.date().optional().catch(undefined),
	to: z.coerce.date().max(new Date()).optional().catch(undefined),
	page: z.coerce.bigint().min(1n).catch(historySearchDefaults.page),
	owners: z
		.array(
			z.object({
				owner: z.string(),
				type: z.union([z.enum(PostType), z.literal(-1)]),
			}),
		)
		.catch(historySearchDefaults.owners),
});

export const Route = createFileRoute("/history")({
	component: History,
	validateSearch: historySearchSchema,
	search: {
		middlewares: [stripSearchParams(historySearchDefaults)],
	},
});

export const historyFormSchema = z.object({
	types: z.array(z.enum(PostType)),
	exclusive: z.boolean(),
	onlyVideo: z.boolean(),
	categories: z.array(z.string()),
	dates: z
		.object({
			from: z.custom<Date | undefined>(),
			to: z.date().max(new Date().getDate()).optional(),
		})
		.catch({ from: undefined })
		.refine(
			(data) => {
				// Only validate order if both dates are present
				if (data.from && data.to) {
					return data.to >= data.from;
				}
				return true;
			},
			{
				message: "The 'to' date cannot be earlier than the 'from' date.",
				path: ["to"], // Attach the error message to the 'to' field
			},
		),
	ownersSearchValue: z.array(
		z.object({
			owner: z.string(),
			type: z.union([z.enum(PostType), z.literal(-1)]),
		}),
	),
});

type HistoryFormValues = z.infer<typeof historyFormSchema>;

const postTypeOptions = [
	{
		id: "post-type-instagram",
		value: PostType.Instagram,
		label: "Post",
		Icon: InstagramIcon,
	},
	{
		id: "post-type-highlight",
		value: PostType.Highlight,
		label: "Highlight",
		Icon: InstagramIcon,
	},
	{
		id: "post-type-story",
		value: PostType.Story,
		label: "Story",
		Icon: InstagramIcon,
	},
	{
		id: "post-type-threads",
		value: PostType.Threads,
		label: "Post",
		Icon: ThreadsIcon,
	},
	{
		id: "post-type-tiktok",
		value: PostType.TikTok,
		label: "Post",
		Icon: TikTokIcon,
	},
	{
		id: "post-type-snapchat",
		value: PostType.Snapchat,
		label: "Highlight",
		Icon: SnapchatIcon,
	},
	{ id: "post-type-vsco", value: PostType.VSCO, label: "Post", Icon: VSCOIcon },
] as const;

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

export function HistoryPostCategoryForm({
	availableCategories,
	showExclusive = true,
	legendBadge,
	formPrefix,
	exclusiveField,
	onlyVideoField,
	categoriesField,
	selectionPresetField,
}: {
	availableCategories: string[];
	showExclusive?: boolean;
	legendBadge?: ReactNode;
	formPrefix?: string;
	exclusiveField?: {
		name: string;
		value: HistoryFormValues["exclusive"];
		onChange: (checked: boolean) => void;
	};
	onlyVideoField?: {
		name: string;
		value: HistoryFormValues["onlyVideo"];
		onChange: (checked: boolean) => void;
	};
	categoriesField: {
		name: string;
		value: HistoryFormValues["categories"];
		onToggleCategory: (category: string, checked: boolean) => void;
	};
	/**
	 * Two-state preset ("all" = every category with Exclusive off, "none" = no
	 * categories with Exclusive on), rendered as a toggle group alongside the
	 * Exclusive switch. `value` is derived from categories/exclusive, so it is
	 * `undefined` (no item pressed) while the selection is anything in between.
	 */
	selectionPresetField?: {
		value: "all" | "none" | undefined;
		onChange: (preset: "all" | "none") => void;
	};
}) {
	const prefix = formPrefix ?? useId();

	return availableCategories.length <= 1 ? null : (
		<FieldGroup>
			<FieldSet>
				<FieldLegend className="flex items-center">
					{legendBadge}
					Post Categories
				</FieldLegend>
				<FieldGroup className="flex flex-row flex-wrap gap-1 *:w-auto">
					{showExclusive && exclusiveField ? (
						<>
							<FieldLabel htmlFor={`${prefix}-category-exclusive`} className="max-w-fit">
								<Field orientation="horizontal">
									<Switch
										id={`${prefix}-category-exclusive`}
										name={exclusiveField.name}
										checked={exclusiveField.value}
										onCheckedChange={(checked) => {
											exclusiveField.onChange(checked);
										}}
									/>
									<FieldContent>
										<FieldTitle>Exclusive</FieldTitle>
									</FieldContent>
								</Field>
							</FieldLabel>
							{onlyVideoField ? (
								<FieldLabel htmlFor={`${prefix}-category-only-video`} className="max-w-fit">
									<Field orientation="horizontal">
										<Switch
											id={`${prefix}-category-only-video`}
											name={onlyVideoField.name}
											checked={onlyVideoField.value}
											onCheckedChange={(checked) => {
												onlyVideoField.onChange(checked);
											}}
										/>
										<FieldContent>
											<FieldTitle>Only Video</FieldTitle>
										</FieldContent>
									</Field>
								</FieldLabel>
							) : null}
							{selectionPresetField ? (
								<ToggleGroup
									aria-label="Category selection preset"
									className="h-auto gap-0.5 self-stretch rounded-lg border border-input bg-background p-0.5 shadow-xs"
									value={selectionPresetField.value ? [selectionPresetField.value] : []}
									onValueChange={(values) => {
										const preset = values[0];
										// Clicking the pressed item deselects it (empty array); the
										// preset is derived from categories/exclusive, so never
										// treat unselecting as a preset change.
										if (preset === "all" || preset === "none") {
											selectionPresetField.onChange(preset);
										}
									}}
								>
									<ToggleGroupItem value="all" className="h-full">
										All
									</ToggleGroupItem>
									<ToggleGroupItem value="none" className="h-full">
										None
									</ToggleGroupItem>
								</ToggleGroup>
							) : null}
							<Separator orientation="vertical" />
						</>
					) : null}
					{availableCategories.map((category) => (
						<FieldLabel
							key={`category-${category}`}
							htmlFor={`${prefix}-category-${category}`}
							className="max-w-fit"
						>
							<Field orientation="horizontal">
								<Checkbox
									id={`${prefix}-category-${category}`}
									name={categoriesField.name}
									checked={categoriesField.value.includes(category)}
									onCheckedChange={(checked) => {
										categoriesField.onToggleCategory(category, !!checked);
									}}
								/>
								<FieldContent>
									<FieldTitle>{category}</FieldTitle>
								</FieldContent>
							</Field>
						</FieldLabel>
					))}
				</FieldGroup>
			</FieldSet>
		</FieldGroup>
	);
}

function HistoryPostDateRangeForm({
	dateField,
}: {
	formPrefix?: string;
	dateField: {
		name: string;
		value: HistoryFormValues["dates"];
		onChange: (date: DateRange | undefined) => void;
	};
}) {
	return (
		<FieldSet className="justify-start">
			<FieldLegend>Extraction Dates</FieldLegend>
			<FieldGroup className="items-start">
				<DatePickerRange label="" value={dateField.value} onChange={dateField.onChange} />
			</FieldGroup>
		</FieldSet>
	);
}

function HistoryPostTypeForm({
	formPrefix,
	typesField,
	availablePostTypes = defaultPostTypes,
}: {
	formPrefix?: string;
	availablePostTypes?: PostType[];
	typesField: {
		name: string;
		value: HistoryFormValues["types"];
		onToggleType: (type: PostType, checked: boolean) => void;
	};
}) {
	const prefix = formPrefix ?? useId();

	return availablePostTypes.length <= 1 ? null : (
		<FieldGroup>
			<FieldSet>
				<FieldLegend>Post Types</FieldLegend>
				<FieldGroup className="flex flex-row flex-wrap gap-1 *:w-auto">
					{postTypeOptions
						.filter(({ value }) => availablePostTypes.includes(value))
						.map(({ id, value, label, Icon }) => (
							<FieldLabel key={id} htmlFor={`${prefix}-${id}`} className="max-w-fit">
								<Field orientation="horizontal">
									<Checkbox
										id={`${prefix}-${id}`}
										name={typesField.name}
										checked={typesField.value.includes(value)}
										disabled={typesField.value.length === 1 && typesField.value[0] === value}
										onCheckedChange={(checked) => {
											typesField.onToggleType(value, !!checked);
										}}
									/>
									<FieldContent>
										<FieldTitle>
											<Icon className="w-4" />
											{label}
										</FieldTitle>
									</FieldContent>
								</Field>
							</FieldLabel>
						))}
				</FieldGroup>
			</FieldSet>
		</FieldGroup>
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
											onlyVideo: false,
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

function serializeSearchParams({
	types,
	exclusive,
	onlyVideo,
	categories,
	owners,
	page,
	dates,
	demo,
}: {
	types: PostType[];
	exclusive: boolean;
	onlyVideo: boolean;
	categories: string[];
	owners?: OwnerPostType[];
	page: bigint;
	dates: DateRange;
	demo: boolean;
}) {
	return JSON.stringify({
		types: [...types].sort(),
		exclusive,
		onlyVideo,
		categories: [...categories].sort(),
		demo,
		owners: (owners ?? [])
			.map(({ owner, type }) => ({ owner, type }))
			.sort((a, b) => a.owner.localeCompare(b.owner) || a.type - b.type),
		page: page.toString(),
		from: dates.from,
		to: dates.to,
	});
}

export function HistorySearchForm({
	owners = [],
	types = defaultPostTypes,
	availablePostTypes = defaultPostTypes,
	exclusive = false,
	onlyVideo = false,
	onlyWithCoordinates = false,
	categories = [],
	currentPage = 1n,
	pageSize = 30,
	dates,
	autoSubmit = true,
	skipNextAutoSubmitRef,
	setHistories,
	setTotalCount,
	setHistorySearchPending,
	setExclusive,
	onSuccess,
	onError,
	onSearchSubmit,
	onResult,
}: {
	owners?: OwnerPostType[];
	types?: PostType[];
	availablePostTypes?: PostType[];
	exclusive?: boolean;
	onlyVideo?: boolean;
	categories?: string[];
	currentPage?: bigint;
	pageSize?: number;
	dates: DateRange;
	autoSubmit?: boolean;
	/**
	 * When set before an owners-only URL change (a post-owner rename syncing the
	 * filter chips), the auto-submit effect syncs the form fields but skips
	 * re-running the search, since the results were already updated in place.
	 */
	skipNextAutoSubmitRef?: { current: boolean };
	onlyWithCoordinates?: boolean;
	setHistories?: Dispatch<SetStateAction<ScrapeResponse[]>>;
	setTotalCount?: Dispatch<SetStateAction<bigint>>;
	setHistorySearchPending?: Dispatch<SetStateAction<boolean>>;
	setExclusive?: Dispatch<SetStateAction<boolean>>;
	onSuccess?: (result: { histories: ScrapeResponse[]; totalCount: bigint }) => void;
	onError?: (error: Error) => void;
	onSearchSubmit?: (values: {
		categories: string[];
		exclusive: boolean;
		onlyVideo: boolean;
		ownersSearchValue: OwnerPostType[];
		types: PostType[];
		page: bigint;
		dates: DateRange;
	}) => void;
	onResult?: (formValue: {
		categories: string[];
		exclusive: boolean;
		onlyVideo: boolean;
		ownersSearchValue: OwnerPostType[];
		types: PostType[];
		dates: DateRange;
	}) => void;
}) {
	const { username, isCategoriesPending, categories: availableCategories } = useUser();
	const { isDemoMode } = useDemoMode();

	const searchHistoryMutation = useMutation(searchHistory);

	const [isOpen, setIsOpen] = useState(false);

	const lastExecutedSearch = useRef<string>("");
	// Non-owner part of the last processed incoming search params, used to tell
	// an owners-only change (e.g. a rename syncing the chips) from a real
	// filter/pagination change that must re-run the search.
	const lastNonOwnerSearchKey = useRef<string | null>(null);

	const executeSearch = async (searchParams: {
		categories: string[];
		exclusive: boolean;
		onlyVideo: boolean;
		types: PostType[];
		owners: OwnerPostType[];
		page: bigint;
		dates: DateRange;
	}) => {
		// An explicit execution supersedes any pending rename suppression.
		if (skipNextAutoSubmitRef) {
			skipNextAutoSubmitRef.current = false;
		}

		const key = serializeSearchParams({
			types: searchParams.types,
			exclusive: searchParams.exclusive,
			onlyVideo: searchParams.onlyVideo,
			categories: searchParams.categories,
			owners: searchParams.owners,
			page: searchParams.page,
			dates: searchParams.dates,
			demo: isDemoMode,
		});

		lastExecutedSearch.current = key;
		setHistorySearchPending?.(true);

		const handleSearchSubmit = onSearchSubmit ?? onResult;
		handleSearchSubmit?.({
			categories: searchParams.categories,
			exclusive: searchParams.exclusive,
			onlyVideo: searchParams.onlyVideo,
			ownersSearchValue: searchParams.owners,
			types: searchParams.types,
			page: searchParams.page,
			dates: searchParams.dates,
		});

		try {
			const fromDate = searchParams.dates.from ? startOfDay(searchParams.dates.from) : undefined;
			const toDate = searchParams.dates.to ? endOfDay(searchParams.dates.to) : undefined;

			const { histories, totalCount } = await searchHistoryMutation.mutateAsync({
				categories: searchParams.categories,
				exclusive: searchParams.exclusive,
				onlyVideo: searchParams.onlyVideo,
				types: searchParams.types,
				owners: searchParams.owners.map(({ owner }) => owner),
				page: searchParams.page,
				pageSize,
				onlyWithCoordinates,
				demo: isDemoMode,
				fromDate: fromDate ? timestampFromDate(fromDate) : undefined,
				toDate: toDate ? timestampFromDate(toDate) : undefined,
			});

			setTotalCount?.(totalCount);
			setHistories?.(histories);
			setExclusive?.(searchParams.exclusive);
			onSuccess?.({ histories, totalCount });
		} catch (err) {
			onError?.(err as Error);
			Toaster.error(err as Error);
		} finally {
			setHistorySearchPending?.(false);
		}
	};

	const form = useForm({
		defaultValues: {
			types: types.filter((type) => availablePostTypes.includes(type)),
			exclusive,
			onlyVideo,
			categories,
			ownersSearchValue: owners ?? [],
			dates,
		} as HistoryFormValues,
		validators: {
			onChange: historyFormSchema,
			onSubmit: historyFormSchema,
		},
		onSubmit: async ({ value: { categories, exclusive, onlyVideo, ownersSearchValue, types, dates } }) => {
			await executeSearch({
				categories,
				exclusive,
				onlyVideo,
				types,
				dates,
				owners: ownersSearchValue,
				page: currentPage,
			});
		},
	});

	const validSearchCategories = categories.filter((category) => availableCategories.includes(category));
	// In non-demo mode an empty category selection is the unfiltered default,
	// which the non-exclusive queries express as all of the user's categories:
	// a post matches any of them, and uncategorized posts match the exact-set
	// clause. With Exclusive on, the queries instead match the exact category
	// set, so an empty selection means uncategorized posts only and must be
	// preserved as-is rather than expanding to all categories. Demo requests
	// carry no category filter; the demo flag bypasses the predicate.
	// When demo mode is undone, this injects the non-demo default into the
	// search (and changes the search key), so the histories refetch with the
	// database categories instead of the demo-stripped empty selection. The
	// demo flag is also part of the search key, so the Exclusive empty case
	// above (where the category list does not change) refetches on a toggle too.
	const defaultSearchCategories =
		!isDemoMode && !exclusive && validSearchCategories.length === 0 ? availableCategories : validSearchCategories;
	const incomingSearchKey = serializeSearchParams({
		types,
		exclusive,
		onlyVideo,
		categories: defaultSearchCategories,
		owners,
		page: currentPage,
		dates,
		demo: isDemoMode,
	});
	const nonOwnerIncomingSearchKey = serializeSearchParams({
		types,
		exclusive,
		onlyVideo,
		categories: defaultSearchCategories,
		owners: [],
		page: currentPage,
		dates,
		demo: isDemoMode,
	});

	useEffect(() => {
		if (!autoSubmit || isCategoriesPending || username === null) {
			return;
		}

		if (lastExecutedSearch.current === incomingSearchKey) {
			return;
		}

		// A rename only changes the owners (the result list was already updated
		// in place), so skip re-running the search for that URL change. Any
		// other change (pagination, filters) consumes and ignores the flag.
		const ownersOnlyChange =
			lastNonOwnerSearchKey.current !== null && lastNonOwnerSearchKey.current === nonOwnerIncomingSearchKey;
		const suppressSearch = ownersOnlyChange && skipNextAutoSubmitRef?.current === true;
		lastNonOwnerSearchKey.current = nonOwnerIncomingSearchKey;
		if (skipNextAutoSubmitRef) {
			skipNextAutoSubmitRef.current = false;
		}

		form.setFieldValue("types", types);
		form.setFieldValue("exclusive", exclusive);
		form.setFieldValue("onlyVideo", onlyVideo);
		form.setFieldValue("categories", defaultSearchCategories);
		form.setFieldValue("dates", dates);
		form.setFieldValue("ownersSearchValue", owners ?? []);

		if (suppressSearch) {
			lastExecutedSearch.current = incomingSearchKey;
			return;
		}

		executeSearch({
			categories: defaultSearchCategories,
			exclusive,
			onlyVideo,
			types,
			owners: owners ?? [],
			page: currentPage,
			dates,
		});
	}, [autoSubmit, incomingSearchKey, isCategoriesPending, username]);

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				e.stopPropagation();
				form.handleSubmit();
			}}
		>
			<Collapsible open={isOpen} onOpenChange={setIsOpen}>
				<form.Subscribe selector={(state) => state.values}>
					{({ types, exclusive, onlyVideo, categories, dates }) => (
						<CollapsibleTrigger className="w-full rounded-md border px-3 py-2 text-left hover:bg-muted/40">
							<div className="flex flex-wrap items-center gap-2">
								{dates.from === undefined && dates.to === undefined && <label>All Dates</label>}
								{dates.from !== undefined &&
									dates.to !== undefined &&
									formatDateOnly(dates.from) === formatDateOnly(dates.to) && (
										<label>
											On <Badge variant="secondary">{formatDateOnly(dates.from)}</Badge>
										</label>
									)}
								{dates.from !== undefined &&
									dates.to !== undefined &&
									formatDateOnly(dates.from) !== formatDateOnly(dates.to) && (
										<label>
											From <Badge variant="secondary">{formatDateOnly(dates.from)}</Badge> to{" "}
											<Badge variant="secondary">{formatDateOnly(dates.to)}</Badge>
										</label>
									)}
								{dates.from !== undefined && dates.to === undefined && (
									<label>
										From <Badge variant="secondary">{formatDateOnly(dates.from)}</Badge>
									</label>
								)}
								{dates.to !== undefined && dates.from === undefined && (
									<label>
										To <Badge variant="secondary">{formatDateOnly(dates.to)}</Badge>
									</label>
								)}
							</div>
							{(availablePostTypes.length > 1 || !isDemoMode) && <Separator className="my-2" />}
							{availablePostTypes.length > 1 && (
								<div className="flex flex-wrap items-center gap-2">
									{types.length > 0 ? (
										availablePostTypes
											.filter((type) => types.includes(type))
											.map((type, index) => (
												<Badge key={`type-summary-${type}-${index}`} variant="secondary">
													<PostTypeIconLabel type={type} />
												</Badge>
											))
									) : (
										<Badge variant="ghost">No post types selected</Badge>
									)}
								</div>
							)}
							{!isDemoMode && availablePostTypes.length > 1 && availableCategories.length > 1 && (
								<Separator className="my-2" />
							)}
							{!isDemoMode && (
								<div className="flex flex-wrap items-center gap-2">
									<Badge variant={exclusive ? "default" : "outline"}>
										Exclusive: {exclusive ? "On" : "Off"}
									</Badge>
									<Badge variant={onlyVideo ? "default" : "outline"}>
										Only Video: {onlyVideo ? "On" : "Off"}
									</Badge>
									{categories.length > 0 ? (
										availableCategories
											.filter((category) => categories.includes(category))
											.map((category, index) => (
												<Badge key={`category-summary-${category}-${index}`} variant="default">
													{category}
												</Badge>
											))
									) : (
										<Badge variant="ghost">No categories selected</Badge>
									)}
								</div>
							)}
						</CollapsibleTrigger>
					)}
				</form.Subscribe>
				<CollapsibleContent className="mt-1">
					<form.Field name="dates" mode="value">
						{(datesField) => (
							<HistoryPostDateRangeForm
								dateField={{
									name: datesField.name,
									value: datesField.state.value,
									onChange: (dates) => datesField.setValue(dates ?? { from: undefined }),
								}}
							/>
						)}
					</form.Field>
					{(availablePostTypes.length > 1 || availableCategories.length > 1) && (
						<Separator className="my-2" />
					)}
					<form.Field name="types" mode="array">
						{(typesField) => (
							<HistoryPostTypeForm
								availablePostTypes={availablePostTypes}
								typesField={{
									name: typesField.name,
									value: typesField.state.value,
									onToggleType: (type, checked) => {
										if (checked) {
											if (!typesField.state.value.includes(type)) {
												typesField.pushValue(type);
											}
										} else {
											const index = typesField.state.value.indexOf(type);
											if (index > -1) {
												typesField.removeValue(index);
											}
										}
									},
								}}
							/>
						)}
					</form.Field>
					{availablePostTypes.length > 1 && availableCategories.length > 1 && <Separator className="my-2" />}
					<form.Field name="exclusive">
						{(exclusiveField) => (
							<form.Field name="onlyVideo">
								{(onlyVideoField) => (
									<form.Field name="categories" mode="array">
										{(categoriesField) => (
											<HistoryPostCategoryForm
												availableCategories={availableCategories}
												exclusiveField={{
													name: exclusiveField.name,
													value: exclusiveField.state.value,
													onChange: exclusiveField.handleChange,
												}}
												onlyVideoField={{
													name: onlyVideoField.name,
													value: onlyVideoField.state.value,
													onChange: onlyVideoField.handleChange,
												}}
												selectionPresetField={{
													value:
														exclusiveField.state.value &&
														categoriesField.state.value.length === 0
															? "none"
															: !exclusiveField.state.value &&
																  categoriesField.state.value.length ===
																		availableCategories.length &&
																  availableCategories.every((category) =>
																		categoriesField.state.value.includes(category),
																  )
																? "all"
																: undefined,
													onChange: (preset) => {
														if (preset === "all") {
															form.setFieldValue("exclusive", false);
															form.setFieldValue("categories", [...availableCategories]);
														} else {
															form.setFieldValue("exclusive", true);
															form.setFieldValue("categories", []);
														}
													},
												}}
												formPrefix="search"
												categoriesField={{
													name: categoriesField.name,
													value: categoriesField.state.value,
													onToggleCategory: (category, checked) => {
														if (checked) {
															if (!categoriesField.state.value.includes(category)) {
																categoriesField.pushValue(category);
															}
														} else {
															const index = categoriesField.state.value.indexOf(category);
															if (index > -1) {
																categoriesField.removeValue(index);
															}
														}
													},
												}}
											/>
										)}
									</form.Field>
								)}
							</form.Field>
						)}
					</form.Field>
				</CollapsibleContent>
			</Collapsible>

			<form.Field name="ownersSearchValue">
				{(ownersField) => (
					<PostOwnerSearchField
						value={ownersField.state.value}
						onChange={(next) => ownersField.handleChange(next)}
						demo={isDemoMode}
						getQueryContext={() => ({
							categories: form.getFieldValue("categories"),
							exclusive: form.getFieldValue("exclusive"),
							onlyVideo: form.getFieldValue("onlyVideo"),
							types: form.getFieldValue("types"),
							dates: form.getFieldValue("dates"),
							onlyWithCoordinates,
						})}
						renderBadge={(item, chip) => (
							<ContextMenu>
								<ContextMenuTrigger>{chip}</ContextMenuTrigger>
								<PostOwnerContextMenuContent
									result={
										{
											postOwner: item.owner,
											postType: item.type,
										} as ScrapeResponse
									}
									categories={availableCategories}
									exclusive={exclusive}
								/>
							</ContextMenu>
						)}
					/>
				)}
			</form.Field>

			<Button className="w-full" type="submit" disabled={searchHistoryMutation.isPending}>
				Search
			</Button>
		</form>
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
	const { types, exclusive, onlyVideo, categories, owners, page, from, to } = Route.useSearch();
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
				onlyVideo={onlyVideo}
				types={types}
				currentPage={page}
				dates={{ from, to }}
				autoSubmit={true}
				skipNextAutoSubmitRef={skipNextAutoSubmitRef}
				setHistories={setHistories}
				setTotalCount={setTotalCount}
				setHistorySearchPending={setIsSearching}
				onSearchSubmit={async ({ categories, exclusive, onlyVideo, ownersSearchValue, types, page, dates }) => {
					await navigate({
						search: {
							types,
							exclusive,
							onlyVideo,
							categories,
							page,
							from: dates.from,
							to: dates.to,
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
