# OKF Memory

Local-first agent memory for ReQurv One in the
[Open Knowledge Format (OKF) v0.3](https://github.com/open-knowledge-format/open-knowledge-format):
knowledge bundles are directories of Markdown files with YAML frontmatter
("concepts") that carry provenance, trust tiers, freshness, and lifecycle as
first-class fields. No service, no backend, no data leaving the device.

## What it contributes

- **Skill `okf-generate`** — write/update/retire bundle concepts with honest
  provenance and trust (adapted from the official Google skill, Apache-2.0).
- **Skill `okf-consume`** — answer from a bundle reporting trust tier, status,
  freshness, and citations per concept (adapted from the official Google
  skill, Apache-2.0).
- **MCP server `okf`** — a zero-dependency Node stdio server shipped inside
  the plugin folder (`server/`), exposing deterministic tools:
  `okf_init`, `okf_scan`, `okf_get`, `okf_put`, `okf_verify`,
  `okf_deprecate`, `okf_lint`. Trust tiers, staleness, path resolution, and
  conformance are computed by code, not estimated by the model. Writes are
  line-oriented: unknown keys and untouched values stay byte-identical.

## Where memory lives

| Root      | Location                          | Use it for                                  |
| --------- | --------------------------------- | ------------------------------------------- |
| `project` | `<working folder>/okf/`           | Knowledge about the current project         |
| `global`  | app data dir `okf/` (via env)     | Durable memory across projects and chats    |

Bundles are plain folders: `git init` inside one gives you history,
attribution, backups, and sharing (the OKF distribution model). The app's
encrypted backup covers database tables only — **not** these files — so a
bundled git repository is the recommended safety net.

## Using it

- **Per agent**: personality editor → *Integrazioni* → MCP dei plugin →
  enable `OKF Memory · okf`. The agent gets the `okf_*` tools and both skills.
- **Classic assistant**: type `@` in the composer and attach **OKF Memory**.

## Requirements

- ReQurv One desktop with `{{pluginDir}}` support in plugin MCP servers
  (the server command is `node {{pluginDir}}/server/index.mjs`).
- **Node.js ≥ 18** on the machine (`node` on PATH). Without Node the server
  is skipped and the skills fall back to writing bundle files directly with
  the project file tools.

## Privacy

- Everything stays on this device: no credentials, no external endpoints,
  nothing is sent anywhere. Memory content travels only through your own LLM
  calls when an agent uses it.
- The server script is part of the signed catalog (its hash is covered by the
  ReQurv publisher signature verified at install).