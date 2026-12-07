import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
	resolve: {
		tsconfigPaths: true,
	},
	plugins: [react()],
	test: {
		environment: "jsdom",
		setupFiles: ["./client/test/setup.ts"],
		include: ["client/**/*.test.{ts,tsx}"],
	},
});
