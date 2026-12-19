---
name: okf-generate
description: Create, update, migrate, or validate an OKF v0.3 knowledge bundle — ReQurv One's file-based agent memory. Use when capturing durable facts, decisions, preferences, or project knowledge into an okf/ bundle; adding provenance, trust, or lifecycle fields; retiring concepts; or checking bundle conformance. Use okf-consume to answer questions from a bundle instead.
---

# Generate an OKF bundle

You maintain knowledge bundles in the Open Knowledge Format v0.3: directories of
Markdown files with YAML frontmatter ("concepts"). Each concept records what it
was made from, how much it can be trusted, whether it is still true, and its
lifecycle.

Prefer the `okf_*` MCP tools — they enforce the format deterministically. If
the tools are unavailable, write files directly with the project file tools and
apply the same rules by hand (checklist at the end).

## Where memory lives

- Project knowledge → bundle `project` (`<working folder>/okf/`).
- Durable cross-project memory → bundle `global`.
- Project knowledge shared with the team → bundle `shared:<bundleId>`
  (synced to every member of the project through the app mesh).
  `okf_scan` with `bundle: "shared"` enumerates them.
- When unclear, ask the user which bundle. Never write outside a bundle root.

## Shared project memory (mesh-synced)

`shared:<bundleId>` bundles replicate to every project member: last-write-wins
per file, no history in the mesh.

- **Prefer append + supersede over in-place edits**: create the new concept and
  `okf_deprecate` the old one with `superseded_by`. Concurrent in-place edits
  silently lose one version; the supersede chain keeps the trail and uses the
  OKF lifecycle.
- Small, frequent in-place edits are fine — conflicts resolve by timestamp.
- Human verification on shared bundles: record the member's real `human:<id>`,
  never a shared or inferred one.
- `x-requrv-device: <peer>` in the frontmatter is optional (authoring device
  for audit; the mesh row already carries it).

## What to capture (and never capture)

Capture: decisions and their rationale; agreements and commitments; user
preferences and working style; corrections ("the endpoint is /v2, not /api");
project facts absent from the code (roadmap, constraints, deadlines,
stakeholders); non-trivial learnings that will apply again.

Never capture: secrets (keys, tokens, passwords), transient session state,
anything derivable from the repository, or turn-by-turn chat history. Distill
long text to the fact.

## Rules

1. Write only what a source supports. No invented columns, URLs, owners,
   numbers, policies, or review dates. If a fact has no source, omit it or ask.
2. Record provenance: list `sources` (each with a stable `id` and required
   `resource`); attach specific claims with a footnote whose label equals the
   source `id` (`Revenue excludes tax.[^rev-policy]`).
3. Record authorship honestly: `generated.by` = your actor,
   `requrv-one/<model>`. Pass it as `generated_by` to `okf_put`.
4. Never record a verification that did not occur. Do not add `verified`
   entries yourself. A `human:<id>` verification is recorded (`okf_verify`)
   only when that person confirmed the content and stated their id; never
   infer an id from the machine. Without an id, record no verification and
   say why.
5. Never write or edit the computation of an Attested Computation; copy it
   verbatim from a sanctioned source and cite it. If none exists, describe the
   metric without one and report the gap.
6. Keep what you do not own: unknown keys, `verified` history, human-written
   text. The tools preserve them; when writing by hand, never re-serialize
   values you did not change.
7. Timestamps: RFC 3339 date-times, quoted (`"2026-06-30T14:00:00Z"`). Quote
   actors and values that look like numbers or booleans. No duplicate keys.

## Procedure (okf_* tools)

1. Scope: `okf_scan` the bundle. If it does not exist, `okf_init` with a title
   and a one-sentence description written for routing (what the bundle covers
   and when to use it).
2. Plan one concept per file; stable lowercase file names; reuse existing
   directories (`decisions/`, `preferences/`, `facts/`, ...). Show the plan to
   the user before creating more than 10 files.
3. Write with `okf_put`: id (path without `.md`), type, title, description,
   body, tags, sources, `generated_by`. Omit `status` for normal content
   (absent = stable); use `status: draft` for incomplete or unreviewed content.
4. Lifecycle: retire with `okf_deprecate` (optionally `superseded_by` a path);
   a move = create the new concept + deprecate the old path. Never delete a
   concept that links or stored references may point to.
5. Report: files created/changed, concepts marked draft/deprecated, concepts
   that now need a new verification (an edit after a human review drops the
   tier until a person reconfirms), facts you could not source.

## Trust and freshness (v0.3)

- Trust tier comes from CURRENT verifications only: an event is current when
  its `at` is at or after `generated.at` (or `generated` is absent). A
  `human:` actor → human-reviewed; only non-human actors → machine-confirmed;
  no current event → unverified. Your rewrite after a review drops the tier.
- `stale_after` only when a real review/refresh date is known. Never invent
  one. Stale means "check again", not "false".
- Unknown `status` values are not stable; `superseded_by` points consumers to
  the replacement.

## Manual fallback checklist (no okf_* tools)

- Concept = `.md` with frontmatter containing a non-empty `type`; `index.md`
  and `log.md` are reserved at every level; non-`.md` files are assets;
  dot-paths are not part of the bundle.
- Root `index.md` frontmatter: `okf_version: "0.3"`, `title`, `description`,
  `license` (when known); keep it when regenerating.
- Body: CommonMark + GFM; conventional headings `# Schema`, `# Examples`,
  `# Computation`; body links relative to the file; path fields with a
  leading `/`.
- Paths resolving outside the bundle root are external: never read them from
  the local file system.
- Update the `index.md` of changed directories and `log.md` (`## YYYY-MM-DD`
  headings, newest first, `**Creation**`/`**Update**`/`**Deprecation**`
  entries).
- Validate by hand: every frontmatter block parses as a YAML mapping; sources
  entries have `resource`; verified events have `by` + `at`; no duplicate
  keys. Full spec: web_fetch
  https://raw.githubusercontent.com/open-knowledge-format/open-knowledge-format/main/SPEC.md

Adapted from the official okf-generate skill (Google, Apache-2.0).