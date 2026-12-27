import "@/lib/arktype-config";
import { type } from "arktype";

import { PostType } from "@/buf/raker/v1/raker_pb";

export const StringArrayType = type("string[]");

export const PostTypeValue = type.valueOf(PostType);
export const PostTypeArrayType = PostTypeValue.array();

export const HistoryOwnerType = type({
	owner: "string",
	type: PostTypeValue.or("-1"),
});
export const HistoryOwnersType = HistoryOwnerType.array();
