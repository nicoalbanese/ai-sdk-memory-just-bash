import { appendFile, mkdir, readdir, readFile } from "fs/promises";
import type { InMemoryFs } from "just-bash";

const LOG_DIR = "./conversations";

function generateSessionFilename(): string {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  return `${ts}.jsonl`;
}

interface ConversationEntry {
  role: "user" | "assistant";
  content: string;
  timestamp: string;
}

export class ConversationLog {
  private logFile: string;

  constructor() {
    const filename = generateSessionFilename();
    this.logFile = `${LOG_DIR}/${filename}`;
  }

  async init(): Promise<void> {
    await mkdir(LOG_DIR, { recursive: true });
  }

  async append(entry: ConversationEntry): Promise<void> {
    await appendFile(this.logFile, JSON.stringify(entry) + "\n");
  }

  async syncToFs(fs: InMemoryFs): Promise<void> {
    // Sync all conversation files into the virtual FS
    let files: string[];
    try {
      files = await readdir(LOG_DIR);
    } catch {
      return;
    }

    for (const file of files) {
      if (!file.endsWith(".jsonl")) continue;
      const content = await readFile(`${LOG_DIR}/${file}`, "utf-8");
      await fs.writeFile(`/memory/conversations/${file}`, content);
    }
  }
}
