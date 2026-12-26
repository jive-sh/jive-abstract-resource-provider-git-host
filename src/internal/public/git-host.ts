import { v } from "convex/values";
import { Option } from "effect";
import {
  defineResourceProvider,
  defineResourceType,
  OPERATION_DEFAULTS,
  segmentedId,
  type ComponentName,
  type ProviderComponentApi,
} from "jive-abstract-resource-provider";

const organizationId = segmentedId({
  parts: [{ name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ }],
  ignoresCase: true,
  reach: "organization",
});
const repositoryId = segmentedId({
  parts: [
    { name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ },
    { name: "name", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ },
  ],
  ignoresCase: true,
  reach: "organization",
});

const pullRequestId = segmentedId({
  parts: [
    { name: "organization", allowed: /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/ },
    { name: "repository", allowed: /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/ },
    { name: "number", allowed: /^[1-9][0-9]{0,9}$/ },
  ],
  ignoresCase: true,
  reach: "organization",
});

const visibility = v.union(v.literal("public"), v.literal("private"));

/** The host's own lasting ids of a repository and its owner, which a read under a grant pinned to that repository names. */
const repositoryPin = v.object({ repositoryImmutableId: v.string(), ownerImmutableId: v.string() });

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
 * A git host: the organizations it has, the repositories in them and their pull requests. A repository is created with
 * its default branch protected against force pushes and deletion, administrators included. Where the host's plan refuses
 * that, `create` refuses the repository rather than answering it ready.
 */
export const gitHost = defineResourceProvider({
  kind: "git-host",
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
      createdIn: {
        id: organizationId,
        readId: ({ name }) => organizationId.fromParts({ organization: name }),
        write: (spec, { parts }) => ({ ...spec, name: parts.organization }),
      },
      listedIn: "everything",
      idAfterChanges: () => "unchanged",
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
        readId: ({ organization, name }) => repositoryId.fromParts({ organization, name }),
        write: (spec, { parts }) => ({ ...spec, organization: parts.organization, name: parts.name }),
      },
      listedIn: {
        id: organizationId,
        readId: ({ organization }) => organizationId.parseId(organization),
        write: (parent, { parts }) => ({ ...parent, organization: parts.organization }),
      },
      // A name the host can't have answers none, which refuses the update: "unchanged" would let it through on the old id's grant.
      idAfterChanges: ({ parts }, changes) =>
        Option.match(Option.fromUndefinedOr(changes.name), {
          onNone: () => "unchanged",
          onSome: (name) => repositoryId.fromParts({ organization: parts.organization, name }),
        }),
      permissions: ["read", "provision", "administer", "write-source"],
      // `update` can rename a repository or make it public, so it is its own permission, never a deploy job's.
      requires: { create: "provision", get: "read", list: "read", update: "administer", remove: "administer" },
      operations: {
        /** A short-lived archive address. A pinned read verifies both immutable IDs and requires a full commit SHA. */
        archiveLink: {
          ...OPERATION_DEFAULTS,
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
          ...OPERATION_DEFAULTS,
          args: { ref: v.string(), pin: v.optional(repositoryPin) },
          returns: v.union(
            v.object({
              status: v.literal("found"),
              runs: v.array(
                v.object({
                  name: v.string(),
                  /** The host's word for where the run is: `queued`, `in_progress`, `completed` and the like. */
                  status: v.string(),
                  /** The host's word for how a completed run ended (`success`, `failure`, `cancelled` and the like); null before. */
                  conclusion: v.union(v.string(), v.null()),
                  /** The run's own one-line report and summary of its result, when it gives them. */
                  title: v.union(v.string(), v.null()),
                  summary: v.union(v.string(), v.null()),
                }),
              ),
            }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "read",
        },
        /** Read-only probe of the connected account's source-write access to the pinned repository. */
        sourceWriteAccess: {
          ...OPERATION_DEFAULTS,
          args: { repositoryImmutableId: v.string(), ownerImmutableId: v.string() },
          returns: v.object({ writable: v.boolean() }),
          requires: "read",
        },
        /** Dispatches the pinned repository's standard caller and returns GitHub's run ID. */
        dispatchLockPreparation: {
          ...OPERATION_DEFAULTS,
          args: {
            repositoryImmutableId: v.string(),
            ownerImmutableId: v.string(),
            branch: v.string(),
            expectedHead: v.string(),
            package: v.string(),
            version: v.string(),
          },
          returns: v.union(
            v.object({ status: v.literal("dispatched"), runId: v.string() }),
            v.object({ status: v.literal("conflict") }),
            v.object({ status: v.literal("missing") }),
          ),
          requires: "write-source",
        },
        /** Appends one commit to the pinned repository when the branch still has the prepared head. */
        commitSource: {
          ...OPERATION_DEFAULTS,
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
    pullRequest: defineResourceType({
      module: "pullRequests",
      label: "Pull requests",
      description: "Proposals to merge one branch of a repository into another, and the commit their checks run on",
      spec: v.object({
        organization: v.string(),
        repository: v.string(),
        /** The branch of the same repository whose commits are proposed. */
        head: v.string(),
        /** The branch they would be merged into. */
        base: v.string(),
        title: v.string(),
        body: v.string(),
        draft: v.boolean(),
      }),
      resource: v.object({
        id: v.string(),
        organization: v.string(),
        repository: v.string(),
        number: v.number(),
        title: v.string(),
        body: v.union(v.string(), v.null()),
        /** `merged` once it was merged, which the host also reports as closed. */
        state: v.union(v.literal("open"), v.literal("closed"), v.literal("merged")),
        draft: v.boolean(),
        head: v.string(),
        /** The head branch's commit the host last saw: the ref `repositories.checkRuns` reads its checks at. */
        headCommit: v.string(),
        base: v.string(),
        url: v.string(),
      }),
      changes: v.object({ title: v.optional(v.string()), body: v.optional(v.string()), state: v.optional(v.union(v.literal("open"), v.literal("closed"))) }),
      /** A listing is of the repository's open pull requests, only those from `head` when it is given. */
      parent: v.object({ organization: v.string(), repository: v.string(), head: v.optional(v.string()) }),
      id: pullRequestId,
      // A pull request has no id before it exists, so creating one is decided on the repository it is opened in.
      createdIn: {
        id: repositoryId,
        readId: ({ organization, repository }) => repositoryId.fromParts({ organization, name: repository }),
        write: (spec, { parts }) => ({ ...spec, organization: parts.organization, repository: parts.name }),
      },
      listedIn: {
        id: repositoryId,
        readId: ({ organization, repository }) => repositoryId.fromParts({ organization, name: repository }),
        write: (parent, { parts }) => ({ ...parent, organization: parts.organization, repository: parts.name }),
      },
      idAfterChanges: () => "unchanged",
      permissions: ["read", "write-source"],
      // Opening, editing and closing a pull request proposes changes to the repository's source and merges nothing, so
      // they need `write-source`, as committing does. A host never deletes a pull request: `remove` refuses.
      requires: { create: "write-source", get: "read", list: "read", update: "write-source", remove: "write-source" },
      operations: {},
    }),
  },
});

/** The functions a git host connector exposes, as the build checks them. */
export type GitHostComponentApi<Name extends ComponentName = ComponentName> = ProviderComponentApi<typeof gitHost, Name>;
