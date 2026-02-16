# AI SDK Memory with just-bash

This project is a minimal example of persistent memory with the AI SDK.

Each instance gets its own persisted filesystem directory:

`persisted-instances/<instance-id>/`

Inside each instance:

- `memory/core.md` for short, high-value memory
- `memory/notes.md` for detailed notes
- `workspace/` for scratch files

## Install

```bash
bun install
```

## Run

```bash
bun run index.ts
```

Or choose an explicit instance id:

```bash
bun run index.ts demo
```

Run again with the same instance id and the memory files are reused.
