import { type CommandNode, parse, type ScriptNode, type WordNode } from "just-bash";

const approvedCommands = new Set([
  "cat",
  "echo",
  "grep",
  "jq",
  "ls",
  "mkdir",
  "perl",
  "sed",
  "tail",
]);

function extractLiteralWord(word: WordNode | null): string | null {
  if (!word || word.parts.length !== 1) {
    return null;
  }

  const [part] = word.parts;
  if (!part || part.type !== "Literal") {
    return null;
  }

  return part.value;
}

function collectCommandNames(script: ScriptNode): string[] {
  const names = new Set<string>();

  const visitCommand = (command: CommandNode): void => {
    switch (command.type) {
      case "SimpleCommand": {
        const name = extractLiteralWord(command.name);
        if (name) {
          names.add(name);
        }
        break;
      }
      case "If": {
        for (const clause of command.clauses) {
          for (const statement of clause.condition) {
            visitStatement(statement);
          }
          for (const statement of clause.body) {
            visitStatement(statement);
          }
        }
        if (command.elseBody) {
          for (const statement of command.elseBody) {
            visitStatement(statement);
          }
        }
        break;
      }
      case "For":
      case "CStyleFor":
      case "While":
      case "Until":
      case "Subshell":
      case "Group": {
        for (const statement of command.body) {
          visitStatement(statement);
        }
        break;
      }
      case "Case": {
        for (const item of command.items) {
          for (const statement of item.body) {
            visitStatement(statement);
          }
        }
        break;
      }
      case "FunctionDef": {
        visitCommand(command.body);
        break;
      }
      case "ArithmeticCommand":
      case "ConditionalCommand": {
        break;
      }
      default: {
        break;
      }
    }
  };

  const visitStatement = (statement: ScriptNode["statements"][number]): void => {
    for (const pipeline of statement.pipelines) {
      for (const command of pipeline.commands) {
        visitCommand(command);
      }
    }
  };

  for (const statement of script.statements) {
    visitStatement(statement);
  }

  return [...names].sort();
}

export function findUnapprovedCommand(commandLine: string): string | null {
  let script: ScriptNode;

  try {
    script = parse(commandLine);
  } catch {
    return null;
  }

  const commandNames = collectCommandNames(script);
  return commandNames.find((name) => !approvedCommands.has(name)) ?? null;
}
