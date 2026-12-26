import { create } from "@bufbuild/protobuf";
import { timestampFromDate } from "@bufbuild/protobuf/wkt";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement, forwardRef, useEffect, useImperativeHandle, type ComponentType, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { PostType, ScrapeResponseSchema, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import type { PostOwnerRename } from "@/components/result";
import { Route } from "@/routes/map";

const mocks = vi.hoisted(() => ({
	navigate: vi.fn<(search: unknown) => Promise<void>>(),
	setWorkerUrl: vi.fn<(url: string) => void>(),
	easeTo: vi.fn<(options: unknown) => void>(),
	getSource: vi.fn<() => unknown>(),
	histories: [] as ScrapeResponse[],
	// Whether the mocked useIsMobile reports a mobile viewport; jsdom's
	// default viewport is desktop-sized.
	isMobile: { current: false },
	// The props of every source the mocked Map/Source components rendered with, by id.
	sourcesById: { current: {} as Record<string, Record<string, unknown>> },
	// The latest props the mocked Map/Source components rendered with.
	mapProps: { current: null as Record<string, unknown> | null },
	lastSourceProps: { current: null as Record<string, unknown> | null },
}));

vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (route: Record<string, unknown>) => ({
		...route,
		useSearch: () => ({
			types: [],
			exclusive: false,
			categories: [],
			owners: [],
			page: 1n,
			from: undefined,
			to: undefined,
		}),
		fullPath: "/map",
	}),
	stripSearchParams: () => [],
	useNavigate: () => mocks.navigate,
	Link: () => null,
}));

vi.mock("maplibre-gl", () => {
	class GeoJSONSource {
		getClusterLeaves = vi.fn<() => Promise<unknown[]>>();
		getClusterExpansionZoom = vi.fn<() => Promise<number>>();
	}
	return {
		setWorkerUrl: mocks.setWorkerUrl,
		GeoJSONSource,
		default: { setWorkerUrl: mocks.setWorkerUrl, GeoJSONSource },
	};
});

vi.mock("maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url", () => ({ default: "maplibre-worker.mjs" }));

vi.mock("react-map-gl/maplibre", () => {
	const Map = forwardRef((props: Record<string, unknown>, ref) => {
		mocks.mapProps.current = props;
		useImperativeHandle(ref, () => ({ easeTo: mocks.easeTo, getSource: mocks.getSource }));
		return <div data-testid="map">{props.children as ReactNode}</div>;
	});
	const Source = (props: Record<string, unknown>) => {
		mocks.sourcesById.current[props.id as string] = props;
		mocks.lastSourceProps.current = props;
		// Mirror the real source lifecycle so unmounted sources disappear from
		// the by-id registry — unless a replacement source with the same id
		// (e.g. after a key change) has already taken its place there.
		useEffect(
			() => () => {
				if (mocks.sourcesById.current[props.id as string] === props) {
					delete mocks.sourcesById.current[props.id as string];
				}
			},
			[props],
		);
		return <div>{props.children as ReactNode}</div>;
	};
	const Layer = () => null;
	const AttributionControl = (props: Record<string, unknown>) => (
		<div data-testid="attribution-control" data-position={String(props.position ?? "")} />
	);
	return { default: Map, Map, Source, Layer, NavigationControl: () => null, AttributionControl };
});

vi.mock("@/routes/history", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@/routes/history")>();
	return {
		...actual,
		// Stand-in for the real form: it feeds the dataset to the results state
		// like the real form does after a search, and exposes a button that
		// submits a default-shaped search.
		HistorySearchForm: (props: {
			setHistories?: (histories: ScrapeResponse[]) => void;
			onSearchSubmit?: (search: unknown) => Promise<void>;
		}) => {
			const setHistories = props.setHistories;
			useEffect(() => {
				setHistories?.(mocks.histories);
			}, [setHistories]);
			return (
				<button
					type="button"
					onClick={() =>
						void props.onSearchSubmit?.({
							categories: [],
							exclusive: false,
							ownersSearchValue: [],
							types: [],
							page: 1n,
							dates: { from: undefined, to: undefined },
						})
					}
				>
					run search
				</button>
			);
		},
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

vi.mock("@/hooks/user-provider", () => ({ useUser: () => ({ username: "tester" }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => mocks.isMobile.current }));
vi.mock("@/hooks/theme-provider", () => ({
	useTheme: () => ({ theme: "light", computedTheme: "light", setTheme: vi.fn<() => void>() }),
}));

vi.mock("@/components/ui/switch", () => ({
	Switch: (props: {
		checked?: boolean;
		onCheckedChange?: (checked: boolean) => void;
		id?: string;
		"aria-label"?: string;
	}) => (
		<button
			type="button"
			role="switch"
			id={props.id}
			aria-label={props["aria-label"]}
			aria-checked={props.checked ?? false}
			data-testid={props["aria-label"] === "Satellite" ? "satellite-switch" : "clusters-switch"}
			onClick={() => props.onCheckedChange?.(!props.checked)}
		/>
	),
}));

vi.mock("@/components/ui/progress", () => ({ Progress: () => null }));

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

function makeLeaf(index: number, clusterId: number, pointCount: number) {
	return {
		type: "Feature" as const,
		properties: { i: index, cluster: true, cluster_id: clusterId, point_count: pointCount },
		geometry: { type: "Point" as const, coordinates: [index * 0.1, index * 0.1] as [number, number] },
	};
}

async function makeSource() {
	// The dynamic import resolves to the mocked maplibre-gl, whose GeoJSONSource
	// class is the one the component instanceof-checks against. The mock's class
	// takes no constructor arguments, hence the constructor cast.
	const { GeoJSONSource } = (await import("maplibre-gl")) as unknown as {
		GeoJSONSource: new () => { getClusterLeaves: Mock; getClusterExpansionZoom: Mock };
	};
	const source = new GeoJSONSource();
	mocks.getSource.mockReturnValue(source);
	return source;
}

function clickFeature(properties: Record<string, unknown>, coordinates: [number, number] = [1, 2]) {
	const onClick = mocks.mapProps.current?.onClick as ((event: unknown) => void) | undefined;
	onClick?.({
		features: [{ properties, geometry: { type: "Point", coordinates } }],
	});
}

/** A click that hit no interactive feature (e.g. the map background). */
function clickMapBackground() {
	const onClick = mocks.mapProps.current?.onClick as ((event: unknown) => void) | undefined;
	onClick?.({ features: [] });
}

/** Layer ids currently declared inside the mocked geojson source. */
function currentLayerIds(): string[] {
	const children = (mocks.lastSourceProps.current?.children ?? []) as unknown;
	return (Array.isArray(children) ? children : [children])
		.filter((child) => Boolean(child))
		.map((child) => (child as { props: { id: string } }).props.id);
}

/** Coordinates currently held by the mocked spotlight source, if it is mounted. */
function spotlightCoordinates(): Array<[number, number]> | undefined {
	const spotlight = mocks.sourcesById.current["spotlight-source"] as
		| { data: { features: Array<{ geometry: { coordinates: [number, number] } }> } }
		| undefined;
	return spotlight?.data.features.map((feature) => feature.geometry.coordinates);
}

/** Props of the layer with the given id inside the given mocked source. */
function layerProps(sourceId: string, layerId: string): Record<string, unknown> | undefined {
	const children = (mocks.sourcesById.current[sourceId]?.children ?? []) as unknown;
	return (Array.isArray(children) ? children : [children])
		.filter((child) => Boolean(child))
		.map((child) => (child as { props: { id: string } & Record<string, unknown> }).props)
		.find((props) => props.id === layerId);
}

function renderMapSearch(histories: ScrapeResponse[]) {
	mocks.histories = histories;
	const MapSearch = (Route as unknown as { component: ComponentType }).component;
	render(createElement(MapSearch));
}

describe("map clustering sidebar", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.mapProps.current = null;
		mocks.lastSourceProps.current = null;
		mocks.sourcesById.current = {};
		mocks.getSource.mockReturnValue(null);
		mocks.isMobile.current = false;
	});

	it("opens the sidebar with the cluster's posts and eases to the expansion zoom", async () => {
		const histories = Array.from({ length: 45 }, (_, index) => makeHistory(index));
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue(histories.map((_, index) => makeLeaf(index, 7, 45)));
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(8);

		renderMapSearch(histories);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 45 });

		expect(await screen.findByText("45 posts in this cluster")).toBeTruthy();
		// First page of the cluster's posts, newest first.
		expect(screen.getAllByTestId("history-card")).toHaveLength(30);
		expect(screen.getByText("alice:post-44")).toBeTruthy();

		expect(vi.mocked(source.getClusterLeaves).mock.calls[0]).toEqual([7, Infinity, 0]);
		expect(mocks.easeTo).toHaveBeenCalledWith({ center: [1, 2], zoom: 8, duration: 500 });
	});

	it("replaces the point details when a cluster is clicked", async () => {
		const histories = [makeHistory(0), makeHistory(1)];
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue(histories.map((_, index) => makeLeaf(index, 1, 2)));
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch(histories);
		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();

		clickFeature({ cluster: true, cluster_id: 1, point_count: 2 });
		await waitFor(() => expect(screen.queryByText("Post details")).toBeNull());
		expect(await screen.findByText("2 posts in this cluster")).toBeTruthy();
	});

	it("shows a single point's details in the sidebar", async () => {
		renderMapSearch([makeHistory(3)]);

		clickFeature({ i: 0 });

		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(screen.getByText("alice:post-3")).toBeTruthy();
	});

	it("replaces the cluster details when a point is clicked", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 1, 1)]);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		clickFeature({ cluster: true, cluster_id: 1, point_count: 1 });
		expect(await screen.findByText("1 posts in this cluster")).toBeTruthy();

		clickFeature({ i: 1 });

		await waitFor(() => expect(screen.queryByText(/posts in this cluster/)).toBeNull());
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(screen.getByText("alice:post-1")).toBeTruthy();
	});

	it("closes the details when the map background is clicked", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 1, 1)]);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		// Point details close on a background click...
		clickFeature({ i: 0 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		clickMapBackground();
		await waitFor(() => expect(screen.queryByText("Post details")).toBeNull());

		// ...and so do the cluster details.
		clickFeature({ cluster: true, cluster_id: 1, point_count: 1 });
		expect(await screen.findByText("1 posts in this cluster")).toBeTruthy();
		clickMapBackground();
		await waitFor(() => expect(screen.queryByText(/posts in this cluster/)).toBeNull());
	});

	it("spotlights the selected cluster's points and dims everything else while it is open", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		// Nothing is spotlit before a cluster is selected: the markers render
		// at full opacity and no spotlight source exists.
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
		expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined();

		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await screen.findByText("2 posts in this cluster");

		// The selection re-renders on a dedicated layer holding exactly the
		// cluster's leaf coordinates...
		const spotlight = mocks.sourcesById.current["spotlight-source"] as {
			data: { features: Array<{ geometry: { coordinates: [number, number] } }> };
		};
		expect(spotlight.data.features.map((feature) => feature.geometry.coordinates)).toEqual([
			[20, 40],
			[20.01, 40.01],
		]);
		// ...while the regular markers, the cluster bubbles and their labels
		// all dim.
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({
			"circle-opacity": 0.25,
			"circle-stroke-opacity": 0.25,
		});
		expect(layerProps("markers-source", "clusters")?.paint).toMatchObject({ "circle-opacity": 0.25 });
		expect(layerProps("markers-source", "cluster-count")?.paint).toMatchObject({ "text-opacity": 0.25 });

		// Closing the sidebar reverts everything.
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		await waitFor(() => expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined());
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("spotlights the selected point while its details are open", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);
		expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined();

		clickFeature({ i: 1 });
		await screen.findByText("Post details");

		// The selection re-renders on a dedicated layer holding exactly the
		// clicked point's coordinates, and the rest of the map dims.
		const spotlight = mocks.sourcesById.current["spotlight-source"] as {
			data: { features: Array<{ geometry: { coordinates: [number, number] } }> };
		};
		expect(spotlight.data.features.map((feature) => feature.geometry.coordinates)).toEqual([[20.01, 40.01]]);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({
			"circle-opacity": 0.25,
			"circle-stroke-opacity": 0.25,
		});

		// Closing the sidebar reverts everything.
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		await waitFor(() => expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined());
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("spotlights only the selected point in non-cluster mode", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1), makeHistory(2)]);

		// Clustering off: every point is its own marker, with no cluster layers.
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.lastSourceProps.current?.cluster).toBe(false));
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["markers-layer"]);
		expect(currentLayerIds()).toEqual(["markers-layer"]);

		clickFeature({ i: 2 });
		expect(await screen.findByText("alice:post-2")).toBeTruthy();

		// Exactly the clicked point is spotlit; the other markers dim and no
		// cluster layers exist to highlight.
		expect(spotlightCoordinates()).toEqual([[20.02, 40.02]]);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({
			"circle-opacity": 0.25,
			"circle-stroke-opacity": 0.25,
		});
		expect(layerProps("markers-source", "clusters")).toBeUndefined();
		expect(layerProps("markers-source", "cluster-count")).toBeUndefined();

		// Clicking another point moves the spotlight to just that point.
		clickFeature({ i: 0 });
		expect(await screen.findByText("alice:post-0")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20, 40]]);

		// Closing the sidebar reverts everything.
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		await waitFor(() => expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined());
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("moves the spotlight when switching between a cluster and a point", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch([makeHistory(0), makeHistory(1)]);

		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await screen.findByText("2 posts in this cluster");
		expect(spotlightCoordinates()).toEqual([
			[20, 40],
			[20.01, 40.01],
		]);

		// Selecting a point shrinks the spotlight to that point alone...
		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		// ...and selecting the cluster again restores all of its points.
		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await screen.findByText("2 posts in this cluster");
		expect(spotlightCoordinates()).toEqual([
			[20, 40],
			[20.01, 40.01],
		]);
	});

	it("removes the spotlight when clustering is switched off with a cluster selected", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await screen.findByText("2 posts in this cluster");
		expect(spotlightCoordinates()).toHaveLength(2);

		fireEvent.click(screen.getByTestId("clusters-switch"));

		await waitFor(() => expect(screen.queryByText(/posts in this cluster/)).toBeNull());
		await waitFor(() => expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined());
		expect(mocks.lastSourceProps.current?.cluster).toBe(false);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("keeps the point details and spotlight when clustering is switched off", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		fireEvent.click(screen.getByTestId("clusters-switch"));

		// The source is now unclustered, but the point selection survives the
		// switch: the panel stays open on the same post, its marker stays
		// spotlit, and the other markers stay dimmed.
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(false));
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["markers-layer"]);
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(screen.getByText("alice:post-1")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({
			"circle-opacity": 0.25,
			"circle-stroke-opacity": 0.25,
		});
		expect(layerProps("markers-source", "clusters")).toBeUndefined();
	});

	it("keeps the point selection when clustering is switched back on", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		// Select a point in non-cluster mode...
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(false));
		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		// ...and switch clustering back on: the point selection, its panel
		// and its spotlight all survive, with the cluster layers dimmed.
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(true));
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["clusters", "cluster-count", "markers-layer"]);
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(screen.getByText("alice:post-1")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 0.25 });
		expect(layerProps("markers-source", "clusters")?.paint).toMatchObject({ "circle-opacity": 0.25 });
		expect(layerProps("markers-source", "cluster-count")?.paint).toMatchObject({ "text-opacity": 0.25 });

		// Switching off again still keeps it.
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(false));
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(screen.getByText("alice:post-1")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 0.25 });
	});

	it("closes the point details and spotlight when a new search is submitted", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		fireEvent.click(screen.getByText("run search"));

		await waitFor(() => expect(screen.queryByText("Post details")).toBeNull());
		await waitFor(() => expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined());
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("ignores a cluster click that resolves after clustering was switched off", async () => {
		const source = await makeSource();
		let resolveLeaves: (leaves: unknown[]) => void = () => {};
		vi.mocked(source.getClusterLeaves).mockImplementation(
			() =>
				new Promise<unknown[]>((resolve) => {
					resolveLeaves = resolve;
				}),
		);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await waitFor(() => expect(vi.mocked(source.getClusterLeaves)).toHaveBeenCalled());

		// Clustering is switched off while the leaf lookup is still in flight;
		// when it resolves, the stale cluster must not be resurrected over the
		// unclustered map (which would spotlight all of its points).
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await act(async () => {
			resolveLeaves([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);
		});

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
		expect(mocks.sourcesById.current["spotlight-source"]).toBeUndefined();
		expect(mocks.lastSourceProps.current?.cluster).toBe(false);
		expect(layerProps("markers-source", "markers-layer")?.paint).toMatchObject({ "circle-opacity": 1 });
	});

	it("ignores a stale cluster resolution after a point was clicked", async () => {
		const source = await makeSource();
		let resolveLeaves: (leaves: unknown[]) => void = () => {};
		vi.mocked(source.getClusterLeaves).mockImplementation(
			() =>
				new Promise<unknown[]>((resolve) => {
					resolveLeaves = resolve;
				}),
		);
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(6);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await waitFor(() => expect(vi.mocked(source.getClusterLeaves)).toHaveBeenCalled());

		// A point is clicked while the leaf lookup is in flight; the late
		// cluster resolution must not replace the point's details or spotlight.
		clickFeature({ i: 0 });
		expect(await screen.findByText("alice:post-0")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20, 40]]);

		await act(async () => {
			resolveLeaves([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);
		});

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20, 40]]);
	});

	it("ignores cluster clicks when the source is not a GeoJSON source", () => {
		renderMapSearch([makeHistory(0)]);

		clickFeature({ cluster: true, cluster_id: 7, point_count: 1 });

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
		expect(mocks.easeTo).not.toHaveBeenCalled();
	});

	it("ignores cluster clicks when reading the leaves fails", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockRejectedValue(new Error("cluster vanished"));

		renderMapSearch([makeHistory(0)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 5 });
		await waitFor(() => expect(vi.mocked(source.getClusterLeaves)).toHaveBeenCalled());

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
	});

	it("closes the sidebar via the close button", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 1)]);

		renderMapSearch([makeHistory(0)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 1 });
		await screen.findByText("1 posts in this cluster");

		fireEvent.click(screen.getByRole("button", { name: "Close" }));

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
	});

	it("closes the sidebar and unclusters the source when the Clusters toggle is switched off", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 1)]);
		const histories = [makeHistory(0)];

		renderMapSearch(histories);
		// Clustered by default, with the data the stub form delivered.
		const sourceProps = mocks.lastSourceProps.current as { cluster: boolean; data: { features: unknown[] } };
		expect(sourceProps.cluster).toBe(true);
		expect(sourceProps.data.features).toHaveLength(1);
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["clusters", "cluster-count", "markers-layer"]);
		expect(currentLayerIds()).toEqual(["clusters", "cluster-count", "markers-layer"]);

		clickFeature({ cluster: true, cluster_id: 7, point_count: 1 });
		await screen.findByText("1 posts in this cluster");

		fireEvent.click(screen.getByTestId("clusters-switch"));

		expect(screen.queryByText(/posts in this cluster/)).toBeNull();
		await waitFor(() => expect(mocks.lastSourceProps.current?.cluster).toBe(false));
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["markers-layer"]);
		expect(currentLayerIds()).toEqual(["markers-layer"]);
	});

	it("re-enables clustering when the toggle is switched back on", async () => {
		await makeSource();
		renderMapSearch([makeHistory(0)]);

		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.lastSourceProps.current?.cluster).toBe(false));

		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.lastSourceProps.current?.cluster).toBe(true));
		expect(mocks.mapProps.current?.interactiveLayerIds).toEqual(["clusters", "cluster-count", "markers-layer"]);
		expect(currentLayerIds()).toEqual(["clusters", "cluster-count", "markers-layer"]);
	});

	it("closes the sidebar when a new search is submitted", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 1)]);

		renderMapSearch([makeHistory(0)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 1 });
		await screen.findByText("1 posts in this cluster");

		fireEvent.click(screen.getByText("run search"));
		await waitFor(() => expect(screen.queryByText(/posts in this cluster/)).toBeNull());
		expect(mocks.navigate).toHaveBeenCalled();
	});

	it("shows Esri satellite imagery with labels when the satellite toggle is switched on", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);
		const mapStyleBefore = mocks.mapProps.current?.mapStyle;

		// Satellite is off by default: no raster sources, so the shared
		// attribution control shows only the basemap attribution.
		expect(mocks.sourcesById.current["satellite-source"]).toBeUndefined();
		expect(mocks.sourcesById.current["satellite-labels-source"]).toBeUndefined();
		expect(screen.getByTestId("attribution-control").dataset.position).toBe("bottom-left");

		fireEvent.click(screen.getByTestId("satellite-switch"));

		await waitFor(() => expect(mocks.sourcesById.current["satellite-source"]).toBeDefined());
		expect(mocks.sourcesById.current["satellite-source"]).toMatchObject({
			type: "raster",
			tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
			tileSize: 256,
			attribution: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics and the GIS User Community",
		});
		// Inserted below the cluster bubbles, not appended on top of the
		// markers the way a later-mounted layer otherwise would be.
		expect(layerProps("satellite-source", "satellite-layer")).toMatchObject({
			type: "raster",
			beforeId: "clusters",
		});
		expect(mocks.sourcesById.current["satellite-labels-source"]).toMatchObject({
			type: "raster",
			tiles: [
				"https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
			],
			tileSize: 256,
			// The same string as the imagery source: the attribution control
			// dedupes identical source attributions, so it shows once.
			attribution: "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics and the GIS User Community",
		});
		expect(layerProps("satellite-labels-source", "satellite-labels-layer")).toMatchObject({
			type: "raster",
			beforeId: "clusters",
		});
		// The same attribution control stays mounted in both modes; with the
		// raster sources in use it now includes the Esri attribution above.
		expect(screen.getByTestId("attribution-control").dataset.position).toBe("bottom-left");
		// The basemap style is untouched: the imagery is an overlay, so no
		// style reload can drop the markers/cluster sources.
		expect(mocks.mapProps.current?.mapStyle).toBe(mapStyleBefore);
		expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(true);

		// Switching back off removes both raster sources (and with them the
		// Esri attribution from the shared control).
		fireEvent.click(screen.getByTestId("satellite-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["satellite-source"]).toBeUndefined());
		expect(mocks.sourcesById.current["satellite-labels-source"]).toBeUndefined();
		expect(screen.getByTestId("attribution-control").dataset.position).toBe("bottom-left");
	});

	it("inserts satellite layers below the bottom marker layer in both clustering modes", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		// Clustering off: there is no clusters layer, so the satellite layers
		// go directly below the markers layer.
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(false));

		fireEvent.click(screen.getByTestId("satellite-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["satellite-source"]).toBeDefined());
		expect(layerProps("satellite-source", "satellite-layer")).toMatchObject({ beforeId: "markers-layer" });
		expect(layerProps("satellite-labels-source", "satellite-labels-layer")).toMatchObject({
			beforeId: "markers-layer",
		});

		// Clustering back on: the insertion point moves below the clusters
		// layer, which react-map-gl applies with a layer move.
		fireEvent.click(screen.getByTestId("clusters-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["markers-source"]?.cluster).toBe(true));
		expect(layerProps("satellite-source", "satellite-layer")).toMatchObject({ beforeId: "clusters" });
		expect(layerProps("satellite-labels-source", "satellite-labels-layer")).toMatchObject({ beforeId: "clusters" });
	});

	it("keeps the point details and spotlight when satellite mode is toggled", async () => {
		renderMapSearch([makeHistory(0), makeHistory(1)]);

		clickFeature({ i: 1 });
		expect(await screen.findByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		fireEvent.click(screen.getByTestId("satellite-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["satellite-source"]).toBeDefined());
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);

		fireEvent.click(screen.getByTestId("satellite-switch"));
		await waitFor(() => expect(mocks.sourcesById.current["satellite-source"]).toBeUndefined());
		expect(screen.getByText("Post details")).toBeTruthy();
		expect(spotlightCoordinates()).toEqual([[20.01, 40.01]]);
	});

	it("does not focus the pagination input when the cluster sheet opens on mobile", async () => {
		mocks.isMobile.current = true;
		// 45 posts exceed the grid's 30-per-page default, so the sheet opens
		// with the pagination bar — whose page number input is otherwise the
		// first tabbable element inside the dialog.
		const histories = Array.from({ length: 45 }, (_, index) => makeHistory(index));
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue(histories.map((_, index) => makeLeaf(index, 7, 45)));
		vi.mocked(source.getClusterExpansionZoom).mockResolvedValue(8);

		renderMapSearch(histories);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 45 });
		expect(await screen.findByText("45 posts in this cluster")).toBeTruthy();

		// The inputs exist (the pagination bar sits at the start and the end of
		// the scroll area), but opening the sheet must leave focus untouched
		// instead of engaging one of them (which pops the mobile keyboard).
		const pageInputs = screen.getAllByLabelText("Current page");
		await act(async () => {});
		for (const pageInput of pageInputs) {
			expect(document.activeElement).not.toBe(pageInput);
		}
		expect(document.activeElement).toBe(document.body);
	});

	it("propagates renames from the sidebar to the cluster and the results", async () => {
		const source = await makeSource();
		vi.mocked(source.getClusterLeaves).mockResolvedValue([makeLeaf(0, 7, 2), makeLeaf(1, 7, 2)]);

		renderMapSearch([makeHistory(0), makeHistory(1)]);
		clickFeature({ cluster: true, cluster_id: 7, point_count: 2 });
		await screen.findByText("2 posts in this cluster");
		expect(screen.getByText("alice:post-0")).toBeTruthy();

		fireEvent.click(screen.getAllByText("rename")[0]!);

		// The newest post (post-1) is listed first, so it is the one renamed.
		await waitFor(() => expect(screen.getByText("renamed-owner:post-1")).toBeTruthy());
		// Only the renamed post changed owner.
		expect(screen.getByText("alice:post-0")).toBeTruthy();
	});

	it("propagates renames from the point details", async () => {
		renderMapSearch([makeHistory(0)]);

		clickFeature({ i: 0 });
		expect(await screen.findByText("alice:post-0")).toBeTruthy();

		fireEvent.click(screen.getAllByText("rename")[0]!);

		await waitFor(() => expect(screen.getByText("renamed-owner:post-0")).toBeTruthy());
	});
});
