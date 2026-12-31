import { createFileRoute, stripSearchParams, useNavigate } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import * as maplibregl from "maplibre-gl";

import "maplibre-gl/dist/maplibre-gl.css";
import workerURL from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { useMemo, useState, useCallback, useRef, useId, createElement, type ComponentProps } from "react";
import Map, {
	Source,
	Layer,
	type LayerProps,
	type MapLayerMouseEvent,
	type MapRef,
	NavigationControl,
	AttributionControl,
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

import { applyPostOwnerRenameToHistories, historySearchDefaults, HistorySearchForm } from "./history";

// Esri World Imagery satellite tiles (XYZ, note the {z}/{y}/{x} order in the
// template) with the matching reference layer for place/boundary labels on
// top of the imagery. No API key; attribution is required by Esri's terms.
const satelliteAttribution = "Tiles © Esri — Source: Esri, Maxar, Earthstar Geographics and the GIS User Community";
const satelliteTiles = [
	"https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
];
const satelliteLabelsTiles = [
	"https://services.arcgisonline.com/arcgis/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
];

export const mapSearchSchema = z.object({
	types: z.array(z.enum(PostType)).catch(historySearchDefaults.types),
	exclusive: z.boolean().catch(historySearchDefaults.exclusive),
	onlyVideo: z.boolean().catch(historySearchDefaults.onlyVideo),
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
});

export const Route = createFileRoute("/map")({
	component: MapSearch,
	validateSearch: mapSearchSchema,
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
	const { types, exclusive, onlyVideo, categories, owners, page, from, to } = Route.useSearch();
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
	// Toggling clustering off drops a selected cluster — without clusters
	// there are no cluster features to select, and every point renders as its
	// own marker — but keeps a selected point, which stays valid either way.
	const [isClusteringEnabled, setIsClusteringEnabled] = useState(true);
	const clustersSwitchId = useId();
	const [isSatelliteEnabled, setIsSatelliteEnabled] = useState(false);
	const satelliteSwitchId = useId();
	const [cursor, setCursor] = useState<string>("");
	const mapRef = useRef<MapRef>(null);
	// Incremented whenever the selection is replaced or cleared outside a
	// cluster click, so a cluster click's async leaf lookup can tell that its
	// result is stale (clustering switched off, a point clicked, a new search
	// submitted while it was in flight) and drop it instead of resurrecting
	// the cluster selection over the newer state.
	const selectionGenerationRef = useRef(0);

	const closeDetails = useCallback(() => {
		selectionGenerationRef.current += 1;
		setSelectedPoint(null);
		setSelectedCluster(null);
	}, []);

	// The details panel (an inline sidebar on desktop, a bottom Sheet on
	// mobile) shows either the selected cluster's posts or the selected
	// point's single post, through the same grid.
	const details = useMemo(() => {
		if (selectedCluster) {
			return {
				key: `cluster-${selectedCluster.id}`,
				title: `${selectedCluster.histories.length} posts in this cluster`,
				histories: selectedCluster.histories,
			};
		}
		if (selectedPoint) {
			return {
				key: `point-${selectedPoint.postType}-${selectedPoint.post}`,
				title: "Post details",
				histories: [selectedPoint],
			};
		}
		return null;
	}, [selectedCluster, selectedPoint]);

	const handleRenamed = useCallback((rename: PostOwnerRename) => {
		setHistories((previousHistories) => applyPostOwnerRenameToHistories(previousHistories, rename));
		setSelectedPoint((previousPoint) => applyPostOwnerRename(previousPoint, rename));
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

	// While a cluster or a single point is selected on a non-mobile screen,
	// the spotlight effect recedes everything else on the map and re-draws
	// the selection on a dedicated full-opacity layer (see
	// spotlightLayerStyle).
	const hasSpotlight = !isMobile && details !== null;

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
				// While the spotlight is active, every point dims here; the
				// selected ones are covered by their full-opacity twins on the
				// spotlight layer, which sits above this one.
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

	// The selection's points — the selected cluster's leaves, or the single
	// selected point — as their own features, drawn by the spotlight layer
	// above the markers layer. Derived from `details`, the panel's content,
	// so the spotlight can never highlight anything other than what the panel
	// shows. Pure data instead of feature state: a fresh source is guaranteed
	// to render, and it keeps working no matter how the clustering pipeline
	// re-indexes the original features.
	const spotlightData = useMemo(() => {
		return {
			type: "FeatureCollection" as const,
			features: (details?.histories ?? []).map((history) => ({
				type: "Feature" as const,
				properties: {},
				geometry: {
					type: "Point" as const,
					coordinates: [history.coordinates?.longitude ?? 0, history.coordinates?.latitude ?? 0],
				},
			})),
		};
	}, [details]);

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

	// The bottom-most marker layer: satellite layers (mounted later, on
	// toggle) must be inserted before it explicitly — MapLibre appends
	// later-added layers on top of the stack regardless of JSX order.
	const firstMarkerLayerId = isClusteringEnabled ? "clusters" : "markers-layer";

	const onClick = useCallback(
		(event: MapLayerMouseEvent) => {
			const feature = event.features?.[0];
			if (!feature) {
				closeDetails();
				return;
			}

			if (feature.properties?.cluster) {
				const clusterId = feature.properties.cluster_id as number;
				const source = mapRef.current?.getSource("markers-source");
				if (!(source instanceof maplibregl.GeoJSONSource)) {
					return;
				}

				selectionGenerationRef.current += 1;
				const generation = selectionGenerationRef.current;

				// Open a sidebar with the cluster's posts and ease out to the zoom
				// level at which the cluster splits into its points.
				Promise.all([
					source.getClusterLeaves(clusterId, Infinity, 0),
					source.getClusterExpansionZoom(clusterId),
				])
					.then(([leaves, expansionZoom]) => {
						// A newer selection action superseded this click while the
						// leaves were being read: drop the stale cluster instead of
						// highlighting it over the current selection.
						if (selectionGenerationRef.current !== generation) {
							return;
						}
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
				selectionGenerationRef.current += 1;
				setSelectedCluster(null);
				setSelectedPoint(histories[historyIndex]);
			}
		},
		[closeDetails, histories],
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
				onlyVideo={onlyVideo}
				types={types}
				currentPage={page}
				dates={{ from, to }}
				setHistories={setHistories}
				setTotalCount={setTotalCount}
				setHistorySearchPending={setIsSearching}
				onSearchSubmit={async ({ categories, exclusive, onlyVideo, ownersSearchValue, types, page, dates }) => {
					// A new search replaces the results the selection was built from.
					closeDetails();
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
				// set to true if you want to reset the search result when clicking on the menu item
				autoSubmit={false}
				onlyWithCoordinates
			/>
			{isSearching && <Progress className="pt-2" value={null} />}
			<div className="flex min-h-0 flex-1 flex-col gap-3 sm:flex-row">
				<div className="relative isolate min-h-0 flex-1 overflow-hidden rounded-xl">
					<div className="absolute top-3 right-3 z-10 flex gap-2">
						<label
							htmlFor={clustersSwitchId}
							className="flex cursor-pointer items-center gap-2 rounded-md border bg-popover px-3 py-2 text-popover-foreground shadow-md"
						>
							<span className="text-xs font-medium">Clusters</span>
							<Switch
								id={clustersSwitchId}
								aria-label="Clusters"
								checked={isClusteringEnabled}
								onCheckedChange={(checked) => {
									setIsClusteringEnabled(checked);
									if (!checked) {
										// A selected cluster cannot survive unclustering, but a
										// selected point can, so only the cluster is dropped and
										// the point selection (with its spotlight) is kept. The
										// generation bump still invalidates any in-flight cluster
										// click, which must not resurrect its cluster afterwards.
										selectionGenerationRef.current += 1;
										setSelectedCluster(null);
									}
								}}
							/>
						</label>
						<label
							htmlFor={satelliteSwitchId}
							className="flex cursor-pointer items-center gap-2 rounded-md border bg-popover px-3 py-2 text-popover-foreground shadow-md"
						>
							<span className="text-xs font-medium">Satellite</span>
							<Switch
								id={satelliteSwitchId}
								aria-label="Satellite"
								checked={isSatelliteEnabled}
								onCheckedChange={setIsSatelliteEnabled}
							/>
						</label>
					</div>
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
						{/* Satellite imagery and its place labels cover the vector basemap
							but stay below the markers, clusters and spotlight: they are
							inserted before the bottom-most marker layer, and react-map-gl
							moves them when the insertion point changes with clustering. */}
						{isSatelliteEnabled && (
							<CleanSource
								id="satellite-source"
								type="raster"
								tiles={satelliteTiles}
								tileSize={256}
								attribution={satelliteAttribution}
							>
								<CleanLayer id="satellite-layer" type="raster" beforeId={firstMarkerLayerId} />
							</CleanSource>
						)}
						{isSatelliteEnabled && (
							<CleanSource
								id="satellite-labels-source"
								type="raster"
								tiles={satelliteLabelsTiles}
								tileSize={256}
								attribution={satelliteAttribution}
							>
								<CleanLayer id="satellite-labels-layer" type="raster" beforeId={firstMarkerLayerId} />
							</CleanSource>
						)}

						{/* The source is keyed by the clustering state: react-map-gl only
							applies data updates to a geojson source, so toggling cluster
							options requires re-creating it. The layers are likewise keyed
							by the spotlight state, so the dimming paint is always applied
							when a layer is created rather than relying on it to land on a
							layer whose source was just re-created. */}
						<CleanSource
							key={isClusteringEnabled ? "clustered" : "unclustered"}
							id="markers-source"
							type="geojson"
							data={geojsonData}
							cluster={isClusteringEnabled}
							clusterRadius={40}
							clusterMaxZoom={14}
						>
							{isClusteringEnabled && (
								<CleanLayer key={`clusters-${hasSpotlight}`} {...clusterLayerStyle} />
							)}
							{isClusteringEnabled && (
								<CleanLayer key={`cluster-count-${hasSpotlight}`} {...clusterCountLayerStyle} />
							)}
							<CleanLayer key={`markers-${hasSpotlight}`} {...layerStyle} />
						</CleanSource>

						{/* The spotlight twin of the selection (the selected cluster's
							points, or the single selected point): drawn above the
							markers layer at full opacity, while everything else on the
							map dims to 25%. The source is keyed by the selection so its
							data is always created holding exactly the current
							selection's points, never left over from a previous one. */}
						{hasSpotlight && details && (
							<CleanSource key={details.key} id="spotlight-source" type="geojson" data={spotlightData}>
								<CleanLayer {...spotlightLayerStyle} />
							</CleanSource>
						)}

						<NavigationControl position="bottom-right" />
						{/* One attribution control for both modes: the map's built-in one
							is disabled above, and this declarative one (bottom-left, clear
							of the zoom controls) collects the attribution of every source
							in use — the basemap normally, plus the Esri imagery/labels in
							satellite mode. It shrink-wraps its text on larger screens; the
							small-screen width cap lives in styles.css. */}
						<AttributionControl position="bottom-left" />
					</Map>
				</div>
				{details && !isMobile && (
					<aside className="flex min-h-0 shrink-0 basis-2/5 animate-in flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-md duration-200 ease-out fade-in-0 sm:w-96 sm:basis-auto lg:w-md">
						<div className="flex items-center justify-between gap-2 border-b p-3">
							<h2 className="font-heading text-base font-medium">{details.title}</h2>
							<Button variant="ghost" size="icon-sm" onClick={closeDetails}>
								<XIcon />
								<span className="sr-only">Close</span>
							</Button>
						</div>
						{/* The grid scrolls inside this wrapper, with its pagination
							bars at the start and end of the scroll area. */}
						<div className="flex min-h-0 flex-1 flex-col p-3">
							<PaginatedHistoryGrid
								// Remounted per selection so the grid always starts on its first page.
								key={details.key}
								histories={details.histories}
								exclusive={exclusive}
								linkTarget={linkTarget}
								username={username ?? undefined}
								onRenamed={handleRenamed}
							/>
						</div>
					</aside>
				)}
				{isMobile && (
					<Sheet
						open={details !== null}
						onOpenChange={(open) => {
							if (!open) {
								closeDetails();
							}
						}}
					>
						{/* The sheet is fixed to the viewport via a portal, so its JSX
							position does not affect the map's layout. The explicit height
							gives the grid room to scroll internally, like the desktop
							sidebar. */}
						{/* `initialFocus={false}` keeps the dialog from moving focus when it opens:
						the default focuses the first tabbable element inside, which for
						a multi-page cluster is the pagination's page number input —
						engaging it (and popping the mobile keyboard) the moment the
						sheet opens. Escape and tapping the backdrop still close the
						sheet, and the input is tapped deliberately to type. */}
						<SheetContent
							side="bottom"
							className="gap-0 p-3 data-[side=bottom]:h-[85dvh]"
							initialFocus={false}
						>
							{details && (
								<>
									{/* pr-8 keeps the title clear of the sheet's built-in close button. */}
									<SheetHeader className="border-b p-0 pr-8 pb-3">
										<SheetTitle>{details.title}</SheetTitle>
									</SheetHeader>
									{/* The grid stretches below the header and scrolls
										internally, with its pagination bars at the start and
										end of the scroll area. */}
									<PaginatedHistoryGrid
										// Remounted per selection so the grid always starts on its first page.
										key={details.key}
										histories={details.histories}
										exclusive={exclusive}
										linkTarget={linkTarget}
										username={username ?? undefined}
										onRenamed={handleRenamed}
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
