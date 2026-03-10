import { generateText, ToolLoopAgent } from "ai";
import {
  access,
  appendFile,
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";

const MEMORY_DIR = ".memory-om";
const MEMORY_ROOT = resolve(process.cwd(), MEMORY_DIR);
const OBSERVATIONS_PATH = join(MEMORY_ROOT, "observations.md");
const RAW_MESSAGES_PATH = join(MEMORY_ROOT, "raw-messages.jsonl");

const RAW_TOKEN_THRESHOLD = 1_000;
const OBSERVATION_TOKEN_THRESHOLD = 2_000;

const TOOL_COLOR = "\x1b[90m";
const RESET_COLOR = "\x1b[0m";

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

async function ensureFile(path: string, content: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await writeFile(path, content, "utf8");
  }
}

async function ensureMemoryFilesystem(): Promise<void> {
  await mkdir(MEMORY_ROOT, { recursive: true });
  await ensureFile(OBSERVATIONS_PATH, "");
  await ensureFile(RAW_MESSAGES_PATH, "");
}

function parsePrompt(argv: string[]): string {
  const prompt = argv.join(" ").trim();
  if (!prompt) {
    throw new Error("Missing prompt. Usage: bun run src/observational/index.ts <prompt>");
  }
  return prompt;
}

type Message = { role: "user" | "assistant"; content: string; timestamp: string };

async function readRawMessages(): Promise<Message[]> {
  const content = await readFile(RAW_MESSAGES_PATH, "utf8");
  if (!content.trim()) return [];
  return content
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Message);
}

async function readObservations(): Promise<string> {
  return await readFile(OBSERVATIONS_PATH, "utf8");
}

async function appendRawMessage(entry: Message): Promise<void> {
  await appendFile(RAW_MESSAGES_PATH, `${JSON.stringify(entry)}\n`, "utf8");
}

function messagesToAIMessages(messages: Message[]): Array<{ role: "user" | "assistant"; content: string }> {
  return messages.map(({ role, content }) => ({ role, content }));
}

async function runObserver(rawMessages: Message[]): Promise<void> {
  console.log(`${TOOL_COLOR}[observer: compressing ${rawMessages.length} messages into observations]${RESET_COLOR}`);

  const existingObservations = await readObservations();
  const conversationText = rawMessages
    .map((m) => `[${m.timestamp}] ${m.role}: ${m.content}`)
    .join("\n");

  const { text } = await generateText({
    model: "anthropic/claude-haiku-4.5",
    prompt: `You are an observer agent. Your job is to compress conversation messages into concise, prioritized observations.

Existing observations:
${existingObservations || "(none)"}

New conversation messages to compress:
${conversationText}

Write new observations in this format:
- Group by date
- Each observation gets a priority emoji: 🔴 (important), 🟡 (maybe important), 🟢 (info only)
- Include timestamp and a concise summary
- Indent related sub-observations

Example format:
Date: 2026-02-17
- 🔴 14:10 User building Next.js app with Supabase auth, due Feb 22nd (5 days)
  - 🟡 14:12 App uses server components with client-side hydration
- 🟢 14:20 User prefers TypeScript

Output ONLY the new observations to append (not the existing ones). If there are no meaningful observations, output nothing.`,
  });

  if (text.trim()) {
    const separator = existingObservations.trim() ? "\n\n" : "";
    await appendFile(OBSERVATIONS_PATH, `${separator}${text.trim()}\n`, "utf8");
  }

  await writeFile(RAW_MESSAGES_PATH, "", "utf8");
  console.log(`${TOOL_COLOR}[observer: done, raw messages cleared]${RESET_COLOR}`);
}

async function runReflector(): Promise<void> {
  const observations = await readObservations();
  console.log(`${TOOL_COLOR}[reflector: pruning observations (~${estimateTokens(observations)} tokens)]${RESET_COLOR}`);

  const { text } = await generateText({
    model: "anthropic/claude-haiku-4.5",
    prompt: `You are a reflector agent. Your job is to consolidate and prune observations to keep them concise and relevant.

Current observations:
${observations}

Rules:
- Remove outdated or superseded observations
- Merge duplicate or related observations
- Keep the same format (date groups, priority emojis, timestamps)
- Prioritize 🔴 items, consolidate 🟢 items aggressively
- Remove observations that are no longer relevant
- Target roughly half the current size

Output the pruned observations. Maintain the same format.`,
  });

  await writeFile(OBSERVATIONS_PATH, text.trim() ? `${text.trim()}\n` : "", "utf8");
  console.log(`${TOOL_COLOR}[reflector: done, observations consolidated]${RESET_COLOR}`);
}

async function runMemoryPipeline(
  userMessage: Message,
  assistantMessage: Message,
): Promise<void> {
  await appendRawMessage(userMessage);
  await appendRawMessage(assistantMessage);

  const rawMessages = await readRawMessages();
  const rawText = rawMessages.map((m) => JSON.stringify(m)).join("\n");
  const rawTokens = estimateTokens(rawText);

  if (rawTokens > RAW_TOKEN_THRESHOLD) {
    await runObserver(rawMessages);
  }

  const observations = await readObservations();
  const observationTokens = estimateTokens(observations);

  if (observationTokens > OBSERVATION_TOKEN_THRESHOLD) {
    await runReflector();
  }
}

await ensureMemoryFilesystem();

const prompt = parsePrompt(process.argv.slice(2));
const today = new Date().toISOString().slice(0, 10);

const agent = new ToolLoopAgent({
  model: "anthropic/claude-haiku-4.5",
  tools: {},
  prepareCall: async (settings) => {
    const observations = await readObservations();
    const observationsBlock = observations.trim()
      ? `\n\nObservations from previous conversations:\n${observations}`
      : "";

    return {
      ...settings,
      instructions: `Today's date is ${today}.${observationsBlock}

You are a helpful assistant with observational memory. Your memory is managed automatically — you don't need to do anything special to remember things. Just have a natural conversation.

If observations are available above, use them to provide personalized responses. Reference what you know naturally without explicitly saying "according to my observations".`,
    };
  },
});

const rawMessages = await readRawMessages();
const previousMessages = messagesToAIMessages(rawMessages);

const userMessage: Message = {
  role: "user",
  content: prompt,
  timestamp: new Date().toISOString(),
};

const allMessages = [
  ...previousMessages,
  { role: "user" as const, content: prompt },
];

const result = await agent.generate({
  messages: allMessages,
});

const assistantMessage: Message = {
  role: "assistant",
  content: result.text,
  timestamp: new Date().toISOString(),
};

await runMemoryPipeline(userMessage, assistantMessage);

console.log(result.text);
