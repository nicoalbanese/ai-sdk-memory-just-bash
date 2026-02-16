import { InMemoryFs, type InitialFiles } from "just-bash";

const STATE_FILE = "./memory-state.json";

export const DEFAULT_FILES: InitialFiles = {
  "/memory/core.md": `# Core Memory
This file contains essential information that is always loaded into context.
Add fundamental facts about the user here.

## User Identity
- Name is Nico

## Key Preferences
- (no information yet)

## Important Context
- (no information yet)
`,
  "/memory/long-term/README.md": `# Long-term Memory
Store searchable memories here organized by topic.
Use grep to search across files when relevant information is needed.

Suggested organization:
- conversations.log - Timestamped conversation summaries
- facts.md - Factual information learned over time
- preferences.md - Detailed preferences and settings
- projects.md - Information about user's projects
`,
};

interface PersistedFile {
  content: string; // base64
  mode?: number;
  mtime?: string;
}

type PersistedData = Record<string, PersistedFile>;

export async function persistFilesystem(fs: InMemoryFs): Promise<void> {
  const data: PersistedData = {};
  for (const path of fs.getAllPaths()) {
    if (!path.startsWith("/memory/")) continue;
    const stat = await fs.lstat(path);
    if (stat.isFile) {
      data[path] = {
        content: Buffer.from(await fs.readFileBuffer(path)).toString("base64"),
        mode: stat.mode,
        mtime: stat.mtime.toISOString(),
      };
    }
  }
  await Bun.write(STATE_FILE, JSON.stringify(data, null, 2));
}

export async function loadPersistedFiles(): Promise<InitialFiles | null> {
  const file = Bun.file(STATE_FILE);
  if (await file.exists()) {
    const data: PersistedData = await file.json();
    const initialFiles: InitialFiles = {};
    for (const [path, entry] of Object.entries(data)) {
      if (!entry.content) continue;
      initialFiles[path] = {
        content: new Uint8Array(Buffer.from(entry.content, "base64")),
        mode: entry.mode,
        mtime: entry.mtime ? new Date(entry.mtime) : undefined,
      };
    }
    return initialFiles;
  }
  return null;
}
