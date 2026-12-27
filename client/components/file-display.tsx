import { useMutation as useConnectMutation } from "@connectrpc/connect-query";
import { FilesetResolver, ObjectDetector, type BoundingBox } from "@mediapipe/tasks-vision";
import { useMutation } from "@tanstack/react-query";
import type { VariantProps } from "class-variance-authority";
import {
	CheckIcon,
	CropIcon,
	ImageIcon,
	RotateCcwIcon,
	RotateCwIcon,
	ScanSquare,
	ScissorsIcon,
	StickyNotesIcon,
	XIcon,
} from "lucide-react";

import "react-resizable/css/styles.css";

import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type ReactElement,
	type SyntheticEvent,
	type PointerEvent as ReactPointerEvent,
} from "react";
import { Resizable, type ResizeCallbackData } from "react-resizable";

import {
	cropFile,
	cutOutVideo,
	duplicateFile,
	rotateFile,
	trimVideo,
} from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { PostType, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import { Button, buttonVariants } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
	Carousel,
	CarouselContent,
	CarouselItem,
	CarouselNext,
	CarouselPrevious,
	type CarouselApi,
} from "@/components/ui/carousel";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { Slider } from "@/components/ui/slider";
import { GoogleMapsLink } from "@/components/ui/svgs/google";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn, cropFileTypesRegexp, cutFileTypesRegexp, imageTypesRegexp, Toaster, videoTypesRegexp } from "@/lib/utils";

export function postTypeString(type: PostType): string {
	switch (type) {
		case PostType.Instagram:
			return "instagram";
		case PostType.Highlight:
			return "highlight";
		case PostType.Story:
			return "story";
		case PostType.Threads:
			return "threads";
		case PostType.TikTok:
			return "tiktok";
		case PostType.Snapchat:
			return "snapchat";
		case PostType.VSCO:
			return "vsco";
	}
}

async function estimateImageCrop(img: HTMLImageElement): Promise<BoundingBox> {
	const vision = await FilesetResolver.forVisionTasks("/wasm");
	const objectDetector = await ObjectDetector.createFromOptions(vision, {
		baseOptions: {
			modelAssetPath: import.meta.env.VITE_MODEL_URL,
			delegate: "GPU",
		},
		runningMode: "IMAGE",
		scoreThreshold: 0.5,
	});
	try {
		const { detections } = objectDetector.detect(img);

		const validDetections = detections.filter(
			({ boundingBox, categories }) =>
				boundingBox !== undefined && categories.find(({ categoryName }) => categoryName === "person"),
		);
		if (validDetections.length === 0)
			return {
				height: 0,
				width: 0,
				originX: 0,
				originY: 0,
				angle: 0,
			};

		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;

		for (const detection of validDetections) {
			const { originX, originY, width, height } = detection.boundingBox!;

			const right = originX + width;
			const bottom = originY + height;

			if (originX < minX) minX = originX;
			if (originY < minY) minY = originY;
			if (right > maxX) maxX = right;
			if (bottom > maxY) maxY = bottom;
		}

		return {
			originX: minX,
			originY: minY,
			width: maxX - minX,
			height: maxY - minY,
			angle: 0,
		};
	} finally {
		objectDetector.close();
	}
}

export function FilesCarousel({
	username,
	post: { postType, postOwner, coordinates, post, files },
	cacheBustersByFile,
}: {
	username: string;
	post: ScrapeResponse;
	cacheBustersByFile?: Record<string, number | string>;
}) {
	const [api, setApi] = useState<CarouselApi>();
	const [selectedIndex, setSelectedIndex] = useState(0);
	const prevHeightsRef = useRef<Map<number, number>>(new Map());

	const syncSelectedSlideHeight = useCallback((emblaApi: CarouselApi) => {
		if (!emblaApi) {
			return;
		}

		const selectedIndex = emblaApi.selectedScrollSnap();
		const selectedSlide = emblaApi.slideNodes()[selectedIndex];
		if (!selectedSlide) {
			return;
		}

		const h = selectedSlide.offsetHeight;
		const prev = prevHeightsRef.current.get(selectedIndex) || 0;

		if (h > prev) {
			prevHeightsRef.current.set(selectedIndex, h);
			emblaApi.containerNode().style.height = `${h}px`;
		} else if (prev > 0) {
			// Do not shrink below the previously observed max height for this slide.
			emblaApi.containerNode().style.height = `${prev}px`;
		} else {
			emblaApi.containerNode().style.height = `${h}px`;
		}
	}, []);

	useEffect(() => {
		if (!api) {
			return;
		}

		const onSelect = () => {
			setSelectedIndex(api.selectedScrollSnap());
			syncSelectedSlideHeight(api);
		};

		const onReInit = () => {
			setSelectedIndex(api.selectedScrollSnap());
			syncSelectedSlideHeight(api);
		};

		onSelect();
		api.on("reInit", onReInit);
		api.on("select", onSelect);
		api.on("settle", onSelect);

		return () => {
			api.off("reInit", onReInit);
			api.off("select", onSelect);
			api.off("settle", onSelect);
		};
	}, [api, syncSelectedSlideHeight]);

	return files.length > 1 ? (
		<Carousel opts={{ loop: true, align: "center" }} setApi={setApi}>
			<CarouselContent className="items-center">
				{files.map((file, i) => (
					<CarouselItem
						key={`file-${postType}-${postOwner}-${post}-${i}`}
						className="flex items-center justify-center self-center"
					>
						<div className="mx-auto">
							<FileDisplay
								username={username}
								post={{ postType, postOwner, coordinates } as ScrapeResponse}
								file={file}
								cacheBuster={cacheBustersByFile?.[file]}
								onMediaLoad={() => {
									// This slide's media just (re)loaded — the first load, or a
									// fresh version after a crop/rotate bumped its cache buster.
									// Forget the height observed before the reload so the
									// container can follow the new (possibly smaller) size.
									prevHeightsRef.current.delete(i);
									api?.reInit();
									if (api) {
										requestAnimationFrame(() => syncSelectedSlideHeight(api));
									}
								}}
								withCrop
								withCoordinates
							/>
						</div>
					</CarouselItem>
				))}
			</CarouselContent>
			<CarouselPrevious className="top-1/2 left-2 z-10 -translate-y-1/2" />
			<CarouselNext className="top-1/2 right-2 z-10 -translate-y-1/2" />
			<div className="flex items-center justify-center gap-2 pt-2" role="group" aria-label="Slide navigation">
				{files.map((_, index) => (
					<button
						type="button"
						key={`dot-${postType}-${postOwner}-${post}-${index}`}
						onClick={() => api?.scrollTo(index)}
						className={`h-2 rounded-full transition-all focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${
							index === selectedIndex
								? "w-6 bg-primary"
								: "w-2 bg-muted-foreground/40 hover:bg-muted-foreground/70"
						}`}
						aria-label={`Go to slide ${index + 1}`}
						aria-current={index === selectedIndex ? "true" : undefined}
					/>
				))}
			</div>
		</Carousel>
	) : (
		<FileDisplay
			username={username}
			post={{ postType, postOwner, coordinates } as ScrapeResponse}
			file={files[0]}
			cacheBuster={cacheBustersByFile?.[files[0]]}
			withCrop
			withCoordinates
		/>
	);
}

export function FileDisplay({
	username,
	file,
	post: { postType, postOwner, post, coordinates },
	onMediaLoad,
	withCrop,
	withCoordinates,
	className = "h-auto w-full rounded-xl",
	cacheBuster,
	onDuplicateFile,
}: {
	username: string;
	file: string;
	post: ScrapeResponse;
	onMediaLoad?: () => void;
	withCrop?: boolean;
	withCoordinates?: boolean;
	className?: string;
	cacheBuster?: number | string;
	onDuplicateFile?: (duplicateFileName: string) => void;
}) {
	const [prevCacheBuster, setPrevCacheBuster] = useState(cacheBuster);
	const [cacheBusterState, setCacheBusterState] = useState<number | string | undefined>(cacheBuster ?? undefined);

	if (prevCacheBuster !== cacheBuster) {
		setPrevCacheBuster(cacheBuster);
		setCacheBusterState(cacheBuster ?? undefined);
	}

	useEffect(() => {
		const handler = (ev: Event) => {
			try {
				const custom = ev as CustomEvent<any>;
				const d = custom.detail;
				if (
					d &&
					d.username === username &&
					d.postType === postTypeString(postType) &&
					d.postOwner === postOwner &&
					d.file === file
				) {
					setCacheBusterState(d.cacheBuster);
				}
			} catch {}
		};
		window.addEventListener("fileCropped", handler as EventListener);
		return () => window.removeEventListener("fileCropped", handler as EventListener);
	}, [username, postType, postOwner, file]);

	const url =
		`/api/storage/${username}/${postTypeString(postType)}/${postOwner}/${file}` +
		(cacheBusterState ? `?v=${cacheBusterState}` : "");
	if (imageTypesRegexp.test(file)) {
		const imgResult = <img src={url} onLoad={onMediaLoad} loading="lazy" className={className} />;
		return withCrop || withCoordinates ? (
			<div className="relative inline-block w-full rounded-xl">
				{imgResult}
				<div className="absolute top-2 left-2 z-10 flex flex-row md:gap-2">
					{withCrop && cropFileTypesRegexp.test(file) && (
						<FileSheet
							file={file}
							post={{ postType, postOwner, coordinates } as ScrapeResponse}
							username={username}
							trigger={
								<Button variant="outline" className="dark:bg-secondary dark:hover:bg-secondary/80">
									<ImageIcon />
									<CropIcon />
								</Button>
							}
						/>
					)}
					{onDuplicateFile != undefined && (
						<DuplicateButton
							file={file}
							size="icon"
							post={{ post, postOwner, postType } as ScrapeResponse}
							onDuplicateFile={onDuplicateFile ?? (() => {})}
						/>
					)}
					{withCoordinates && postType === PostType.VSCO && coordinates && (
						<GoogleMapsLink coordinates={coordinates} size="icon" />
					)}
				</div>
			</div>
		) : (
			imgResult
		);
	} else if (videoTypesRegexp.test(file)) {
		return withCrop ? (
			<div className="relative inline-block w-full rounded-xl">
				<video
					src={url}
					onLoadedMetadata={onMediaLoad}
					preload="metadata"
					className={className}
					loop
					controls
					muted
				/>
				<div className="absolute top-2 left-2 z-10 flex flex-row gap-2">
					<FileSheet
						file={file}
						post={{ postType, postOwner, coordinates } as ScrapeResponse}
						username={username}
						trigger={
							<Button variant="outline" className="dark:bg-secondary dark:hover:bg-secondary/80">
								<ImageIcon />
								<CropIcon />
							</Button>
						}
					/>
				</div>
			</div>
		) : (
			<video
				src={url}
				onLoadedMetadata={onMediaLoad}
				preload="metadata"
				className={className}
				loop
				controls
				muted
			/>
		);
	} else {
		return <a href={url}>{url}</a>;
	}
}

export function DuplicateButton({
	file,
	post: { post, postOwner, postType },
	onDuplicateFile,
	size = "sm",
}: {
	file: string;
	post: ScrapeResponse;
	size?: VariantProps<typeof buttonVariants>["size"];
	onDuplicateFile: (duplicateFileName: string) => void;
}) {
	const duplicateFileMutation = useConnectMutation(duplicateFile);
	return (
		<Button
			className="dark:bg-secondary dark:hover:bg-secondary/80"
			variant="outline"
			size={size}
			onClick={async () => {
				try {
					const { file: duplicateFileName } = await duplicateFileMutation.mutateAsync({
						file,
						post,
						postOwner,
						postType,
					});
					onDuplicateFile(duplicateFileName);
				} catch (err) {
					Toaster.error(err as Error);
				}
			}}
		>
			<StickyNotesIcon />
		</Button>
	);
}

export type CropRect = {
	x1: number;
	y1: number;
	x2: number;
	y2: number;
};

export type CropBox = {
	x: number;
	y: number;
	width: number;
	height: number;
};

const CROP_HANDLE_SIZE = 18;
const MIN_CROP_SIZE = 40;
// const FULL_IMAGE_CROP_EPSILON = 1;

function clamp(value: number, min: number, max: number) {
	return Math.min(Math.max(value, min), max);
}

export function clampRect(rect: CropRect, maxWidth: number, maxHeight: number): CropRect {
	const left = Math.min(rect.x1, rect.x2);
	const right = Math.max(rect.x1, rect.x2);
	const top = Math.min(rect.y1, rect.y2);
	const bottom = Math.max(rect.y1, rect.y2);
	const safeX1 = clamp(left, 0, Math.max(0, maxWidth - MIN_CROP_SIZE));
	const safeY1 = clamp(top, 0, Math.max(0, maxHeight - MIN_CROP_SIZE));
	const safeX2 = clamp(right, safeX1 + MIN_CROP_SIZE, maxWidth);
	const safeY2 = clamp(bottom, safeY1 + MIN_CROP_SIZE, maxHeight);
	return {
		x1: safeX1,
		y1: safeY1,
		x2: safeX2,
		y2: safeY2,
	};
}

export function clampRectPreserveSize(rect: CropRect, maxWidth: number, maxHeight: number): CropRect {
	const left = Math.min(rect.x1, rect.x2);
	const right = Math.max(rect.x1, rect.x2);
	const top = Math.min(rect.y1, rect.y2);
	const bottom = Math.max(rect.y1, rect.y2);
	const width = Math.max(MIN_CROP_SIZE, right - left);
	const height = Math.max(MIN_CROP_SIZE, bottom - top);
	const safeX1 = clamp(left, 0, Math.max(0, maxWidth - width));
	const safeY1 = clamp(top, 0, Math.max(0, maxHeight - height));
	return {
		x1: safeX1,
		y1: safeY1,
		x2: safeX1 + width,
		y2: safeY1 + height,
	};
}

export function displayToNatural(rect: CropRect, scaleX: number, scaleY: number): CropRect {
	return {
		x1: Math.round(rect.x1 * scaleX),
		y1: Math.round(rect.y1 * scaleY),
		x2: Math.round(rect.x2 * scaleX),
		y2: Math.round(rect.y2 * scaleY),
	};
}

export function naturalToDisplay(rect: CropRect, scaleX: number, scaleY: number): CropRect {
	return {
		x1: rect.x1 / scaleX,
		y1: rect.y1 / scaleY,
		x2: rect.x2 / scaleX,
		y2: rect.y2 / scaleY,
	};
}

export function cropRectToBox(rect: CropRect): CropBox {
	const x1 = Math.min(rect.x1, rect.x2);
	const y1 = Math.min(rect.y1, rect.y2);
	const x2 = Math.max(rect.x1, rect.x2);
	const y2 = Math.max(rect.y1, rect.y2);
	return {
		x: x1,
		y: y1,
		width: x2 - x1,
		height: y2 - y1,
	};
}

function boxToRect(box: { x: number; y: number; width: number; height: number }): CropRect {
	return {
		x1: box.x,
		y1: box.y,
		x2: box.x + box.width,
		y2: box.y + box.height,
	};
}

function handleStyle(handle: string): CSSProperties {
	const base: CSSProperties = {
		position: "absolute",
		width: CROP_HANDLE_SIZE,
		height: CROP_HANDLE_SIZE,
	};

	switch (handle) {
		case "se":
			return { ...base, right: 0, bottom: 0 };
		case "sw":
			return { ...base, left: 0, bottom: 0 };
		case "ne":
			return { ...base, right: 0, top: 0 };
		case "nw":
			return { ...base, left: 0, top: 0 };
		case "n":
			return { ...base, top: 0, left: "50%", transform: "translate(-50%, 0)" };
		case "s":
			return { ...base, bottom: 0, left: "50%", transform: "translate(-50%, 0)" };
		case "e":
			return { ...base, right: 0, top: "50%", transform: "translate(0, -50%)" };
		case "w":
			return { ...base, left: 0, top: "50%", transform: "translate(0, -50%)" };
		default:
			return base;
	}
}

export function CropPreview({
	username,
	file,
	post: { postType, postOwner, post },
	onCropChange,
	className = "h-full w-auto rounded-xl",
	cacheBuster,
}: {
	username: string;
	file: string;
	post: ScrapeResponse;
	onCropChange: () => void;
	className?: string;
	cacheBuster?: number | string;
}) {
	const cropFileMutation = useConnectMutation(cropFile);
	const estimateCropMutation = useMutation({
		mutationFn: estimateImageCrop,
	});
	const [cropRect, setCropRect] = useState<CropRect | null>(null);
	const [isFullImageCrop, setIsFullImageCrop] = useState(true);
	const imageRef = useRef<HTMLImageElement | null>(null);
	const dragStateRef = useRef<{
		startX: number;
		startY: number;
		originX: number;
		originY: number;
		width: number;
		height: number;
	} | null>(null);
	const resizeHandleRef = useRef<string | null>(null);
	const latestCropNaturalRef = useRef<CropRect | null>(null);
	const [activeHandle, setActiveHandle] = useState<string | null>(null);
	const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
	const [displaySize, setDisplaySize] = useState({ width: 0, height: 0 });
	const [cropNatural, setCropNatural] = useState<CropRect | null>(null);

	const [prevFile, setPrevFile] = useState(file);
	const [prevCacheBuster, setPrevCacheBuster] = useState(cacheBuster);

	// Reset crop state if the file or cacheBuster changes (e.g., after a successful save)
	if (prevFile !== file || prevCacheBuster !== cacheBuster) {
		setPrevFile(file);
		setPrevCacheBuster(cacheBuster);
		setCropNatural(null);
		setCropRect(null);
		setIsFullImageCrop(true);
		setNaturalSize({ width: 0, height: 0 });
		setDisplaySize({ width: 0, height: 0 });
	}

	const updateDisplaySize = useCallback(() => {
		const img = imageRef.current;
		if (!img) {
			return;
		}
		const rect = img.getBoundingClientRect();
		const width = Math.round(rect.width);
		const height = Math.round(rect.height);
		setDisplaySize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
	}, []);

	useEffect(() => {
		const img = imageRef.current;
		if (!img || typeof ResizeObserver === "undefined") {
			return;
		}
		const observer = new ResizeObserver(() => updateDisplaySize());
		observer.observe(img);
		return () => observer.disconnect();
	}, [updateDisplaySize, file]);

	const handleImageLoad = useCallback(() => {
		const img = imageRef.current;
		if (!img) {
			return;
		}
		setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
		updateDisplaySize();
	}, [updateDisplaySize]);

	const scaleX = naturalSize.width > 0 && displaySize.width > 0 ? naturalSize.width / displaySize.width : 1;
	const scaleY = naturalSize.height > 0 && displaySize.height > 0 ? naturalSize.height / displaySize.height : 1;

	const initialNatural = useMemo(
		() =>
			naturalSize.width > 0 && naturalSize.height > 0
				? { x1: 0, y1: 0, x2: naturalSize.width, y2: naturalSize.height }
				: null,
		[naturalSize.height, naturalSize.width],
	);
	const activeCropNatural = cropNatural ?? initialNatural;

	const cropDisplay = activeCropNatural
		? clampRect(naturalToDisplay(activeCropNatural, scaleX, scaleY), displaySize.width, displaySize.height)
		: null;
	const cropDisplayBox = cropDisplay ? cropRectToBox(cropDisplay) : null;
	const edgeContact =
		!!cropDisplayBox && displaySize.width > 0 && displaySize.height > 0
			? (() => {
					const threshold = 1;
					const left = cropDisplayBox.x <= threshold;
					const right = cropDisplayBox.x + cropDisplayBox.width >= displaySize.width - threshold;
					const top = cropDisplayBox.y <= threshold;
					const bottom = cropDisplayBox.y + cropDisplayBox.height >= displaySize.height - threshold;
					return { left, right, top, bottom };
				})()
			: { left: false, right: false, top: false, bottom: false };
	const maxConstraints: [number, number] = cropDisplay
		? (() => {
				const handle = activeHandle ?? "se";
				const maxWidth = handle.includes("w")
					? (cropDisplayBox?.x ?? 0) + (cropDisplayBox?.width ?? 0)
					: displaySize.width - (cropDisplayBox?.x ?? 0);
				const maxHeight = handle.includes("n")
					? (cropDisplayBox?.y ?? 0) + (cropDisplayBox?.height ?? 0)
					: displaySize.height - (cropDisplayBox?.y ?? 0);
				return [Math.max(MIN_CROP_SIZE, maxWidth), Math.max(MIN_CROP_SIZE, maxHeight)];
			})()
		: [MIN_CROP_SIZE, MIN_CROP_SIZE];

	const updateFromDisplay = useCallback(
		(displayRect: CropRect, options?: { preserveSize?: boolean }) => {
			if (displaySize.width === 0 || displaySize.height === 0) {
				return;
			}
			const clamped = options?.preserveSize
				? clampRectPreserveSize(displayRect, displaySize.width, displaySize.height)
				: clampRect(displayRect, displaySize.width, displaySize.height);
			const nextNatural = displayToNatural(clamped, scaleX, scaleY);
			latestCropNaturalRef.current = nextNatural;
			setCropNatural(nextNatural);
		},
		[displaySize, scaleX, scaleY, setCropNatural],
	);

	// const emitCropChange = useCallback(
	// 	(rect: CropRect | null) => {
	// 		if (!onCropChange) {
	// 			return;
	// 		}
	// 		if (!rect || naturalSize.width === 0 || naturalSize.height === 0) {
	// 			onCropChange();
	// 			return;
	// 		}
	// 		onCropChange();
	// 	},
	// 	[onCropChange, naturalSize],
	// );

	const handleResize = useCallback(
		(_event: SyntheticEvent, data: ResizeCallbackData) => {
			if (!cropDisplay || !cropDisplayBox) {
				return;
			}
			const handle = data.handle ?? resizeHandleRef.current ?? "se";
			const nextWidth = data.size.width;
			const nextHeight = data.size.height;
			const shiftX = cropDisplayBox.width - nextWidth;
			const shiftY = cropDisplayBox.height - nextHeight;
			const nextX = handle.includes("w") ? cropDisplayBox.x + shiftX : cropDisplayBox.x;
			const nextY = handle.includes("n") ? cropDisplayBox.y + shiftY : cropDisplayBox.y;
			updateFromDisplay(boxToRect({ x: nextX, y: nextY, width: nextWidth, height: nextHeight }));
		},
		[cropDisplay, cropDisplayBox, updateFromDisplay],
	);

	const handleResizeStart = useCallback((_event: SyntheticEvent, data: ResizeCallbackData) => {
		const handle = data.handle ?? null;
		resizeHandleRef.current = handle;
		setActiveHandle(handle);
	}, []);

	const handleResizeStop = useCallback(() => {
		resizeHandleRef.current = null;
		setActiveHandle(null);

		const finalNatural = latestCropNaturalRef.current ?? initialNatural;
		setCropRect(finalNatural);
		setIsFullImageCrop(false);

		// emitCropChange(finalNatural);
	}, [
		// emitCropChange,
		initialNatural,
	]);

	const handleDragStart = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>) => {
			if (!cropDisplay || !cropDisplayBox || event.button !== 0) {
				return;
			}
			event.preventDefault();

			const target = event.currentTarget;
			if (target.setPointerCapture) {
				target.setPointerCapture(event.pointerId);
			}
			dragStateRef.current = {
				startX: event.clientX,
				startY: event.clientY,
				originX: cropDisplayBox.x,
				originY: cropDisplayBox.y,
				width: cropDisplayBox.width,
				height: cropDisplayBox.height,
			};

			const handleMove = (moveEvent: PointerEvent) => {
				const dragState = dragStateRef.current;
				if (!dragState) {
					return;
				}
				const dx = moveEvent.clientX - dragState.startX;
				const dy = moveEvent.clientY - dragState.startY;
				updateFromDisplay(
					{
						x1: dragState.originX + dx,
						y1: dragState.originY + dy,
						x2: dragState.originX + dx + dragState.width,
						y2: dragState.originY + dy + dragState.height,
					},
					{ preserveSize: true },
				);
			};

			const handleUp = () => {
				dragStateRef.current = null;
				target.removeEventListener("pointermove", handleMove);
				target.removeEventListener("pointerup", handleUp);
				target.removeEventListener("pointercancel", handleUp);
				if (target.releasePointerCapture) {
					target.releasePointerCapture(event.pointerId);
				}
				const finalNatural = latestCropNaturalRef.current ?? initialNatural;
				setCropRect(finalNatural);
				setIsFullImageCrop(false);

				// emitCropChange(finalNatural);
			};

			target.addEventListener("pointermove", handleMove);
			target.addEventListener("pointerup", handleUp);
			target.addEventListener("pointercancel", handleUp);
		},
		[
			cropDisplay,
			cropDisplayBox,
			updateFromDisplay,
			// emitCropChange,
			initialNatural,
		],
	);

	const url =
		`/api/storage/${username}/${postTypeString(postType)}/${postOwner}/${file}` +
		(cacheBuster ? `?v=${cacheBuster}` : "");

	return (
		<TabsContent value="crop" className="flex max-h-full min-h-0 w-auto flex-col items-center gap-2">
			<ButtonGroup>
				<Button
					variant="outline"
					disabled={!cropFileMutation.isPending && (isFullImageCrop || cropRect === null)}
					onClick={() => {
						setCropRect(null);
						setCropNatural(null);
						setIsFullImageCrop(true);
					}}
				>
					<XIcon />
					Clear
				</Button>
				<Button
					variant="outline"
					disabled={estimateCropMutation.isPending}
					onClick={async () => {
						try {
							if (imageRef.current !== null) {
								const { originX, originY, width, height } = await estimateCropMutation.mutateAsync(
									imageRef.current,
								);

								const cropEstimate = {
									x1: originX,
									y1: originY,
									x2: originX + width,
									y2: originY + height,
								};

								// Update cropNatural so the visual box moves on screen
								setCropNatural(cropEstimate);
								// Update cropRect so the Save mutation uses the correct coordinates
								setCropRect(cropEstimate);
								setIsFullImageCrop(false);
							}
						} catch (err) {
							Toaster.error(err as Error);
						}
					}}
				>
					<ScanSquare />
					Estimate
				</Button>
				<Button
					variant="outline"
					disabled={cropFileMutation.isPending || isFullImageCrop || cropRect === null}
					onClick={async () => {
						try {
							await cropFileMutation.mutateAsync({
								fileRequest: {
									postType: postType,
									postOwner: postOwner,
									post: post,
									file,
								},
								corner1: {
									x: cropRect?.x1,
									y: cropRect?.y1,
								},
								corner2: {
									x: cropRect?.x2,
									y: cropRect?.y2,
								},
							});
							onCropChange();
						} catch (err) {
							Toaster.error(err as Error);
						}
					}}
				>
					<CropIcon />
					<CheckIcon />
					Save Crop
				</Button>
			</ButtonGroup>
			<div
				className={`w-full ${cropFileMutation.isPending || estimateCropMutation.isPending ? "visible" : "invisible"}`}
			>
				<Progress value={null} />
			</div>
			<div className="flex min-h-0 flex-1 items-center justify-center px-10 sm:px-0">
				<div className={cn("relative inline-block", className)}>
					<img ref={imageRef} src={url} onLoad={handleImageLoad} className={className} />
					{cropDisplayBox && (
						<Resizable
							width={cropDisplayBox.width}
							height={cropDisplayBox.height}
							className="crop-box absolute z-10 rounded-md border-2 border-primary/80"
							handleSize={[CROP_HANDLE_SIZE, CROP_HANDLE_SIZE]}
							minConstraints={[MIN_CROP_SIZE, MIN_CROP_SIZE]}
							maxConstraints={maxConstraints}
							handle={(handle, ref) => (
								<span
									ref={ref}
									className={`react-resizable-handle react-resizable-handle-${handle} crop-handle`}
									style={handleStyle(handle)}
									onPointerDown={(event) => event.stopPropagation()}
								/>
							)}
							resizeHandles={["sw", "se", "nw", "ne", "w", "e", "n", "s"]}
							onResizeStart={handleResizeStart}
							onResize={handleResize}
							onResizeStop={handleResizeStop}
							lockAspectRatio={false}
							axis="both"
							transformScale={1}
						>
							<div
								style={{
									left: cropDisplayBox.x,
									top: cropDisplayBox.y,
									position: "absolute",
									width: cropDisplayBox.width,
									height: cropDisplayBox.height,
									borderTopColor: edgeContact.top ? "hsl(var(--secondary))" : undefined,
									borderBottomColor: edgeContact.bottom ? "hsl(var(--secondary))" : undefined,
									borderLeftColor: edgeContact.left ? "hsl(var(--secondary))" : undefined,
									borderRightColor: edgeContact.right ? "hsl(var(--secondary))" : undefined,
								}}
							>
								<div
									className="h-full w-full cursor-move rounded-md bg-black/10"
									onPointerDown={handleDragStart}
								/>
							</div>
						</Resizable>
					)}
				</div>
			</div>
		</TabsContent>
	);
}

const VIDEO_CUT_STEP = 0.1;
// Absorbs floating point rounding when checking whether the selection covers the whole video.
const SECTION_EDGE_EPSILON = 0.05;

export function formatSectionSeconds(seconds: number): string {
	if (seconds >= 60) {
		const minutes = Math.floor(seconds / 60);
		const rest = seconds - minutes * 60;
		return `${minutes}:${rest.toFixed(1).padStart(4, "0")}`;
	}
	return `${seconds.toFixed(1)}s`;
}

// Renders seconds for the section inputs: one decimal, without a unit suffix.
export function formatInputSeconds(seconds: number): string {
	return (Math.round(seconds * 10) / 10).toFixed(1);
}

export function VideoCutPreview({
	username,
	file,
	post: { postType, postOwner, post },
	onCutChange,
	cacheBuster,
}: {
	username: string;
	file: string;
	post: ScrapeResponse;
	onCutChange: () => void;
	cacheBuster?: number | string;
}) {
	const trimVideoMutation = useConnectMutation(trimVideo);
	const cutOutVideoMutation = useConnectMutation(cutOutVideo);
	const videoRef = useRef<HTMLVideoElement | null>(null);
	const [duration, setDuration] = useState<number | null>(null);
	const [section, setSection] = useState<[number, number]>([0, 0]);
	// Drafts hold in-progress typing for the section inputs; null means "show the section value".
	const [startDraft, setStartDraft] = useState<string | null>(null);
	const [endDraft, setEndDraft] = useState<string | null>(null);

	const [prevFile, setPrevFile] = useState(file);
	const [prevCacheBuster, setPrevCacheBuster] = useState(cacheBuster);

	// Reset section state if the file or cacheBuster changes (e.g., after a successful save)
	if (prevFile !== file || prevCacheBuster !== cacheBuster) {
		setPrevFile(file);
		setPrevCacheBuster(cacheBuster);
		setDuration(null);
		setSection([0, 0]);
		setStartDraft(null);
		setEndDraft(null);
	}

	const selectionReady = duration !== null && section[1] - section[0] >= VIDEO_CUT_STEP;
	const isFullSelection =
		duration !== null && section[0] <= SECTION_EDGE_EPSILON && section[1] >= duration - SECTION_EDGE_EPSILON;
	const pending = trimVideoMutation.isPending || cutOutVideoMutation.isPending;

	const handleLoadedMetadata = useCallback((event: SyntheticEvent<HTMLVideoElement>) => {
		const videoDuration = event.currentTarget.duration;
		if (!Number.isFinite(videoDuration) || videoDuration <= 0) {
			return;
		}
		setDuration(videoDuration);
		setSection([0, videoDuration]);
	}, []);

	const updateSection = useCallback(
		(next: [number, number]) => {
			// Scrub the preview to the edge of the section that just moved.
			const video = videoRef.current;
			if (video) {
				if (next[0] !== section[0]) {
					video.currentTime = next[0];
				} else if (next[1] !== section[1]) {
					video.currentTime = Math.max(next[0], next[1] - VIDEO_CUT_STEP);
				}
			}
			setSection(next);
		},
		[section],
	);

	const handleSectionChange = useCallback(
		(value: number | readonly number[]) => {
			if (duration === null || !Array.isArray(value) || value.length !== 2) {
				return;
			}
			const [start, end] = value;
			if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
				return;
			}
			setStartDraft(null);
			setEndDraft(null);
			updateSection([start, end]);
		},
		[duration, updateSection],
	);

	// Commits a section input on blur or Enter: parses the decimal (allowing a
	// comma separator), clamps it against the other edge and the video duration,
	// and reverts to the section value when unusable.
	const commitStartDraft = useCallback(() => {
		setStartDraft(null);
		if (startDraft === null || duration === null) {
			return;
		}
		const parsed = Number.parseFloat(startDraft.replace(",", "."));
		if (!Number.isFinite(parsed)) {
			return;
		}
		const clamped = Math.min(Math.max(parsed, 0), Math.max(0, section[1] - VIDEO_CUT_STEP));
		updateSection([clamped, section[1]]);
	}, [startDraft, duration, section, updateSection]);

	const commitEndDraft = useCallback(() => {
		setEndDraft(null);
		if (endDraft === null || duration === null) {
			return;
		}
		const parsed = Number.parseFloat(endDraft.replace(",", "."));
		if (!Number.isFinite(parsed)) {
			return;
		}
		const clamped = Math.min(Math.max(parsed, section[0] + VIDEO_CUT_STEP), duration);
		updateSection([section[0], clamped]);
	}, [endDraft, duration, section, updateSection]);

	const handleTimeUpdate = useCallback(
		(event: SyntheticEvent<HTMLVideoElement>) => {
			const video = event.currentTarget;
			if (duration === null || video.paused || video.seeking || !selectionReady || isFullSelection) {
				return;
			}
			// Loop playback within the selected section.
			if (video.currentTime >= section[1]) {
				video.currentTime = section[0];
			}
		},
		[duration, selectionReady, isFullSelection, section],
	);

	const handleKeepSection = useCallback(async () => {
		try {
			await trimVideoMutation.mutateAsync({
				fileRequest: { postType, postOwner, post, file },
				start: section[0],
				end: section[1],
			});
			onCutChange();
		} catch (err) {
			Toaster.error(err as Error);
		}
	}, [trimVideoMutation, postType, postOwner, post, file, section, onCutChange]);

	const handleCutOutSection = useCallback(async () => {
		try {
			await cutOutVideoMutation.mutateAsync({
				fileRequest: { postType, postOwner, post, file },
				start: section[0],
				end: section[1],
			});
			onCutChange();
		} catch (err) {
			Toaster.error(err as Error);
		}
	}, [cutOutVideoMutation, postType, postOwner, post, file, section, onCutChange]);

	const url =
		`/api/storage/${username}/${postTypeString(postType)}/${postOwner}/${file}` +
		(cacheBuster ? `?v=${cacheBuster}` : "");

	return (
		<TabsContent value="cut" className="flex max-h-full min-h-0 w-auto flex-col items-center gap-2">
			<ButtonGroup>
				<Button
					variant="outline"
					disabled={pending || !selectionReady || isFullSelection}
					onClick={handleKeepSection}
				>
					<CropIcon />
					Keep Section
				</Button>
				<Button
					variant="outline"
					disabled={pending || !selectionReady || isFullSelection}
					onClick={handleCutOutSection}
				>
					<ScissorsIcon />
					Cut Out Section
				</Button>
			</ButtonGroup>
			<div className={`w-full ${pending ? "visible" : "invisible"}`}>
				<Progress value={null} />
			</div>
			<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 sm:px-0">
				<video
					ref={videoRef}
					src={url}
					onLoadedMetadata={handleLoadedMetadata}
					onTimeUpdate={handleTimeUpdate}
					preload="metadata"
					// Give the preview everything the sheet has left above the timeline chrome.
					className="max-h-[calc(90vh-15rem)] w-auto rounded-xl"
					controls
					muted
					loop
					playsInline
				/>
				{duration !== null && (
					<Slider
						value={section}
						min={0}
						max={duration}
						step={VIDEO_CUT_STEP}
						onValueChange={handleSectionChange}
						disabled={pending}
						className="w-full max-w-xl"
					/>
				)}
				{duration !== null && (
					<div className="section-readout flex w-full max-w-xl items-center justify-center gap-2 text-sm text-muted-foreground">
						<Input
							aria-label="Section start in seconds"
							className="h-7 w-16 text-center"
							inputMode="decimal"
							value={startDraft ?? formatInputSeconds(section[0])}
							onChange={(event) => setStartDraft(event.target.value)}
							onBlur={commitStartDraft}
							onKeyDown={(event) => {
								if (event.key === "Enter") {
									commitStartDraft();
								}
							}}
							disabled={pending}
						/>
						<span aria-hidden="true">–</span>
						<Input
							aria-label="Section end in seconds"
							className="h-7 w-16 text-center"
							inputMode="decimal"
							value={endDraft ?? formatInputSeconds(section[1])}
							onChange={(event) => setEndDraft(event.target.value)}
							onBlur={commitEndDraft}
							onKeyDown={(event) => {
								if (event.key === "Enter") {
									commitEndDraft();
								}
							}}
							disabled={pending}
						/>
						<span aria-hidden="true">·</span>
						<span>{formatSectionSeconds(section[1] - section[0])} selected</span>
					</div>
				)}
			</div>
		</TabsContent>
	);
}

export function FileSheet({
	trigger,
	username,
	file,
	post,
}: {
	trigger: ReactElement;
	username: string;
	file: string;
	post: ScrapeResponse;
}) {
	const [selectedTab, setSelectedTab] = useState<"view" | "crop" | "cut" | "rotate">("view");

	const [viewReloadKey, setViewReloadKey] = useState(0);

	const rotateMutation = useConnectMutation(rotateFile);
	const refreshEditedFile = useCallback(() => {
		const nextKey = Date.now();
		setViewReloadKey(nextKey);
		try {
			dispatchEvent(
				new CustomEvent("fileCropped", {
					detail: {
						username,
						postType: postTypeString(post.postType),
						postOwner: post.postOwner,
						file,
						cacheBuster: nextKey,
					},
				}),
			);
		} catch {}
	}, [file, post.postType, post.postOwner, username]);
	const handleRotate = useCallback(
		async (amount: number) => {
			try {
				await rotateMutation.mutateAsync({
					fileRequest: {
						postType: post.postType,
						postOwner: post.postOwner,
						post: post.post,
						file,
					},
					amount,
				});
				refreshEditedFile();
			} catch (err) {
				Toaster.error(err as Error);
			}
		},
		[file, post, refreshEditedFile, rotateMutation],
	);

	return (
		<Sheet>
			<SheetTrigger render={trigger} />
			<SheetContent side="bottom" className="p-1 pt-2 data-[side=bottom]:h-[90vh]">
				<Tabs value={selectedTab} onValueChange={setSelectedTab} className="flex h-full flex-col items-center">
					<TabsList>
						<TabsTrigger value="view">
							<ImageIcon />
							View
						</TabsTrigger>
						{cropFileTypesRegexp.test(file) && (
							<TabsTrigger value="crop">
								<CropIcon />
								Crop
							</TabsTrigger>
						)}
						{cutFileTypesRegexp.test(file) && (
							<TabsTrigger value="cut">
								<ScissorsIcon />
								Cut
							</TabsTrigger>
						)}
						<TabsTrigger value="rotate">
							<RotateCwIcon />
							Rotate
						</TabsTrigger>
					</TabsList>

					<div className="flex min-h-0 flex-1 flex-col items-center justify-center">
						<div className="flex max-h-full min-h-0 flex-col items-center">
							<TabsContent value="view" className="max-h-full w-auto">
								<FileDisplay
									key={viewReloadKey}
									file={file}
									post={post}
									username={username}
									className="max-h-full w-auto rounded-xl"
									cacheBuster={viewReloadKey}
								/>
							</TabsContent>
							<CropPreview
								file={file}
								post={post}
								username={username}
								onCropChange={() => {
									setSelectedTab("view");
									refreshEditedFile();
								}}
								cacheBuster={viewReloadKey}
							/>
							{cutFileTypesRegexp.test(file) && (
								<VideoCutPreview
									file={file}
									post={post}
									username={username}
									onCutChange={() => {
										setSelectedTab("view");
										refreshEditedFile();
									}}
									cacheBuster={viewReloadKey}
								/>
							)}
							<TabsContent
								value="rotate"
								className="flex max-h-full min-h-0 w-auto flex-col items-center gap-2"
							>
								<ButtonGroup>
									<Button
										variant="outline"
										disabled={rotateMutation.isPending}
										onClick={() => handleRotate(-90)}
									>
										<RotateCcwIcon />
										Rotate Left
									</Button>
									<Button
										variant="outline"
										disabled={rotateMutation.isPending}
										onClick={() => handleRotate(90)}
									>
										<RotateCwIcon />
										Rotate Right
									</Button>
								</ButtonGroup>
								<div className="flex min-h-0 flex-1 items-center justify-center">
									<FileDisplay
										key={viewReloadKey}
										file={file}
										post={post}
										username={username}
										className="h-full w-auto rounded-xl"
										cacheBuster={viewReloadKey}
									/>
								</div>
							</TabsContent>
						</div>
					</div>
				</Tabs>
			</SheetContent>
		</Sheet>
	);
}
