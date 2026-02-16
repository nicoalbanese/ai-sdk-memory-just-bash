import { ToolLoopAgent, tool, type ModelMessage } from "ai";
import { Bash, ReadWriteFs } from "just-bash";
import { z } from "zod";
import * as readline from "node:readline";
import { appendFile, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import {
  ensureInstanceFilesystem,
  getInstanceIdFromArgv,
} from "./memory-fs";

const instanceId = getInstanceIdFromArgv(process.argv[2]);
const instanceFs = await ensureInstanceFilesystem(instanceId);

const fs = new ReadWriteFs({ root: instanceFs.rootDir });
const bash = new Bash({ fs, cwd: "/workspace" });
const conversationsPath = join(instanceFs.rootDir, "memory", "conversations.jsonl");
const today = new Date().toISOString().slice(0, 10);
const displayRoot = `./${relative(process.cwd(), instanceFs.rootDir)}`;
const assistantColor = "\x1b[32m";
const toolColor = "\x1b[90m";
const resetColor = "\x1b[0m";

function formatToolCallPreview(input: unknown): string {
  if (typeof input !== "object" || input === null) {
    return "";
  }

  if (!("command" in input)) {
    return "";
  }

  const command = input.command;
  if (typeof command !== "string") {
    return "";
  }

  const normalized = command.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return "";
  }

  const limit = 48;
  if (normalized.length <= limit) {
    return normalized;
  }

  return `${normalized.slice(0, limit)}...`;
}

interface ConversationEntry {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

async function appendConversation(entry: ConversationEntry): Promise<void> {
  await appendFile(conversationsPath, `${JSON.stringify(entry)}\n`, "utf8");
}

async function readCoreMemory(): Promise<string> {
  const corePath = join(instanceFs.rootDir, "memory", "core.md");
  try {
    return await readFile(corePath, "utf8");
  } catch {
    return "";
  }
}

const memoryTool = tool({
  description: `Run bash commands to manage memory files.

Inside the tool, use virtual paths:
- /memory/core.md for key facts that should be reused later
- /memory/notes.md for detailed notes
- /memory/conversations.jsonl for full turn history
- /workspace for scratch files and experiments

Rules:
- Store durable memories in /memory
- Keep /memory/core.md short and focused
- Prefer append-friendly notes in /memory/notes.md for details
- Store full conversation turns in /memory/conversations.jsonl
- Use grep, cat, ls, mkdir, and echo to read and write memory

Examples:
- cat /memory/core.md
- echo "- User prefers concise answers" >> /memory/core.md
- grep -n "project" /memory/notes.md
- echo "2026-02-16: user started a Rust CLI" >> /memory/notes.md
- grep -n "budget" /memory/conversations.jsonl
- tail -n 40 /memory/conversations.jsonl | jq -c '.role + ": " + .content'`,
  inputSchema: z.object({
    command: z.string().describe("The bash command to execute."),
  }),
  execute: async ({ command }) => {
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

const messages: ModelMessage[] = [];

async function chat(userMessage: string): Promise<string> {
  messages.push({ role: "user", content: userMessage });
  await appendConversation({
    role: "user",
    content: userMessage,
    timestamp: new Date().toISOString(),
  });

  const stream = await memoryAgent.stream({ messages });
  let responseText = "";

  process.stdout.write(`${assistantColor}Assistant:${resetColor} `);

  for await (const part of stream.fullStream) {
    if (part.type === "tool-call") {
      const preview = formatToolCallPreview(part.input);
      if (preview) {
        process.stdout.write(
          `\n${toolColor}[${part.toolName}: ${preview}]${resetColor}\n`
        );
      } else {
        process.stdout.write(`\n${toolColor}[${part.toolName}]${resetColor}\n`);
      }
      continue;
    }

    if (part.type === "text-delta") {
      responseText += part.text;
      process.stdout.write(part.text);
    }
  }

  process.stdout.write("\n\n");

  messages.push({ role: "assistant", content: responseText });
  await appendConversation({
    role: "assistant",
    content: responseText,
    timestamp: new Date().toISOString(),
  });

  return responseText;
}

async function main(): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  console.log(`Memory Agent`);
  console.log(`Instance: ${instanceId}`);
  console.log(`Root: ${displayRoot}`);
  console.log(`Type 'exit' to quit.\n`);

  const prompt = (): void => {
    rl.question("You: ", async (input) => {
      const trimmed = input.trim();

      if (trimmed.toLowerCase() === "exit") {
        rl.close();
        return;
      }

      if (!trimmed) {
        prompt();
        return;
      }

      try {
        await chat(trimmed);
      } catch (error) {
        console.error("Error:", error);
      }

      prompt();
    });
  };

  prompt();
}

await main();
