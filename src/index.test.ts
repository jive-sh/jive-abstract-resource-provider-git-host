import { describe, expect, expectTypeOf, test } from "bun:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Option, Result, Schema } from "effect";
import {
  extractResourceProviderManifest,
  isSafeId,
  ResourceProviderManifestSchema,
  validateResourceProvider,
  type OperationDefinition,
} from "jive-abstract-resource-provider";
import * as providerModule from "./index";
import { gitHost, type GitHostComponentApi, type GitHostPipelineIdentity } from "./index";

/** What a listing under a parent is decided on. */
const placeListed = <Place extends object>(listed: Place | "everything"): Place =>
  listed === "everything" ? expect.unreachable("the type is listed under a parent") : listed;

describe("git-host resource types and ids", () => {
  test("organization, repository, and pullRequest ids parse and reject unsafe input", () => {
    const { organization, repository, pullRequest } = gitHost.resourceTypes;

    const parsedOrg = { id: "acme-org", reach: "acme-org", parts: { organization: "Acme-Org" } };
    expect(organization.id.parseId("Acme-Org")).toEqual(Option.some(parsedOrg));
    expect(isSafeId(parsedOrg)).toBe(true);
    for (const text of ["-bad", "acme/site"]) expect(organization.id.parseId(text)).toEqual(Option.none());

    const parsedRepo = { id: "acme/my.repo_1", reach: "acme", parts: { organization: "Acme", name: "My.Repo_1" } };
    expect(repository.id.parseId("Acme/My.Repo_1")).toEqual(Option.some(parsedRepo));
    expect(isSafeId(parsedRepo)).toBe(true);
    for (const text of ["acme/.", "acme/..", "acme"]) expect(repository.id.parseId(text)).toEqual(Option.none());

    const parsedPr = { id: "acme/site/42", reach: "acme", parts: { organization: "Acme", repository: "Site", number: "42" } };
    expect(pullRequest.id.parseId("Acme/Site/42")).toEqual(Option.some(parsedPr));
    expect(isSafeId(parsedPr)).toBe(true);
    for (const text of ["acme/site/0", "acme/site/abc"]) expect(pullRequest.id.parseId(text)).toEqual(Option.none());
  });
});

describe("jive-abstract-resource-provider contract validation", () => {
  const source = { packageName: "jive-resource-provider-git-host", maybeConfiguredKind: Option.none() };

  test("extractResourceProviderManifest discovers gitHost as the single provider export", () => {
    const manifest = Result.getOrThrow(extractResourceProviderManifest({ ...source, entry: providerModule }));
    expect(manifest.kind).toBe("git-host");
    expect(manifest.exportName).toBe("gitHost");
    expect(manifest.resourceTypes.map(({ name, module, idParts }) => ({ name, module, idParts }))).toEqual([
      { name: "organization", module: "organizations", idParts: Option.some(["organization"]) },
      { name: "repository", module: "repositories", idParts: Option.some(["organization", "name"]) },
      { name: "pullRequest", module: "pullRequests", idParts: Option.some(["organization", "repository", "number"]) },
    ]);

    const published = Schema.encodeSync(ResourceProviderManifestSchema)(manifest);
    expect(Schema.decodeUnknownSync(ResourceProviderManifestSchema, { onExcessProperty: "error" })(published)).toEqual(manifest);
  });

  test("validateResourceProvider succeeds directly on gitHost", () => {
    const validated = validateResourceProvider({ ...source, provider: gitHost, exportName: "gitHost" });
    expect(Result.isSuccess(validated)).toBe(true);
  });
});

describe("GitHostComponentApi and GitHostPipelineIdentity", () => {
  test("type-checks component modules, operations, and pipeline identity", () => {
    type Api = GitHostComponentApi;
    type StandardFunction = "create" | "get" | "list" | "update" | "remove";
    type RepositoryOperation = "archiveLink" | "checkRuns" | "sourceWriteAccess" | "dispatchLockPreparation" | "commitSource";
    type FoundPullRequest = Extract<FunctionReturnType<Api["pullRequests"]["get"]>, { status: "found" }>["resource"];

    expectTypeOf<keyof Api>().toEqualTypeOf<"connection" | "organizations" | "repositories" | "pullRequests">();
    expectTypeOf<keyof Api["repositories"]>().toEqualTypeOf<StandardFunction | RepositoryOperation>();
    expectTypeOf<FunctionArgs<Api["repositories"]["checkRuns"]>["ref"]>().toEqualTypeOf<string>();
    expectTypeOf<FoundPullRequest["state"]>().toEqualTypeOf<"open" | "closed" | "merged">();

    const identity: GitHostPipelineIdentity = {
      issuer: "https://token.actions.githubusercontent.com",
      jwksUrl: "https://token.actions.githubusercontent.com/.well-known/jwks",
      claims: {
        repository: "repository",
        repositoryId: "repository_id",
        repositoryOwnerId: "repository_owner_id",
        workflowRef: "workflow_ref",
        jobWorkflowRef: "job_workflow_ref",
        ref: "ref",
        refProtected: "ref_protected",
        eventName: "event_name",
        runnerEnvironment: "runner_environment",
        environment: "environment",
      },
    };
    expect(identity.issuer).toBe("https://token.actions.githubusercontent.com");
  });
});

describe("what a grant on a git host is checked against", () => {
  const { organization, repository, pullRequest } = gitHost.resourceTypes;
  const acme = { id: "acme", reach: "acme", parts: { organization: "Acme" } };
  const site = { id: "acme/site", reach: "acme", parts: { organization: "Acme", name: "Site" } };
  const pull = { id: "acme/site/12", reach: "acme", parts: { organization: "Acme", repository: "Site", number: "12" } };
  const newRepository = { visibility: "private" as const, defaultBranch: "main" };
  const newPull = { head: "fix", base: "main", title: "Fix", body: "", draft: false };

  const badOrganizations = ["", "*", "..", "-acme", "ac_me", "ac me", "acme/site", "a".repeat(40)];
  const badRepositories = ["", "*", ".", "..", "a/b", "si te", "si%74e", "a?b", "a#b", "a".repeat(101)];

  test("the parts of an id give the same id back", () => {
    expect(organization.id.parseId("Acme")).toEqual(Option.some(acme));
    expect(organization.id.fromParts(acme.parts)).toEqual(Option.some(acme));
    expect(repository.id.parseId("Acme/Site")).toEqual(Option.some(site));
    expect(repository.id.fromParts(site.parts)).toEqual(Option.some(site));
    expect(pullRequest.id.parseId("Acme/Site/12")).toEqual(Option.some(pull));
    expect(pullRequest.id.fromParts(pull.parts)).toEqual(Option.some(pull));
  });

  test("an id the host can't have is refused", () => {
    for (const name of badOrganizations) {
      expect(organization.id.parseId(name)).toEqual(Option.none());
      expect(repository.id.parseId(`${name}/site`)).toEqual(Option.none());
      expect(pullRequest.id.parseId(`${name}/site/12`)).toEqual(Option.none());
    }
    for (const name of badRepositories) {
      expect(repository.id.parseId(`acme/${name}`)).toEqual(Option.none());
      expect(pullRequest.id.parseId(`acme/${name}/12`)).toEqual(Option.none());
    }
    for (const number of ["", "*", "0", "012", "-1", "1.5", "12345678901", "12/files"]) {
      expect(pullRequest.id.parseId(`acme/site/${number}`)).toEqual(Option.none());
    }
    expect(pullRequest.id.parseId("acme/site")).toEqual(Option.none());
  });

  test("an organization is created at the name that was checked, and listed with every other", () => {
    expect(organization.createdIn.id).toBe(organization.id);
    expect(organization.createdIn.readId({ name: "Acme" })).toEqual(Option.some(acme));
    expect(organization.createdIn.write({ name: "other" }, acme)).toEqual({ name: "Acme" });
    for (const name of badOrganizations) expect(organization.createdIn.readId({ name })).toEqual(Option.none());
    expect(organization.listedIn).toBe("everything");
    expect(organization.idAfterChanges(acme, {})).toBe("unchanged");
  });

  test("a repository is created at the id that was checked, and listed under the organization that was", () => {
    const { createdIn } = repository;
    expect(createdIn.id).toBe(repository.id);
    expect(createdIn.readId({ organization: "Acme", name: "Site", ...newRepository })).toEqual(Option.some(site));
    expect(createdIn.write({ organization: "other", name: "other", ...newRepository }, site)).toEqual({ organization: "Acme", name: "Site", ...newRepository });
    for (const name of badOrganizations) expect(createdIn.readId({ organization: name, name: "site", ...newRepository })).toEqual(Option.none());
    for (const name of badRepositories) expect(createdIn.readId({ organization: "acme", name, ...newRepository })).toEqual(Option.none());

    const listedIn = placeListed(repository.listedIn);
    expect(listedIn.id).toBe(organization.id);
    expect(listedIn.readId({ organization: "Acme" })).toEqual(Option.some(acme));
    expect(listedIn.write({ organization: "other" }, acme)).toEqual({ organization: "Acme" });
    for (const name of badOrganizations) expect(listedIn.readId({ organization: name })).toEqual(Option.none());
  });

  test("a rename is decided on the repository's new id too", () => {
    const docs = { id: "acme/docs", reach: "acme", parts: { organization: "Acme", name: "Docs" } };
    expect(repository.idAfterChanges(site, { name: "Docs" })).toEqual(Option.some(docs));
    expect(repository.idAfterChanges(site, { name: "Site", visibility: "public" })).toEqual(Option.some(site));
    expect(repository.idAfterChanges(site, {})).toBe("unchanged");
    expect(repository.idAfterChanges(site, { visibility: "public", protected: true })).toBe("unchanged");
  });

  test.each(badRepositories)("a rename to %p, a name no repository can have, is refused and never taken for no rename", (name) => {
    expect(repository.idAfterChanges(site, { name })).toEqual(Option.none());
  });

  test("a pull request is opened in, and pull requests are listed under, the repository that was checked", () => {
    const { createdIn } = pullRequest;
    const listedIn = placeListed(pullRequest.listedIn);
    expect(createdIn.id).toBe(repository.id);
    expect(createdIn.readId({ organization: "Acme", repository: "Site", ...newPull })).toEqual(Option.some(site));
    expect(createdIn.write({ organization: "other", repository: "other", ...newPull }, site)).toEqual({ organization: "Acme", repository: "Site", ...newPull });
    expect(listedIn.id).toBe(repository.id);
    expect(listedIn.readId({ organization: "Acme", repository: "Site" })).toEqual(Option.some(site));
    expect(listedIn.readId({ organization: "Acme", repository: "Site", head: "fix" })).toEqual(Option.some(site));
    expect(listedIn.write({ organization: "other", repository: "other", head: "fix" }, site)).toEqual({
      organization: "Acme",
      repository: "Site",
      head: "fix",
    });
    for (const name of badOrganizations) {
      expect(createdIn.readId({ organization: name, repository: "site", ...newPull })).toEqual(Option.none());
      expect(listedIn.readId({ organization: name, repository: "site" })).toEqual(Option.none());
    }
    for (const name of badRepositories) {
      expect(createdIn.readId({ organization: "acme", repository: name, ...newPull })).toEqual(Option.none());
      expect(listedIn.readId({ organization: "acme", repository: name })).toEqual(Option.none());
    }
    expect(pullRequest.idAfterChanges(pull, { title: "Other", state: "closed" })).toBe("unchanged");
  });

  test("each function needs its permission", () => {
    expect(organization.permissions).toEqual(["read", "administer"]);
    expect(organization.requires).toEqual({ create: "administer", get: "read", list: "read", update: "administer", remove: "administer" });
    expect(repository.permissions).toEqual(["read", "provision", "administer", "write-source"]);
    expect(repository.requires).toEqual({ create: "provision", get: "read", list: "read", update: "administer", remove: "administer" });
    expect(pullRequest.permissions).toEqual(["read", "write-source"]);
    expect(pullRequest.requires).toEqual({ create: "write-source", get: "read", list: "read", update: "write-source", remove: "write-source" });
  });

  test("each operation needs its permission on the repository its id names, and takes no other id", () => {
    const definitions: Readonly<Record<string, OperationDefinition>> = repository.operations;
    expect(Object.entries(definitions).map(([name, { requires, authorizeOn, idArguments }]) => ({ name, requires, authorizeOn, idArguments }))).toEqual([
      { name: "archiveLink", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "checkRuns", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "sourceWriteAccess", requires: "read", authorizeOn: "resource", idArguments: [] },
      { name: "dispatchLockPreparation", requires: "write-source", authorizeOn: "resource", idArguments: [] },
      { name: "commitSource", requires: "write-source", authorizeOn: "resource", idArguments: [] },
    ]);
    expect(organization.operations).toEqual({});
    expect(pullRequest.operations).toEqual({});
  });
});
