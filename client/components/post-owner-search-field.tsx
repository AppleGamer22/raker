import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { useMutation } from "@connectrpc/connect-query";
import { endOfDay, startOfDay } from "date-fns";
import { SearchIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { DateRange } from "react-day-picker";

import { searchHistoryOwners } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { PostType } from "@/buf/raker/v1/raker_pb";
import {
	Combobox,
	ComboboxChip,
	ComboboxChips,
	ComboboxChipsInput,
	ComboboxContent,
	ComboboxGroup,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxValue,
	useComboboxAnchor,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";
import { InstagramIcon } from "@/components/ui/svgs/instagram";
import { SnapchatIcon } from "@/components/ui/svgs/snapchat";
import { ThreadsIcon } from "@/components/ui/svgs/threads";
import { TikTokIcon } from "@/components/ui/svgs/tiktok";
import { VSCOIcon } from "@/components/ui/svgs/vsco";
import { Toaster } from "@/lib/utils";

export type OwnerPostType = {
	owner: string;
	type: PostType | -1;
};

export type OwnerSearchQueryContext = {
	categories: string[];
	exclusive: boolean;
	onlyVideo?: boolean;
	types: PostType[];
	dates?: DateRange;
	onlyWithCoordinates?: boolean;
};

export function PlatformIcon({ type }: { type: PostType | -1 }) {
	switch (type) {
		case PostType.Instagram:
		case PostType.Highlight:
		case PostType.Story:
			return <InstagramIcon className="w-4" />;
		case PostType.Threads:
			return <ThreadsIcon className="w-4" />;
		case PostType.TikTok:
			return <TikTokIcon className="w-4" />;
		case PostType.Snapchat:
			return <SnapchatIcon className="w-4" />;
		case PostType.VSCO:
			return <VSCOIcon className="w-4" />;
		default:
			return null;
	}
}

function useOwnerSearch({ getQueryContext, demo }: { getQueryContext: () => OwnerSearchQueryContext; demo?: boolean }) {
	const ownersMutation = useMutation(searchHistoryOwners);
	const [term, setTerm] = useState("");
	const [options, setOptions] = useState<OwnerPostType[]>([]);

	const handleTermChange = async (value: string) => {
		let ownerSearchQuery = value;
		if (term.substring(0, 4) !== ownerSearchQuery.substring(0, 4)) {
			ownerSearchQuery = ownerSearchQuery.substring(0, 4);
		}
		setTerm(value);
		if (ownerSearchQuery.length === 4) {
			try {
				const context = getQueryContext();
				const dates = context.dates;
				const fromDate = dates?.from ? startOfDay(dates.from) : undefined;
				const toDate = dates?.to ? endOfDay(dates.to) : undefined;

				const { owners } = await ownersMutation.mutateAsync({
					categories: context.categories,
					exclusive: context.exclusive,
					onlyVideo: context.onlyVideo ?? false,
					types: context.types,
					owner: ownerSearchQuery,
					onlyWithCoordinates: context.onlyWithCoordinates ?? false,
					demo: demo ?? false,
					fromDate: fromDate ? timestampFromDate(fromDate) : undefined,
					toDate: toDate ? timestampFromDate(toDate) : undefined,
				});
				setOptions(owners);
			} catch (err) {
				Toaster.error(err as Error);
			}
		} else if (ownerSearchQuery.length === 0) {
			setOptions([]);
		}
	};

	return { term, setTerm, options, handleTermChange };
}

function OwnerSearchCombobox({
	selected,
	onSelectedChange,
	term,
	onTermChange,
	options,
	placeholder = "post owner search",
	inputId,
	inputName,
	inputAutoFocus = false,
	onInputBlur,
	renderBadge,
}: {
	selected: OwnerPostType[];
	onSelectedChange: (value: OwnerPostType[]) => void;
	term: string;
	onTermChange: (value: string) => void | Promise<void>;
	options: OwnerPostType[];
	placeholder?: string;
	inputId?: string;
	inputName?: string;
	inputAutoFocus?: boolean;
	onInputBlur?: () => void;
	renderBadge?: (item: OwnerPostType, chip: ReactNode) => ReactNode;
}) {
	const anchor = useComboboxAnchor();

	const searchOptions = options.filter(
		(item1) =>
			item1.owner.includes(term) &&
			selected.filter((item2) => item2.owner === item1.owner && item2.type === item1.type).length === 0,
	);
	const showTypedSearchQuery = selected.filter(({ owner, type }) => owner === term && type === -1).length === 0;

	return (
		<Combobox
			multiple
			items={term.length > 0 ? [term, ...options] : options}
			value={selected}
			onValueChange={(value) => {
				if (value === null) {
					return;
				}
				const removedOwners = selected.filter(
					(item) => !value.some((next) => next.owner === item.owner && next.type === item.type),
				);
				onSelectedChange(value);
				// Deleting a chip keeps its text in the input so the owner can be edited.
				const removedOwner = removedOwners.at(-1);
				if (removedOwner) {
					void onTermChange(removedOwner.owner);
				}
			}}
		>
			<ComboboxChips className="my-2" ref={anchor}>
				<ComboboxValue>
					{(values: OwnerPostType[]) => (
						<Fragment>
							{values.map(({ owner, type }) => {
								const chip = (
									<ComboboxChip key={`search-chip-${type}-${owner}`}>
										<PlatformIcon type={type} />
										{owner}
									</ComboboxChip>
								);
								return (
									<Fragment key={`${owner}-${type}`}>
										{renderBadge ? renderBadge({ owner, type }, chip) : chip}
									</Fragment>
								);
							})}
							<ComboboxChipsInput
								id={inputId}
								name={inputName}
								autoFocus={inputAutoFocus}
								placeholder={placeholder}
								value={term}
								onBlur={onInputBlur}
								onKeyDown={(e) => {
									// Base UI removes the last chip on Backspace in this same
									// event, and the removed owner's text is restored to the
									// input. Prevent the browser from then applying that
									// Backspace to the restored text and deleting its last
									// character.
									if (e.key === "Backspace" && term === "" && selected.length > 0) {
										e.preventDefault();
									}
								}}
								onChange={(e) => {
									void onTermChange(e.target.value);
								}}
							/>
							<InputGroupAddon>
								<SearchIcon />
							</InputGroupAddon>
						</Fragment>
					)}
				</ComboboxValue>
			</ComboboxChips>
			{term.length > 0 && (showTypedSearchQuery || searchOptions.length > 0) ? (
				<ComboboxContent>
					<ComboboxList>
						{showTypedSearchQuery && (
							<ComboboxGroup>
								<ComboboxLabel>Search Term</ComboboxLabel>
								{
									<ComboboxItem key="search-term" value={{ owner: term, type: -1 } as OwnerPostType}>
										{term}
									</ComboboxItem>
								}
							</ComboboxGroup>
						)}
						{searchOptions.length > 0 && (
							<ComboboxGroup>
								<ComboboxLabel>Post Owners</ComboboxLabel>
								{searchOptions.map((item) => (
									<ComboboxItem key={`search-${item.type}-${item.owner}`} value={item}>
										<PlatformIcon type={item.type} />
										{item.owner}
									</ComboboxItem>
								))}
							</ComboboxGroup>
						)}
					</ComboboxList>
				</ComboboxContent>
			) : null}
		</Combobox>
	);
}

export function PostOwnerSearchField({
	value,
	onChange,
	getQueryContext,
	demo = false,
	placeholder,
	renderBadge,
}: {
	value: OwnerPostType[];
	onChange: (value: OwnerPostType[]) => void;
	getQueryContext: () => OwnerSearchQueryContext;
	demo?: boolean;
	placeholder?: string;
	renderBadge?: (item: OwnerPostType, chip: ReactNode) => ReactNode;
}) {
	const { term, setTerm, options, handleTermChange } = useOwnerSearch({ getQueryContext, demo });

	return (
		<OwnerSearchCombobox
			selected={value}
			options={options}
			term={term}
			placeholder={placeholder}
			renderBadge={renderBadge}
			onTermChange={handleTermChange}
			onSelectedChange={(next) => {
				onChange(next);
				setTerm("");
			}}
		/>
	);
}

export function SinglePostOwnerSearchField({
	value,
	onChange,
	getQueryContext,
	demo = false,
	placeholder,
	inputId,
	inputName,
	inputAutoFocus = false,
	onInputBlur,
	initialType = -1,
}: {
	value: string;
	onChange: (owner: string) => void;
	getQueryContext: () => OwnerSearchQueryContext;
	demo?: boolean;
	placeholder?: string;
	inputId?: string;
	inputName?: string;
	inputAutoFocus?: boolean;
	onInputBlur?: () => void;
	initialType?: PostType | -1;
}) {
	const { term, setTerm, options, handleTermChange } = useOwnerSearch({ getQueryContext, demo });
	const [selection, setSelection] = useState<OwnerPostType | null>(() =>
		value ? { owner: value, type: initialType } : null,
	);
	const lastEmittedRef = useRef(value);

	useEffect(() => {
		if (value !== lastEmittedRef.current) {
			lastEmittedRef.current = value;
			setSelection(value ? { owner: value, type: initialType } : null);
			setTerm("");
		}
	}, [value, initialType, setTerm]);

	const emit = (owner: string) => {
		lastEmittedRef.current = owner;
		onChange(owner);
	};

	return (
		<OwnerSearchCombobox
			selected={selection ? [selection] : []}
			options={options}
			term={term}
			placeholder={placeholder}
			inputId={inputId}
			inputName={inputName}
			inputAutoFocus={inputAutoFocus}
			onInputBlur={onInputBlur}
			onTermChange={(nextTerm) => {
				if (selection) {
					setSelection(null);
				}
				emit(nextTerm);
				return handleTermChange(nextTerm);
			}}
			onSelectedChange={(next) => {
				setTerm("");
				if (next.length === 0) {
					setSelection(null);
					emit("");
					return;
				}
				const picked = next[next.length - 1]!;
				setSelection(picked);
				emit(picked.owner);
			}}
		/>
	);
}
