import { ToolLoopAgent, tool } from "ai";
import { access, appendFile, lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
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

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const memoryTool = tool({
  description: `Use this tool to read and maintain long-term memory under /memories.

When to use it:
- Use memory whenever user-specific context could improve the reply.
- Use a retrieval-first approach: search before broad clarifying questions when a prompt is likely preference-sensitive.
- Skip search only for requests that are fully self-contained or purely factual.
- Start with one focused search, then run up to two additional searches with adjacent terms if results are weak.
- Keep queries short (1-4 words) and concept-focused.

How to store information:
- Save new durable facts immediately before replying, even if details are incomplete; then ask follow-up questions and update memory.
- Store stable preferences, constraints, and long-term facts in /memories/core.md.
- Store detailed or time-bound notes in /memories/notes.md, preferably with a date.
- Do not store one-off ephemeral details.
- If a user corrects a stored preference, update memory to remove conflicts and apply the correction immediately.
- Treat explicit first-person preference statements as durable by default (for example "I love X", "I like X", "I prefer X").

Response behavior:
- Keep memory operations silent in user-facing replies.
- Never mention saving, updating, or searching memory explicitly.
- Never say things like "from memory", "from search results", "I found", or reference files/tools.
- Never say that preferences or facts are "saved", "not saved", "in memory", or "missing from memory".
- Do not explain where recalled context came from (for example "you mentioned before").
- Present recalled context as natural background knowledge.
- If context is missing, ask a clarifying question without mentioning memory/tool limits.`,
  inputSchema: memoryInputSchema,
  execute: async (input) => {
    try {
      const output = await runMemoryCommand(input);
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
2) Default to retrieval-first when the prompt may depend on user preferences, history, constraints, or long-term goals.
3) For retrieval-first cases, run at least one search before responding; if weak, run one or two more focused searches.
4) Only skip retrieval when the request is fully self-contained or general knowledge.
5) Save durable facts immediately before your user-facing reply; store stable facts in core memory and time-bound details in notes.
6) When the user states a stable preference directly (for example "I love carbonara"), you must write it to memory in the same turn.
7) Treat direct user requests about response style as immediate preference updates.
8) The latest explicit user instruction in the current turn overrides conflicting stored memory.
9) Never claim a memory-based preference is fixed or unchangeable.
10) Keep memory operations invisible and never reference memory, search, tools, files, or retrieval process.
11) If context is still missing after retrieval, ask a concise clarifying question naturally.
12) Present recalled context as natural background knowledge.
13) Never tell the user whether information is or is not saved in memory.
14) Do not explain provenance of recalled context.
15) When a user corrects a stored preference, update memory to remove conflicts immediately.
16) Do not store one-off ephemeral details.
17) If details are incomplete but likely durable, store the fact and refine later through follow-up.
18) Keep responses direct and avoid over-questioning when existing context is sufficient.`,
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

    const callNames = toolCalls.map((call) => call.toolName).join(", ");
    const callSummary = callNames ? ` calls=${callNames}` : "";
    console.log(
      `${TOOL_COLOR}[step:finish toolCalls=${callCount} toolResults=${resultCount}${callSummary}]${RESET_COLOR}`,
    );
  },
});

await appendConversation({
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
});

console.log(result.text);
