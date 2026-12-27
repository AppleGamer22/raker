import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { useMutation } from "@connectrpc/connect-query";
import { useForm } from "@tanstack/react-form";
import { endOfDay, startOfDay } from "date-fns";
import { useEffect, useId, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { DateRange } from "react-day-picker";

import { searchHistory } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { PostType, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { PostOwnerSearchField, type OwnerPostType } from "@/components/post-owner-search-field";
import { PostOwnerContextMenuContent, PostTypeIconLabel } from "@/components/result";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DatePickerRange } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Field, FieldContent, FieldGroup, FieldLabel, FieldLegend, FieldSet, FieldTitle } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { InstagramIcon } from "@/components/ui/svgs/instagram";
import { SnapchatIcon } from "@/components/ui/svgs/snapchat";
import { ThreadsIcon } from "@/components/ui/svgs/threads";
import { TikTokIcon } from "@/components/ui/svgs/tiktok";
import { VSCOIcon } from "@/components/ui/svgs/vsco";
import { Switch } from "@/components/ui/switch";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { useUser } from "@/hooks/user-provider";
import { historyFormSchema } from "@/lib/schemas";
import { formatDateOnly, Toaster } from "@/lib/utils";
import { defaultPostTypes } from "@/lib/utils";

type HistoryFormValues = typeof historyFormSchema.infer;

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

export function HistoryPostCategoryForm({
	availableCategories,
	showExclusive = true,
	legendBadge,
	formPrefix,
	exclusiveField,
	categoriesField,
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
	categoriesField: {
		name: string;
		value: HistoryFormValues["categories"];
		onToggleCategory: (category: string, checked: boolean) => void;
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
							<FieldLabel htmlFor={`${prefix}-category-only-video`} className="max-w-fit">
								<Field orientation="horizontal">
									<Switch id={`${prefix}-category-only-video`} />
									<FieldContent>
										<FieldTitle>Only Video</FieldTitle>
									</FieldContent>
								</Field>
							</FieldLabel>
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

function serializeSearchParams({
	types,
	exclusive,
	categories,
	owners,
	page,
	startDate,
	endDate,
}: {
	types: PostType[];
	exclusive: boolean;
	categories: string[];
	owners?: OwnerPostType[];
	page: bigint;
	startDate: Date | undefined;
	endDate: Date | undefined;
}) {
	return JSON.stringify({
		types: [...types].sort(),
		exclusive,
		categories: [...categories].sort(),
		owners: (owners ?? [])
			.map(({ owner, type }) => ({ owner, type }))
			.sort((a, b) => a.owner.localeCompare(b.owner) || a.type - b.type),
		page: page.toString(),
		from: startDate,
		to: endDate,
	});
}

export function HistorySearchForm({
	owners = [],
	types = defaultPostTypes,
	availablePostTypes = defaultPostTypes,
	exclusive = false,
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
		ownersSearchValue: OwnerPostType[];
		types: PostType[];
		page: bigint;
		dates: DateRange;
	}) => void;
	onResult?: (formValue: {
		categories: string[];
		exclusive: boolean;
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
		types: PostType[];
		owners: OwnerPostType[];
		page: bigint;
		dates: DateRange;
	}) => {
		// An explicit execution supersedes any pending rename suppression.
		if (skipNextAutoSubmitRef) {
			skipNextAutoSubmitRef.current = false;
		}

		const range: DateRange = searchParams.dates;
		const { from: startDate, to: endDate } = range;
		const key = serializeSearchParams({
			types: searchParams.types,
			exclusive: searchParams.exclusive,
			categories: searchParams.categories,
			owners: searchParams.owners,
			page: searchParams.page,
			startDate,
			endDate,
		});

		lastExecutedSearch.current = key;
		setHistorySearchPending?.(true);

		const handleSearchSubmit = onSearchSubmit ?? onResult;
		handleSearchSubmit?.({
			categories: searchParams.categories,
			exclusive: searchParams.exclusive,
			ownersSearchValue: searchParams.owners,
			types: searchParams.types,
			page: searchParams.page,
			dates: searchParams.dates,
		});

		try {
			const searchRange: DateRange = searchParams.dates;
			const { from: rangeFrom, to: rangeTo } = searchRange;
			const fromDate = rangeFrom ? startOfDay(rangeFrom) : undefined;
			const toDate = rangeTo ? endOfDay(rangeTo) : undefined;

			const { histories, totalCount } = await searchHistoryMutation.mutateAsync({
				categories: searchParams.categories,
				exclusive: searchParams.exclusive,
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
			categories,
			ownersSearchValue: owners ?? [],
			dates,
		} as HistoryFormValues,
		validators: {
			onChange: historyFormSchema,
			onSubmit: historyFormSchema,
		},
		onSubmit: async ({ value: { categories, exclusive, ownersSearchValue, types, dates } }) => {
			await executeSearch({
				categories,
				exclusive,
				types,
				dates,
				owners: ownersSearchValue,
				page: currentPage,
			});
		},
	});

	const validSearchCategories = categories.filter((category) => availableCategories.includes(category));
	// In non-demo mode an empty category selection is the unfiltered default,
	// which the queries express as all of the user's categories: a post matches
	// any of them, and uncategorized posts match the exact-set clause. Demo
	// requests carry no category filter; the demo flag bypasses the predicate.
	// When demo mode is undone, this injects the non-demo default into the
	// search (and changes the search key), so the histories refetch with the
	// database categories instead of the demo-stripped empty selection.
	const defaultSearchCategories =
		!isDemoMode && validSearchCategories.length === 0 ? availableCategories : validSearchCategories;
	const range: DateRange = dates;
	const { from: startDate, to: endDate } = range;
	const incomingSearchKey = serializeSearchParams({
		types,
		exclusive,
		categories: defaultSearchCategories,
		owners,
		page: currentPage,
		startDate,
		endDate,
	});
	const nonOwnerIncomingSearchKey = serializeSearchParams({
		types,
		exclusive,
		categories: defaultSearchCategories,
		owners: [],
		page: currentPage,
		startDate,
		endDate,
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
					{({ types, exclusive, categories, dates }) => {
						const range: DateRange = dates;
						const { from: rangeFrom, to: rangeTo } = range;
						return (
							<CollapsibleTrigger className="w-full rounded-md border px-3 py-2 text-left hover:bg-muted/40">
								<div className="flex flex-wrap items-center gap-2">
									{rangeFrom === undefined && rangeTo === undefined && <label>All Dates</label>}
									{rangeFrom !== undefined &&
										rangeTo !== undefined &&
										formatDateOnly(rangeFrom) === formatDateOnly(rangeTo) && (
											<label>
												On <Badge variant="secondary">{formatDateOnly(rangeFrom)}</Badge>
											</label>
										)}
									{rangeFrom !== undefined &&
										rangeTo !== undefined &&
										formatDateOnly(rangeFrom) !== formatDateOnly(rangeTo) && (
											<label>
												From <Badge variant="secondary">{formatDateOnly(rangeFrom)}</Badge> to{" "}
												<Badge variant="secondary">{formatDateOnly(rangeTo)}</Badge>
											</label>
										)}
									{rangeFrom !== undefined && rangeTo === undefined && (
										<label>
											From <Badge variant="secondary">{formatDateOnly(rangeFrom)}</Badge>
										</label>
									)}
									{rangeTo !== undefined && rangeFrom === undefined && (
										<label>
											To <Badge variant="secondary">{formatDateOnly(rangeTo)}</Badge>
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
										{categories.length > 0 ? (
											availableCategories
												.filter((category) => categories.includes(category))
												.map((category, index) => (
													<Badge
														key={`category-summary-${category}-${index}`}
														variant="default"
													>
														{category}
													</Badge>
												))
										) : (
											<Badge variant="ghost">No categories selected</Badge>
										)}
									</div>
								)}
							</CollapsibleTrigger>
						);
					}}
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
							<form.Field name="categories" mode="array">
								{(categoriesField) => (
									<HistoryPostCategoryForm
										availableCategories={availableCategories}
										exclusiveField={{
											name: exclusiveField.name,
											value: exclusiveField.state.value,
											onChange: exclusiveField.handleChange,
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
