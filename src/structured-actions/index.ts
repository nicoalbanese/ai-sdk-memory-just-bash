import { ToolLoopAgent, tool } from "ai";
import { access, appendFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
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

const memoryInputSchema = z.object({
  command: z.enum(["view", "create", "update", "search"]),
  path: z.string().optional(),
  content: z.string().optional(),
  mode: z.enum(["append", "overwrite"]).optional(),
  query: z.string().optional(),
});

type MemoryInput = z.infer<typeof memoryInputSchema>;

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
    throw new Error("Missing prompt. Usage: bun run src/structured-actions/index.ts <prompt>");
  }
  return prompt;
}

function requireString(value: string | undefined, field: string): string {
  if (!value) {
    throw new Error(`Missing required field: ${field}`);
  }
  return value;
}

function resolveMemoryPath(path: string): string {
  const trimmed = decodeURIComponent(path.trim());
  if (trimmed.includes("../") || trimmed.includes("..\\") || trimmed.includes("%2e")) {
    throw new Error(`Invalid memory path: ${path}`);
  }

  const relativePath = trimmed
    .replace(/^\/memories\/?/, "")
    .replace(/^\/\.memory\/?/, "")
    .replace(/^\/+/, "");

  const resolvedPath = resolve(MEMORY_ROOT, relativePath);
  const relativeFromRoot = relative(MEMORY_ROOT, resolvedPath);
  if (relativeFromRoot.startsWith("..")) {
    throw new Error(`Invalid memory path: ${path}`);
  }
  return resolvedPath;
}

async function listFiles(path: string): Promise<string[]> {
  const stats = await lstat(path);
  if (!stats.isDirectory()) {
    return [path];
  }

  const entries = await readdir(path, { withFileTypes: true });
  const nested = await Promise.all(
    entries
      .filter((entry) => !entry.name.startsWith("."))
      .map((entry) => listFiles(join(path, entry.name))),
  );
  return nested.flat();
}

async function runMemoryCommand(input: MemoryInput): Promise<string> {
  switch (input.command) {
    case "view": {
      const path = requireString(input.path, "path");
      const targetPath = resolveMemoryPath(path);
      const stats = await lstat(targetPath);

      if (stats.isDirectory()) {
        const entries = await readdir(targetPath, { withFileTypes: true });
        const lines = entries
          .filter((entry) => !entry.name.startsWith("."))
          .map((entry) => `${path.replace(/\/$/, "")}/${entry.name}${entry.isDirectory() ? "/" : ""}`);
        return lines.length > 0 ? lines.join("\n") : "Directory is empty.";
      }

      return await readFile(targetPath, "utf8");
    }
    case "create": {
      const path = requireString(input.path, "path");
      const content = requireString(input.content, "content");
      const targetPath = resolveMemoryPath(path);
      await mkdir(dirname(targetPath), { recursive: true });
      await writeFile(targetPath, content, "utf8");
      return `Created ${path}`;
    }
    case "update": {
      const path = requireString(input.path, "path");
      const content = requireString(input.content, "content");
      const targetPath = resolveMemoryPath(path);
      await mkdir(dirname(targetPath), { recursive: true });
      if (input.mode === "append") {
        await appendFile(targetPath, content, "utf8");
      } else {
        await writeFile(targetPath, content, "utf8");
      }
      return `Updated ${path}`;
    }
    case "search": {
      const query = requireString(input.query, "query").toLowerCase();
      const targetPath = input.path ? resolveMemoryPath(input.path) : MEMORY_ROOT;
      const files = await listFiles(targetPath);
      const matches: string[] = [];

      for (const filePath of files) {
        const content = await readFile(filePath, "utf8");
        const lines = content.split("\n");
        for (const [index, line] of lines.entries()) {
          if (line.toLowerCase().includes(query)) {
            matches.push(`${relative(MEMORY_ROOT, filePath)}:${index + 1}:${line}`);
          }
        }
      }

      return matches.length > 0 ? matches.join("\n") : "No matches found.";
    }
  }
}

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const memoryTool = tool({
  description: `Structured memory operations.

Supported commands:
- view
- create
- update
- search

Input shape:
{ "command": "view" | "create" | "update" | "search", ... }

Use memory paths like /memories/core.md and /memories/notes.md.`,
  inputSchema: memoryInputSchema,
  execute: async (input) => {
    try {
      return { output: await runMemoryCommand(input) };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown memory error";
      return { output: `Memory action failed: ${message}` };
    }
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

Always call memory with {"command":"view","path":"/memories"} before other work.
Use only structured memory commands for reads and writes.`,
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
        const path = "path" in toolCall.input ? ` ${toolCall.input.path ?? ""}` : "";
        console.log(`${TOOL_COLOR}[memory:${toolCall.input.command}${path}]${RESET_COLOR}`);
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
