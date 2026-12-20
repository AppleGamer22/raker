import { createContext, useContext, useState, type ReactNode } from "react";

type DemoModeProviderProps = {
	children: ReactNode;
	storageKey?: string;
};

type DemoModeProviderState = {
	isDemoMode: boolean;
	setDemoMode: (isDemoMode: boolean) => void;
	toggleDemoMode: () => void;
};

const DemoModeProviderContext = createContext<DemoModeProviderState | undefined>(undefined);

export function DemoModeProvider({ children, storageKey = "raker-ui-demo-mode" }: DemoModeProviderProps) {
	const [isDemoMode, setIsDemoMode] = useState<boolean>(() => {
		if (typeof window === "undefined") {
			return false;
		}

		return localStorage.getItem(storageKey) === "true";
	});

	const setDemoMode = (isDemoMode: boolean) => {
		if (typeof window !== "undefined") {
			localStorage.setItem(storageKey, isDemoMode ? "true" : "false");
		}
		setIsDemoMode(isDemoMode);
	};

	const toggleDemoMode = () => setDemoMode(!isDemoMode);

	return (
		<DemoModeProviderContext.Provider
			value={{
				isDemoMode,
				setDemoMode,
				toggleDemoMode,
			}}
		>
			{children}
		</DemoModeProviderContext.Provider>
	);
}

export function useDemoMode() {
	const context = useContext(DemoModeProviderContext);

	if (context === undefined) {
		throw new Error("useDemoMode must be used within a DemoModeProvider");
	}

	return context;
}
