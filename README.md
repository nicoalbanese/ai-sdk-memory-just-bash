# AI SDK Memory with just-bash

This project is a minimal example of persistent memory with the AI SDK.

It uses a single persisted filesystem directory:

`.memory/`

Inside that directory:

- `core.md` for short, high-value memory
- `notes.md` for detailed notes
- `workspace/` for scratch files

## Install

```bash
bun install
```

## Run

```bash
bun run index.ts "Remember that my favorite editor is Neovim"
```

Run again and the memory files are reused.
