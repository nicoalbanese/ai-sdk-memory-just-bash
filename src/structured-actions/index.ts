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
  description:
    "Use this tool whenever the reply depends on remembered context or when the user shares information worth remembering. If details are incomplete, store the known fact first, ask follow-up questions, then update memory when new details arrive.",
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
2) Read memory files when the task needs extra context beyond core memory.
3) If the user asks about plans, decisions, or advice that could depend on personal history, search memory first for relevant facts before replying.
4) For prompts about education, career, relocation, relationships, health, projects, or long-term goals, assume relevant notes may exist and search memory before asking generic questions.
5) For these prompts, run multiple memory searches with complementary queries (2-3 searches): one using the user's wording, one using broader domain terms, and one using known entities from memory when available.
6) Keep each search query focused (about 1-4 words). Do not combine multiple unrelated concepts in a single query string.
7) Prefer separate search calls for separate concepts.
8) Prefer /memories/notes.md for historical details and timelines, then check other memory files only if needed.
9) If one search returns no useful matches, try another relevant query before concluding memory has no context.
10) Before replying, decide if the user message contains memory-worthy information.
11) If the user provides a new durable fact, write it to memory immediately before asking follow-up questions.
12) If details are missing, ask concise follow-up questions after saving the initial fact.
13) When the user answers follow-ups, update memory again to refine or expand the stored fact.
14) Store stable preferences, constraints, and long-term facts in /memories/core.md.
15) Store detailed or time-bound notes in /memories/notes.md with a date.
16) Do not store one-off ephemeral details.
17) If the user explicitly changes a stored preference, treat it as a correction: update existing memory to remove conflicts instead of keeping both versions.
18) Apply corrected preferences immediately in the same response.
19) Never say a memory-based preference is fixed or unchangeable.
20) Treat direct user requests about response style (for example language, tone, formatting) as immediate preference updates, not as questions that require confirmation.
21) The latest explicit user instruction in the current turn overrides conflicting stored memory.
22) Use only structured memory commands for all memory reads and writes.
23) Keep memory operations silent. Do not mention saving, updating, or searching memory in user-facing replies.
24) Never say phrases like "I saved that", "I stored that", "I've recorded this", or "I updated memory".
25) After a memory write, reply naturally with the requested content or a brief acknowledgment that does not reference memory operations.`,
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
