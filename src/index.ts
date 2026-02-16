import { ToolLoopAgent, tool } from "ai";
import { findUnapprovedCommand } from "./bash-command-guard";
import { Bash, ReadWriteFs } from "just-bash";
import {
  access,
  appendFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { z } from "zod";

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

const DEFAULT_CONVERSATIONS = "";
const TOOL_COLOR = "\x1b[90m";
const RESET_COLOR = "\x1b[0m";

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
  await ensureFile(CONVERSATIONS_PATH, DEFAULT_CONVERSATIONS);
}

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

function parsePrompt(argv: string[]): string {
  const prompt = argv.join(" ").trim();
  if (!prompt) {
    throw new Error("Missing prompt. Usage: bun run index.ts <prompt>");
  }
  return prompt;
}

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const fs = new ReadWriteFs({ root: process.cwd() });
const bash = new Bash({ fs, cwd: "/" });

const memoryTool = tool({
  description: `Run bash commands only for memory-related tasks.

This tool is restricted to memory workflows. Do not use it for general project work, code changes, dependency management, or system administration.

Inside the tool, use paths under /.memory:
- /.memory/core.md for key facts that should be reused later
- /.memory/notes.md for detailed notes
- /.memory/conversations.jsonl for full turn history

Rules:
- Only perform memory-related reads/writes and conversation recall operations
- Keep operations focused on /.memory files whenever possible
- If a request is not memory-related, do not run commands for it
- Store durable memories in /.memory
- Keep /.memory/core.md short and focused
- Prefer append-friendly notes in /.memory/notes.md for details
- Store full conversation turns in /.memory/conversations.jsonl
- If the user asks about prior conversations, past decisions, or whether something was discussed before, search /.memory/conversations.jsonl for relevant keywords first
- Use >> to append, > to overwrite, and perl -pi -e for in-place replacements when editing files
- Use grep, sed, cat, ls, mkdir, echo, and perl to read and write memory

Examples:
- cat /.memory/core.md
- echo "- User prefers concise answers" >> /.memory/core.md
- echo "# Core Memory" > /.memory/core.md
- perl -pi -e 's/concise answers/concise, direct answers/g' /.memory/core.md
- grep -n "project" /.memory/notes.md
- echo "2026-02-16: user started a Rust CLI" >> /.memory/notes.md
- grep -niE "pricing|budget|deadline|oauth" /.memory/conversations.jsonl
- grep -n "budget" /.memory/conversations.jsonl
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

await appendConversation({
  role: "user",
  content: prompt,
  timestamp: new Date().toISOString(),
});

const result = await memoryAgent.generate({
  prompt,
  onStepFinish: ({ toolCalls }) => {
    for (const toolCall of toolCalls) {
      if (toolCall.dynamic) continue;
      if (toolCall.toolName !== "memory") continue;
      if (toolCall.input.command) {
        console.log(
          `${TOOL_COLOR}[memory: ${toolCall.input.command}]${RESET_COLOR}`,
        );
      } else {
        console.log(`${TOOL_COLOR}[memory]${RESET_COLOR}`);
      }
    }
  },
});

await appendConversation({
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
});

console.log(result.text);
