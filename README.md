# jive-abstract-resource-provider-git-host

The Jive resource provider for git hosts. It defines what every git host looks like to Jive: its resource types
(organizations and the repositories in them), the fields each one takes and returns, the permissions a grant can give
on it, and the functions a connector exposes for it. A connector for a real system, such as `jive-connector-github`,
implements it, so an organization's workflows reach every git host the same way, and the Jive app shows the same names
for these resources on every git host connector's page.

This package is a library with no sign-in and no CLI. Signing in, the gate that checks every call, and the
`jive-connector` CLI that builds a connector belong to
[jive-abstract-connector](https://github.com/jive-sh/jive-abstract-connector), which defines `defineProvider` and
`defineConnector`.

## Resource types

| Type | Label | Module | Is | Permissions |
| --- | --- | --- | --- | --- |
| `organization` | Organizations | `organizations` | An organization on the host that owns repositories | `read` (get, list), `administer` (create, update, remove) |
| `repository` | Repositories | `repositories` | A git repository, created with its default branch protected | `read` (get, list, `archiveLink`, `sourceWriteAccess`), `provision` (create), `administer` (update, remove), `write-source` (`dispatchLockPreparation`, `commitSource`) |

An organization's id is its name. A repository's id is `<organization>/<name>`, so a grant on an organization reaches
every repository in it. A repository is created with force pushes to and deletion of its default branch refused,
administrators included; where the host's plan can't do that, `create` refuses the repository rather than answering it
ready. `update` can rename a repository or make it public, so it needs `administer`, which a deploy job is never given.

The definition is in `src/internal/public/git-host.ts`.

## Implementing it

A connector lists this provider with every other provider its account offers, under one sign-in:

```ts
import { defineConnector } from "jive-abstract-connector";
import { gitHost } from "jive-abstract-resource-provider-git-host";

export const connector = defineConnector({ providers: [gitHost], system });
```

Its component then exposes `GitHostComponentApi`, and the connector's build fails when the component's functions
differ from it.
