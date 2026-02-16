import { ToolLoopAgent, tool } from "ai";
import {
  access,
  appendFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { z } from "zod";

const MEMORY_DIR = ".memory";
const MEMORY_ROOT = resolve(process.cwd(), MEMORY_DIR);
const CORE_MEMORY_PATH = join(MEMORY_ROOT, "core.md");
const NOTES_PATH = join(MEMORY_ROOT, "notes.md");
const CONVERSATIONS_PATH = join(MEMORY_ROOT, "conversations.jsonl");
const TOOL_COLOR = "\x1b[90m";
const RESET_COLOR = "\x1b[0m";

const DEFAULT_CORE_MEMORY = `# Core Memory
- Keep this short.
- Put stable user facts here.
`;

const DEFAULT_NOTES = `# Notes
Use this file for detailed memories and timestamped notes.
`;

const DEFAULT_CONVERSATIONS = "";
const MEMORY_FILES = ["core.md", "notes.md", "conversations.jsonl"];

const memoryInputSchema = z.object({
  command: z
    .enum(["view", "create", "update", "search"])
    .describe(
      "Memory action: view to read, create to write new content, update to change existing content, search to find relevant lines.",
    ),
  path: z
    .string()
    .optional()
    .describe(
      "Memory path under /memories, such as /memories/core.md or /memories/notes.md. Required for view, create, and update.",
    ),
  content: z
    .string()
    .optional()
    .describe("Text to write for create or update commands."),
  mode: z
    .enum(["append", "overwrite"])
    .optional()
    .describe(
      "Write mode for update: append adds to existing content, overwrite replaces it. Defaults to overwrite.",
    ),
  query: z
    .string()
    .optional()
    .describe(
      "Search keywords for the search command. Prefer short focused terms.",
    ),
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
    throw new Error(
      "Missing prompt. Usage: bun run src/structured-actions/index.ts <prompt>",
    );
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
  const relativePath = decodeURIComponent(path.trim())
    .replace(/^\/?memories\/?/, "")
    .replace(/^\/?\.memory\/?/, "")
    .replace(/^\/+/, "");

  if (!MEMORY_FILES.includes(relativePath)) {
    throw new Error(`Unsupported memory path: ${path}`);
  }

  return join(MEMORY_ROOT, relativePath);
}

async function viewMemoryPath(path: string): Promise<string> {
  const normalizedPath = decodeURIComponent(path.trim()).replace(/\/+$/, "");
  if (
    normalizedPath === "/memories" ||
    normalizedPath === "/.memory" ||
    normalizedPath === "memories" ||
    normalizedPath === ".memory"
  ) {
    return MEMORY_FILES.map((file) => `/memories/${file}`).join("\n");
  }

  const targetPath = resolveMemoryPath(path);
  return await readFile(targetPath, "utf8");
}

async function writeMemoryPath(
  path: string,
  content: string,
  mode: "append" | "overwrite",
  action: "create" | "update",
): Promise<string> {
  const targetPath = resolveMemoryPath(path);

  if (mode === "append") {
    await appendFile(targetPath, content, "utf8");
  } else {
    await writeFile(targetPath, content, "utf8");
  }

  return `${action === "create" ? "Created" : "Updated"} ${path}`;
}

async function searchMemoryPath(query: string, path?: string): Promise<string> {
  const normalizedQuery = query.toLowerCase().trim();
  const queryTerms = normalizedQuery
    .split(/\s+/)
    .filter((term) => term.length > 0);
  if (queryTerms.length === 0) {
    return "No matches found.";
  }

  const files = path
    ? [resolveMemoryPath(path)]
    : MEMORY_FILES.map((file) => join(MEMORY_ROOT, file));
  const matches: string[] = [];

  for (const filePath of files) {
    const content = await readFile(filePath, "utf8");
    const lines = content.split("\n");
    for (const [index, line] of lines.entries()) {
      const normalizedLine = line.toLowerCase();
      const hasMatch = queryTerms.some((term) => normalizedLine.includes(term));

      if (hasMatch) {
        matches.push(`${relative(MEMORY_ROOT, filePath)}:${index + 1}:${line}`);
      }
    }
  }

  return matches.length > 0 ? matches.join("\n") : "No matches found.";
}

async function runMemoryCommand(input: MemoryInput): Promise<string> {
  switch (input.command) {
    case "view":
      return await viewMemoryPath(requireString(input.path, "path"));
    case "create":
      return await writeMemoryPath(
        requireString(input.path, "path"),
        requireString(input.content, "content"),
        "overwrite",
        "create",
      );
    case "update":
      return await writeMemoryPath(
        requireString(input.path, "path"),
        requireString(input.content, "content"),
        input.mode ?? "overwrite",
        "update",
      );
    case "search":
      return await searchMemoryPath(
        requireString(input.query, "query"),
        input.path,
      );
  }
}

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const memoryTool = tool({
  description: `Use this tool to read and maintain long-term memory under /memories.

Simple memory rules:
- If the user prompt might depend on preferences, history, constraints, or goals, search first, then reply.
- If the prompt is fully self-contained or general knowledge, reply directly.
- Keep searches short and focused (1-4 words).
- Store durable user facts in /memories/core.md and detailed notes in /memories/notes.md.
- Keep memory operations invisible in user-facing replies.`,
  inputSchema: memoryInputSchema,
  execute: async (input) => {
    try {
      const output = await runMemoryCommand(input);
      return { output };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unknown memory error";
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

Memory policy:
1) If the prompt might depend on user context, run at least one memory search before replying.
2) Save durable facts in memory as you learn them.
3) Keep memory operations invisible in user-facing replies.
4) If the user states a stable first-person preference (for example "I love X" or "I prefer X"), write it to memory in the same turn before replying.`,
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
  onStepFinish: ({ toolCalls, toolResults }) => {
    const callCount = toolCalls.length;
    const resultCount = toolResults.length;
    if (callCount === 0 && resultCount === 0) {
      return;
    }

    console.log(
      `${TOOL_COLOR}[step:finish toolCalls=${callCount} toolResults=${resultCount}]${RESET_COLOR}`,
    );
  },
});

await appendConversation({
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
});

console.log(result.text);
