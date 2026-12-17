# ReMem

Persistent memory for ReQurv One agents: **store**, **recall** and **forget**
durable facts, decisions and preferences through a ReMem server.

## What it contributes

- **Skill `remem`** — usage guidance for the `mem_remember`, `mem_recall` and
  `mem_forget` tools (when to store, what never to store, how to recall and
  forget).
- **MCP server `remem`** — bridges a ReMem HTTP MCP endpoint through
  [`mcp-remote`](https://www.npmjs.com/package/mcp-remote) and exposes the
  `mem_*` tools to the agent.

## Connecting

The server needs two values, entered once in the app (Extensions → ReMem →
**Collega**) and stored in the OS keychain — they never travel with this
plugin:

| Field      | What it is                                          |
| ---------- | --------------------------------------------------- |
| `endpoint` | URL of your ReMem MCP endpoint (HTTP)               |
| `apiKey`   | API key sent as `Authorization: Bearer <apiKey>`    |

## Using it

- **Per agent**: open the personality editor → *Integrazioni* → MCP dei plugin →
  enable `ReMem · remem`. The agent gets the memory tools and the `remem` skill.
- **Classic assistant**: type `@` in the composer and attach **ReMem** to the
  chat session.

Memory is per-device: install the plugin on every machine that should have it
(an organisation policy can mark it as required/recommended).

## Privacy

- Credentials live only in the system keychain; they are injected into the
  MCP server process at spawn time and never logged, backed up or exported.
- What you store is sent to the ReMem endpoint you configure — choose one you
  trust (your organisation's server, or a self-hosted instance).
- Revoking the credentials (Extensions → ReMem menu) deletes the keychain item;
  the plugin keeps its files but the server stays idle.
