import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import * as maplibregl from "maplibre-gl";

import "maplibre-gl/dist/maplibre-gl.css";
import workerURL from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useMemo, useState, useCallback, useRef, useId, createElement, type ComponentProps } from "react";
import Map, {
	Popup,
	Source,
	Layer,
	type LayerProps,
	type MapLayerMouseEvent,
	type MapRef,
	NavigationControl,
} from "react-map-gl/maplibre";
import z from "zod";

maplibregl.setWorkerUrl(new URL(workerURL, document.baseURI).href);

import { PostType, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { PaginatedHistoryGrid } from "@/components/paginated-history-grid";
import { applyPostOwnerRename, type PostOwnerRename } from "@/components/result";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { useTheme } from "@/hooks/theme-provider";
import { useIsMobile } from "@/hooks/use-mobile";
import { useUser } from "@/hooks/user-provider";
import { inPWA, primaryColor } from "@/lib/utils";

import { applyPostOwnerRenameToHistories, HistoryCard, historySearchDefaults, HistorySearchForm } from "./history";

export const Route = createFileRoute("/map")({
	component: MapSearch,
	validateSearch: z.object({
		types: z.array(z.enum(PostType)).catch(historySearchDefaults.types),
		exclusive: z.boolean().catch(historySearchDefaults.exclusive),
		categories: z.array(z.string()).catch(historySearchDefaults.categories),
		page: z.coerce.bigint().min(1n).catch(historySearchDefaults.page),
		from: z.coerce.date().optional().catch(undefined),
		to: z.coerce.date().max(new Date()).optional().catch(undefined),
		owners: z
			.array(
				z.object({
					owner: z.string(),
					type: z.union([z.enum(PostType), z.literal(-1)]),
				}),
			)
			.catch(historySearchDefaults.owners),
	}),
	search: {
		middlewares: [stripSearchParams(historySearchDefaults)],
	},
});

function CleanSource(props: ComponentProps<typeof Source>) {
	const cleanProps: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(props)) {
		if (!key.startsWith("data-")) {
			cleanProps[key] = value;
		}
	}
	return createElement(Source, cleanProps as ComponentProps<typeof Source>);
}

function CleanLayer(props: ComponentProps<typeof Layer>) {
	const cleanProps: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(props)) {
		if (!key.startsWith("data-")) {
			cleanProps[key] = value;
		}
	}
	return createElement(Layer, cleanProps as ComponentProps<typeof Layer>);
}

function MapSearch() {
	const { types, exclusive, categories, owners, page, from, to } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { username } = useUser();
	const { computedTheme } = useTheme();
	// On mobile screens the cluster sidebar opens as a bottom Sheet overlaying
	// the map instead of the inline aside, which below the search form would
	// leave too little room for the map itself.
	const isMobile = useIsMobile();
	const linkTarget = inPWA() ? undefined : "_blank";

	const [histories, setHistories] = useState<ScrapeResponse[]>([]);
	const [_totalCount, setTotalCount] = useState(0n);
	const [isSearching, setIsSearching] = useState(false);
	const [selectedPoint, setSelectedPoint] = useState<ScrapeResponse | null>(null);
	const [selectedCluster, setSelectedCluster] = useState<{ id: number; histories: ScrapeResponse[] } | null>(null);
	// Toggling clustering off closes the panel: without clusters there are no
	// cluster features to select, and every point renders as its own marker.
	const [isClusteringEnabled, setIsClusteringEnabled] = useState(true);
	const clustersSwitchId = useId();
	const [cursor, setCursor] = useState<string>("");
	const mapRef = useRef<MapRef>(null);

	const handleClusterRenamed = useCallback((rename: PostOwnerRename) => {
		setHistories((previousHistories) => applyPostOwnerRenameToHistories(previousHistories, rename));
		setSelectedCluster((previousCluster) =>
			previousCluster
				? {
						...previousCluster,
						histories: applyPostOwnerRenameToHistories(previousCluster.histories, rename),
					}
				: previousCluster,
		);
	}, []);

	const geojsonData = useMemo(() => {
		return {
			type: "FeatureCollection" as const,
			features: histories.map((history, i) => ({
				type: "Feature" as const,
				properties: { i },
				geometry: {
					type: "Point" as const,
					coordinates: [history.coordinates?.longitude ?? 0, history.coordinates?.latitude ?? 0],
				},
			})),
		};
	}, [histories]);

	// While a cluster is selected on a non-mobile screen, the spotlight effect
	// recedes everything else on the map and re-draws the selection's points
	// on a dedicated full-opacity layer (see spotlightLayerStyle).
	const hasSpotlight = !isMobile && selectedCluster !== null;

	const layerStyle = useMemo<LayerProps>(() => {
		return {
			id: "markers-layer",
			type: "circle",
			filter: ["!", ["has", "point_count"]],
			paint: {
				"circle-radius": 6,
				"circle-color": primaryColor,
				"circle-stroke-width": 2,
				"circle-stroke-color": computedTheme === "dark" ? "white" : "black",
				// While the spotlight is active, every point dims here; the ones
				// inside the selected cluster are covered by their full-opacity
				// twins on the spotlight layer, which sits above this one.
				"circle-opacity": hasSpotlight ? 0.25 : 1,
				"circle-stroke-opacity": hasSpotlight ? 0.25 : 1,
			},
		};
	}, [computedTheme, hasSpotlight]);

	const clusterLayerStyle = useMemo<LayerProps>(() => {
		return {
			id: "clusters",
			type: "circle",
			filter: ["has", "point_count"],
			paint: {
				"circle-color": primaryColor,
				"circle-opacity": hasSpotlight ? 0.25 : 0.9,
				"circle-radius": ["step", ["get", "point_count"], 14, 10, 18, 30, 24],
				"circle-stroke-width": 2,
				"circle-stroke-color": computedTheme === "dark" ? "white" : "black",
				"circle-stroke-opacity": hasSpotlight ? 0.25 : 1,
			},
		};
	}, [computedTheme, hasSpotlight]);

	// The primary color is dark in both themes, so the cluster count is always
	// white regardless of the computed theme.
	const clusterCountLayerStyle = useMemo<LayerProps>(() => {
		return {
			id: "cluster-count",
			type: "symbol",
			filter: ["has", "point_count"],
			layout: {
				"text-field": ["get", "point_count_abbreviated"],
				"text-font": ["Noto Sans Regular"],
				"text-size": 12,
			},
			paint: {
				"text-color": "#ffffff",
				// Cluster bubbles and their labels recede with the dimmed points
				// while the spotlight is active. A sub-cluster of the selection
				// also dims, but its points light up as soon as it splits.
				"text-opacity": hasSpotlight ? 0.25 : 1,
			},
		};
	}, [hasSpotlight]);

	// The selected cluster's points as their own features, drawn by the
	// spotlight layer above the markers layer. Pure data instead of feature
	// state: a fresh source is guaranteed to render, and it keeps working no
	// matter how the clustering pipeline re-indexes the original features.
	const spotlightData = useMemo(() => {
		return {
			type: "FeatureCollection" as const,
			features: (selectedCluster?.histories ?? []).map((history) => ({
				type: "Feature" as const,
				properties: {},
				geometry: {
					type: "Point" as const,
					coordinates: [history.coordinates?.longitude ?? 0, history.coordinates?.latitude ?? 0],
				},
			})),
		};
	}, [selectedCluster]);

	const spotlightLayerStyle = useMemo<LayerProps>(() => {
		return {
			id: "spotlight-layer",
			type: "circle",
			paint: {
				// A larger twin of the regular marker: the selection reads as
				// bold, bright dots against everything else faded to 25%.
				"circle-radius": 9,
				"circle-color": primaryColor,
				"circle-stroke-width": 2,
				"circle-stroke-color": computedTheme === "dark" ? "white" : "black",
			},
		};
	}, [computedTheme]);

	const mapStyle =
		computedTheme === "dark"
			? "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json"
			: "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";

	const onClick = useCallback(
		(event: MapLayerMouseEvent) => {
			const feature = event.features?.[0];
			if (!feature) {
				setSelectedPoint(null);
				return;
			}

			if (feature.properties?.cluster) {
				const clusterId = feature.properties.cluster_id as number;
				const source = mapRef.current?.getSource("markers-source");
				if (!(source instanceof maplibregl.GeoJSONSource)) {
					return;
				}

				// Open a sidebar with the cluster's posts and ease out to the zoom
				// level at which the cluster splits into its points.
				Promise.all([
					source.getClusterLeaves(clusterId, Infinity, 0),
					source.getClusterExpansionZoom(clusterId),
				])
					.then(([leaves, expansionZoom]) => {
						setSelectedCluster({
							id: clusterId,
							histories: leaves
								.map((leaf) => {
									const historyIndex = leaf.properties?.i as number | undefined;
									return historyIndex === undefined ? undefined : histories[historyIndex];
								})
								.filter((history) => history !== undefined),
						});
						setSelectedPoint(null);
						if (feature.geometry.type === "Point") {
							mapRef.current?.easeTo({
								center: [feature.geometry.coordinates[0], feature.geometry.coordinates[1]],
								zoom: expansionZoom,
								duration: 500,
							});
						}
					})
					.catch(() => {
						// The cluster can vanish before the async source read finishes,
						// e.g. when a new search replaced the source data.
					});
				return;
			}

			const historyIndex = feature.properties?.i as number | undefined;
			if (historyIndex !== undefined && histories[historyIndex]) {
				setSelectedPoint(histories[historyIndex]);
			}
		},
		[histories],
	);

	const onMouseEnter = useCallback(() => setCursor("pointer"), []);
	const onMouseLeave = useCallback(() => setCursor(""), []);

	return (
		// The root Card only sets a minimum height, which browsers treat as an
		// indefinite height: flex and percentage children below it would fall
		// back to content sizing, overflowing the viewport. This explicit
		// height (the Card's minimum minus its vertical padding) re-establishes
		// a definite height chain so the map fills the space below the search
		// form and the cluster panel is contained, without page scrollbars.
		<CardContent className="flex h-[calc(100dvh-var(--header-height)-3.1rem)] flex-col overflow-hidden md:h-[calc(100dvh-3rem)]">
			<HistorySearchForm
				owners={owners}
				categories={categories}
				availablePostTypes={[PostType.VSCO]}
				exclusive={exclusive}
				types={types}
				currentPage={page}
				dates={{ from, to }}
				setHistories={setHistories}
				setTotalCount={setTotalCount}
				setHistorySearchPending={setIsSearching}
				onSearchSubmit={async ({ categories, exclusive, ownersSearchValue, types, page, dates }) => {
					// A new search replaces the results the cluster was built from.
					setSelectedCluster(null);
					await navigate({
						search: {
							types,
							exclusive,
							categories,
							page,
							from: dates.from,
							to: dates.to,
							owners: ownersSearchValue,
						},
						replace: true,
					});
				}}
				// set to true if you want to reset the search result when clicking on the menu item
				autoSubmit={false}
				onlyWithCoordinates
			/>
			{isSearching && <Progress className="pt-2" value={null} />}
			<div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
				<div className="relative isolate min-h-0 flex-1 overflow-hidden rounded-xl">
					<label
						htmlFor={clustersSwitchId}
						className="absolute top-3 right-3 z-10 flex cursor-pointer items-center gap-2 rounded-md border bg-popover px-3 py-2 text-popover-foreground shadow-md"
					>
						<span className="text-xs font-medium">Clusters</span>
						<Switch
							id={clustersSwitchId}
							checked={isClusteringEnabled}
							onCheckedChange={(checked) => {
								setIsClusteringEnabled(checked);
								if (!checked) {
									setSelectedCluster(null);
								}
							}}
						/>
					</label>
					<Map
						ref={mapRef}
						mapLib={maplibregl}
						initialViewState={{
							longitude: 0,
							latitude: 0,
							zoom: 2,
						}}
						mapStyle={mapStyle}
						interactiveLayerIds={
							isClusteringEnabled ? ["clusters", "cluster-count", "markers-layer"] : ["markers-layer"]
						}
						onClick={onClick}
						onMouseEnter={onMouseEnter}
						onMouseLeave={onMouseLeave}
						cursor={cursor}
						attributionControl={false}
						renderWorldCopies={false}
					>
						{/* The source is keyed by the clustering state: react-map-gl only
							applies data updates to a geojson source, so toggling cluster
							options requires re-creating it. */}
						<CleanSource
							key={isClusteringEnabled ? "clustered" : "unclustered"}
							id="markers-source"
							type="geojson"
							data={geojsonData}
							cluster={isClusteringEnabled}
							clusterRadius={40}
							clusterMaxZoom={14}
						>
							{isClusteringEnabled && <CleanLayer {...clusterLayerStyle} />}
							{isClusteringEnabled && <CleanLayer {...clusterCountLayerStyle} />}
							<CleanLayer {...layerStyle} />
						</CleanSource>

						{/* The spotlight twin of the selected cluster's points: drawn
							above the markers layer at full opacity, while everything
							else on the map dims to 25%. */}
						{hasSpotlight && (
							<CleanSource id="spotlight-source" type="geojson" data={spotlightData}>
								<CleanLayer {...spotlightLayerStyle} />
							</CleanSource>
						)}

						<NavigationControl position="bottom-right" />

						{selectedPoint && (
							<Popup
								longitude={selectedPoint.coordinates?.longitude ?? 0}
								latitude={selectedPoint.coordinates?.latitude ?? 0}
								onClose={() => setSelectedPoint(null)}
								closeOnClick={true}
								closeButton={false}
								focusAfterOpen={false}
								offset={10}
								maxWidth="none"
								className="[&_.maplibregl-popup-content]:bg-transparent [&_.maplibregl-popup-content]:p-0 [&_.maplibregl-popup-content]:shadow-none [&_.maplibregl-popup-tip]:hidden"
							>
								<div className="relative max-w-62 animate-in rounded-md border bg-popover p-3 text-popover-foreground shadow-md duration-200 ease-out fade-in-0 zoom-in-95">
									<HistoryCard
										// Keyed without the owner so renaming does not remount the
										// card (and its in-flight rename popover/progress).
										key={`${selectedPoint.postType}-${selectedPoint.post}`}
										history={selectedPoint}
										exclusive={exclusive}
										linkTarget={linkTarget}
										username={username ?? undefined}
										onRenamed={(rename) => {
											setHistories((previousHistories) =>
												applyPostOwnerRenameToHistories(previousHistories, rename),
											);
											setSelectedPoint((previousPoint) =>
												applyPostOwnerRename(previousPoint, rename),
											);
										}}
									/>
								</div>
							</Popup>
						)}
					</Map>
				</div>
				{selectedCluster && !isMobile && (
					<aside className="flex min-h-0 shrink-0 basis-2/5 animate-in flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-md duration-200 ease-out fade-in-0 sm:w-96 sm:basis-auto lg:w-md">
						<div className="flex items-center justify-between gap-2 border-b p-3">
							<h2 className="font-heading text-base font-medium">
								{selectedCluster.histories.length} posts in this cluster
							</h2>
							<Button variant="ghost" size="icon-sm" onClick={() => setSelectedCluster(null)}>
								<XIcon />
								<span className="sr-only">Close</span>
							</Button>
						</div>
						{/* The grid scrolls inside this wrapper, with its pagination
							bars at the start and end of the scroll area. */}
						<div className="flex min-h-0 flex-1 flex-col p-3">
							<PaginatedHistoryGrid
								// Remounted per selected cluster so the grid always starts on its first page.
								key={selectedCluster.id}
								histories={selectedCluster.histories}
								exclusive={exclusive}
								linkTarget={linkTarget}
								username={username ?? undefined}
								onRenamed={handleClusterRenamed}
							/>
						</div>
					</aside>
				)}
				{isMobile && (
					<Sheet
						open={selectedCluster !== null}
						onOpenChange={(open) => {
							if (!open) {
								setSelectedCluster(null);
							}
						}}
					>
						{/* The sheet is fixed to the viewport via a portal, so its JSX
							position does not affect the map's layout. The explicit height
							gives the grid room to scroll internally, like the desktop
							sidebar. */}
						<SheetContent side="bottom" className="gap-0 p-3 data-[side=bottom]:h-[85dvh]">
							{selectedCluster && (
								<>
									{/* pr-8 keeps the title clear of the sheet's built-in close button. */}
									<SheetHeader className="border-b p-0 pr-8 pb-3">
										<SheetTitle>
											{selectedCluster.histories.length} posts in this cluster
										</SheetTitle>
									</SheetHeader>
									{/* The grid stretches below the header and scrolls
										internally, with its pagination bars at the start and
										end of the scroll area. */}
									<PaginatedHistoryGrid
										// Remounted per selected cluster so the grid always starts on its first page.
										key={selectedCluster.id}
										histories={selectedCluster.histories}
										exclusive={exclusive}
										linkTarget={linkTarget}
										username={username ?? undefined}
										onRenamed={handleClusterRenamed}
									/>
								</>
							)}
						</SheetContent>
					</Sheet>
				)}
			</div>
		</CardContent>
	);
}
