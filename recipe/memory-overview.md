---
title: Memory
description: Learn how to add persistent memory to your agent using provider-defined tools, memory providers, or a custom tool.
---

# Memory

Memory lets an agent save information and recall it later. Without memory, every conversation starts from zero. With memory, an agent builds context over time, recalls previous interactions, and adapts to the user.

## Three Approaches

There are three ways to add memory to an agent with the AI SDK, each with different tradeoffs:

| Approach                                          | Effort | Flexibility | Provider Lock-in |
| ------------------------------------------------- | ------ | ----------- | ---------------- |
| [Provider-Defined Tools](#provider-defined-tools) | Low    | Medium      | Yes              |
| [Memory Providers](#memory-providers)             | Low    | Low         | Yes              |
| [Custom Tool](#custom-tool)                       | High   | High        | No               |

## Provider-Defined Tools

Some model providers ship their own memory tools. The provider defines the protocol (what commands the model sends, how they are structured), and you implement the storage backend. The model knows how to use the tool well because it was trained for it.

### Anthropic Memory Tool

The [Anthropic Memory Tool](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool) gives Claude a structured interface for managing a `/memories` directory. Claude automatically reads its memory before starting tasks, creates and updates files as it works, and references them in future conversations.

```ts
import { anthropic } from "@ai-sdk/anthropic";
import { ToolLoopAgent } from "ai";

const memory = anthropic.tools.memory_20250818({
  execute: async (action) => {
    // `action` contains `command`, `path`, and other fields
    // depending on the command (view, create, str_replace,
    // insert, delete, rename).
    // Implement your storage backend here.
    // Return the result as a string.
  },
});

const agent = new ToolLoopAgent({
  model: "anthropic/claude-haiku-4.5",
  tools: { memory },
});

const result = await agent.generate({
  prompt: "Remember that my favorite editor is Neovim",
});
```

The tool receives structured commands (`view`, `create`, `str_replace`, `insert`, `delete`, `rename`), each with a `path` scoped to `/memories`. Your `execute` function maps these to your storage backend -- the filesystem, a database, or any other persistence layer.

**Supported models**: Claude Opus 4.6, Opus 4.5, Opus 4.1, Opus 4, Sonnet 4.5, Sonnet 4, Haiku 4.5.

**When to use this**: you want memory with minimal implementation effort and are already using Anthropic models. The tradeoff is provider lock-in -- this tool only works with Claude.

## Memory Providers

Another approach is to use a provider that has memory built in. These community providers wrap an external memory service and expose it through the AI SDK's standard `generateText` / `streamText` interface. Memory storage, retrieval, and injection happen transparently -- you do not define any tools yourself.

### Letta

[Letta](https://letta.com) provides agents with persistent long-term memory. You create an agent on Letta's platform (cloud or self-hosted), configure its memory there, and use the AI SDK provider to interact with it. Memory management (core memory, archival memory, recall) is handled by Letta's agent runtime.

```ts
import { lettaCloud } from "@letta-ai/vercel-ai-sdk-provider";
import { generateText } from "ai";

const result = await generateText({
  model: lettaCloud(),
  providerOptions: {
    letta: {
      agent: { id: "your-agent-id" },
    },
  },
  prompt: "Remember that my favorite editor is Neovim",
});
```

You can also use Letta's built-in memory tools alongside custom tools:

```ts
import { streamText } from "ai";

const result = streamText({
  model: lettaCloud(),
  tools: {
    core_memory_append: lettaCloud.tool("core_memory_append"),
    memory_insert: lettaCloud.tool("memory_insert"),
    memory_replace: lettaCloud.tool("memory_replace"),
  },
  providerOptions: {
    letta: {
      agent: { id: "your-agent-id" },
    },
  },
  prompt: "What do you remember about me?",
});
```

```bash
bun add @letta-ai/vercel-ai-sdk-provider
```

See the [Letta provider documentation](https://ai-sdk.dev/providers/community-providers/letta) for full setup and configuration.

### Mem0

[Mem0](https://mem0.ai) adds a memory layer on top of any supported LLM provider. It automatically extracts memories from conversations, stores them, and retrieves relevant ones for future prompts.

```ts
import { createMem0 } from "@mem0/vercel-ai-provider";
import { generateText } from "ai";

const mem0 = createMem0({
  provider: "openai",
  mem0ApiKey: process.env.MEM0_API_KEY,
  apiKey: process.env.OPENAI_API_KEY,
});

const { text } = await generateText({
  model: mem0("gpt-4.1", { user_id: "user-123" }),
  prompt: "Remember that my favorite editor is Neovim",
});
```

Mem0 works across multiple LLM providers (OpenAI, Anthropic, Google, Groq, Cohere). You can also manage memories explicitly:

```ts
import { addMemories, retrieveMemories } from "@mem0/vercel-ai-provider";

await addMemories(messages, { user_id: "user-123" });
const context = await retrieveMemories(prompt, { user_id: "user-123" });
```

```bash
bun add @mem0/vercel-ai-provider
```

See the [Mem0 provider documentation](https://ai-sdk.dev/providers/community-providers/mem0) for full setup and configuration.

### When to use memory providers

These providers are a good fit when you want memory without building any storage infrastructure. The tradeoff is that memory behavior is controlled by the provider -- you have less visibility into what gets stored and how it is retrieved. You also take on a dependency on an external service.

## Custom Tool

The most flexible approach is to build your own memory tool from scratch. You control the storage format, the interface, and the retrieval logic. This requires the most upfront work but gives you full ownership of how memory works -- no provider lock-in, no external dependencies.

There are two common patterns:

- **Structured actions**: define explicit operations (`view`, `create`, `update`, `search`) and handle structured input yourself. Safe by design since you control every operation.
- **Bash-backed**: give the model a sandboxed bash environment to compose shell commands (`cat`, `grep`, `sed`, `echo`) for flexible memory access. More powerful but requires command validation for safety.

For a full walkthrough of implementing a custom memory tool with a bash-backed interface, AST-based command validation, and filesystem persistence, see the **[Build a Custom Memory Tool](/recipes/memory)** recipe.
