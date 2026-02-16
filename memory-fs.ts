import { access, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const INSTANCES_ROOT = "persisted-instances";

const DEFAULT_CORE_MEMORY = `# Core Memory
- Keep this short.
- Put stable user facts here.
`;

const DEFAULT_NOTES = `# Notes
Use this file for detailed memories and timestamped notes.
`;

const DEFAULT_CONVERSATIONS = "";

function parseInstanceId(input: string | undefined): string {
  const value = (input ?? "default").trim();
  const valid = /^[a-z0-9][a-z0-9-_]{0,63}$/;
  if (!valid.test(value)) {
    throw new Error(
      "Invalid instance id. Use lowercase letters, numbers, hyphen, and underscore."
    );
  }
  return value;
}

async function ensureFile(path: string, content: string): Promise<void> {
  try {
    await access(path);
  } catch {
    await writeFile(path, content, "utf8");
  }
}

export interface InstanceFilesystem {
  instanceId: string;
  rootDir: string;
}

export function getInstanceIdFromArgv(arg: string | undefined): string {
  return parseInstanceId(arg);
}

export async function ensureInstanceFilesystem(
  rawInstanceId: string
): Promise<InstanceFilesystem> {
  const instanceId = parseInstanceId(rawInstanceId);
  const rootDir = resolve(process.cwd(), INSTANCES_ROOT, instanceId);
  const memoryDir = join(rootDir, "memory");
  const workspaceDir = join(rootDir, "workspace");

  await mkdir(memoryDir, { recursive: true });
  await mkdir(workspaceDir, { recursive: true });

  await ensureFile(join(memoryDir, "core.md"), DEFAULT_CORE_MEMORY);
  await ensureFile(join(memoryDir, "notes.md"), DEFAULT_NOTES);
  await ensureFile(
    join(memoryDir, "conversations.jsonl"),
    DEFAULT_CONVERSATIONS
  );

  return { instanceId, rootDir };
}
