---
title: Build a Custom Memory Tool
description: Build a bash-backed memory tool with filesystem persistence, AST-based command validation, and system prompt injection.
---

# Build a Custom Memory Tool

Memory is saving the right information at the right time and in the right place, then injecting it back into the conversation when it matters. That is the entire concept. An agent without memory treats every conversation as its first. An agent with memory builds context over time, recalls previous interactions, and adapts to the user.

## The Storage Primitive: The Filesystem

The question is where to store memories. Files organized in a filesystem-like structure are a natural fit:

- **Persistence**: files are easy to persist across process restarts and conversations
- **Speed**: reading and writing files is fast, even at scale
- **Familiarity**: language models are deeply familiar with files and paths from their training data
- **Hierarchy**: a directory structure can be leveraged to create deep and organized memory banks, grouping memories by topic, time, or type

The key insight is that "filesystem" here is an abstraction. The backing store does not matter. It could be a real sandboxed filesystem, an in-memory virtual filesystem, or a simulated shim over Postgres. What matters is the concept: files organized in a hierarchical structure, and an interface that can manipulate, search, read, and edit those files. That is the primitive.

## The Interface: A Memory Tool

So you have files. Now the model needs to interact with them. You do this by giving the model a tool, along with instructions for when and how to use it. There are two approaches:

### Structured Actions Tool

Define explicit actions the model can take (`view`, `create`, `update`, `search`) and have the model generate structured input that you handle yourself:

```json
{
  "name": "memory",
  "input": {
    "command": "view",
    "path": "/memories/customer_service_guidelines.xml"
  }
}
```

This is safe by design since you control every operation that runs. But it requires significant upfront implementation and limits the model to only the actions you have built.

### Bash-Backed Tool

The alternative is to back the memory tool with bash. Models are remarkably proficient at composing shell commands, which lets them craft flexible queries to access exactly what they need: `cat` a file, `grep` for patterns, pipe commands together, or perform in-place edits with `sed`. This is the more powerful approach, but it requires careful work to build an approval system that prevents prompt injection and blocks dangerous commands.

## Types of Memory

Not all memories are equal. They differ in how they are stored, how often they are accessed, and when they are surfaced:

- **Core Memory**: information that should be included in every single turn. This can range from the user's name to instructions for where to find other memories. Core memory is injected directly into the system prompt, so the model always has it without needing a tool call.
- **Archival Memory**: a notes folder or file where the model stores detailed knowledge. Think of it as the model's notebook: facts, summaries, and observations it writes down for later. The model reads and writes archival memory on demand through the memory tool.
- **Recall Memory**: the conversations themselves. By persisting full turn-by-turn history, the model can search previous interactions to surface relevant context from past discussions.

## What We Will Build

The implementation in this recipe is a simplified demonstration of these concepts. For the bash layer, we will use [just-bash](https://github.com/vercel-labs/just-bash), a JavaScript-based bash interpreter with pluggable filesystem support and a built-in AST parser. It gives us a bash interface without spawning a real shell process, and the AST parser enables command validation for safety. For the filesystem, we will use its `ReadWriteFs` adapter, which reads and writes directly to a real directory on disk.

The memory layout is a `.memory` directory with three files, each mapping to one of the memory types above:

```
.memory/
├── core.md               # Core memory, injected every turn
├── notes.md              # Archival memory, timestamped notes
└── conversations.jsonl   # Recall memory, full turn history (JSONL)
```

## Prerequisites

To follow this guide, you need:

1. **AI SDK v6** with `ToolLoopAgent` and `tool`
2. **[just-bash](https://github.com/nichochar/just-bash)**: A JavaScript-based bash interpreter with pluggable filesystem support and a built-in AST parser (used for both execution and command validation)
3. **Zod v4** for tool input schemas

Install the dependencies:

```bash
bun add ai @ai-sdk/anthropic just-bash zod
```

## Implementation Requirements

Before building the agent, you need three pieces of infrastructure. These are implementation-specific (full code is in the [Appendix](#appendix-implementation-details) below), but the concepts are universal:

1. **Bootstrap the filesystem.** On startup, ensure the memory directory and its files exist with sensible defaults. This is a one-time setup step: create the directory if missing, seed each file with starter content if it does not already exist, and add the memory directory to `.gitignore` to keep it local and private.

2. **Helper functions for core memory and conversation logging.** You need a way to read core memory (so you can inject it into the system prompt) and a way to append conversation entries. Conversations are stored as JSONL (one JSON object per line), which makes them easy to `grep` for keywords and pipe through `jq` for formatting.

3. **Command validation (for the bash-backed approach).** If you give the model a bash tool, you must validate commands before execution. Users can craft prompts that trick the model into running harmful commands, and preventing this is non-negotiable. The recommended approach is AST-based validation: parse the command into a syntax tree, walk every node (including pipelines, subshells, loops, and conditionals), and reject anything not in your allowlist. This is significantly more robust than string matching or regex. See the [Appendix](#appendix-command-guard) for a full implementation using the `just-bash` AST parser.

## Step 1: Define the Memory Tool

Create a single tool that gives the model bash access scoped to memory operations. The tool description is important: it teaches the model which files exist, what commands to use, and provides concrete examples:

```ts
import { tool } from "ai";
import { Bash, ReadWriteFs } from "just-bash";
import { z } from "zod";

const fs = new ReadWriteFs({ root: process.cwd() });
const bash = new Bash({ fs, cwd: "/" });

const memoryTool = tool({
  description: `Run bash commands only for memory-related tasks.

This tool is restricted to memory workflows. Do not use it for
general project work, code changes, dependency management, or
system administration.

Inside the tool, use paths under /.memory:
- /.memory/core.md for key facts that should be reused later
- /.memory/notes.md for detailed notes
- /.memory/conversations.jsonl for full turn history

Rules:
- Only perform memory-related reads/writes and conversation recall
- Keep /.memory/core.md short and focused
- Prefer append-friendly notes in /.memory/notes.md for details
- If the user asks about prior conversations, search
  /.memory/conversations.jsonl for relevant keywords first
- Use >> to append, > to overwrite, and perl -pi -e for in-place edits

Examples:
- cat /.memory/core.md
- echo "- User prefers concise answers" >> /.memory/core.md
- perl -pi -e 's/concise answers/detailed answers/g' /.memory/core.md
- grep -n "project" /.memory/notes.md
- echo "2026-02-16: started a Rust CLI" >> /.memory/notes.md
- grep -niE "pricing|budget" /.memory/conversations.jsonl
- tail -n 40 /.memory/conversations.jsonl | jq -c '.role + ": " + .content'`,
  inputSchema: z.object({
    command: z.string().describe("The bash command to execute."),
  }),
  execute: async ({ command }) => {
    const unapprovedCommand = findUnapprovedCommand(command);
    if (unapprovedCommand) {
      return {
        stdout: "",
        stderr: `Blocked unapproved command: ${unapprovedCommand}\n`,
        exitCode: 1,
      };
    }

    const result = await bash.exec(command);
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exitCode,
    };
  },
});
```

`ReadWriteFs` reads and writes directly to the real filesystem, rooted at `process.cwd()`. Paths inside the bash interpreter map directly to disk: `/.memory/core.md` resolves to `<project-root>/.memory/core.md`.

The safety pipeline has two layers: the AST-based command guard rejects unapproved commands before they reach the interpreter, and `just-bash` itself is a JavaScript-based bash implementation (no real shell process is spawned). Note that while the bash interpreter runs in JavaScript, the filesystem is real and commands read and write actual files on disk. This is why the command guard is critical.

## Step 2: Create the Agent

Wire everything together with `ToolLoopAgent`. The `prepareCall` hook reads core memory fresh before every LLM call and injects it into the system prompt:

```ts
import { ToolLoopAgent } from "ai";

const today = new Date().toISOString().slice(0, 10);

const memoryAgent = new ToolLoopAgent({
  model: "anthropic/claude-haiku-4.5",
  tools: { memory: memoryTool },
  prepareCall: async (settings) => {
    const coreMemory = await readCoreMemory();
    return {
      ...settings,
      instructions: `Today's date is ${today}.

Core memory:
${coreMemory}

You can save and recall important information using the memory tool.`,
    };
  },
});
```

Because `prepareCall` runs before each generate call in the tool loop, the system prompt always reflects the latest state of `core.md`. If the model updates core memory during a conversation, the next loop iteration sees the change immediately.

## Step 3: Run the Agent

Bootstrap the filesystem, record conversations, and run the agent:

```ts
await ensureMemoryFilesystem();

const prompt = "Remember that my favorite editor is Neovim";

// Record the user message
await appendConversation({
  role: "user",
  content: prompt,
  timestamp: new Date().toISOString(),
});

// Run the agent (loops automatically on tool calls)
const result = await memoryAgent.generate({ prompt });

// Record the assistant response
await appendConversation({
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
});

console.log(result.text);
```

When the model decides it needs to store or recall information, it calls the `memory` tool with a bash command. The `ToolLoopAgent` executes the tool and feeds the result back, continuing until the model produces a final text response.

A typical interaction looks like this:

1. User says "Remember that my favorite editor is Neovim"
2. The model calls `memory` with `echo "- Favorite editor: Neovim" >> /.memory/core.md`
3. The tool executes the command and returns the result
4. The model responds: "Got it, I've saved that your favorite editor is Neovim."
5. On the next run, `prepareCall` reads `core.md` and the fact appears in the system prompt

## Learn More

- [AI SDK documentation](https://ai-sdk.dev/docs) for `ToolLoopAgent`, `tool`, and `generateText`
- [just-bash](https://github.com/nichochar/just-bash) for the JavaScript-based bash interpreter and AST parser
- [AI SDK examples](https://github.com/vercel/ai/tree/main/examples) for more agent patterns

---

## Appendix: Implementation Details

The code below is the reference implementation for the infrastructure described in [Implementation Requirements](#implementation-requirements). It uses Node.js filesystem APIs and a Bun entrypoint, but the patterns are portable to any runtime.

### Appendix: Filesystem Bootstrap {#appendix-filesystem-bootstrap}

Define the memory directory structure and bootstrap it on startup. Each file gets sensible defaults if it does not already exist:

```ts
import {
  access,
  appendFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

const MEMORY_DIR = ".memory";
const MEMORY_ROOT = resolve(process.cwd(), MEMORY_DIR);
const CORE_MEMORY_PATH = join(MEMORY_ROOT, "core.md");
const NOTES_PATH = join(MEMORY_ROOT, "notes.md");
const CONVERSATIONS_PATH = join(MEMORY_ROOT, "conversations.jsonl");

const DEFAULT_CORE_MEMORY = `# Core Memory
- Keep this short.
- Put stable user facts here.
`;

const DEFAULT_NOTES = `# Notes
Use this file for detailed memories and timestamped notes.
`;

async function ensureFile(path: string, content: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await writeFile(path, content, "utf8");
  }
}

async function ensureMemoryFilesystem(): Promise<void> {
  await mkdir(MEMORY_ROOT, { recursive: true });
  await ensureFile(CORE_MEMORY_PATH, DEFAULT_CORE_MEMORY);
  await ensureFile(NOTES_PATH, DEFAULT_NOTES);
  await ensureFile(CONVERSATIONS_PATH, "");
}
```

Add `.memory` to your `.gitignore` to keep memory local and private.

### Appendix: Helper Functions {#appendix-helper-functions}

One helper reads core memory for system prompt injection, the other appends conversation entries as JSONL:

```ts
async function readCoreMemory(): Promise<string> {
  try {
    return await readFile(CORE_MEMORY_PATH, "utf8");
  } catch {
    return "";
  }
}

async function appendConversation(entry: {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}): Promise<void> {
  await appendFile(CONVERSATIONS_PATH, `${JSON.stringify(entry)}\n`, "utf8");
}
```

### Appendix: Command Guard {#appendix-command-guard}

The AST-based command guard walks every node in the parsed command (including pipelines, subshells, loops, and conditionals) and rejects anything not in the allowlist. This is significantly more robust than string matching or regex. If a command name is dynamically constructed (e.g., via variable expansion), `extractLiteralWord` returns `null` and the command is not added to the allowlist check. Since `just-bash` is a JavaScript-based interpreter (not a real shell), dynamically constructed commands that bypass the allowlist check will fail to resolve to real binaries, which is an acceptable tradeoff.

```ts
import {
  type CommandNode,
  parse,
  type ScriptNode,
  type WordNode,
} from "just-bash";

const approvedCommands = new Set([
  "cat",
  "echo",
  "grep",
  "jq",
  "ls",
  "mkdir",
  "perl",
  "sed",
  "tail",
]);

function extractLiteralWord(word: WordNode | null): string | null {
  if (!word || word.parts.length !== 1) return null;
  const [part] = word.parts;
  if (!part || part.type !== "Literal") return null;
  return part.value;
}

function collectCommandNames(script: ScriptNode): string[] {
  const names = new Set<string>();

  const visitCommand = (command: CommandNode): void => {
    switch (command.type) {
      case "SimpleCommand": {
        const name = extractLiteralWord(command.name);
        if (name) names.add(name);
        break;
      }
      case "If": {
        for (const clause of command.clauses) {
          for (const s of clause.condition) visitStatement(s);
          for (const s of clause.body) visitStatement(s);
        }
        if (command.elseBody) {
          for (const s of command.elseBody) visitStatement(s);
        }
        break;
      }
      case "For":
      case "CStyleFor":
      case "While":
      case "Until":
      case "Subshell":
      case "Group": {
        for (const s of command.body) visitStatement(s);
        break;
      }
      case "Case": {
        for (const item of command.items) {
          for (const s of item.body) visitStatement(s);
        }
        break;
      }
      case "FunctionDef": {
        visitCommand(command.body);
        break;
      }
      case "ArithmeticCommand":
      case "ConditionalCommand":
        break;
    }
  };

  const visitStatement = (
    statement: ScriptNode["statements"][number],
  ): void => {
    for (const pipeline of statement.pipelines) {
      for (const command of pipeline.commands) {
        visitCommand(command);
      }
    }
  };

  for (const statement of script.statements) {
    visitStatement(statement);
  }

  return [...names].sort();
}

export function findUnapprovedCommand(
  commandLine: string,
): string | null {
  let script: ScriptNode;
  try {
    script = parse(commandLine);
  } catch {
    return null;
  }
  const commandNames = collectCommandNames(script);
  return (
    commandNames.find((name) => !approvedCommands.has(name)) ?? null
  );
}
```
