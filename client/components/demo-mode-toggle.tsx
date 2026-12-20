import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDemoMode } from "@/hooks/demo-mode-provider";

export function DemoModeToggle() {
	const { isDemoMode, setDemoMode } = useDemoMode();

	return (
		<Label>
			<Switch size="sm" checked={isDemoMode} onCheckedChange={(checked) => setDemoMode(checked)} />
			Demo Mode
		</Label>
	);
}
