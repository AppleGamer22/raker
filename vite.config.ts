import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { precompile } from "@ark/aot/unplugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, type PluginOption } from "vite";

const version = execSync("git describe --tags --abbrev=0").toString().trim();

const MODEL_URL =
	"https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite";

function readPublic(file: string): string {
	return fs.readFileSync(path.resolve(import.meta.dirname, "public", file), "utf8");
}

// Dev-only branding: stamp a DEV pill so the dev PWA is visually distinct
// from the production install on the same phone. Artwork colors are untouched.
function devRakerSvg(source: string): string {
	const badge = `<g><rect x="158" y="220" width="112" height="42" rx="21" fill="#e11d48"/><text x="214" y="249" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="28" font-weight="700" letter-spacing="2" fill="#ffffff">DEV</text></g>`;
	return source.replace("</svg>", `${badge}</svg>`);
}

export default defineConfig(({ command }) => {
	const isProduction = command === "build";
	return {
		define: {
			"import.meta.env.VITE_GIT_TAG": JSON.stringify(version),
			"import.meta.env.VITE_MODEL_URL": JSON.stringify(`/${path.basename(MODEL_URL)}`),
		},
		resolve: {
			tsconfigPaths: true,
		},
		plugins: [
			tailwindcss(),
			tanstackRouter({
				target: "react",
				autoCodeSplitting: isProduction,
				routesDirectory: "./client/routes",
				generatedRouteTree: "./client/routeTree.gen.ts",
			}),
			precompile.vite(),
			react(),
			babel({
				presets: [reactCompilerPreset()],
			}) as PluginOption,
			devtools(),
			{
				name: "setup-mediapipe-assets",
				async configResolved() {
					const publicDir = path.resolve(import.meta.dirname, "public");
					const wasmDestDir = path.join(publicDir, "wasm");
					const srcDir = path.resolve(import.meta.dirname, "node_modules/@mediapipe/tasks-vision/wasm");
					const modelDest = path.join(publicDir, "efficientdet_lite0.tflite");

					try {
						// 1. Copy WASM files using cp
						execSync(`mkdir -p "${wasmDestDir}" && cp -R "${srcDir}/"* "${wasmDestDir}/"`, {
							stdio: "inherit",
						});
						console.log("Successfully copied WASM files.");

						// 2. Download the model file if it doesn't already exist locally
						if (!fs.existsSync(modelDest)) {
							console.log("Downloading MediaPipe model weights...");
							const response = await fetch(MODEL_URL);

							if (!response.ok) {
								throw new Error(`Failed to download model: ${response.status} ${response.statusText}`);
							}

							const arrayBuffer = await response.arrayBuffer();
							fs.writeFileSync(modelDest, Buffer.from(arrayBuffer));
							console.log("Successfully downloaded model weights to public/");
						} else {
							console.log("Model weights already exist locally, skipping download.");
						}
					} catch (error) {
						console.error("Failed to set up MediaPipe assets:", error);
					}
				},
			},
			{
				name: "raker-dev-identity",
				apply: "serve",
				// Runs before Vite's static middleware, so it wins over public/.
				configureServer(server) {
					server.middlewares.use((req, res, next) => {
						const url = req.url?.split("?")[0];
						if (url === "/manifest.json") {
							const manifest = JSON.parse(readPublic("manifest.json"));
							manifest.name = "RakerDev";
							manifest.short_name = "RakerDev";
							manifest.icons = [{ src: "/raker-dev.svg", sizes: "any", type: "image/svg+xml" }];
							res.setHeader("Content-Type", "application/manifest+json");
							res.setHeader("Cache-Control", "no-store");
							res.end(JSON.stringify(manifest, null, "\t"));
							return;
						}
						if (url === "/raker-dev.svg") {
							res.setHeader("Content-Type", "image/svg+xml");
							res.setHeader("Cache-Control", "no-store");
							res.end(devRakerSvg(readPublic("raker.svg")));
							return;
						}
						next();
					});
				},
				transformIndexHtml(html) {
					return html
						.replace("<title>Raker</title>", "<title>RakerDev</title>")
						.replace('href="/raker.svg"', 'href="/raker-dev.svg"');
				},
			},
		],
		server: {
			hmr: {
				overlay: true,
			},
			proxy: {
				"/api": {
					target: "http://localhost:4100",
					changeOrigin: true,
					// rewrite: (path) => path.replace(/^\/api/, ""),
				},
			},
			host: "0.0.0.0",
			allowedHosts: [".ts.net"],
		},
		build: {
			sourcemap: true,
			outDir: "vdist",
			// Just above the unsplittable chunks: maplibre-gl ships as a single
			// module (vendor-maplibre, ~1.04 MB) and so does its worker
			// (~506 kB), so no grouping can take them under the 500 kB default.
			// Everything else is split into vendor chunks below the limit.
			chunkSizeWarningLimit: 1100,
			rolldownOptions: {
				output: {
					codeSplitting: {
						groups: [
							{
								name: "vendor-react",
								test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
								priority: 40,
							},
							{
								name: "vendor-maplibre",
								test: /node_modules[\\/]maplibre-gl[\\/]/,
								priority: 30,
							},
							{
								name: "vendor-ui",
								test: /node_modules[\\/]@base-ui[\\/]/,
								priority: 20,
							},
							{
								name: "vendor-tanstack",
								test: /node_modules[\\/]@tanstack[\\/]/,
								priority: 20,
							},
							{
								name: "vendor-mediapipe",
								test: /node_modules[\\/]@mediapipe[\\/]/,
								priority: 10,
							},
							{
								name: "vendor",
								test: /node_modules[\\/]/,
								priority: 1,
							},
						],
					},
				},
			},
		},
		dev: {
			sourcemap: {
				css: true,
			},
		},
	};
});
