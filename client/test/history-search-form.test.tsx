import { create } from "@bufbuild/protobuf";
import { timestampDate, timestampFromDate } from "@bufbuild/protobuf/wkt";
import { Code, ConnectError, createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

import {
	HistoryOwnersResponse_HistoryOwnerSchema,
	HistoryOwnersResponseSchema,
	HistoryResponseSchema,
	PostType,
	RakerServer,
	ScrapeResponseSchema,
	UserCategoriesResponseSchema,
	type HistoryOwnersRequest,
	type HistoryOwnersResponse,
	type HistoryRequest,
	type HistoryResponse,
	type ScrapeResponse,
	type UserCategoriesResponse,
} from "@/buf/raker/v1/raker_pb";
import { toast, Toaster } from "@/components/ui/toast";
import { DemoModeProvider } from "@/hooks/demo-mode-provider";
import { UserProvider } from "@/hooks/user-provider";
import { formatDateOnly } from "@/lib/utils";
import { HistorySearchForm } from "@/routes/history";

vi.mock("@tanstack/react-router", async () => {
	const actual = await vi.importActual<typeof import("@tanstack/react-router")>("@tanstack/react-router");
	return {
		...actual,
		Link: ({ children, to, ...props }: { children?: React.ReactNode; to?: string }) => (
			<a href={to ?? "#"} {...props}>
				{children}
			</a>
		),
	};
});

function setAuthCookie(username = "tester") {
	const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
	const payload = btoa(JSON.stringify({ username }));
	document.cookie = `jwt=${header}.${payload}.signature; path=/`;
}

function makeScrapeItem({
	postType,
	postOwner,
	post,
	postDate,
	categories,
	hasCoordinates = false,
}: {
	postType: PostType;
	postOwner: string;
	post: string;
	postDate: Date;
	categories: string[];
	hasCoordinates?: boolean;
}): ScrapeResponse {
	return create(ScrapeResponseSchema, {
		postType,
		postOwner,
		post,
		postDate: timestampFromDate(postDate),
		files: [`${post}.jpg`],
		categories,
		incognito: false,
		issueLog: [],
		...(hasCoordinates ? { coordinates: { latitude: -33.8688, longitude: 151.2093 } } : {}),
	});
}

const mockDataset: ScrapeResponse[] = [
	makeScrapeItem({
		postType: PostType.Instagram,
		postOwner: "alice_ig",
		post: "ig-post-1",
		postDate: new Date(2025, 2, 10, 12, 0, 0),
		categories: ["travel", "food"],
	}),
	makeScrapeItem({
		postType: PostType.Story,
		postOwner: "alice_ig",
		post: "story-post-2",
		postDate: new Date(2025, 2, 15, 14, 30, 0),
		categories: ["travel"],
	}),
	makeScrapeItem({
		postType: PostType.TikTok,
		postOwner: "bob_tt",
		post: "tt-post-3",
		postDate: new Date(2025, 2, 20, 9, 15, 0),
		categories: ["food", "art"],
	}),
	makeScrapeItem({
		postType: PostType.Threads,
		postOwner: "alicia_th",
		post: "threads-post-4",
		postDate: new Date(2025, 3, 5, 18, 0, 0),
		categories: ["art"],
	}),
];

function filterDataset(dataset: ScrapeResponse[], req: HistoryRequest): ScrapeResponse[] {
	const from = req.fromDate ? timestampDate(req.fromDate) : undefined;
	const to = req.toDate ? timestampDate(req.toDate) : undefined;

	return dataset.filter((item) => {
		if (req.types.length > 0 && !req.types.includes(item.postType)) {
			return false;
		}

		if (req.categories.length > 0) {
			const matchesCategories = req.exclusive
				? req.categories.every((category) => item.categories.includes(category))
				: req.categories.some((category) => item.categories.includes(category));
			if (!matchesCategories) {
				return false;
			}
		}

		if (req.owners.length > 0 && !req.owners.includes(item.postOwner)) {
			return false;
		}

		if (req.onlyWithCoordinates && !item.coordinates) {
			return false;
		}

		if (req.onlyVideo && !item.files.some((file) => /\.(mp4|webm)$/i.test(file))) {
			return false;
		}

		if (item.postDate) {
			const itemDate = timestampDate(item.postDate);
			if (from && itemDate < from) {
				return false;
			}
			if (to && itemDate > to) {
				return false;
			}
		}

		return true;
	});
}

function createMockServer({
	availableCategories = ["travel", "food", "art"],
	dataset = mockDataset,
	searchHistoryImpl,
	searchHistoryOwnersImpl,
}: {
	availableCategories?: string[];
	dataset?: ScrapeResponse[];
	searchHistoryImpl?: (req: HistoryRequest) => Promise<HistoryResponse>;
	searchHistoryOwnersImpl?: (req: HistoryOwnersRequest) => Promise<HistoryOwnersResponse>;
} = {}) {
	const getUserCategoriesSpy = vi.fn<() => Promise<UserCategoriesResponse>>(async () =>
		create(UserCategoriesResponseSchema, {
			categories: availableCategories,
		}),
	);

	const searchHistorySpy = vi.fn<(req: HistoryRequest) => Promise<HistoryResponse>>(async (req: HistoryRequest) => {
		if (searchHistoryImpl) {
			return searchHistoryImpl(req);
		}
		const histories = filterDataset(dataset, req);
		return create(HistoryResponseSchema, {
			histories,
			totalCount: BigInt(histories.length),
		});
	});

	const searchHistoryOwnersSpy = vi.fn<(req: HistoryOwnersRequest) => Promise<HistoryOwnersResponse>>(
		async (req: HistoryOwnersRequest) => {
			if (searchHistoryOwnersImpl) {
				return searchHistoryOwnersImpl(req);
			}
			const seen = new Set<string>();
			const matchingOwners = dataset
				.filter((item) => {
					if (req.types.length > 0 && !req.types.includes(item.postType)) {
						return false;
					}
					if (req.categories.length > 0) {
						const matchesCategories = req.exclusive
							? req.categories.every((c) => item.categories.includes(c))
							: req.categories.some((c) => item.categories.includes(c));
						if (!matchesCategories) {
							return false;
						}
					}
					return item.postOwner.toLowerCase().includes(req.owner.toLowerCase());
				})
				.filter((item) => {
					const key = `${item.postType}:${item.postOwner}`;
					if (seen.has(key)) {
						return false;
					}
					seen.add(key);
					return true;
				})
				.map((item) =>
					create(HistoryOwnersResponse_HistoryOwnerSchema, {
						owner: item.postOwner,
						type: item.postType,
					}),
				);

			return create(HistoryOwnersResponseSchema, {
				owners: matchingOwners,
			});
		},
	);

	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, {
			getUserCategories: getUserCategoriesSpy,
			searchHistory: searchHistorySpy,
			searchHistoryOwners: searchHistoryOwnersSpy,
		});
	});

	return {
		transport,
		getUserCategoriesSpy,
		searchHistorySpy,
		searchHistoryOwnersSpy,
	};
}

type SearchFormProps = Partial<ComponentProps<typeof HistorySearchForm>>;

function renderHistorySearchForm(
	props: SearchFormProps = {},
	serverOptions: Parameters<typeof createMockServer>[0] = {},
	{ demoMode = false }: { demoMode?: boolean } = {},
) {
	setAuthCookie("tester");
	localStorage.setItem("raker-ui-demo-mode", demoMode ? "true" : "false");
	const server = createMockServer(serverOptions);
	const queryClient = new QueryClient({
		defaultOptions: {
			queries: { retry: false },
			mutations: { retry: false },
		},
	});

	const onSuccessSpy = vi.fn<NonNullable<SearchFormProps["onSuccess"]>>();
	const onErrorSpy = vi.fn<NonNullable<SearchFormProps["onError"]>>();
	const onSearchSubmitSpy = vi.fn<NonNullable<SearchFormProps["onSearchSubmit"]>>();
	const setHistorySearchPendingSpy = vi.fn<(value: boolean | ((prev: boolean) => boolean)) => void>();
	const setExclusiveSpy = vi.fn<(value: boolean | ((prev: boolean) => boolean)) => void>();

	function Harness({ formProps }: { formProps: SearchFormProps }) {
		const [histories, setHistories] = useState<ScrapeResponse[]>([]);
		const [totalCount, setTotalCount] = useState(0n);
		const [exclusiveState, setExclusiveState] = useState(formProps.exclusive ?? false);

		return (
			<>
				<HistorySearchForm
					dates={{ from: undefined, to: undefined }}
					autoSubmit={false}
					setHistories={setHistories}
					setTotalCount={setTotalCount}
					setHistorySearchPending={setHistorySearchPendingSpy}
					setExclusive={(value) => {
						setExclusiveSpy(value);
						setExclusiveState(value);
					}}
					onSuccess={onSuccessSpy}
					onError={onErrorSpy}
					onSearchSubmit={onSearchSubmitSpy}
					{...formProps}
				/>
				<div data-testid="results-summary">
					<span data-testid="total-count">{totalCount.toString()}</span>
					<span data-testid="applied-exclusive">{String(exclusiveState)}</span>
				</div>
				<ul data-testid="results-list">
					{histories.map((item) => (
						<li key={`${item.postType}-${item.postOwner}-${item.post}`} data-testid="result-item">
							{item.postOwner}:{item.post}
						</li>
					))}
				</ul>
			</>
		);
	}

	const view = render(
		<TransportProvider transport={server.transport}>
			<QueryClientProvider client={queryClient}>
				<DemoModeProvider>
					<UserProvider>
						<Harness formProps={props} />
						<Toaster />
					</UserProvider>
				</DemoModeProvider>
			</QueryClientProvider>
		</TransportProvider>,
	);

	return {
		...view,
		...server,
		queryClient,
		onSuccessSpy,
		onErrorSpy,
		onSearchSubmitSpy,
		setHistorySearchPendingSpy,
		setExclusiveSpy,
		rerenderWithProps(nextProps: SearchFormProps) {
			view.rerender(
				<TransportProvider transport={server.transport}>
					<QueryClientProvider client={queryClient}>
						<DemoModeProvider>
							<UserProvider>
								<Harness formProps={nextProps} />
								<Toaster />
							</UserProvider>
						</DemoModeProvider>
					</QueryClientProvider>
				</TransportProvider>,
			);
		},
	};
}

async function openFiltersPanel() {
	const trigger = document.querySelector<HTMLButtonElement>('[data-slot="collapsible-trigger"]');
	if (!trigger) {
		throw new Error("Collapsible trigger not found");
	}
	if (trigger.getAttribute("aria-expanded") !== "true") {
		fireEvent.click(trigger);
	}
	await waitFor(() => {
		expect(trigger.getAttribute("aria-expanded")).toBe("true");
	});
	return trigger;
}

function submitSearchForm() {
	fireEvent.click(screen.getByRole("button", { name: "Search" }));
}

function getPostTypeInput(suffix: string): HTMLInputElement {
	const el = document.querySelector<HTMLInputElement>(`input[id$="-${suffix}"]`);
	if (!el) {
		throw new Error(`Post type checkbox input ending in -${suffix} not found`);
	}
	return el;
}

function getPostTypeCheckboxRole(suffix: string): HTMLElement {
	const input = getPostTypeInput(suffix);
	const checkboxRole = input.closest('[data-slot="field"]')?.querySelector<HTMLElement>('[role="checkbox"]');
	if (!checkboxRole) {
		throw new Error(`Post type checkbox role element ending in -${suffix} not found`);
	}
	return checkboxRole;
}

function getCategoryCheckbox(category: string): HTMLElement {
	const el = document.getElementById(`search-category-${category}`);
	if (!el) {
		throw new Error(`Category checkbox search-category-${category} not found`);
	}
	return el;
}

function isCategoryChecked(category: string): boolean {
	// The category id is on Base UI's hidden native input, whose `checked`
	// property reflects the selection (the visible root has no aria-checked).
	return (getCategoryCheckbox(category) as HTMLInputElement).checked;
}

function isPresetPressed(name: "All" | "None"): boolean {
	const item = screen.getByRole("button", { name });
	return item.getAttribute("aria-pressed") === "true" || item.hasAttribute("data-pressed");
}

function getExclusiveSwitch(): HTMLElement {
	const el = document.getElementById("search-category-exclusive");
	if (!el) {
		throw new Error("Exclusive switch not found");
	}
	return el;
}

function typeInOwnerSearch(input: HTMLInputElement, value: string) {
	fireEvent.change(input, { target: { value } });
	if (value.length > 0) {
		fireEvent.mouseDown(input);
	}
}

describe("HistorySearchForm", () => {
	describe("initial search & autoSubmit", () => {
		it("auto-submits once categories finish loading and renders server results", async () => {
			const { searchHistorySpy, onSuccessSpy, setHistorySearchPendingSpy } = renderHistorySearchForm({
				autoSubmit: true,
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				exclusive: false,
				// The unfiltered non-demo default is the user's full category list.
				categories: ["travel", "food", "art"],
				owners: [],
				page: 1n,
				pageSize: 30,
				demo: false,
			});

			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:ig-post-1",
				"alice_ig:story-post-2",
				"bob_tt:tt-post-3",
				"alicia_th:threads-post-4",
			]);
			expect(onSuccessSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					totalCount: 4n,
				}),
			);
			expect(setHistorySearchPendingSpy).toHaveBeenNthCalledWith(1, true);
			expect(setHistorySearchPendingSpy).toHaveBeenLastCalledWith(false);
		});

		it("does not auto-submit when autoSubmit is false until Search is clicked", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy).not.toHaveBeenCalled();

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});
		});
	});

	describe("post types filter", () => {
		it("filters search request and results by selected post types", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
				availablePostTypes: [PostType.Instagram, PostType.Story, PostType.TikTok, PostType.Threads],
				types: [PostType.Instagram, PostType.Story, PostType.TikTok, PostType.Threads],
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			await openFiltersPanel();

			// Deselect TikTok and Threads, leaving Instagram and Story selected
			fireEvent.click(getPostTypeInput("post-type-tiktok"));
			fireEvent.click(getPostTypeInput("post-type-threads"));

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0].types).toEqual([PostType.Instagram, PostType.Story]);

			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("2");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:ig-post-1",
				"alice_ig:story-post-2",
			]);
		});

		it("disables the last remaining post type checkbox so at least one type stays selected", async () => {
			const { getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
				availablePostTypes: [PostType.Instagram, PostType.TikTok],
				types: [PostType.Instagram, PostType.TikTok],
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			await openFiltersPanel();

			const instagramInput = getPostTypeInput("post-type-instagram");
			const instagramRole = getPostTypeCheckboxRole("post-type-instagram");
			const tiktokInput = getPostTypeInput("post-type-tiktok");

			expect(instagramInput.disabled).toBe(false);
			expect(instagramRole.getAttribute("aria-disabled")).not.toBe("true");
			fireEvent.click(tiktokInput);

			await waitFor(() => {
				expect(instagramInput.disabled).toBe(true);
				expect(instagramRole.getAttribute("aria-disabled")).toBe("true");
			});
		});

		it("hides post type filters when only one availablePostType is provided", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
				availablePostTypes: [PostType.TikTok],
				types: [PostType.Instagram, PostType.TikTok],
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			await openFiltersPanel();
			expect(screen.queryByText("Post Types")).toBeNull();

			submitSearchForm();
			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0].types).toEqual([PostType.TikTok]);
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual(["bob_tt:tt-post-3"]);
		});
	});

	describe("categories filter (exclusive on and off)", () => {
		it("searches inclusively when Exclusive is Off and exclusively when Exclusive is On", async () => {
			const { searchHistorySpy, setExclusiveSpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const trigger = await openFiltersPanel();
			expect(trigger.textContent).toContain("Exclusive: Off");
			expect(trigger.textContent).toContain("No categories selected");

			// Select "travel" and "food" with Exclusive Off (OR semantics)
			fireEvent.click(getCategoryCheckbox("travel"));
			fireEvent.click(getCategoryCheckbox("food"));

			await waitFor(() => {
				expect(trigger.textContent).toContain("travel");
				expect(trigger.textContent).toContain("food");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: ["travel", "food"],
				exclusive: false,
			});
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("3");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:ig-post-1",
				"alice_ig:story-post-2",
				"bob_tt:tt-post-3",
			]);
			expect(setExclusiveSpy).toHaveBeenLastCalledWith(false);

			// Toggle Exclusive On (AND semantics)
			fireEvent.click(getExclusiveSwitch());
			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: On");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});

			expect(searchHistorySpy.mock.calls[1]?.[0]).toMatchObject({
				categories: ["travel", "food"],
				exclusive: true,
			});
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("1");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual(["alice_ig:ig-post-1"]);
			expect(setExclusiveSpy).toHaveBeenLastCalledWith(true);

			// Toggle Exclusive back Off
			fireEvent.click(getExclusiveSwitch());
			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: Off");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(3);
			});
			expect(searchHistorySpy.mock.calls[2]?.[0].exclusive).toBe(false);
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("3");
			});
		});

		it("preserves an empty category selection on autoSubmit when Exclusive is On instead of expanding it to all categories", async () => {
			const { searchHistorySpy } = renderHistorySearchForm({
				autoSubmit: true,
				exclusive: true,
				categories: [],
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			// Exclusive with no categories selected matches only uncategorized
			// posts on the server, so the empty selection must be sent as-is
			// rather than expanded to the full category list.
			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				exclusive: true,
				categories: [],
			});

			const trigger = await openFiltersPanel();
			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: On");
				expect(trigger.textContent).toContain("No categories selected");
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(false);
				}
			});
			expect(searchHistorySpy).toHaveBeenCalledTimes(1);
		});

		it("preserves an empty category selection submitted with Exclusive On after the URL syncs it back", async () => {
			const { searchHistorySpy, onSearchSubmitSpy, rerenderWithProps } = renderHistorySearchForm({
				autoSubmit: true,
				exclusive: false,
				categories: [],
			});

			// The unfiltered non-exclusive default still expands to all categories.
			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				exclusive: false,
				categories: ["travel", "food", "art"],
			});

			const trigger = await openFiltersPanel();
			await waitFor(() => {
				expect(isCategoryChecked("travel")).toBe(true);
			});

			fireEvent.click(getExclusiveSwitch());
			for (const category of ["travel", "food", "art"]) {
				fireEvent.click(getCategoryCheckbox(category));
			}

			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: On");
				expect(trigger.textContent).toContain("No categories selected");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});
			expect(searchHistorySpy.mock.calls[1]?.[0]).toMatchObject({
				exclusive: true,
				categories: [],
			});
			expect(onSearchSubmitSpy).toHaveBeenCalledWith(
				expect.objectContaining({ categories: [], exclusive: true }),
			);

			// The parent syncs the submitted values into the URL (categories: []
			// is the stripped default) and back into the form props. That
			// round-trip must not revert the selection to all categories.
			rerenderWithProps({
				autoSubmit: true,
				exclusive: true,
				categories: [],
			});

			await waitFor(() => {
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(false);
				}
			});
			const syncedTrigger = document.querySelector('[data-slot="collapsible-trigger"]');
			expect(syncedTrigger?.textContent).toContain("Exclusive: On");
			expect(syncedTrigger?.textContent).toContain("No categories selected");
			expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			expect(searchHistorySpy.mock.calls[1]?.[0]).toMatchObject({
				exclusive: true,
				categories: [],
			});
		});

		it("selects all categories with Exclusive off when the All preset toggle is pressed", async () => {
			const { searchHistorySpy, getUserCategoriesSpy, rerenderWithProps } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const trigger = await openFiltersPanel();

			// The preset toggle group stretches to the toggle chips' height (no
			// fixed h-9) so it lines up vertically with Exclusive/Only Video,
			// and its items fill that height. The initial selection (no
			// categories, Exclusive off) matches neither preset.
			const presetGroup = document.querySelector('[data-slot="toggle-group"]');
			expect(presetGroup?.classList.contains("h-auto")).toBe(true);
			expect(presetGroup?.classList.contains("self-stretch")).toBe(true);
			expect(presetGroup?.classList.contains("h-9")).toBe(false);
			for (const name of ["All", "None"] as const) {
				const item = screen.getByRole("button", { name });
				expect(item.classList.contains("h-full")).toBe(true);
				expect(item.classList.contains("h-9")).toBe(false);
				expect(isPresetPressed(name)).toBe(false);
			}

			// Start from a partial selection with Exclusive on, so the toggle
			// has to flip both the categories and the exclusive flag.
			fireEvent.click(getCategoryCheckbox("travel"));
			fireEvent.click(getExclusiveSwitch());
			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: On");
				expect(isCategoryChecked("travel")).toBe(true);
				expect(isCategoryChecked("food")).toBe(false);
				// A partial selection is neither preset, so nothing is pressed.
				expect(isPresetPressed("All")).toBe(false);
				expect(isPresetPressed("None")).toBe(false);
			});

			fireEvent.click(screen.getByRole("button", { name: "All" }));

			// Pressing a preset updates the form state only; it does not search yet.
			expect(searchHistorySpy).not.toHaveBeenCalled();
			await waitFor(() => {
				expect(isPresetPressed("All")).toBe(true);
				expect(isPresetPressed("None")).toBe(false);
				expect(trigger.textContent).toContain("Exclusive: Off");
				expect(trigger.textContent).toContain("travel");
				expect(trigger.textContent).toContain("food");
				expect(trigger.textContent).toContain("art");
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(true);
				}
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: ["travel", "food", "art"],
				exclusive: false,
			});
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});

			// The submitted values synced back through the URL must be preserved
			// without re-running the search.
			rerenderWithProps({
				autoSubmit: true,
				exclusive: false,
				categories: ["travel", "food", "art"],
			});
			await waitFor(() => {
				expect(isPresetPressed("All")).toBe(true);
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(true);
				}
			});
			expect(searchHistorySpy).toHaveBeenCalledTimes(1);
		});

		it("selects no categories with Exclusive on when the None preset toggle is pressed and preserves it through the URL sync", async () => {
			const { searchHistorySpy, onSearchSubmitSpy, getUserCategoriesSpy, rerenderWithProps } =
				renderHistorySearchForm({
					autoSubmit: false,
				});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const trigger = await openFiltersPanel();

			// Start from a partial selection with Exclusive off.
			fireEvent.click(getCategoryCheckbox("travel"));
			fireEvent.click(getCategoryCheckbox("food"));
			await waitFor(() => {
				expect(trigger.textContent).toContain("Exclusive: Off");
				expect(isCategoryChecked("travel")).toBe(true);
				expect(isCategoryChecked("food")).toBe(true);
				// A partial selection is neither preset, so nothing is pressed.
				expect(isPresetPressed("All")).toBe(false);
				expect(isPresetPressed("None")).toBe(false);
			});

			fireEvent.click(screen.getByRole("button", { name: "None" }));

			// Pressing a preset updates the form state only; it does not search yet.
			expect(searchHistorySpy).not.toHaveBeenCalled();
			await waitFor(() => {
				expect(isPresetPressed("None")).toBe(true);
				expect(isPresetPressed("All")).toBe(false);
				expect(trigger.textContent).toContain("Exclusive: On");
				expect(trigger.textContent).toContain("No categories selected");
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(false);
				}
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: [],
				exclusive: true,
			});
			expect(onSearchSubmitSpy).toHaveBeenCalledWith(
				expect.objectContaining({ categories: [], exclusive: true }),
			);

			// The parent syncs the submitted values into the URL (categories: []
			// is the stripped default) and back into the form props. That
			// round-trip must not revert the empty selection to all categories.
			rerenderWithProps({
				autoSubmit: true,
				exclusive: true,
				categories: [],
			});
			await waitFor(() => {
				expect(isPresetPressed("None")).toBe(true);
				for (const category of ["travel", "food", "art"]) {
					expect(isCategoryChecked(category)).toBe(false);
				}
			});
			const syncedTrigger = document.querySelector('[data-slot="collapsible-trigger"]');
			expect(syncedTrigger?.textContent).toContain("Exclusive: On");
			expect(syncedTrigger?.textContent).toContain("No categories selected");
			expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: [],
				exclusive: true,
			});
		});

		it("filters out unknown incoming categories on autoSubmit", async () => {
			const { searchHistorySpy } = renderHistorySearchForm(
				{
					autoSubmit: true,
					categories: ["travel", "nonexistent"],
					exclusive: true,
				},
				{
					availableCategories: ["travel", "food", "art"],
				},
			);

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: ["travel"],
				exclusive: true,
			});
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("2");
			});
		});
	});

	describe("date range filter", () => {
		it("filters by start and end dates, updates summary text, and clears dates", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const trigger = await openFiltersPanel();

			// Open DatePickerRange popover
			fireEvent.click(screen.getByRole("button", { name: "Pick a date" }));

			const startInput = await screen.findByLabelText("Start date");
			const endInput = await screen.findByLabelText("End date");

			fireEvent.change(startInput, { target: { value: "2025-03-14" } });
			fireEvent.keyDown(startInput, { key: "Enter" });

			fireEvent.change(endInput, { target: { value: "2025-03-21" } });
			fireEvent.keyDown(endInput, { key: "Enter" });

			const expectedFromLabel = formatDateOnly(new Date(2025, 2, 14));
			const expectedToLabel = formatDateOnly(new Date(2025, 2, 21));

			await waitFor(() => {
				expect(trigger.textContent).toContain(`From ${expectedFromLabel} to ${expectedToLabel}`);
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			const firstReq = searchHistorySpy.mock.calls[0]?.[0];
			expect(firstReq.fromDate).toBeDefined();
			expect(firstReq.toDate).toBeDefined();
			expect(timestampDate(firstReq.fromDate!)).toEqual(new Date(2025, 2, 14, 0, 0, 0, 0));
			expect(timestampDate(firstReq.toDate!)).toEqual(new Date(2025, 2, 21, 23, 59, 59, 999));

			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("2");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:story-post-2",
				"bob_tt:tt-post-3",
			]);

			// Re-open DatePickerRange popover and clear date range
			const datePickerButton = document.getElementById("date-picker-range");
			if (!datePickerButton) {
				throw new Error("Date picker trigger button not found");
			}
			fireEvent.click(datePickerButton);
			fireEvent.click(await screen.findByRole("button", { name: "Clear" }));

			await waitFor(() => {
				expect(trigger.textContent).not.toContain(`From ${expectedFromLabel}`);
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});
			expect(searchHistorySpy.mock.calls[1]?.[0].fromDate).toBeUndefined();
			expect(searchHistorySpy.mock.calls[1]?.[0].toDate).toBeUndefined();
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});
		});

		it("displays 'On <date>' when start and end dates are the same day", async () => {
			const singleDay = new Date(2025, 2, 10);
			const { searchHistorySpy } = renderHistorySearchForm({
				autoSubmit: true,
				dates: { from: singleDay, to: singleDay },
			});

			const trigger = document.querySelector('[data-slot="collapsible-trigger"]');
			expect(trigger?.textContent).toContain(`On ${formatDateOnly(singleDay)}`);

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("1");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual(["alice_ig:ig-post-1"]);
		});
	});

	describe("post owners filter", () => {
		it("queries searchHistoryOwners at 4 characters, selects an owner chip, and removes it", async () => {
			const { searchHistorySpy, searchHistoryOwnersSpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");

			// Fewer than 4 characters should not trigger searchHistoryOwners
			typeInOwnerSearch(ownerInput, "ali");
			expect(searchHistoryOwnersSpy).not.toHaveBeenCalled();

			// Reaching 4 characters triggers searchHistoryOwners
			typeInOwnerSearch(ownerInput, "alic");

			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistoryOwnersSpy.mock.calls[0]?.[0]).toMatchObject({
				owner: "alic",
				exclusive: false,
				categories: [],
			});

			// Combobox popup should display matching server owners (alice_ig appears for Instagram and Story)
			const popup = await screen.findByText("Post Owners");
			const listContainer = popup.closest('[data-slot="combobox-list"]') as HTMLElement;
			const aliceOptions = await within(listContainer).findAllByText("alice_ig");

			fireEvent.click(aliceOptions[0]!);

			await waitFor(() => {
				expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("alice_ig");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["alice_ig"]);
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("2");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:ig-post-1",
				"alice_ig:story-post-2",
			]);

			// Remove the owner chip and re-search
			const removeBtn = document.querySelector<HTMLElement>('[data-slot="combobox-chip-remove"]');
			if (!removeBtn) {
				throw new Error("Combobox chip remove button not found");
			}
			fireEvent.click(removeBtn);

			await waitFor(() => {
				expect(document.querySelector('[data-slot="combobox-chip"]')).toBeNull();
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});
			expect(searchHistorySpy.mock.calls[1]?.[0].owners).toEqual([]);
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});
		});

		it("allows selecting the raw typed Search Term as an owner filter", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
			typeInOwnerSearch(ownerInput, "bob_tt");

			const searchTermGroupLabel = await screen.findByText("Search Term");
			const searchTermGroup = searchTermGroupLabel.closest('[data-slot="combobox-group"]') as HTMLElement;
			fireEvent.click(within(searchTermGroup).getByText("bob_tt"));

			await waitFor(() => {
				expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("bob_tt");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["bob_tt"]);
			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("1");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual(["bob_tt:tt-post-3"]);
		});

		it("does not query owners below four characters and refetches only when the four-character prefix changes", async () => {
			const { searchHistoryOwnersSpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");

			typeInOwnerSearch(ownerInput, "a");
			typeInOwnerSearch(ownerInput, "al");
			typeInOwnerSearch(ownerInput, "ali");
			expect(searchHistoryOwnersSpy).not.toHaveBeenCalled();
			expect(await screen.findByText("Search Term")).toBeTruthy();

			typeInOwnerSearch(ownerInput, "alic");
			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistoryOwnersSpy.mock.calls[0]?.[0].owner).toBe("alic");

			// Typing past four characters with the same prefix does not refetch.
			typeInOwnerSearch(ownerInput, "alice");
			expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);

			// Changing the first four characters refetches with the truncated prefix.
			typeInOwnerSearch(ownerInput, "xlice");
			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(2);
			});
			expect(searchHistoryOwnersSpy.mock.calls[1]?.[0].owner).toBe("xlic");
		});

		it("excludes an already-selected owner and type from suggestions but keeps the same owner on another type", async () => {
			const { searchHistorySpy, searchHistoryOwnersSpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
			typeInOwnerSearch(ownerInput, "alic");

			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
			});

			const popup = await screen.findByText("Post Owners");
			const listContainer = popup.closest('[data-slot="combobox-list"]') as HTMLElement;
			const aliceOptions = await within(listContainer).findAllByText("alice_ig");
			expect(aliceOptions).toHaveLength(2);

			fireEvent.click(aliceOptions[0]!);

			await waitFor(() => {
				expect(document.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(1);
			});

			typeInOwnerSearch(ownerInput, "alic");
			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(2);
			});

			const secondPopup = await screen.findByText("Post Owners");
			const secondListContainer = secondPopup.closest('[data-slot="combobox-list"]') as HTMLElement;
			const remainingAliceOptions = await within(secondListContainer).findAllByText("alice_ig");
			expect(remainingAliceOptions).toHaveLength(1);

			fireEvent.click(remainingAliceOptions[0]!);

			await waitFor(() => {
				expect(document.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(2);
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			// Owner strings are sent to searchHistory without their types, even when duplicated.
			expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["alice_ig", "alice_ig"]);
		});

		it("shows an error toast when the owners query fails and still allows selecting the typed search term", async () => {
			const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
			const toastAddSpy = vi.spyOn(toast, "add");

			try {
				const { searchHistorySpy, searchHistoryOwnersSpy, getUserCategoriesSpy } = renderHistorySearchForm(
					{ autoSubmit: false },
					{
						searchHistoryOwnersImpl: async () => {
							throw new ConnectError("owners unavailable", Code.Internal);
						},
					},
				);

				await waitFor(() => {
					expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
				});

				const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
				typeInOwnerSearch(ownerInput, "bob_tt");

				await waitFor(() => {
					expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
					expect(toastAddSpy).toHaveBeenCalled();
				});
				expect(searchHistoryOwnersSpy.mock.calls[0]?.[0].owner).toBe("bob_");

				const searchTermGroupLabel = await screen.findByText("Search Term");
				const searchTermGroup = searchTermGroupLabel.closest('[data-slot="combobox-group"]') as HTMLElement;
				fireEvent.click(within(searchTermGroup).getByText("bob_tt"));

				await waitFor(() => {
					expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("bob_tt");
				});

				submitSearchForm();

				await waitFor(() => {
					expect(searchHistorySpy).toHaveBeenCalledTimes(1);
				});
				expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["bob_tt"]);
			} finally {
				consoleErrorSpy.mockRestore();
			}
		});

		it("renders owners supplied through props as removable chips", async () => {
			const { searchHistorySpy, getUserCategoriesSpy } = renderHistorySearchForm({
				autoSubmit: false,
				owners: [
					{ owner: "alice_ig", type: PostType.Instagram },
					{ owner: "bob_tt", type: -1 },
				],
			});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			const chips = document.querySelectorAll('[data-slot="combobox-chip"]');
			expect(chips).toHaveLength(2);
			expect(chips[0]?.textContent).toContain("alice_ig");
			expect(chips[1]?.textContent).toContain("bob_tt");

			const removeBtn = document.querySelector<HTMLElement>('[data-slot="combobox-chip-remove"]');
			if (!removeBtn) {
				throw new Error("Combobox chip remove button not found");
			}
			fireEvent.click(removeBtn);

			await waitFor(() => {
				expect(document.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(1);
				expect(document.querySelector('[data-slot="combobox-chip"]')?.textContent).toContain("bob_tt");
			});

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["bob_tt"]);
		});

		it("syncs updated owners from props into the search field badges and re-runs the search", async () => {
			const { searchHistorySpy, rerenderWithProps } = renderHistorySearchForm({
				autoSubmit: true,
				owners: [{ owner: "alice_ig", type: PostType.Instagram }],
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
				expect(screen.getByTestId("total-count").textContent).toBe("2");
			});
			expect(searchHistorySpy.mock.calls[0]?.[0].owners).toEqual(["alice_ig"]);
			expect(document.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(1);

			// Mirrors an owners-only URL change (e.g. an owner badge link): the
			// form should show the added badge and search with both owners.
			rerenderWithProps({
				autoSubmit: true,
				owners: [
					{ owner: "alice_ig", type: PostType.Instagram },
					{ owner: "bob_tt", type: PostType.TikTok },
				],
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
				expect(screen.getByTestId("total-count").textContent).toBe("3");
			});
			expect(searchHistorySpy.mock.calls[1]?.[0].owners).toEqual(["alice_ig", "bob_tt"]);

			const chips = document.querySelectorAll('[data-slot="combobox-chip"]');
			expect(chips).toHaveLength(2);
			expect(chips[0]?.textContent).toContain("alice_ig");
			expect(chips[1]?.textContent).toContain("bob_tt");
		});

		it("syncs owners into the badges without re-running the search when the next auto-submit is skipped after a rename", async () => {
			const skipNextAutoSubmitRef = { current: false };
			const { searchHistorySpy, rerenderWithProps } = renderHistorySearchForm({
				autoSubmit: true,
				skipNextAutoSubmitRef,
				owners: [{ owner: "alice_ig", type: PostType.Instagram }],
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			// Mirrors History.handlePostOwnerRenamed: results already updated in
			// place, owners in the URL updated, skip the triggered search once.
			skipNextAutoSubmitRef.current = true;
			rerenderWithProps({
				autoSubmit: true,
				skipNextAutoSubmitRef,
				owners: [
					{ owner: "alice_ig", type: PostType.Instagram },
					{ owner: "bob_tt", type: PostType.TikTok },
				],
			});

			await waitFor(() => {
				expect(document.querySelectorAll('[data-slot="combobox-chip"]')).toHaveLength(2);
			});
			expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			expect(skipNextAutoSubmitRef.current).toBe(false);

			// The skip is one-shot: a later pagination change searches again.
			rerenderWithProps({
				autoSubmit: true,
				skipNextAutoSubmitRef,
				owners: [
					{ owner: "alice_ig", type: PostType.Instagram },
					{ owner: "bob_tt", type: PostType.TikTok },
				],
				currentPage: 2n,
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});
			expect(searchHistorySpy.mock.calls[1]?.[0].owners).toEqual(["alice_ig", "bob_tt"]);
		});

		it("does not skip the search for a non-owners change when a stale skip flag is present", async () => {
			const skipNextAutoSubmitRef = { current: false };
			const { searchHistorySpy, rerenderWithProps } = renderHistorySearchForm({
				autoSubmit: true,
				skipNextAutoSubmitRef,
				owners: [{ owner: "alice_ig", type: PostType.Instagram }],
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			// A rename that leaves the URL owners unchanged never runs the
			// auto-submit effect, so its flag can still be set when the user
			// later changes page; that search must not be suppressed.
			skipNextAutoSubmitRef.current = true;
			rerenderWithProps({
				autoSubmit: true,
				skipNextAutoSubmitRef,
				owners: [{ owner: "alice_ig", type: PostType.Instagram }],
				currentPage: 2n,
			});

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(2);
			});
			expect(skipNextAutoSubmitRef.current).toBe(false);
		});
	});

	describe("combined filters, callbacks, and error handling", () => {
		it("combines post types, exclusive categories, date range, and owner filters in one search", async () => {
			const { searchHistorySpy, searchHistoryOwnersSpy, onSearchSubmitSpy, getUserCategoriesSpy } =
				renderHistorySearchForm({
					autoSubmit: false,
					onlyWithCoordinates: false,
					currentPage: 2n,
					pageSize: 15,
				});

			await waitFor(() => {
				expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
			});

			await openFiltersPanel();

			// Restrict post types to Instagram + Story
			fireEvent.click(getPostTypeInput("post-type-tiktok"));
			fireEvent.click(getPostTypeInput("post-type-threads"));
			fireEvent.click(getPostTypeInput("post-type-highlight"));
			fireEvent.click(getPostTypeInput("post-type-snapchat"));
			fireEvent.click(getPostTypeInput("post-type-vsco"));

			// Select categories travel + food with Exclusive On
			fireEvent.click(getCategoryCheckbox("travel"));
			fireEvent.click(getCategoryCheckbox("food"));
			fireEvent.click(getExclusiveSwitch());

			// Set date range covering 2025-03-01 to 2025-03-16
			fireEvent.click(screen.getByRole("button", { name: "Pick a date" }));
			const startInput = await screen.findByLabelText("Start date");
			const endInput = await screen.findByLabelText("End date");
			fireEvent.change(startInput, { target: { value: "2025-03-01" } });
			fireEvent.keyDown(startInput, { key: "Enter" });
			fireEvent.change(endInput, { target: { value: "2025-03-16" } });
			fireEvent.keyDown(endInput, { key: "Enter" });

			// Search owner with active filters already applied
			const ownerInput = screen.getByPlaceholderText<HTMLInputElement>("post owner search");
			typeInOwnerSearch(ownerInput, "alic");

			await waitFor(() => {
				expect(searchHistoryOwnersSpy).toHaveBeenCalledTimes(1);
			});
			expect(searchHistoryOwnersSpy.mock.calls[0]?.[0]).toMatchObject({
				owner: "alic",
				exclusive: true,
				categories: ["travel", "food"],
				types: [PostType.Instagram, PostType.Story],
			});

			const postOwnersLabel = await screen.findByText("Post Owners");
			const listEl = postOwnersLabel.closest('[data-slot="combobox-list"]') as HTMLElement;
			fireEvent.click(await within(listEl).findByText("alice_ig"));

			submitSearchForm();

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				categories: ["travel", "food"],
				exclusive: true,
				types: [PostType.Instagram, PostType.Story],
				owners: ["alice_ig"],
				page: 2n,
				pageSize: 15,
				onlyWithCoordinates: false,
			});

			expect(onSearchSubmitSpy).toHaveBeenCalledWith(
				expect.objectContaining({
					categories: ["travel", "food"],
					exclusive: true,
					types: [PostType.Instagram, PostType.Story],
					page: 2n,
					ownersSearchValue: [expect.objectContaining({ owner: "alice_ig", type: PostType.Instagram })],
				}),
			);

			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("1");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual(["alice_ig:ig-post-1"]);
		});

		it("invokes onError and resets pending state when searchHistory fails on the server", async () => {
			const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

			try {
				const { searchHistorySpy, onErrorSpy, onSuccessSpy, setHistorySearchPendingSpy, getUserCategoriesSpy } =
					renderHistorySearchForm(
						{ autoSubmit: false },
						{
							searchHistoryImpl: async () => {
								throw new ConnectError("Database unavailable", Code.Internal);
							},
						},
					);

				await waitFor(() => {
					expect(getUserCategoriesSpy).toHaveBeenCalledTimes(1);
				});

				submitSearchForm();

				await waitFor(() => {
					expect(searchHistorySpy).toHaveBeenCalledTimes(1);
					expect(onErrorSpy).toHaveBeenCalledTimes(1);
				});

				expect(onSuccessSpy).not.toHaveBeenCalled();
				const capturedError = onErrorSpy.mock.calls[0]?.[0];
				expect(capturedError).toBeInstanceOf(Error);
				expect(capturedError?.message).toContain("Database unavailable");
				expect(setHistorySearchPendingSpy).toHaveBeenNthCalledWith(1, true);
				expect(setHistorySearchPendingSpy).toHaveBeenLastCalledWith(false);
				expect(screen.getByTestId("total-count").textContent).toBe("0");
			} finally {
				consoleErrorSpy.mockRestore();
			}
		});
	});

	describe("demo mode", () => {
		it("hides categories UI and skips the getUserCategories request", async () => {
			const { getUserCategoriesSpy } = renderHistorySearchForm({ autoSubmit: false }, {}, { demoMode: true });

			expect(screen.getByRole("button", { name: "Search" })).toBeTruthy();
			expect(getUserCategoriesSpy).not.toHaveBeenCalled();
			expect(screen.queryByText("Post Categories")).toBeNull();
			expect(screen.queryByText("No categories selected")).toBeNull();

			const trigger = document.querySelector('[data-slot="collapsible-trigger"]');
			expect(trigger?.textContent).not.toContain("Exclusive");
		});

		it("still auto-submits searches without a category filter", async () => {
			const { searchHistorySpy } = renderHistorySearchForm({ autoSubmit: true }, {}, { demoMode: true });

			await waitFor(() => {
				expect(searchHistorySpy).toHaveBeenCalledTimes(1);
			});

			expect(searchHistorySpy.mock.calls[0]?.[0]).toMatchObject({
				exclusive: false,
				categories: [],
				owners: [],
				page: 1n,
				pageSize: 30,
				demo: true,
			});

			await waitFor(() => {
				expect(screen.getByTestId("total-count").textContent).toBe("4");
			});
			expect(screen.getAllByTestId("result-item").map((el) => el.textContent)).toEqual([
				"alice_ig:ig-post-1",
				"alice_ig:story-post-2",
				"bob_tt:tt-post-3",
				"alicia_th:threads-post-4",
			]);
		});
	});
});
