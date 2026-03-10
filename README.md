# AI SDK Memory

A minimal example of persistent agent memory with the [AI SDK](https://ai-sdk.dev). The agent stores and recalls information across conversations using a local `.memory/` directory.

## How it works

The agent uses `ToolLoopAgent` with a single memory tool and `prepareCall` to inject core memory into the system prompt before every model call. Conversations, notes, and key facts persist across runs.

```
.memory/
├── core.md               # Core memory — injected into every turn
├── notes.md              # Archival memory — timestamped notes
└── conversations.jsonl   # Recall memory — full turn history
```

Two implementations are included, each with different tradeoffs:

| Approach | Description | Source |
| --- | --- | --- |
| **Bash-backed** | The model composes shell commands (`cat`, `grep`, `sed`) in a sandboxed bash environment. More flexible, but requires an AST-based command guard for safety. | `src/bash/` |
| **Structured actions** | The model calls explicit operations (`view`, `create`, `update`, `search`). Safe by design with no command validation needed. | `src/structured-actions/` |

## Install

```bash
bun install
```

## Run

**Bash-backed approach:**

```bash
bun run bash "Remember that my favorite editor is Neovim"
```

**Structured actions approach:**

```bash
bun run actions "Remember that my favorite editor is Neovim"
```

Run again and memory persists across conversations. Ask the agent what it remembers to see recall in action.

## Recipe

The `recipe/` directory contains the full write-up for the [AI SDK docs](https://ai-sdk.dev), covering the memory architecture, implementation details, and the command guard appendix.
