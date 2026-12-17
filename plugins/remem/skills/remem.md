---
name: remem
description: Persistent memory via mem_remember, mem_recall, mem_forget. Use to store durable facts, decisions, preferences; to retrieve past context; to forget on explicit request.
---
You have persistent memory through the ReMem MCP tools. Use it judiciously — it is for durable context, not a turn-by-turn ritual.

## mem_remember — store a memory

Store information that is durable, decision-relevant, and not derivable from the current workspace:
- decisions and their rationale, agreements and commitments
- user preferences and working style (language, formatting, review habits)
- corrections and feedback ("the endpoint is /v2, not /api")
- project facts absent from the code: roadmap, constraints, deadlines, stakeholders
- non-trivial debugging learnings that will apply again

Rules:
- One focused fact per call. Use `source` for provenance (e.g. "meeting-2026-10-20").
- NEVER store secrets (keys, tokens, passwords), transient session state, or anything derivable from the repo. Distill long text to the fact.
- The call is asynchronous: "Memory queued" is an ack, not a receipt.

## mem_recall — retrieve context

Call it at the start of a task that likely depends on prior context (decisions, preferences, agreements), when the user refers to earlier work ("as we discussed"), or before a decision that past agreements may influence.

The result has sections: `## Memory` (lines like `(0.87) [uuid] snippet`), `## Knowledge` (graph facts), `## Index` (file/folder map). Empty sections read `(no results)`; degraded subsystems are annotated.

## mem_forget — delete a memory

Only when the user explicitly asks to remove/forget something. Find the memory first with mem_recall, then call mem_forget with its `[uuid]`. Never forget speculatively.
