# ReQurv Plugin Catalog

Public catalog of plugins for the **ReQurv One** app. The app auto-syncs this
repository: it reads `index.json`, lets members browse and install plugins from the
Extensions screen, and verifies each plugin's signature **before** writing anything
to disk.

## How it works

- **`index.json`** — versioned index. Each entry describes a plugin (`id`, `version`,
  `publisher`, `categories`, `recommended`, `minAppVersion`) plus — filled in by CI —
  a per-file `files` hash map and an ed25519 `signature`.
- **`plugins/<id>/`** — the plugin folder: `plugin.json` (manifest), `skills/*.md`,
  `mcp.json`, `view.html`. See the app's `docs/plugins.md` for the manifest format.
- **Trust** — only plugins merged to `main` and signed by the ReQurv publisher key are
  trusted by the app. The private key lives only in the repository's CI secret
  (`REQURV_PUBLISHER_KEY`); the public key is embedded in the app. Locally-authored
  plugins (created inside the app) are never signed and never come from here.

## Layout

```
index.json                  versioned catalog index (CI signs it)
plugins/<id>/               one folder per plugin
scripts/sign-catalog.mjs    computes files + signature, writes index.json
scripts/gen-publisher-key.mjs  one-time publisher keypair generation
.github/workflows/sign.yml  signs the catalog on every push to main
CONTRIBUTING.md             how to propose a plugin
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md). In short: open a PR adding `plugins/<id>/`
and an `index.json` entry; ReQurv reviews it (security, privacy, approval); on merge
CI signs the catalog.