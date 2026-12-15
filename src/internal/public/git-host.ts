import { v, type Infer } from "convex/values";
import { caller, connection, defineProvider, defineResourceType, refused, segmentedId, type ProviderComponentApi } from "jive-abstract-connector";

const organizationId = segmentedId({ parts: [{ name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ }], ignoresCase: true, reach: "organization" });
const repositoryId = segmentedId({ parts: [{ name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ }, { name: "name", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ }], ignoresCase: true, reach: "organization" });

const visibility = v.union(v.literal("public"), v.literal("private"));

/** The host's own lasting ids of a repository and its owner, which a read under a grant pinned to that repository names. */
const repositoryPin = v.object({ repositoryImmutableId: v.string(), ownerImmutableId: v.string() });

const connectedCaller = v.object({ connection, caller });
const authorizationRequired = v.object({ status: v.literal("authorizationRequired") });
const accountMismatch = v.object({ status: v.literal("accountMismatch") });
const purpose = v.union(v.literal("authentication"), v.literal("signing"));

/** Proposed server hooks. Registration belongs to the organization sign-in, outside caller-directed resource operations. */
const connectionHooks = {
  commitIdentity: {
    args: v.object({ ...connectedCaller.fields, id: v.string(), pin: repositoryPin }),
    resourceType: "repository",
    requires: "read",
    returns: v.union(
      v.object({ status: v.literal("found"), gitIdentity: v.object({ name: v.string(), email: v.string() }) }),
      v.object({ status: v.literal("missing") }),
      v.object({ status: v.literal("identityUnavailable") }),
      accountMismatch, authorizationRequired, refused,
    ),
  },
  ensureOrganizationSshKey: {
    args: connectedCaller,
    resourceType: "repository",
    returns: v.union(
      v.object({ status: v.literal("ready") }),
      v.object({ status: v.literal("conflict"), purpose }),
      v.object({ status: v.literal("authorizationRequired"), purpose: v.optional(purpose) }),
      v.object({ status: v.literal("invalidPublicKey") }),
      v.object({ status: v.literal("unconfirmed"), purpose }),
      accountMismatch, refused,
    ),
  },
} as const;

/** The installing organization verifies current owner authority, connection, host account and consent on each call. */
export interface GitHostKeyAuthority {
  organizationSshKey(input: Infer<typeof connectedCaller>): Promise<
    { status: "authorized"; accountId: string; publicKey: string } | Infer<typeof authorizationRequired>
  >;
}

/** Only the trusted organization can supply its public key. Neither hook accepts a key from a resource caller. */
export type GitHostConnectionHooks = {
  [Hook in keyof typeof connectionHooks]: (
    input: Infer<typeof connectionHooks[Hook]["args"]>,
  ) => Promise<Infer<typeof connectionHooks[Hook]["returns"]>>;
};

/** Trusted pipeline issuer metadata supplied by the installed connector. Claim names describe the signed token. */
export interface GitHostPipelineIdentity {
  readonly issuer: string;
  readonly jwksUrl: string;
  readonly claims: {
    readonly repository: string;
    readonly repositoryId: string;
    readonly repositoryOwnerId: string;
    readonly workflowRef: string;
    readonly jobWorkflowRef: string;
    readonly ref: string;
    readonly refProtected: string;
    readonly eventName: string;
    readonly runnerEnvironment: string;
    readonly environment: string;
  };
}

/**
 * A git host: the organizations it has and the repositories in them. A repository is created with its default branch
 * protected against force pushes and deletion, administrators included (Alex, 2026-11-30: "some kind of protected
 * branches setup that occurs when provisioning a code repo"). Where the host's plan refuses that, `create` refuses the
 * repository rather than answering it ready.
 */
export const gitHost = defineProvider({
  kind: "git-host",
  connectionHooks,
  resourceTypes: {
    organization: defineResourceType({
      module: "organizations",
      label: "Organizations",
      description: "Organizations on the host that own repositories",
      spec: v.object({ name: v.string() }),
      resource: v.object({ id: v.string(), name: v.string(), url: v.string() }),
      changes: v.object({}),
      parent: v.object({}),
      id: organizationId,
      createdIn: { id: organizationId, read: ({ name }) => organizationId.ofParts({ organization: name }), write: (spec, { parts }) => ({ ...spec, name: parts["organization"]! }) },
      listedIn: { id: null, read: () => "everything", write: (parent) => parent },
      idAfter: () => "unchanged",
      permissions: ["read", "administer"],
      requires: { create: "administer", get: "read", list: "read", update: "administer", remove: "administer" },
      operations: {},
    }),
    repository: defineResourceType({
      module: "repositories",
      label: "Repositories",
      description: "Git repositories in the organizations, created with a protected default branch",
      spec: v.object({ organization: v.string(), name: v.string(), visibility, defaultBranch: v.string() }),
      resource: v.object({
        id: v.string(),
        /** The host's own lasting id, which a grant may pin: a name can be given to another repository later. */
        immutableId: v.string(),
        /** The host's lasting id of the account that currently owns this repository. */
        ownerImmutableId: v.string(),
        organization: v.string(),
        name: v.string(),
        visibility,
        defaultBranch: v.string(),
        /** Whether force pushes to and deletion of the default branch are refused, for administrators too. */
        protected: v.boolean(),
        url: v.string(),
      }),
      changes: v.object({ name: v.optional(v.string()), visibility: v.optional(visibility), protected: v.optional(v.literal(true)) }),
      parent: v.object({ organization: v.string() }),
      id: repositoryId,
      createdIn: {
        id: repositoryId,
        read: ({ organization, name }) => repositoryId.ofParts({ organization, name }),
        write: (spec, { parts }) => ({ ...spec, organization: parts["organization"]!, name: parts["name"]! }),
      },
      listedIn: { id: organizationId, read: ({ organization }) => organizationId.parse(organization), write: (parent, { parts }) => ({ ...parent, organization: parts["organization"]! }) },
      idAfter: ({ parts }, { name }) => name === undefined ? "unchanged" : repositoryId.ofParts({ organization: parts["organization"]!, name }),
      permissions: ["read", "provision", "administer", "write-source"],
      // `update` can rename a repository or make it public, so it is its own permission, never a deploy job's.
      requires: { create: "provision", get: "read", list: "read", update: "administer", remove: "administer" },
      operations: {
        /** A short-lived archive address. A pinned read verifies both immutable IDs and requires a full commit SHA. */
        archiveLink: {
          args: { ref: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({ status: v.literal("issued"), url: v.string(), expiresAt: v.union(v.number(), v.null()) }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /**
         * Every check run the host lists for a ref (a branch, a tag or a whole commit hash), never a partial list. A
         * pinned read verifies both immutable IDs and the repository's current owner and name before it reads.
         */
        checkRuns: {
          args: { ref: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({
              status: v.literal("found"),
              runs: v.array(v.object({
                name: v.string(),
                /** The host's word for where the run is: `queued`, `in_progress`, `completed` and the like. */
                status: v.string(),
                /** The host's word for how a completed run ended (`success`, `failure`, `cancelled` and the like); null before. */
                conclusion: v.union(v.string(), v.null()),
                /** The run's own one-line report and summary of its result, when it gives them. */
                title: v.union(v.string(), v.null()),
                summary: v.union(v.string(), v.null()),
              })),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /** Read-only probe of the connected account's source-write access to the pinned repository. */
        sourceWriteAccess: {
          args: { repositoryImmutableId: v.string(), ownerImmutableId: v.string() },
          returns: v.object({ writable: v.boolean() }),
          requires: "read",
        },
        /** Dispatches the pinned repository's standard caller and returns GitHub's run ID. */
        dispatchLockPreparation: {
          args: { repositoryImmutableId: v.string(), ownerImmutableId: v.string(), branch: v.string(),
            expectedHead: v.string(), package: v.string(), version: v.string() },
          returns: v.union(v.object({ status: v.literal("dispatched"), runId: v.string() }),
            v.object({ status: v.literal("conflict") }), v.object({ status: v.literal("missing") })),
          requires: "write-source",
        },
        /** Appends one commit to the pinned repository when the branch still has the prepared head. */
        commitSource: {
          args: {
            repositoryImmutableId: v.string(),
            ownerImmutableId: v.string(),
            branch: v.string(),
            expectedHead: v.string(),
            title: v.string(),
            files: v.array(v.object({ path: v.string(), contents: v.string() })),
          },
          returns: v.union(
            v.object({ status: v.literal("committed"), commit: v.string() }),
            v.object({ status: v.literal("conflict") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "write-source",
        },
      },
    }),
  },
});

/** The functions a git host connector exposes, as the build checks them. */
export type GitHostComponentApi<Name extends string | undefined = string | undefined> = ProviderComponentApi<typeof gitHost, Name>;
