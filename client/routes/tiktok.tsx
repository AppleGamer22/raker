import { createFileRoute, stripSearchParams } from "@tanstack/react-router";
import { z } from "zod";

import { scrapeTikTok } from "@/buf/raker/v1/raker-RakerServer_connectquery";
import {
	ExtractorFormShell,
	ExtractorSwitchField,
	ExtractorTextField,
	useExtractorForm,
} from "@/components/extractor-form";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { decodeTikTokFields } from "@/lib/share-url";

const tikTokSearchDefaults = {
	owner: "",
	post: "",
	incognito: false,
};

export const tikTokSearchSchema = z.object({
	owner: z.string().catch(tikTokSearchDefaults.owner),
	post: z.string().catch(tikTokSearchDefaults.post),
	incognito: z.boolean().catch(tikTokSearchDefaults.incognito),
});

export const tikTokSubmitSchema = tikTokSearchSchema.extend({
	// the owner may be empty: short links resolve to the
	// handle-less https://www.tiktok.com/@/video/ID form
	owner: z.string(),
	post: z.string().min(1, "post ID is required"),
});

export const Route = createFileRoute("/tiktok")({
	component: TikTok,
	search: {
		middlewares: [stripSearchParams(tikTokSearchDefaults)],
	},
	validateSearch: tikTokSearchSchema,
});

function TikTok() {
	const { owner, post, incognito } = Route.useSearch();
	const navigate = Route.useNavigate();
	const { isDemoMode } = useDemoMode();
	const {
		form,
		result,
		setResult,
		isPending,
		sprayModeEnabled,
		setSprayModeEnabled,
		sprayTimes,
		setSprayTimes,
		sprayConfigEnabled,
	} = useExtractorForm({
		navigate,
		search: { owner, post, incognito },
		validators: {
			onChange: tikTokSearchSchema,
			onSubmit: tikTokSubmitSchema,
		},
		mutation: scrapeTikTok,
		autoSubmitWhen: ({ owner, post }) => owner.length > 0 || post.length > 0,
		buildMutationArgs: ({ owner, post, incognito }) => {
			const decoded = decodeTikTokFields({ owner, post });
			return { owner: decoded.owner, post: decoded.post, incognito, demo: isDemoMode };
		},
		buildSearch: ({ owner, post, incognito }) => {
			const decoded = decodeTikTokFields({ owner, post });
			return { owner: decoded.owner, post: decoded.post, incognito };
		},
		sprayConfig: {
			enabled: true,
			isSuccessResult: (result) => result.issueLog.length === 0,
			delayMs: 500,
		},
	});

	return (
		<ExtractorFormShell
			form={form}
			isPending={isPending}
			result={result}
			setResult={setResult}
			sprayConfigEnabled={sprayConfigEnabled}
			sprayModeEnabled={sprayModeEnabled}
			sprayTimes={sprayTimes}
			onSprayModeChange={setSprayModeEnabled}
			onSprayTimesChange={setSprayTimes}
		>
			<form.Field name="owner">
				{(field) => (
					<ExtractorTextField field={field} label="owner" placeholder="https://tiktok.com/@OWNER/video/id" />
				)}
			</form.Field>
			<form.Field name="post">
				{(field) => (
					<ExtractorTextField
						field={field}
						label="post ID"
						placeholder="https://tiktok.com/@owner/video/ID"
					/>
				)}
			</form.Field>
			<form.Field name="incognito">
				{(field) => <ExtractorSwitchField field={field} label="Incognito" />}
			</form.Field>
		</ExtractorFormShell>
	);
}
