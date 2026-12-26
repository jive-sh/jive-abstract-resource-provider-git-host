# jive-resource-provider-git-host

The Jive resource provider for git hosts. It defines what every git host looks like to Jive: its resource types
(organizations, the repositories in them and their pull requests), the fields each one takes and returns, the permissions a grant can give
on it, and the functions a connector exposes for it. A connector for a real system, such as `jive-connector-github`,
implements it, so an organization's workflows reach every git host the same way, and the Jive app shows the same names
for these resources on every git host connector's page.

This package extends [`jive-abstract-resource-provider`](https://www.npmjs.com/package/jive-abstract-resource-provider),
which provides `defineResourceProvider`, `defineResourceType`, `segmentedId`, and the `jive-resource-provider` CLI.
Signing in, the gate that checks every call, and `defineConnector` belong to
[`jive-abstract-connector`](https://github.com/jive-sh/jive-abstract-connector).

## Resource types

| Type | Label | Module | Is | Permissions |
| --- | --- | --- | --- | --- |
| `organization` | Organizations | `organizations` | An organization on the host that owns repositories | `read` (get, list), `administer` (create, update, remove) |
| `repository` | Repositories | `repositories` | A git repository, created with its default branch protected | `read` (get, list, `archiveLink`, `checkRuns`, `sourceWriteAccess`), `provision` (create), `administer` (update, remove), `write-source` (`dispatchLockPreparation`, `commitSource`) |
| `pullRequest` | Pull requests | `pullRequests` | A proposal to merge one branch of a repository into another | `read` (get, list), `write-source` (create, update, remove) |

An organization's id is its name. A repository's id is `<organization>/<name>`. The first part identifies the owner.
Access to the repository requires permission on the repository itself.

A repository is created with force pushes to and deletion of its default branch refused,
administrators included; where the host's plan can't do that, `create` refuses the repository rather than answering it
ready. `update` can rename a repository or make it public, so it needs `administer`, which a deploy job is never given.

A repository also reports `immutableId` and `ownerImmutableId`, the host's lasting IDs for the repository and its
current owner. Deploy authorization can bind both IDs to the selected repository so a transfer invalidates the binding.

A connector that supports pipeline deployment declares `GitHostPipelineIdentity`. This describes its trusted OIDC
issuer, public signing-key URL and signed claim names. The consumer selects the descriptor from the installed
connector before verifying a token.

### Pull requests

A pull request's id is `<organization>/<repository>/<number>`, such as `acme/site/12`. An id can't hold `#`, so the
number is a third part. Grants on a pull request are their own: a grant on the repository `acme/site` reaches none of
its pull requests.

- `create({ spec: { organization, repository, head, base, title, body, draft } })` opens a pull request from the branch
  `head` of the repository into its branch `base`. It needs `write-source` on the repository's id as a pull request
  grant (`{ resourceType: "pullRequest", instance: "acme/site", permission: "write-source" }`), since the pull request
  has no id yet. When an open pull request from `head` into `base` already exists, `create` answers it `ready` as it
  is and changes nothing.
- `get({ id })` reads one, open or not. `list({ parent: { organization, repository, head } })` reads the repository's
  open pull requests, only those from the repository's own branch `head` when it is given. Listing needs `read` on `*`.
- `update({ id, changes: { title, body, state } })` changes its title or description, or closes (`"closed"`) or reopens
  (`"open"`) it. It never merges.
- `remove` refuses: a host never deletes a pull request. Close it with `update` instead.

A pull request returns a `state` of `open`, `closed` or `merged` and `headCommit`, the last head commit the host saw.
Read checks attached to that commit with `repositories.checkRuns({ id: "acme/site", ref: headCommit })` and a repository
`read` grant. Checks attached to a host-generated merge commit belong to that commit.

In a verified CI call, the organization supplies the calling repository as the grant holder.

```ts
const opened = await ctx.runAction(components.github.pullRequests.create, {
  connection,
  caller: { holder: "repository:1234", organization },
  spec: { organization: "acme", repository: "site", head: "fix-links", base: "main", title: "Fix links", body: "", draft: false },
});
// { status: "ready", resource: { id: "acme/site/12", number: 12, state: "open", headCommit: "f085c97…", url: "https://…", … } }
// { status: "refused", reason: "repository:1234 has no grant of \"write-source\" on the pullRequest \"acme/site\"" }
```

### Check runs

To read check runs, a workflow declares a named `git-host` resource of type `repository` with `read` permission.
For example, the workflow's Jive organization can bind the name `source` to `acme/site` on its own GitHub connector.

For a direct call on behalf of a CI job, the Jive organization verifies the job and passes the calling repository
as the grant holder. Here `repository:1234` needs `read` on `acme/site` to get check runs for a branch, tag or
whole commit hash.

```ts
const answer = await ctx.runAction(components.github.repositories.checkRuns, {
  connection,
  caller: { holder: "repository:1234", organization },
  id: "acme/site",
  ref: "f085c979c0f1c2f4fabed816cc5bf7538db2da75",
});
// { status: "found", runs: [{ name: "build", status: "completed", conclusion: "success", title: null, summary: null }] }
// { status: "missing" }: no such repository or commit, or a pinned repository that no longer matches the pin
// { status: "refused", reason: "repository:1234 has no grant of \"read\" on the repository \"acme/site\"" }
```

Each run has its `name`, the host's own words for its `status` and its `conclusion` (null until it completes), and the
`title` and `summary` of its result where the run gives them. A connector reads every page of the host's listing, so
`runs` always holds every check run the host lists for the ref, never some of them. A listing that changes while it is
read is refused, and the caller asks again.

It needs `read` on the repository, as `archiveLink` does. Either grant works:

- `read` on the repository's id, which permits whichever repository has that name when the call is made;
- `read` pinned to the repository's immutable id. The call then passes `pin: { repositoryImmutableId, ownerImmutableId }`.
  The connector checks that the host's repository and owner ids and the repository's owner and name still match before
  it reads, and answers `missing` when they don't.

The definition is in `src/internal/public/git-host.ts`.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { gitHost } from "jive-resource-provider-git-host";

export const connector = defineConnector({ providers: [gitHost], system });
```

Its component then exposes `GitHostComponentApi`, and the connector's build fails when the component's functions
differ from it.

## Developing

```sh
bun install
bun run jive:cicd:get-config
bun run jive:cicd:build
bun run jive:cicd:audit
bun run validate
```
