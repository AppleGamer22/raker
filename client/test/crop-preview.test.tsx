import { createRouterTransport } from "@connectrpc/connect";
import { TransportProvider } from "@connectrpc/connect-query";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PostType, RakerServer, type CropFileRequest, type ScrapeResponse } from "@/buf/raker/v1/raker_pb";
import {
	CropPreview,
	clampRect,
	clampRectPreserveSize,
	cropRectToBox,
	displayToNatural,
	naturalToDisplay,
	type CropRect,
} from "@/components/file-display";
import { Tabs } from "@/components/ui/tabs";

vi.mock("@mediapipe/tasks-vision", () => ({
	FilesetResolver: {
		forVisionTasks: vi.fn<(path: string) => Promise<object>>(async () => ({})),
	},
	ObjectDetector: {
		createFromOptions: vi.fn<
			(
				vision: object,
				options: object,
			) => Promise<{
				detect: () => {
					detections: {
						boundingBox: { originX: number; originY: number; width: number; height: number; angle: number };
						categories: { categoryName: string }[];
					}[];
				};
				close: () => void;
			}>
		>(async () => ({
			detect: () => ({
				detections: [
					{
						boundingBox: { originX: 100, originY: 60, width: 400, height: 300, angle: 0 },
						categories: [{ categoryName: "person" }],
					},
				],
			}),
			close: vi.fn<() => void>(),
		})),
	},
}));

// The image is 1000x800 natural pixels displayed at 500x400, so scale = 2 on both axes.
const DISPLAY_WIDTH = 500;
const DISPLAY_HEIGHT = 400;
const MIN_CROP_SIZE = 40; // mirrors MIN_CROP_SIZE in file-display.tsx

const post = { postType: PostType.Instagram, postOwner: "alice", post: "p1" } as ScrapeResponse;

type CropSpy = ReturnType<typeof vi.fn<(req: CropFileRequest) => object>>;

function buildTree(
	cropSpy: CropSpy,
	queryClient: QueryClient,
	file: string,
	cacheBuster: number,
	onCropChange: () => void,
) {
	const transport = createRouterTransport(({ service }) => {
		service(RakerServer, { cropFile: cropSpy });
	});
	return (
		<TransportProvider transport={transport}>
			<QueryClientProvider client={queryClient}>
				<Tabs value="crop">
					<CropPreview
						username="alice"
						file={file}
						post={post}
						onCropChange={onCropChange}
						cacheBuster={cacheBuster}
					/>
				</Tabs>
			</QueryClientProvider>
		</TransportProvider>
	);
}

function renderCrop() {
	const cropSpy = vi.fn<(req: CropFileRequest) => object>(() => ({}));
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
	});
	const onCropChange = vi.fn<() => void>();
	const utils = render(buildTree(cropSpy, queryClient, "a.jpg", 1, onCropChange));
	const rerenderCrop = (file: string, cacheBuster: number) =>
		utils.rerender(buildTree(cropSpy, queryClient, file, cacheBuster, onCropChange));
	return { ...utils, cropSpy, onCropChange, rerenderCrop };
}

// jsdom never loads the image or lays it out, so stub the natural size and the
// displayed rect, then fire the load event CropPreview listens to.
function loadImage(container: HTMLElement) {
	const img = container.querySelector("img");
	if (!img) {
		throw new Error("CropPreview image not found");
	}
	Object.defineProperties(img, {
		naturalWidth: { value: 1000, configurable: true },
		naturalHeight: { value: 800, configurable: true },
	});
	vi.spyOn(img, "getBoundingClientRect").mockReturnValue({
		width: DISPLAY_WIDTH,
		height: DISPLAY_HEIGHT,
		x: 0,
		y: 0,
		top: 0,
		left: 0,
		right: DISPLAY_WIDTH,
		bottom: DISPLAY_HEIGHT,
		toJSON: () => {},
	} as DOMRect);
	fireEvent.load(img);
	return img;
}

type CropBoxValues = { x: number; y: number; width: number; height: number; right: number; bottom: number };

function getCropBox(container: HTMLElement): CropBoxValues {
	const box = container.querySelector<HTMLElement>(".crop-box");
	if (!box) {
		throw new Error("Crop box not rendered");
	}
	const x = parseFloat(box.style.left);
	const y = parseFloat(box.style.top);
	const width = parseFloat(box.style.width);
	const height = parseFloat(box.style.height);
	return { x, y, width, height, right: x + width, bottom: y + height };
}

function expectBoxWithinImage(box: CropBoxValues) {
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.right).toBeLessThanOrEqual(DISPLAY_WIDTH);
	expect(box.bottom).toBeLessThanOrEqual(DISPLAY_HEIGHT);
	expect(box.width).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
	expect(box.height).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
}

// Mirrors the edge-contact border colour applied in file-display.tsx.
const EDGE_CONTACT_COLOR = "hsl(var(--secondary))";
const CROP_SIDES = ["top", "bottom", "left", "right"] as const;
type CropSide = (typeof CROP_SIDES)[number];

function getEdgeColor(container: HTMLElement, side: CropSide) {
	return container.querySelector<HTMLElement>(".crop-box")?.style.getPropertyValue(`border-${side}-color`) ?? "";
}

function expectEdgeContact(container: HTMLElement, side: CropSide) {
	expect(getEdgeColor(container, side)).toBe(EDGE_CONTACT_COLOR);
}

function expectNoEdgeContact(container: HTMLElement) {
	for (const side of CROP_SIDES) {
		expect(getEdgeColor(container, side)).toBe("");
	}
}

function expectOnlyEdgeContact(container: HTMLElement, touching: CropSide) {
	for (const side of CROP_SIDES) {
		expect(getEdgeColor(container, side)).toBe(side === touching ? EDGE_CONTACT_COLOR : "");
	}
}

function dragCropBox(container: HTMLElement, from: { x: number; y: number }, to: { x: number; y: number }, button = 0) {
	const dragDiv = container.querySelector<HTMLElement>(".cursor-move");
	if (!dragDiv) {
		throw new Error("Crop drag handle not found");
	}
	fireEvent.pointerDown(dragDiv, { clientX: from.x, clientY: from.y, button, pointerId: 1 });
	fireEvent.pointerMove(dragDiv, { clientX: to.x, clientY: to.y });
	fireEvent.pointerUp(dragDiv, { clientX: to.x, clientY: to.y });
}

function resizeCropHandle(
	container: HTMLElement,
	handle: string,
	from: { x: number; y: number },
	to: { x: number; y: number },
) {
	const handleEl = container.querySelector<HTMLElement>(`.react-resizable-handle-${handle}`);
	if (!handleEl) {
		throw new Error(`Resize handle ${handle} not found`);
	}
	fireEvent.mouseDown(handleEl, { clientX: from.x, clientY: from.y, button: 0 });
	fireEvent.mouseMove(document, { clientX: to.x, clientY: to.y });
	fireEvent.mouseUp(document, { clientX: to.x, clientY: to.y });
}

// Shrinks the full-image box to 300x250 display px at the origin via the se handle.
function shrinkCropBox(container: HTMLElement) {
	resizeCropHandle(container, "se", { x: DISPLAY_WIDTH, y: DISPLAY_HEIGHT }, { x: 300, y: 250 });
}

// Shrinks to 300x250, then drags by (+50, +30) so the box sits at (50, 30).
function shrinkAndMoveCropBox(container: HTMLElement) {
	shrinkCropBox(container);
	dragCropBox(container, { x: 10, y: 10 }, { x: 60, y: 40 });
}

function getButton(name: RegExp) {
	return screen.getByRole("button", { name }) as HTMLButtonElement;
}

async function saveCrop(cropSpy: CropSpy, onCropChange: ReturnType<typeof vi.fn<() => void>>) {
	fireEvent.click(getButton(/Save Crop/));
	await waitFor(() => {
		expect(cropSpy).toHaveBeenCalled();
		expect(onCropChange).toHaveBeenCalledTimes(1);
	});
	return cropSpy.mock.calls[cropSpy.mock.calls.length - 1]![0];
}

describe("crop geometry helpers", () => {
	it("cropRectToBox normalizes inverted rects", () => {
		expect(cropRectToBox({ x1: 10, y1: 20, x2: 110, y2: 120 })).toEqual({ x: 10, y: 20, width: 100, height: 100 });
		expect(cropRectToBox({ x1: 110, y1: 120, x2: 10, y2: 20 })).toEqual({ x: 10, y: 20, width: 100, height: 100 });
	});

	it("clampRect keeps rects inside the image and enforces the minimum size", () => {
		const cases: { rect: CropRect; expected: CropRect }[] = [
			{ rect: { x1: 10, y1: 20, x2: 110, y2: 120 }, expected: { x1: 10, y1: 20, x2: 110, y2: 120 } },
			{ rect: { x1: -50, y1: -20, x2: 100, y2: 100 }, expected: { x1: 0, y1: 0, x2: 100, y2: 100 } },
			{ rect: { x1: 400, y1: 300, x2: 600, y2: 500 }, expected: { x1: 400, y1: 300, x2: 500, y2: 400 } },
			{ rect: { x1: 110, y1: 120, x2: 10, y2: 20 }, expected: { x1: 10, y1: 20, x2: 110, y2: 120 } },
			{ rect: { x1: -100, y1: -100, x2: 600, y2: 500 }, expected: { x1: 0, y1: 0, x2: 500, y2: 400 } },
			{ rect: { x1: 100, y1: 100, x2: 110, y2: 115 }, expected: { x1: 100, y1: 100, x2: 140, y2: 140 } },
			{ rect: { x1: 490, y1: 390, x2: 495, y2: 395 }, expected: { x1: 460, y1: 360, x2: 500, y2: 400 } },
		];
		for (const { rect, expected } of cases) {
			const clamped = clampRect(rect, DISPLAY_WIDTH, DISPLAY_HEIGHT);
			expect(clamped).toEqual(expected);
			expect(clamped.x1).toBeGreaterThanOrEqual(0);
			expect(clamped.y1).toBeGreaterThanOrEqual(0);
			expect(clamped.x2).toBeLessThanOrEqual(DISPLAY_WIDTH);
			expect(clamped.y2).toBeLessThanOrEqual(DISPLAY_HEIGHT);
			expect(clamped.x2 - clamped.x1).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
			expect(clamped.y2 - clamped.y1).toBeGreaterThanOrEqual(MIN_CROP_SIZE);
		}
	});

	it("clampRectPreserveSize shifts rects back inside without changing their size", () => {
		const cases: { rect: CropRect; expected: CropRect }[] = [
			{ rect: { x1: 10, y1: 20, x2: 310, y2: 270 }, expected: { x1: 10, y1: 20, x2: 310, y2: 270 } },
			// 300x250 pushed past the bottom-right corner: flush against both edges.
			{ rect: { x1: 400, y1: 300, x2: 700, y2: 550 }, expected: { x1: 200, y1: 150, x2: 500, y2: 400 } },
			// 300x250 pushed past the top-left corner.
			{ rect: { x1: -40, y1: -30, x2: 260, y2: 220 }, expected: { x1: 0, y1: 0, x2: 300, y2: 250 } },
			// Inverted rect past the bottom-right corner normalizes the same way.
			{ rect: { x1: 700, y1: 550, x2: 400, y2: 300 }, expected: { x1: 200, y1: 150, x2: 500, y2: 400 } },
			// Sub-minimum rects grow to the minimum size.
			{ rect: { x1: 100, y1: 100, x2: 110, y2: 115 }, expected: { x1: 100, y1: 100, x2: 140, y2: 140 } },
		];
		for (const { rect, expected } of cases) {
			const clamped = clampRectPreserveSize(rect, DISPLAY_WIDTH, DISPLAY_HEIGHT);
			expect(clamped).toEqual(expected);
			expect(clamped.x1).toBeGreaterThanOrEqual(0);
			expect(clamped.y1).toBeGreaterThanOrEqual(0);
			expect(clamped.x2).toBeLessThanOrEqual(DISPLAY_WIDTH);
			expect(clamped.y2).toBeLessThanOrEqual(DISPLAY_HEIGHT);
		}
	});

	it("displayToNatural and naturalToDisplay convert with per-axis scale and round", () => {
		expect(displayToNatural({ x1: 50, y1: 30, x2: 350, y2: 280 }, 2, 2)).toEqual({
			x1: 100,
			y1: 60,
			x2: 700,
			y2: 560,
		});
		expect(naturalToDisplay({ x1: 100, y1: 60, x2: 700, y2: 560 }, 2, 2)).toEqual({
			x1: 50,
			y1: 30,
			x2: 350,
			y2: 280,
		});
		// Non-uniform scale (e.g. 1000x800 natural shown at 400x400).
		expect(displayToNatural({ x1: 10, y1: 10, x2: 110, y2: 60 }, 2.5, 2)).toEqual({
			x1: 25,
			y1: 20,
			x2: 275,
			y2: 120,
		});
		expect(naturalToDisplay({ x1: 25, y1: 20, x2: 275, y2: 120 }, 2.5, 2)).toEqual({
			x1: 10,
			y1: 10,
			x2: 110,
			y2: 60,
		});
		// Fractional natural pixels round to the nearest integer.
		expect(displayToNatural({ x1: 1, y1: 1, x2: 2, y2: 2 }, 1.5, 1.5)).toEqual({ x1: 2, y1: 2, x2: 3, y2: 3 });
	});
});

describe("CropPreview", () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("starts with the crop covering the full image and Save/Clear disabled", () => {
		const { container } = renderCrop();
		const img = loadImage(container);
		expect(img.getAttribute("src")).toBe("/api/storage/alice/instagram/alice/a.jpg?v=1");

		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 500, height: 400, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
		expectEdgeContact(container, "top");
		expectEdgeContact(container, "bottom");
		expectEdgeContact(container, "left");
		expectEdgeContact(container, "right");

		expect(getButton(/^Clear$/).disabled).toBe(true);
		expect(getButton(/Save Crop/).disabled).toBe(true);
		expect(getButton(/Estimate/).disabled).toBe(false);
	});

	it("shrinking the box enables Clear and Save Crop", () => {
		const { container } = renderCrop();
		loadImage(container);
		shrinkCropBox(container);

		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 300, height: 250, right: 300, bottom: 250 });
		expectBoxWithinImage(box);
		expect(getButton(/^Clear$/).disabled).toBe(false);
		expect(getButton(/Save Crop/).disabled).toBe(false);
	});

	it("moving the crop box keeps its size and saves the scaled natural coordinates", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		const box = getCropBox(container);
		expect(box).toEqual({ x: 50, y: 30, width: 300, height: 250, right: 350, bottom: 280 });
		expectBoxWithinImage(box);
		expectNoEdgeContact(container);

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 100, y: 60 });
		expect(req.corner2).toMatchObject({ x: 700, y: 560 });
		expect(req.fileRequest).toMatchObject({
			file: "a.jpg",
			postOwner: "alice",
			post: "p1",
			postType: PostType.Instagram,
		});
	});

	it("ignores drags started with a non-primary pointer button", () => {
		const { container } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		dragCropBox(container, { x: 60, y: 40 }, { x: 110, y: 90 }, 2);
		expect(getCropBox(container)).toEqual({ x: 50, y: 30, width: 300, height: 250, right: 350, bottom: 280 });
	});

	it("dragging past the bottom-right edge clamps flush to the image, preserving size", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		dragCropBox(container, { x: 60, y: 40 }, { x: 1000, y: 1000 });

		const box = getCropBox(container);
		expect(box).toEqual({ x: 200, y: 150, width: 300, height: 250, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
		expectEdgeContact(container, "right");
		expectEdgeContact(container, "bottom");

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 400, y: 300 });
		expect(req.corner2).toMatchObject({ x: 1000, y: 800 });
	});

	it("dragging past the top-left edge clamps to the origin, preserving size", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		dragCropBox(container, { x: 60, y: 40 }, { x: -500, y: -500 });

		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 300, height: 250, right: 300, bottom: 250 });
		expectBoxWithinImage(box);
		expectEdgeContact(container, "top");
		expectEdgeContact(container, "left");

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 0, y: 0 });
		expect(req.corner2).toMatchObject({ x: 600, y: 500 });
	});

	it("changes only the touched side's border colour when a single side touches the image edge", () => {
		const { container } = renderCrop();
		loadImage(container);
		// Box is 300x250 at (50, 30) on a 500x400 image, touching no edge.
		shrinkAndMoveCropBox(container);
		expectNoEdgeContact(container);

		// Top edge only.
		dragCropBox(container, { x: 60, y: 40 }, { x: 60, y: -100 });
		expect(getCropBox(container)).toEqual({ x: 50, y: 0, width: 300, height: 250, right: 350, bottom: 250 });
		expectOnlyEdgeContact(container, "top");

		// Back off the top, then left edge only.
		dragCropBox(container, { x: 60, y: 10 }, { x: 60, y: 40 });
		dragCropBox(container, { x: 60, y: 40 }, { x: -500, y: 40 });
		expect(getCropBox(container)).toEqual({ x: 0, y: 30, width: 300, height: 250, right: 300, bottom: 280 });
		expectOnlyEdgeContact(container, "left");

		// Back off the left, then bottom edge only.
		dragCropBox(container, { x: 10, y: 40 }, { x: 60, y: 40 });
		dragCropBox(container, { x: 60, y: 40 }, { x: 60, y: 1000 });
		expect(getCropBox(container)).toEqual({ x: 50, y: 150, width: 300, height: 250, right: 350, bottom: 400 });
		expectOnlyEdgeContact(container, "bottom");

		// Back off the bottom, then right edge only.
		dragCropBox(container, { x: 60, y: 160 }, { x: 60, y: 40 });
		dragCropBox(container, { x: 60, y: 40 }, { x: 1000, y: 40 });
		expect(getCropBox(container)).toEqual({ x: 200, y: 30, width: 300, height: 250, right: 500, bottom: 280 });
		expectOnlyEdgeContact(container, "right");
	});

	it("resizing with the se handle past the image edge caps the box at the image bounds", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		resizeCropHandle(container, "se", { x: 350, y: 280 }, { x: 1000, y: 1000 });

		const box = getCropBox(container);
		expect(box).toEqual({ x: 50, y: 30, width: 450, height: 370, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
		expectEdgeContact(container, "right");
		expectEdgeContact(container, "bottom");

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 100, y: 60 });
		expect(req.corner2).toMatchObject({ x: 1000, y: 800 });
	});

	it("resizing with the nw handle shifts the origin and keeps the opposite corner fixed", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		resizeCropHandle(container, "nw", { x: 50, y: 30 }, { x: 70, y: 40 });

		const box = getCropBox(container);
		expect(box).toEqual({ x: 70, y: 40, width: 280, height: 240, right: 350, bottom: 280 });
		expectBoxWithinImage(box);

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 140, y: 80 });
		expect(req.corner2).toMatchObject({ x: 700, y: 560 });
	});

	it("resizing below the minimum size clamps to the minimum crop size", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);

		resizeCropHandle(container, "se", { x: 500, y: 400 }, { x: 0, y: 0 });

		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 40, height: 40, right: 40, bottom: 40 });
		expectBoxWithinImage(box);

		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 0, y: 0 });
		expect(req.corner2).toMatchObject({ x: 80, y: 80 });
	});

	it("Clear resets a moved crop back to the full image and disables Save/Clear", () => {
		const { container } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);
		expect(getCropBox(container).x).toBe(50);

		fireEvent.click(getButton(/^Clear$/));

		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 500, height: 400, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
		expect(getButton(/^Clear$/).disabled).toBe(true);
		expect(getButton(/Save Crop/).disabled).toBe(true);
	});

	it("Estimate positions the crop box on the detected region and saves its natural coordinates", async () => {
		const { container, cropSpy, onCropChange } = renderCrop();
		loadImage(container);

		fireEvent.click(getButton(/Estimate/));

		await waitFor(() => {
			expect(getCropBox(container)).toEqual({ x: 50, y: 30, width: 200, height: 150, right: 250, bottom: 180 });
			expect(getButton(/Save Crop/).disabled).toBe(false);
		});
		expectBoxWithinImage(getCropBox(container));

		// Detector returned natural (100, 60) 400x300; displayed scale is 2x.
		const req = await saveCrop(cropSpy, onCropChange);
		expect(req.corner1).toMatchObject({ x: 100, y: 60 });
		expect(req.corner2).toMatchObject({ x: 500, y: 360 });
	});

	it("preserves the crop position when re-rendered with the same file and cacheBuster", () => {
		const { container, rerenderCrop } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);

		rerenderCrop("a.jpg", 1);

		expect(getCropBox(container)).toEqual({ x: 50, y: 30, width: 300, height: 250, right: 350, bottom: 280 });
		expect(getButton(/Save Crop/).disabled).toBe(false);
	});

	it("resets the crop when the file changes", () => {
		const { container, rerenderCrop } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);
		expect(getCropBox(container).x).toBe(50);

		rerenderCrop("b.jpg", 1);
		expect(container.querySelector("img")?.getAttribute("src")).toBe(
			"/api/storage/alice/instagram/alice/b.jpg?v=1",
		);
		expect(getButton(/Save Crop/).disabled).toBe(true);
		expect(getButton(/^Clear$/).disabled).toBe(true);

		loadImage(container);
		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 500, height: 400, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
	});

	it("resets the crop when the cacheBuster changes (e.g. after a save)", () => {
		const { container, rerenderCrop } = renderCrop();
		loadImage(container);
		shrinkAndMoveCropBox(container);
		expect(getCropBox(container).x).toBe(50);

		rerenderCrop("a.jpg", 2);
		expect(container.querySelector("img")?.getAttribute("src")).toBe(
			"/api/storage/alice/instagram/alice/a.jpg?v=2",
		);
		expect(getButton(/Save Crop/).disabled).toBe(true);

		loadImage(container);
		const box = getCropBox(container);
		expect(box).toEqual({ x: 0, y: 0, width: 500, height: 400, right: 500, bottom: 400 });
		expectBoxWithinImage(box);
		expect(getButton(/^Clear$/).disabled).toBe(true);
	});
});
