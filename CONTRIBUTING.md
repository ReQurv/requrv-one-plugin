# Contributing a plugin

Plugins reach users through a **pull request** to this repository, reviewed and
merged by ReQurv. Once merged to `main`, CI signs the catalog and the app can
install the plugin.

## Flow

1. Branch, add `plugins/<id>/` (see below) and an `index.json` entry.
2. Open a PR. Review checks three criteria: **security**, **privacy**, **approval**.
3. On merge to `main`, the `sign-catalog` workflow recomputes each plugin's `files`
   hash map and `signature`, then commits the updated `index.json`.

## Plugin folder

```
plugins/<id>/
  plugin.json    manifest (required) — see the app's docs/plugins.md
  skills/*.md    optional skills (one .md per file)
  mcp.json       optional MCP server configs
  view.html      optional self-contained UI view (sandboxed iframe)
```

- The folder name **must** equal the manifest `id`.
- `permissions` is an opt-in capability list (`skills`, `mcp`, `ui:sidebar`,
  `ui:chat`). Declare the minimum.
- **MCP servers run arbitrary commands on the member's machine.** An `mcp.json`
  `command` array is reviewed with extra care; prefer well-known, pinned packages.
  A server may ship inside the plugin (`server/…`) and reference its own folder
  with the `{{pluginDir}}` token — the whole folder is hashed and signed like
  any other file.

## Tests

Plugins that ship executable code (for example an MCP server in `server/`)
must keep the catalog test suite green:

```sh
npm test
```

Run it before opening a PR. The suite uses Node's built-in test runner — no
dependencies to install.

## `index.json` entry

Add an entry with the catalog fields you choose — CI fills in the rest
(`name`, `description`, `publisher`, `homepage` copied from the manifest, plus
`files` and `signature`):

```json
{
  "id": "my-plugin",
  "version": "1.0.0",
  "publishedAt": "2026-01-01T00:00:00Z",
  "minAppVersion": "0.1.0",
  "recommended": false,
  "categories": ["productivity"]
}
```

`id` must match the folder and the manifest; `version` must match the manifest
(CI fails otherwise). Display fields come from `plugin.json`, so don't duplicate
them here.

## Signing contract (CI ⇄ app)

Each entry is signed with the ReQurv ed25519 publisher key over a **canonical
payload** (UTF-8, lines joined with LF, no trailing LF):

```
REQURV-PLUGIN-SIGN v1
<id>
<version>
<relative/path>\t<sha256-hex>      (one line per file, sorted by path ascending)
```

The app rebuilds this payload from the entry's `id` / `version` / `files`, verifies
the `signature` against the embedded public key, then re-hashes the downloaded files
against `files`. A tampered `index.json` therefore cannot make the app run code
different from the signed one.

## Local signing (maintainers)

```sh
node scripts/sign-catalog.mjs
```

Reads the private key from `REQURV_PUBLISHER_KEY` (PEM) or the local `.publisher-key`
file. Generate a keypair once with `node scripts/gen-publisher-key.mjs`, store the
private key as the `REQURV_PUBLISHER_KEY` repository secret, and paste the printed
public key into `PUBLISHER_KEYS` in the app (`requrv-one/src-tauri/src/plugins.rs`).