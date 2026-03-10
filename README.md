# AI SDK Memory

A minimal example of persistent agent memory with the [AI SDK](https://ai-sdk.dev). It includes both tool-driven memory and automatic observational memory that persist across conversations.

## How it works

Three implementations are included, each with different tradeoffs:

| Approach | Description | Source |
| --- | --- | --- |
| **Bash-backed** | The model composes shell commands (`cat`, `grep`, `sed`) in a sandboxed bash environment. More flexible, but requires an AST-based command guard for safety. Uses `.memory/` with `core.md`, `notes.md`, and `conversations.jsonl`. | `src/bash/` |
| **Structured actions** | The model calls explicit operations (`view`, `create`, `update`, `search`). Safe by design with no command validation needed. Uses `.memory/` with `core.md`, `notes.md`, and `conversations.jsonl`. | `src/structured-actions/` |
| **Observational** | The assistant stores raw turns, then an observer model compresses them into durable observations. A reflector model periodically consolidates observations to keep them compact. Uses `.memory-om/` with `observations.md` and `raw-messages.jsonl`. | `src/observational/` |

Memory file layouts:

```
.memory/
├── core.md
├── notes.md
└── conversations.jsonl
```

```
.memory-om/
├── observations.md
└── raw-messages.jsonl
```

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

**Observational approach:**

```bash
bun run observational "Remember that my favorite editor is Neovim"
```

Run again and memory persists across conversations. Ask the agent what it remembers to see recall in action.

## Recipe

The `recipe/` directory contains the full write-up for the [AI SDK docs](https://ai-sdk.dev), covering the memory architecture, implementation details, and the command guard appendix.
