import { expect, expectTypeOf, test } from "bun:test";
import { gitHost, type GitHostConnectionHooks } from "../../index";

test("checkout discovery requires the same scoped repository read as commit identity", () => {
  const { checkoutTree, commitIdentity } = gitHost.connectionHooks;
  expect(checkoutTree.requires).toBe("read");
  expect(checkoutTree.resourceType).toBe("repository");
  expect(checkoutTree.args.fields.pin).toEqual(commitIdentity.args.fields.pin);
  expect(gitHost.resourceTypes.repository.operations).not.toHaveProperty("checkoutTree");

  type Read = GitHostConnectionHooks["checkoutTree"];
  type Request = Parameters<Read>[0];
  type Answer = Awaited<ReturnType<Read>>;
  expectTypeOf<Omit<Request, "commit">>().toEqualTypeOf<Parameters<GitHostConnectionHooks["commitIdentity"]>[0]>();
  expectTypeOf<Pick<Request, "commit">>().toEqualTypeOf<{ commit?: string }>();
  expectTypeOf<Request["pin"]>().toEqualTypeOf<{ repositoryImmutableId: string; ownerImmutableId: string }>();
  expectTypeOf<Extract<Answer, { status: "complete" }>>().toEqualTypeOf<{
    status: "complete";
    commit: string;
    gitlinks: Array<{ id: string; commit: string }>;
  }>();
  expectTypeOf<Exclude<Answer, { status: "complete" }>["status"]>()
    .toEqualTypeOf<"missing" | "authorizationRequired" | "accountMismatch" | "refused">();
});
