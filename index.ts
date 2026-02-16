import {
  ToolLoopAgent,
  tool,
  stepCountIs,
  gateway,
  type ModelMessage,
} from "ai";
import { Bash, InMemoryFs } from "just-bash";
import { z } from "zod";
import * as readline from "readline";
import { formatStreamPart } from "./stream-formatter";
import {
  persistFilesystem,
  loadPersistedFiles,
  DEFAULT_FILES,
} from "./memory-fs";
import { ConversationLog } from "./conversation-log";

// Initialize filesystem - either from persisted state or defaults
const persistedFiles = await loadPersistedFiles();
const fs = new InMemoryFs(persistedFiles ?? DEFAULT_FILES);

// Initialize conversation log for this session
const conversationLog = new ConversationLog();
await conversationLog.init();

// Load all past conversation logs into the virtual FS so the agent can search them
await conversationLog.syncToFs(fs);

// Track the latest user message for the onFinish callback
let latestUserMessage = "";

const bash = new Bash({
  fs,
  cwd: "/memory",
});

// Helper to get core memory content
async function getCoreMemory(): Promise<string> {
  const result = await fs.readFile("/memory/core.md");
  return result || "";
}

// Custom bash tool for memory operations
const bashTool = tool({
  description: `Execute bash commands in a sandboxed virtual filesystem.
Use this to store and retrieve memories. Available commands include:
- cat, ls, mkdir, rm, echo, grep, find, sed, etc.
- jq for JSON processing

Memory structure:
- /memory/core.md - Essential facts always loaded into context (edit directly)
- /memory/long-term/ - Searchable memories organized by topic

Examples:
- Update core memory: sed -i 's/- (no information yet)/- User is named Alex/' /memory/core.md
- Search long-term: grep -r "project" /memory/long-term/
- Append to log: echo "$(date): User mentioned they like hiking" >> /memory/long-term/conversations.log
- Create topic file: echo "# Cooking\\n- Prefers Italian food" > /memory/long-term/hobbies.md`,
  inputSchema: z.object({
    command: z.string().describe("The bash command to execute"),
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

// Create the memory agent with dynamic instructions via prepareCall
const memoryAgent = new ToolLoopAgent({
  model: "anthropic/claude-haiku-4.5",
  tools: { bash: bashTool },
  onFinish: async ({ text }) => {
    const now = new Date().toISOString();

    await conversationLog.append({
      role: "user",
      content: latestUserMessage,
      timestamp: now,
    });
    await conversationLog.append({
      role: "assistant",
      content: text,
      timestamp: now,
    });

    // Sync the updated log into the virtual FS
    await conversationLog.syncToFs(fs);
  },
  prepareCall: async ({ options, ...settings }) => {
    const coreMemory = await getCoreMemory();

    return {
      ...settings,
      instructions: `You are a helpful assistant with persistent memory. Today's date is ${new Date().toLocaleDateString()}.

## Core Memory (always loaded)
${coreMemory}

## Memory Management Instructions
You have three types of memory:

1. **Core Memory** (/memory/core.md)
   - Contains essential, always-relevant information
   - Loaded into every conversation
   - Update this for fundamental facts: user's name, key preferences, important context
   - Keep it concise - only truly essential information

2. **Long-term Memory** (/memory/long-term/)
   - Searchable archive of detailed information
   - Use grep to search when you need specific information
   - Organize by topic: conversations.log, facts.md, preferences.md, projects.md, etc.
   - Good for: conversation summaries, detailed notes, project specifics

3. **Conversation Log** (/memory/conversations/)
   - Full log of all past conversations stored as JSONL files (one file per session)
   - Each line is a JSON object with { role, content, timestamp }
   - Files are named by session start time (e.g. 2026-02-16T14-30-00-000Z.jsonl)
   - Automatically updated after each conversation turn
   - Search across all sessions: grep -r "keyword" /memory/conversations/
   - Use jq for structured queries: cat /memory/conversations/*.jsonl | jq -c 'select(.content | test("keyword"))'

When the user shares information:
- Essential facts (name, core preferences) -> update core.md
- Detailed information -> add to appropriate file in long-term/

When asked about past information:
- Core memory is already loaded above
- Search long-term memory with: grep -r "keyword" /memory/long-term/
- Search conversation history with: grep -r "keyword" /memory/conversations/

When the user asks about previous conversations or past interactions:
- Always search /memory/conversations/ to find relevant past exchanges
- You can list all sessions with: ls /memory/conversations/
- You can read a full session with: cat /memory/conversations/<filename>
- You can search across all sessions with: grep -r "keyword" /memory/conversations/
- Use this to recall what was discussed, what the user asked, and what you responded`,
    };
  },
});

// Conversation history
const messages: ModelMessage[] = [];

async function chat(userMessage: string) {
  latestUserMessage = userMessage;
  messages.push({ role: "user", content: userMessage });

  const stream = await memoryAgent.stream({ messages });

  let fullText = "";

  for await (const part of stream.fullStream) {
    const formatted = formatStreamPart(part);
    process.stdout.write(formatted);
    if (part.type === "text-delta") {
      fullText += part.text;
    }
  }

  messages.push({ role: "assistant", content: fullText });
  console.log("\n");

  // Persist memory state after each interaction
  await persistFilesystem(fs);
}

async function main() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  // Save on Ctrl+C
  process.on("SIGINT", async () => {
    console.log("\nSaving memory...");
    await persistFilesystem(fs);
    process.exit(0);
  });

  console.log("Memory Agent (type 'exit' to quit)\n");

  const prompt = () => {
    rl.question("\x1b[36mYou:\x1b[0m ", async (input) => {
      const trimmed = input.trim();
      if (trimmed.toLowerCase() === "exit") {
        await persistFilesystem(fs);
        rl.close();
        return;
      }

      if (!trimmed) {
        prompt();
        return;
      }

      try {
        process.stdout.write("\x1b[33mAssistant:\x1b[0m ");
        await chat(trimmed);
      } catch (error) {
        console.error("Error:", error);
      }

      prompt();
    });
  };

  prompt();
}

main();
