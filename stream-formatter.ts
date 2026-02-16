type ToolCallInput = { command: string };
type ToolResultOutput = {
  stdout: string;
  stderr: string;
  exitCode: number;
};

type StreamPart =
  | { type: "text-delta"; text: string }
  | { type: "tool-call"; input: unknown }
  | { type: "tool-result"; output: unknown }
  | { type: string };

export function formatStreamPart(part: StreamPart): string {
  switch (part.type) {
    case "text-delta":
      return part.text;
    case "tool-call":
      const input = part.input as ToolCallInput;
      return `\n\x1b[90m$ ${input.command}\x1b[0m\n`;
    case "tool-result":
      const output = part.output as ToolResultOutput;
      let result = "";
      if (output?.stdout) result += `\x1b[90m${output.stdout}\x1b[0m`;
      if (output?.stderr) result += `\x1b[91m${output.stderr}\x1b[0m`;
      return result;
    default:
      return "";
  }
}
