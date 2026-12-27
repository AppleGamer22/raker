import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { z } from "zod";

import { scrapeThreads } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import {
	ExtractorFormShell,
	ExtractorSwitchField,
	ExtractorTextField,
	useExtractorForm,
} from "@/components/extractor-form";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { decodeThreadsFields } from "@/lib/share-url";

const threadsSearchDefaults = {
	owner: "",
	post: "",
	incognito: false,
};

export const threadsSearchSchema = z.object({
	owner: z.string().catch(threadsSearchDefaults.owner),
	post: z.string().catch(threadsSearchDefaults.post),
	incognito: z.boolean().catch(threadsSearchDefaults.incognito),
});

export const threadsSubmitSchema = threadsSearchSchema.extend({
	owner: z.string().min(1, "post owner is required"),
	post: z.string().min(1, "post ID is required"),
});

export const Route = createFileRoute("/threads")({
	component: Threads,
	search: {
		middlewares: [stripSearchParams(threadsSearchDefaults)],
	},
	validateSearch: threadsSearchSchema,
});

function Threads() {
	const { owner, post, incognito } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { isDemoMode } = useDemoMode();
	const { form, result, setResult, isPending } = useExtractorForm({
		navigate,
		search: { owner, post, incognito },
		validators: {
			onChange: threadsSearchSchema,
			onSubmit: threadsSubmitSchema,
		},
		mutation: scrapeThreads,
		autoSubmitWhen: ({ owner, post }) => owner.length > 0 || post.length > 0,
		buildMutationArgs: ({ owner, post, incognito }) => {
			const decoded = decodeThreadsFields({ owner, post });
			return { owner: decoded.owner, post: decoded.post, incognito, demo: isDemoMode };
		},
		buildSearch: ({ owner, post, incognito }) => {
			const decoded = decodeThreadsFields({ owner, post });
			return { owner: decoded.owner, post: decoded.post, incognito };
		},
	});

	return (
		<ExtractorFormShell form={form} isPending={isPending} result={result} setResult={setResult}>
			<form.Field name="owner">
				{(field) => (
					<ExtractorTextField
						field={field}
						label="owner"
						placeholder="https://www.threads.com/@OWNER/post/<post>"
					/>
				)}
			</form.Field>
			<form.Field name="post">
				{(field) => (
					<ExtractorTextField
						field={field}
						label="post"
						placeholder="https://www.threads.com/@owner/post/<POST>"
					/>
				)}
			</form.Field>
			<form.Field name="incognito">
				{(field) => <ExtractorSwitchField field={field} label="Incognito" />}
			</form.Field>
		</ExtractorFormShell>
	);
}
