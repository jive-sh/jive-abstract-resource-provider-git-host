import { describe, expect, test } from "bun:test";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { Result, Schema } from "effect";
import {
  extractResourceProviderManifest,
  isSafeId,
  ResourceProviderManifestSchema,
  validateResourceProvider,
} from "jive-abstract-resource-provider";
import * as providerModule from "./index";
import { gitHost, type GitHostComponentApi, type GitHostPipelineIdentity } from "./index";

type AssertEqual<Actual, Expected> =
  (<T>() => T extends Actual ? 1 : 2) extends (<T>() => T extends Expected ? 1 : 2) ? true : false;

const assertType = <Check extends true>(_proof?: Check): void => {};

describe("git-host resource types and ids", () => {
  test("organization, repository, and pullRequest ids parse and reject unsafe input", () => {
    const { organization, repository, pullRequest } = gitHost.resourceTypes;

    const parsedOrg = organization.id.parse("Acme-Org");
    expect(parsedOrg).not.toBeNull();
    expect(parsedOrg!.id).toBe("acme-org");
    expect(parsedOrg!.reach).toBe("acme-org");
    expect(isSafeId(parsedOrg!)).toBe(true);
    expect(organization.id.parse("-bad")).toBeNull();
    expect(organization.id.parse("acme/site")).toBeNull();

    const parsedRepo = repository.id.parse("Acme/My.Repo_1");
    expect(parsedRepo).not.toBeNull();
    expect(parsedRepo!.id).toBe("acme/my.repo_1");
    expect(parsedRepo!.reach).toBe("acme");
    expect(isSafeId(parsedRepo!)).toBe(true);
    expect(repository.id.parse("acme/.")).toBeNull();
    expect(repository.id.parse("acme/..")).toBeNull();
    expect(repository.id.parse("acme")).toBeNull();

    const renamed = repository.idAfter(parsedRepo!, { name: "New-Repo" });
    expect(renamed).not.toBe("unchanged");
    expect(renamed).not.toBeNull();
    if (renamed !== "unchanged" && renamed !== null) {
      expect(renamed.id).toBe("acme/new-repo");
    }
    expect(repository.idAfter(parsedRepo!, { visibility: "private" })).toBe("unchanged");

    const parsedPr = pullRequest.id.parse("Acme/Site/42");
    expect(parsedPr).not.toBeNull();
    expect(parsedPr!.id).toBe("acme/site/42");
    expect(parsedPr!.reach).toBe("acme");
    expect(isSafeId(parsedPr!)).toBe(true);
    expect(pullRequest.id.parse("acme/site/0")).toBeNull();
    expect(pullRequest.id.parse("acme/site/abc")).toBeNull();

    const prSpec = {
      organization: "Acme",
      repository: "Site",
      head: "fix",
      base: "main",
      title: "Fix",
      body: "",
      draft: false,
    };
    const prCreatedIn = pullRequest.createdIn.read(prSpec);
    expect(prCreatedIn).not.toBeNull();
    expect(prCreatedIn!.id).toBe("acme/site");
    expect(pullRequest.createdIn.write(prSpec, prCreatedIn!)).toEqual(prSpec);
    expect(pullRequest.listedIn.read({ organization: "Acme", repository: "Site" })).toEqual(prCreatedIn);
    expect(pullRequest.idAfter(parsedPr!, { title: "Updated" })).toBe("unchanged");
  });
});

describe("jive-abstract-resource-provider contract validation", () => {
  test("extractResourceProviderManifest discovers gitHost as the single provider export", () => {
    const extracted = extractResourceProviderManifest({
      packageName: "jive-resource-provider-git-host",
      entry: providerModule,
    });
    expect(Result.isSuccess(extracted)).toBe(true);
    if (Result.isFailure(extracted)) return;

    const manifest = extracted.success;
    expect(manifest.kind).toBe("git-host");
    expect(manifest.exportName).toBe("gitHost");
    expect(manifest.resourceTypes.map((rt) => rt.name)).toEqual(["organization", "repository", "pullRequest"]);
    expect(manifest.resourceTypes.map((rt) => rt.module)).toEqual(["organizations", "repositories", "pullRequests"]);
    expect(manifest.resourceTypes[1]!.operations.map((op) => ({ name: op.name, requires: op.requires }))).toEqual([
      { name: "archiveLink", requires: "read" },
      { name: "checkRuns", requires: "read" },
      { name: "sourceWriteAccess", requires: "read" },
      { name: "dispatchLockPreparation", requires: "write-source" },
      { name: "commitSource", requires: "write-source" },
    ]);

    expect(() =>
      Schema.decodeUnknownSync(ResourceProviderManifestSchema, { onExcessProperty: "error" })(manifest),
    ).not.toThrow();
  });

  test("validateResourceProvider succeeds directly on gitHost", () => {
    const validated = validateResourceProvider({
      provider: gitHost,
      exportName: "gitHost",
      packageName: "jive-resource-provider-git-host",
    });
    expect(Result.isSuccess(validated)).toBe(true);
  });
});

describe("GitHostComponentApi and GitHostPipelineIdentity", () => {
  test("type-checks component modules, operations, and pipeline identity", () => {
    type Api = GitHostComponentApi;
    assertType<AssertEqual<keyof Api, "connection" | "organizations" | "repositories" | "pullRequests">>();
    assertType<
      AssertEqual<
        keyof Api["repositories"],
        | "create"
        | "get"
        | "list"
        | "update"
        | "remove"
        | "archiveLink"
        | "checkRuns"
        | "sourceWriteAccess"
        | "dispatchLockPreparation"
        | "commitSource"
      >
    >();
    assertType<AssertEqual<FunctionArgs<Api["repositories"]["checkRuns"]>["ref"], string>>();
    assertType<
      AssertEqual<
        Extract<FunctionReturnType<Api["pullRequests"]["get"]>, { status: "found" }>["resource"]["state"],
        "open" | "closed" | "merged"
      >
    >();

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
