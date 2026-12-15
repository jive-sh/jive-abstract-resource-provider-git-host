import { v } from "convex/values";
import { caller, connection, missing, refused } from "jive-abstract-connector";

export const connectedCaller = v.object({ connection, caller });
export const authorizationRequired = v.object({ status: v.literal("authorizationRequired") });
export const accountMismatch = v.object({ status: v.literal("accountMismatch") });
export const repositoryPin = v.object({ repositoryImmutableId: v.string(), ownerImmutableId: v.string() });

const target = v.object({ ...connectedCaller.fields, id: v.string(), pin: repositoryPin });
const read = { resourceType: "repository", requires: "read" } as const;
const unavailable = [missing, accountMismatch, authorizationRequired, refused] as const;

/** Proposed component hooks. Only the installing organization supplies the caller and the selected connection. */
export const repositoryReads = {
  commitIdentity: {
    ...read,
    args: target,
    returns: v.union(
      v.object({ status: v.literal("found"), gitIdentity: v.object({ name: v.string(), email: v.string() }) }),
      v.object({ status: v.literal("identityUnavailable") }),
      ...unavailable,
    ),
  },
  /**
   * A missing commit selects the default branch HEAD. Each gitlink belongs to this exact tree.
   * The organization resolves the child under a separate grant, even on the same host.
   */
  checkoutTree: {
    ...read,
    args: v.object({ ...target.fields, commit: v.optional(v.string()) }),
    returns: v.union(
      v.object({
        status: v.literal("complete"),
        commit: v.string(),
        gitlinks: v.array(v.object({ id: v.string(), commit: v.string() })),
      }),
      ...unavailable,
    ),
  },
} as const;
