import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { z } from "zod";

import { scrapeSnapchat } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { ExtractorFormShell, ExtractorTextField, useExtractorForm } from "@/components/extractor-form";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { decodeSnapchatFields } from "@/lib/share-url";

const snapchatSearchDefaults = {
	owner: "",
	highlight: "",
};

export const snapchatSearchSchema = z.object({
	owner: z.string().catch(snapchatSearchDefaults.owner),
	highlight: z.string().catch(snapchatSearchDefaults.highlight),
});

export const snapchatSubmitSchema = snapchatSearchSchema.extend({
	owner: z.string().min(1, "post owner is required"),
	highlight: z.string(),
});

export const Route = createFileRoute("/snapchat")({
	component: Snapchat,
	search: {
		middlewares: [stripSearchParams(snapchatSearchDefaults)],
	},
	validateSearch: snapchatSearchSchema,
});

function Snapchat() {
	const { owner, highlight } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { isDemoMode } = useDemoMode();
	const { form, result, setResult, isPending } = useExtractorForm({
		navigate,
		search: { owner, highlight },
		validators: {
			onChange: snapchatSearchSchema,
			onSubmit: snapchatSubmitSchema,
		},
		mutation: scrapeSnapchat,
		autoSubmitWhen: ({ owner, highlight }) => owner.length > 0 || highlight.length > 0,
		buildMutationArgs: ({ owner, highlight }) => {
			const decoded = decodeSnapchatFields({ owner, highlight });
			return { owner: decoded.owner, post: decoded.highlight, demo: isDemoMode };
		},
		buildSearch: ({ owner, highlight }) => {
			const decoded = decodeSnapchatFields({ owner, highlight });
			return { owner: decoded.owner, highlight: decoded.highlight };
		},
	});

	return (
		<ExtractorFormShell form={form} isPending={isPending} result={result} setResult={setResult}>
			<form.Field name="owner">
				{(field) => (
					<ExtractorTextField
						field={field}
						label="owner"
						placeholder="https://www.snapchat.com/@<OWNER>/highlight/<highlight>"
					/>
				)}
			</form.Field>
			<form.Field name="highlight">
				{(field) => (
					<ExtractorTextField
						field={field}
						label="owner"
						placeholder="https://www.snapchat.com/@<owner>/highlight/<HIGHLIGHT>"
					/>
				)}
			</form.Field>
		</ExtractorFormShell>
	);
}
