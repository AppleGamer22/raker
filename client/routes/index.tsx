import { useMutation, useQuery } from "@connectrpc/connect-query";
import {
	startAuthentication,
	startRegistration,
	type PublicKeyCredentialCreationOptionsJSON,
	type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { useForm } from "@tanstack/react-form";
import { createFileRoute } from "@tanstack/react-router";
import { CheckIcon, PlusIcon, UserKeyIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import z from "zod";

import type { Passkey } from "@/buf/raker/v1/passkey/passkey_pb";
import {
	signInInstagram,
	editCategory,
	editUserCredentials,
	beginSignUp,
	finishSignUp,
	beginSignIn,
	finishSignIn,
	renamePasskey,
	deletePasskey,
	getPasskeysList,
} from "@/buf/raker/v1/raker-RakerServer_connectquery";
import { Button } from "@/components/ui/button";
import { CardContent } from "@/components/ui/card";
import { Field, FieldContent, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { useDemoMode } from "@/hooks/demo-mode-provider";
import { useTheme } from "@/hooks/theme-provider";
import { useConfirmationDialog } from "@/hooks/use-confirmation-dialog";
import { useUser } from "@/hooks/user-provider";
import { Toaster } from "@/lib/utils";
// import { createRootRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: AuthPage, ssr: false });

function SignUpForm() {
	const beginSignUpMutation = useMutation(beginSignUp);
	const finishSignUpMutation = useMutation(finishSignUp);
	const [username, setUsername] = useState("");
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
			}}
		>
			<FieldGroup>
				<FieldSet>
					<FieldLegend>Sign-up</FieldLegend>
					<FieldGroup>
						<Field>
							<FieldLabel>username</FieldLabel>
							<Input
								placeholder="username"
								value={username}
								onChange={(e) => setUsername(e.target.value)}
							/>
						</Field>
						{/* <Field>
							<FieldLabel>password</FieldLabel>
							<Input placeholder="password" type="password" />
						</Field>
						<Field>
							<FieldLabel>session ID</FieldLabel>
							<Input placeholder="session ID cookie value" />
						</Field>
						<Field>
							<FieldLabel>user ID</FieldLabel>
							<Input placeholder="user ID cookie value" />
						</Field> */}
						<Field orientation="horizontal">
							<Button type="submit">Sign-up</Button>
							<Button
								type="submit"
								disabled={beginSignUpMutation.isPending || finishSignUpMutation.isPending}
								onClick={async () => {
									try {
										const beginRes = await beginSignUpMutation.mutateAsync({ username });
										const { publicKey } = JSON.parse(beginRes.optionsJson) as {
											publicKey: PublicKeyCredentialCreationOptionsJSON;
										};

										const attResp = await startRegistration({ optionsJSON: publicKey });
										await finishSignUpMutation.mutateAsync({
											sessionId: beginRes.sessionId,
											responseJson: JSON.stringify(attResp),
										});

										Toaster.success("Registered Passkey");
										setUsername("");
									} catch (err) {
										Toaster.error(err as Error);
									}
								}}
							>
								<UserKeyIcon className="h-4 w-4" /> Passkey Sign-up
							</Button>
						</Field>
					</FieldGroup>
				</FieldSet>
			</FieldGroup>
		</form>
	);
}

function PasskeysForm() {
	const { username } = useUser();
	const { data: passkeys, error: passkeysListError, refetch } = useQuery(getPasskeysList, {});
	const { confirm, DialogComponent } = useConfirmationDialog();
	const beginSignUpMutation = useMutation(beginSignUp);
	const finishSignUpMutation = useMutation(finishSignUp);
	const [newPasskeyName, setNewPasskeyName] = useState("");

	function PasskeyRow({ passkey }: { passkey: Passkey }) {
		const renamePasskeyMutation = useMutation(renamePasskey);
		const deletePasskeyMutation = useMutation(deletePasskey);
		const [name, setName] = useState(passkey.name);
		const { computedTheme } = useTheme();

		const aaguid = Array.from(passkey.aaguid, (b) => b.toString(16).padStart(2, "0"))
			.join("")
			.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");

		useEffect(() => {
			setName(passkey.name);
		}, [passkey.name]);

		const trimmedName = name.trim();
		const isRenameDisabled = !trimmedName || trimmedName === passkey.name || renamePasskeyMutation.isPending;

		return (
			<div className="flex items-center gap-3 overflow-x-auto rounded-lg border bg-card p-3">
				<div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border bg-muted text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
					{/* placeholder for vendor logo derived from aaguid */}
					<img src={`https://webauthn.passwordless.id/authenticators/${aaguid}-${computedTheme}.png`} />
				</div>
				<div className="min-w-0 flex-1">
					<Textarea
						rows={1}
						className="min-h-fit resize-none overflow-hidden"
						value={name}
						onChange={(e) => setName(e.target.value)}
						placeholder="Rename this passkey"
						aria-label={`Rename passkey ${passkey.name}`}
					/>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="icon-xs"
						className="sm:h-8 sm:w-auto sm:min-w-fit sm:px-2.5 sm:text-sm"
						disabled={isRenameDisabled}
						onClick={async () => {
							try {
								await renamePasskeyMutation.mutateAsync({
									id: passkey.id,
									name: trimmedName,
									aaguid: passkey.aaguid,
								});
								await refetch();
								Toaster.success("Renamed passkey");
							} catch (err) {
								Toaster.error(err as Error);
							}
						}}
					>
						<CheckIcon className="sm:hidden" />
						<span className="hidden sm:inline">Save name</span>
						<span className="sr-only sm:hidden">Save name</span>
					</Button>
					<Button
						type="button"
						variant="destructive"
						size="icon-xs"
						className="sm:h-8 sm:w-auto sm:min-w-fit sm:px-2.5 sm:text-sm"
						disabled={(passkeys?.passkeys ?? []).length < 2 || deletePasskeyMutation.isPending}
						onClick={async () => {
							const confirmed = await confirm({
								title: "Delete Passkey",
								description: `Are you sure you want to delete the passkey "${passkey.name}"? This action cannot be undone.`,
								confirmText: "Delete",
								cancelText: "Cancel",
								isDestructive: true,
							});

							if (!confirmed) {
								return;
							}

							try {
								await deletePasskeyMutation.mutateAsync({
									id: passkey.id,
									name: passkey.name,
									aaguid: passkey.aaguid,
								});
								await refetch();
								Toaster.success("Deleted passkey");
							} catch (err) {
								Toaster.error(err as Error);
							}
						}}
					>
						<XIcon className="sm:hidden" />
						<span className="hidden sm:inline">Delete</span>
						<span className="sr-only sm:hidden">Delete</span>
					</Button>
				</div>
			</div>
		);
	}

	const passkeyRows = passkeys?.passkeys ?? [];
	return (
		<>
			<form
				onSubmit={(e) => {
					e.preventDefault();
				}}
			>
				<FieldGroup>
					<FieldSet>
						<FieldLegend>Passkeys</FieldLegend>
						<FieldGroup>
							<Field orientation="horizontal">
								<FieldContent>
									<Input
										value={newPasskeyName}
										onChange={(e) => setNewPasskeyName(e.target.value)}
										placeholder="New passkey name"
										aria-label="New passkey name"
									/>
								</FieldContent>
								<Button
									type="button"
									disabled={
										beginSignUpMutation.isPending ||
										finishSignUpMutation.isPending ||
										!newPasskeyName.trim()
									}
									onClick={async () => {
										try {
											const beginRes = await beginSignUpMutation.mutateAsync({
												username: username ?? "",
											});
											const { publicKey } = JSON.parse(beginRes.optionsJson) as {
												publicKey: PublicKeyCredentialCreationOptionsJSON;
											};

											const attResp = await startRegistration({ optionsJSON: publicKey });
											await finishSignUpMutation.mutateAsync({
												sessionId: beginRes.sessionId,
												passkeyName: newPasskeyName.trim(),
												responseJson: JSON.stringify(attResp),
											});

											await refetch();
											setNewPasskeyName("");
											Toaster.success("Added passkey");
										} catch (err) {
											Toaster.error(err as Error);
										}
									}}
								>
									<UserKeyIcon className="h-4 w-4" /> Add Passkey
								</Button>
							</Field>
							{passkeysListError ? <FieldError>{passkeysListError.message}</FieldError> : null}
							{passkeyRows.length ? (
								passkeyRows.map((passkey) => (
									<PasskeyRow key={passkey.id.toString()} passkey={passkey} />
								))
							) : (
								<p className="text-sm text-muted-foreground">No passkeys have been registered yet.</p>
							)}
						</FieldGroup>
					</FieldSet>
				</FieldGroup>
				{passkeys === undefined && <Progress value={null} className="pt-2" />}
			</form>
			<DialogComponent />
		</>
	);
}

function SignInForm() {
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const signInMutation = useMutation(signInInstagram);
	const beginSignInMutation = useMutation(beginSignIn);
	const finishSignInMutation = useMutation(finishSignIn);

	return (
		<form
			onSubmit={async (e) => {
				e.preventDefault();
				try {
					await signInMutation.mutateAsync({ username, password });
					location.reload();
				} catch (err) {
					Toaster.error(err as Error);
				}
			}}
		>
			<FieldGroup>
				<FieldSet>
					<FieldLegend>Sign-in</FieldLegend>
					<FieldGroup>
						<Field>
							<FieldLabel>username</FieldLabel>
							<Input
								autoComplete="username"
								placeholder="username"
								value={username}
								onChange={(e) => setUsername(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>password</FieldLabel>
							<Input
								autoComplete="current-password"
								placeholder="password"
								type="password"
								value={password}
								onChange={(e) => setPassword(e.target.value)}
							/>
						</Field>
						<Field orientation="horizontal">
							<Button disabled={signInMutation.isPending} type="submit">
								{signInMutation.isPending ? "Signing in..." : "Sign-in"}
							</Button>
							<Button
								// type="submit"
								disabled={beginSignInMutation.isPending || finishSignInMutation.isPending}
								onClick={async () => {
									try {
										const beginRes = await beginSignInMutation.mutateAsync({});
										const optionsJSON = JSON.parse(
											beginRes.optionsJson,
										) as PublicKeyCredentialRequestOptionsJSON;

										const attResp = await startAuthentication({ optionsJSON });
										await finishSignInMutation.mutateAsync({
											sessionId: beginRes.sessionId,
											responseJson: JSON.stringify(attResp),
										});
										location.reload();
									} catch (err) {
										Toaster.error(err as Error);
									}
								}}
							>
								<UserKeyIcon className="h-4 w-4" /> Passkey Sign-in
							</Button>
						</Field>
					</FieldGroup>
				</FieldSet>
			</FieldGroup>
		</form>
	);
}

function SignedOut() {
	return (
		<>
			<CardContent>
				<SignUpForm />
				<Separator className="my-3" />
				<SignInForm />
			</CardContent>
		</>
	);
}

function UpdateForm() {
	const editUserCredentialsMutation = useMutation(editUserCredentials);
	const [password, setPassword] = useState("");
	const [instagramSessionID, setInstagramSessionID] = useState("");
	const [instagramUserID, setInstagramUserID] = useState("");
	const [threadsSessionID, setThreadsSessionID] = useState("");
	const [threadsUserID, setThreadsUserID] = useState("");
	const [tiktokSessionID, setTiktokSessionID] = useState("");
	const [tiktokSessionIDGuard, setTiktokSessionIDGuard] = useState("");

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
			}}
		>
			<FieldGroup>
				<FieldSet>
					<FieldLegend>Update</FieldLegend>
					<FieldGroup>
						<Field>
							<FieldLabel>password</FieldLabel>
							<Input
								placeholder="new password"
								type="password"
								value={password}
								onChange={(e) => setPassword(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>Instagram session ID</FieldLabel>
							<Input
								placeholder="Instagram session ID cookie value"
								value={instagramSessionID}
								onChange={(e) => setInstagramSessionID(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>Instagram user ID</FieldLabel>
							<Input
								placeholder="Instagram user ID cookie value"
								value={instagramUserID}
								onChange={(e) => setInstagramUserID(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>Threads session ID</FieldLabel>
							<Input
								placeholder="Threads session ID cookie value"
								value={threadsSessionID}
								onChange={(e) => setThreadsSessionID(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>Threads user ID</FieldLabel>
							<Input
								placeholder="Threads user ID cookie value"
								value={threadsUserID}
								onChange={(e) => setThreadsUserID(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>TikTok session ID</FieldLabel>
							<Input
								placeholder="TikTok session ID cookie value"
								value={tiktokSessionID}
								onChange={(e) => setTiktokSessionID(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel>TikTok session ID guard</FieldLabel>
							<Input
								placeholder="TikTok session ID guard cookie value"
								value={tiktokSessionIDGuard}
								onChange={(e) => setTiktokSessionIDGuard(e.target.value)}
							/>
						</Field>
						<Field orientation="horizontal">
							<Button
								type="submit"
								onClick={async () => {
									try {
										await editUserCredentialsMutation.mutateAsync({
											password,
											instagramSessionId: instagramSessionID,
											instagramUserId: instagramUserID,
											threadsSessionId: threadsSessionID,
											threadsUserId: threadsUserID,
											tiktokSessionId: tiktokSessionID,
											tiktokSessionIdGuard: tiktokSessionIDGuard,
										});
										setPassword("");
										setInstagramSessionID("");
										setInstagramUserID("");
										setThreadsSessionID("");
										setThreadsUserID("");
										setTiktokSessionID("");
										setTiktokSessionIDGuard("");
										Toaster.success("Updated credentials");
									} catch (err) {
										Toaster.error(err as Error);
									}
								}}
							>
								Update
							</Button>
							<Button
								variant="destructive"
								onClick={async () => {
									try {
										await cookieStore.delete("jwt");
										location.reload();
									} catch (err) {
										Toaster.error(err as Error);
									}
								}}
							>
								Sign-out
							</Button>
						</Field>
					</FieldGroup>
				</FieldSet>
			</FieldGroup>
			{editUserCredentialsMutation.isPending && <Progress value={null} className="pt-2" />}
		</form>
	);
}

export const updateCategoriesSchema = z.object({
	categories: z.array(z.string().catch("")),
});

function Categories() {
	const { categories, categoriesError, isCategoriesPending, setShouldRefetchCategories } = useUser();
	const [newCategory, setNewCategory] = useState("");
	const form = useForm({
		defaultValues: {
			categories,
		},
		validators: {
			onBlur: updateCategoriesSchema,
		},
	});
	const editCategoryMutation = useMutation(editCategory);
	const { confirm, DialogComponent } = useConfirmationDialog();

	// Update form when categories are fetched
	useEffect(() => {
		form.setFieldValue("categories", categories);
	}, [categories, form]);

	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
			}}
		>
			<FieldLegend>Categories</FieldLegend>
			<FieldGroup>
				{categoriesError ? <FieldError>{categoriesError}</FieldError> : null}
				<form.Field name="categories" mode="array">
					{(field) => {
						const isInvalid = field.state.meta.isTouched && !field.state.meta.isValid;
						return (
							<FieldSet>
								<FieldGroup>
									{field.state.value.map((_, i) => (
										<form.Field key={i} name={`categories[${i}]`}>
											{(subField) => {
												const isSubFieldInvalid =
													subField.state.meta.isTouched && !subField.state.meta.isValid;
												return (
													<Field orientation="horizontal" data-invalid={isSubFieldInvalid}>
														<FieldContent>
															<InputGroup>
																<InputGroupInput
																	name={subField.name}
																	value={subField.state.value}
																	onBlur={subField.handleBlur}
																	onChange={(e) =>
																		subField.handleChange(e.target.value)
																	}
																	aria-invalid={isSubFieldInvalid}
																	placeholder={
																		i < categories.length
																			? categories[i]
																			: "New Category Name"
																	}
																></InputGroupInput>

																<InputGroupAddon align="inline-end">
																	<InputGroupButton
																		type="button"
																		variant="ghost"
																		size="icon-xs"
																		onClick={async () => {
																			const confirmed = await confirm({
																				title: "Delete Category",
																				description: `Are you sure you want to delete the category "${subField.state.value}"? This action cannot be undone.`,
																				confirmText: "Delete",
																				cancelText: "Cancel",
																				isDestructive: true,
																			});

																			if (!confirmed) return;

																			try {
																				await editCategoryMutation.mutateAsync({
																					oldCategory: subField.state.value,
																					newCategory: "",
																				});
																				field.removeValue(i);
																				setShouldRefetchCategories(true);
																			} catch (err) {
																				Toaster.error(err as Error);
																			}
																		}}
																		aria-label={`Remove Category ${i + 1}`}
																	>
																		<XIcon />
																	</InputGroupButton>
																</InputGroupAddon>
															</InputGroup>
															{isSubFieldInvalid && (
																<FieldError errors={subField.state.meta.errors} />
															)}
														</FieldContent>
													</Field>
												);
											}}
										</form.Field>
									))}
								</FieldGroup>
								<Field orientation="horizontal">
									<FieldContent>
										<InputGroup>
											<InputGroupInput
												value={newCategory}
												onChange={(e) => {
													setNewCategory(e.target.value);
												}}
												placeholder="New Category Name"
											/>
											<InputGroupAddon align="inline-end">
												<InputGroupButton
													type="button"
													variant="ghost"
													size="icon-xs"
													onClick={() => setNewCategory("")}
													aria-label={`Reset New Category Name`}
													disabled={!newCategory.trim()}
												>
													<XIcon />
													<span className="sr-only">Remove category</span>
												</InputGroupButton>
												<InputGroupButton
													type="button"
													onClick={async () => {
														const trimmedNewCategoryName = newCategory.trim();
														if (!newCategory) {
															return;
														} else if (field.state.value.includes(trimmedNewCategoryName)) {
															Toaster.error(
																new Error(
																	`Category name ${trimmedNewCategoryName} is already part of the categories list`,
																),
															);
															return;
														}

														try {
															await editCategoryMutation.mutateAsync({
																oldCategory: trimmedNewCategoryName,
																newCategory: trimmedNewCategoryName,
															});

															setShouldRefetchCategories(true);
															field.pushValue(trimmedNewCategoryName);
															setNewCategory("");
														} catch (err) {
															Toaster.error(err as Error);
														}
													}}
													disabled={!newCategory.trim()}
												>
													<PlusIcon />
													<span className="sr-only">Add category</span>
												</InputGroupButton>
											</InputGroupAddon>
										</InputGroup>
									</FieldContent>
								</Field>
								{isInvalid && <FieldError errors={field.state.meta.errors} />}
							</FieldSet>
						);
					}}
				</form.Field>
			</FieldGroup>
			{(isCategoriesPending || editCategoryMutation.isPending) && <Progress value={null} className="pt-2" />}
			<DialogComponent />
		</form>
	);
}

// oxlint-disable-next-line no-unused-vars
function SignedIn() {
	const { isDemoMode } = useDemoMode();
	return (
		<>
			<CardContent>
				{!isDemoMode && (
					<>
						<Categories />
						<Separator className="my-3" />
					</>
				)}
				<PasskeysForm />
				<Separator className="my-3" />
				<UpdateForm />
			</CardContent>
		</>
	);
}

function AuthPage() {
	const { username, refetchCategoriesIfRequested } = useUser();

	useEffect(() => {
		return () => {
			refetchCategoriesIfRequested();
		};
	}, [refetchCategoriesIfRequested]);

	const isSignedIn = username !== null;
	return isSignedIn ? <SignedIn /> : <SignedOut />;
}
