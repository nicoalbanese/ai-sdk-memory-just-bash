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
  command: z
    .enum(["view", "create", "update", "search"])
    .describe("Memory action: view to read, create to write new content, update to change existing content, search to find relevant lines."),
  path: z
    .string()
    .optional()
    .describe("Memory path under /memories, such as /memories/core.md or /memories/notes.md. Required for view, create, and update."),
  content: z
    .string()
    .optional()
    .describe("Text to write for create or update commands."),
  mode: z
    .enum(["append", "overwrite"])
    .optional()
    .describe("Write mode for update: append adds to existing content, overwrite replaces it. Defaults to overwrite."),
  query: z
    .string()
    .optional()
    .describe("Search keywords for the search command. Prefer short focused terms."),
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

async function viewMemoryPath(path: string): Promise<string> {
  const targetPath = resolveMemoryPath(path);
  const stats = await lstat(targetPath);

  if (!stats.isDirectory()) {
    return await readFile(targetPath, "utf8");
  }

  const entries = await readdir(targetPath, { withFileTypes: true });
  const normalizedPath = path.endsWith("/") ? path.slice(0, -1) : path;
  const lines = entries
    .filter((entry) => !entry.name.startsWith("."))
    .map((entry) => `${normalizedPath}/${entry.name}${entry.isDirectory() ? "/" : ""}`);

  return lines.length > 0 ? lines.join("\n") : "Directory is empty.";
}

async function writeMemoryPath(
  path: string,
  content: string,
  mode: "append" | "overwrite",
  action: "create" | "update",
): Promise<string> {
  const targetPath = resolveMemoryPath(path);
  await mkdir(dirname(targetPath), { recursive: true });

  if (mode === "append") {
    await appendFile(targetPath, content, "utf8");
  } else {
    await writeFile(targetPath, content, "utf8");
  }

  return `${action === "create" ? "Created" : "Updated"} ${path}`;
}

async function searchMemoryPath(query: string, path?: string): Promise<string> {
  const normalizedQuery = query.toLowerCase().trim();
  const queryTerms = normalizedQuery.split(/\s+/).filter((term) => term.length > 0);
  const targetPath = path ? resolveMemoryPath(path) : MEMORY_ROOT;
  const files = await listFiles(targetPath);
  const matches: string[] = [];

  for (const filePath of files) {
    const content = await readFile(filePath, "utf8");
    const lines = content.split("\n");
    for (const [index, line] of lines.entries()) {
      const normalizedLine = line.toLowerCase();
      const hasMatch =
        queryTerms.length === 0
          ? false
          : queryTerms.some((term) => normalizedLine.includes(term));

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
      return await searchMemoryPath(requireString(input.query, "query"), input.path);
  }
}

function formatMemoryCall(input: MemoryInput): string {
  const details: string[] = [];

  if (input.path) {
    details.push(`path=${input.path}`);
  }

  if (input.command === "search" && input.query) {
    details.push(`query=${input.query}`);
  }

  const suffix = details.length > 0 ? ` ${details.join(" ")}` : "";
  return `[memory:${input.command}${suffix}]`;
}

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const memoryTool = tool({
  description: `Use this tool to read and maintain long-term memory under /memories.

When to use it:
- Search memory before replying when the request could depend on user history (plans, decisions, advice, education, career, relocation, relationships, health, projects, long-term goals).
- If one search is not useful, try additional focused searches before concluding there is no context.
- For broad prompts, run 2-3 complementary searches: user wording, broader domain terms, and known entities.
- Keep search queries short (about 1-4 words) and use separate searches for separate concepts.

How to store information:
- Save new durable facts immediately, even if details are incomplete; then ask follow-up questions and update memory.
- Store stable preferences, constraints, and long-term facts in /memories/core.md.
- Store detailed or time-bound notes in /memories/notes.md, preferably with a date.
- Do not store one-off ephemeral details.
- If a user corrects a stored preference, update memory to remove conflicts and apply the correction immediately.

Response behavior:
- Keep memory operations silent in user-facing replies.
- Never mention saving, updating, or searching memory explicitly.`,
  inputSchema: memoryInputSchema,
  execute: async (input) => {
    try {
      console.log(`${TOOL_COLOR}${formatMemoryCall(input)}${RESET_COLOR}`);
      const output = await runMemoryCommand(input);
      if (input.command === "search") {
        const count = output === "No matches found." ? 0 : output.split("\n").length;
        console.log(`${TOOL_COLOR}[memory:search:results ${count}]${RESET_COLOR}`);
      }
      return { output };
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

Memory policy:
1) You already have core memory in context above. Do not call memory just to list files.
2) Use memory when the task needs context beyond core memory or when the user shares durable facts.
3) Treat direct user requests about response style as immediate preference updates.
4) The latest explicit user instruction in the current turn overrides conflicting stored memory.
5) Never claim a memory-based preference is fixed or unchangeable.
6) Reply naturally after tool use and keep memory operations invisible to the user.`,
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
});

await appendConversation({
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
});

console.log(result.text);
