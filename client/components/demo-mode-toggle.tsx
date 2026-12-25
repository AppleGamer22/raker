import { Fragment } from "react";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { useConfirmationDialog } from "@/hooks/use-confirmation-dialog";

export function DemoModeToggle() {
	const { isDemoMode, setDemoMode } = useDemoMode();
	const { confirm, DialogComponent } = useConfirmationDialog();

	const handleCheckedChange = async (checked: boolean) => {
		if (checked) {
			setDemoMode(true);
			return;
		}

		const sure = await confirm({
			title: "Are you sure?",
			description: "Are you sure you want to switch off demo mode?",
		});

		if (!sure) return;

		setDemoMode(false);
	};

	return (
		<Fragment>
			<Label>
				<Switch size="sm" checked={isDemoMode} onCheckedChange={handleCheckedChange} />
				Demo Mode
			</Label>
			<DialogComponent />
		</Fragment>
	);
}
