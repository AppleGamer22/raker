import { configure } from "arktype/config";

// Match Zod's object/default semantics, per https://arktype.io/docs/migrating#defaults-that-differ:
// strip undeclared keys like z.object(), and accept explicit undefined at
// optional/defaulted keys (applying their defaults) like .optional()/.default().
// Imported for its side effect before any module that creates a Type (see
// client/lib/arktype.ts) and named as precompile.config in ark.json.
configure({
	onUndeclaredKey: "delete",
	exactOptionalPropertyTypes: false,
});
