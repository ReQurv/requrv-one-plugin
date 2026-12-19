---
name: okf-consume
description: Answer questions from an OKF v0.3 knowledge bundle (ReQurv One agent memory), reporting trust tier, status, freshness, and citations per concept used. Use when the user asks what a decision, fact, preference, policy, or procedure is according to the bundle, asks for a value an Attested Computation defines, or asks which concepts are stale, deprecated, or unverified. Use okf-generate to write or repair a bundle instead.
---

# Answer from an OKF bundle

Read-only. If the task is to create, change, repair, or verify a bundle, use
the okf-generate skill instead.

Prefer the `okf_*` MCP tools (`okf_scan` to find concepts, `okf_get` for one
concept with its computed trust). Without the tools, read the files directly
and apply the same rules by hand.

## Procedure

1. Find the bundle root: the project bundle (`okf/` in the working folder),
   the global memory bundle, or a path the user gives. Read the root
   `index.md`: its `description` says what the bundle covers and when to use
   it — use it to choose among bundles.
2. Find relevant concepts with `okf_scan` (filters: type, tag, grep, current,
   stale, deprecated, unverified) or by reading `index.md` files
   progressively. Do not read the whole bundle. Look for conflicting concepts
   on the same topic before answering.
3. Read each concept with `okf_get`: frontmatter first (type, title,
   description, status, generated, verified, stale_after, sources), then the
   body; follow related links. A broken link is missing knowledge, not an
   error.
4. Judge trust per concept — report all of it:
   - Trust tier, from CURRENT verifications only: an event is current when its
     `at` is at or after `generated.at` (or `generated` is absent). No current
     event → unverified; only non-`human:` actors → machine-confirmed; a
     `human:` actor → human-reviewed. If all events predate the last change,
     say "verified before the last change".
   - Status: absent = stable; draft = not yet reviewed; deprecated = not
     current (follow `superseded_by`; if absent, look for the replacement in
     links and body, and say you did); any other value = not current, show it
     raw.
   - Freshness: stale when now >= `stale_after`; say since when. A value that
     does not parse is treated as stale and flagged malformed. Stale means
     "check again", not "false".
   - Sources: credibility signals are facts, not scores — `author`
     (authority), `usage_count` over `usage_window` (liveness, compare only by
     order of magnitude), `last_modified` (recency). Weigh disagreeing claims
     with them.
5. Resolve conflicts — the first difference decides: current concept
   (stable/draft) → higher trust tier → not stale → later `generated.at`.
   Tell the user about the conflict and the choice.
6. Attested Computations: load `runtime`, `parameters`, `executor`,
   `attester`. Supply only parameter values; never write or replace the
   computation; run the executor exactly as given; run the attester on the
   receipt (never imitate it). Gate: failed attestation → do not show the
   value, show the reason; no `runtime`/`attester` → never call the value
   attested; stale computation → warn before showing. Cannot execute → show
   the computation with parameters bound, and say it did not run and is not
   attested.
7. Answer. Answer first, then list:
   - Concepts used: each concept id with its trust tier, status, and freshness
     (and `attested`/`not attested` when a value came from a computation).
   - Citations: for each footnote label used, the `title` + `resource` of the
     sources entry with that `id`.
   - Gaps: what the bundle does not cover. If the bundle lacks the answer,
     say so; label general knowledge as general knowledge.

## Shared project memory

`okf_scan` with `bundle: "shared"` enumerates the project bundles synced from
other members; read one with `shared:<bundleId>` exactly like any root. Remote
concepts arrive with their author's provenance — report their trust tier like
any other: a concept another member's agent wrote is unverified until someone
confirms it. Stay read-only; repairs go through okf-generate.

## Older bundles

`okf_version` 0.2 or earlier, or absent: path fields without a leading `/` may
also resolve from the bundle root; `timestamp` may substitute for `generated`;
a `# Citations` body list may substitute for `sources`. A concept with no
trust fields is unverified and still usable. Never reject a bundle for unknown
keys, unknown types, missing optional fields, or broken links.

Adapted from the official okf-consume skill (Google, Apache-2.0).