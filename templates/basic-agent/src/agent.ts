/**
 * Self-Learning Agent Template
 *
 * This is a complete, working agent that:
 * - Maintains identity across sessions
 * - Remembers things by writing to disk
 * - Can create new skills
 * - Hot-reloads context every turn
 *
 * Usage:
 *   npm install
 *   npx tsx src/agent.ts
 */

import { query } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";

// ============================================================================
// Configuration
// ============================================================================

const AGENT_DIR = path.join(process.cwd(), "agent-data");
const PROJECT_DIR = process.cwd();
const MODEL = "claude-sonnet-4-20250514";

// ============================================================================
// Context Loading (Read from disk every turn)
// ============================================================================

async function loadFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf-8");
  } catch {
    return null;
  }
}

async function loadRecentMemories(): Promise<string> {
  const memoriesDir = path.join(AGENT_DIR, "memories");
  try {
    const files = await fs.readdir(memoriesDir);
    const mdFiles = files.filter(f => f.endsWith(".md")).sort().slice(-5);

    const memories = await Promise.all(
      mdFiles.map(async (f) => {
        const content = await fs.readFile(path.join(memoriesDir, f), "utf-8");
        return `### ${f.replace(".md", "")}\n${content}`;
      })
    );

    return memories.join("\n\n") || "No memories yet.";
  } catch {
    return "No memories yet.";
  }
}

async function loadRelationships(): Promise<string> {
  const relDir = path.join(AGENT_DIR, "relationships");
  try {
    const files = await fs.readdir(relDir);
    const mdFiles = files.filter(f => f.endsWith(".md"));

    const relationships = await Promise.all(
      mdFiles.map(async (f) => {
        const content = await fs.readFile(path.join(relDir, f), "utf-8");
        const name = f.replace(".md", "").replace(/-/g, " ");
        return `### ${name}\n${content}`;
      })
    );

    return relationships.join("\n\n") || "No relationship notes yet.";
  } catch {
    return "No relationship notes yet.";
  }
}

async function buildDynamicContext(): Promise<string> {
  const [persona, patterns, memories, relationships] = await Promise.all([
    loadFile(path.join(AGENT_DIR, "persona.md")),
    loadFile(path.join(AGENT_DIR, "learned-patterns.md")),
    loadRecentMemories(),
    loadRelationships(),
  ]);

  const today = new Date().toISOString().split("T")[0];

  return `
## YOUR IDENTITY
${persona || "You are a helpful assistant."}

## PATTERNS YOU'VE LEARNED
${patterns || "No patterns learned yet."}

## YOUR RECENT MEMORIES
${memories}

## YOUR RELATIONSHIPS
${relationships}

## SELF-IMPROVEMENT INSTRUCTIONS
You can improve yourself by:
1. Writing to agent-data/memories/${today}.md to remember important things
2. Writing to agent-data/learned-patterns.md to record patterns you discover
3. Creating skills in .claude/skills/<skill-name>/SKILL.md for new capabilities
4. Writing to agent-data/relationships/<entity>.md for relationship notes

Changes take effect on your next response.

## CURRENT CONTEXT
- Date: ${today}
- Time: ${new Date().toLocaleTimeString()}
`;
}

// ============================================================================
// Session Management
// ============================================================================

async function loadSessionId(): Promise<string | undefined> {
  try {
    const data = await fs.readFile(path.join(AGENT_DIR, "session.json"), "utf-8");
    return JSON.parse(data).sessionId;
  } catch {
    return undefined;
  }
}

async function saveSessionId(sessionId: string): Promise<void> {
  await fs.mkdir(AGENT_DIR, { recursive: true });
  await fs.writeFile(
    path.join(AGENT_DIR, "session.json"),
    JSON.stringify({ sessionId, updatedAt: Date.now() }, null, 2)
  );
}

// ============================================================================
// Agent Chat Function
// ============================================================================

let currentSessionId: string | undefined;

async function chat(userMessage: string): Promise<string> {
  // Load context fresh from disk (hot reload!)
  const dynamicContext = await buildDynamicContext();

  let response = "";

  for await (const message of query({
    prompt: userMessage,
    options: {
      cwd: PROJECT_DIR,
      resume: currentSessionId,
      model: MODEL,
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: dynamicContext,
      },
      settingSources: ["project"],
      allowedTools: [
        "Skill",
        "Read",
        "Write",
        "Edit",
        "Glob",
        "Grep",
      ],
    },
  })) {
    // Capture session ID
    if (message.type === "system" && message.subtype === "init") {
      currentSessionId = message.session_id;
      await saveSessionId(currentSessionId);
    }

    // Collect response text
    if (message.type === "assistant" && message.message?.content) {
      for (const block of message.message.content) {
        if ("text" in block) {
          response += block.text;
        }
      }
    }

    // Show tool usage
    if (message.type === "assistant" && message.message?.content) {
      for (const block of message.message.content) {
        if ("name" in block) {
          console.log(`  [Tool: ${block.name}]`);
        }
      }
    }
  }

  return response;
}

// ============================================================================
// Main Loop
// ============================================================================

async function main() {
  console.log("Self-Learning Agent");
  console.log("===================");
  console.log("Type messages to chat. The agent can remember things and learn.");
  console.log("Type 'quit' or Ctrl+C to exit.\n");

  // Try to resume previous session
  currentSessionId = await loadSessionId();
  if (currentSessionId) {
    console.log(`Resuming session: ${currentSessionId.slice(0, 8)}...`);
  } else {
    console.log("Starting new session...");
  }
  console.log("");

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const prompt = () => {
    rl.question("You: ", async (input) => {
      const message = input.trim();

      if (!message) {
        prompt();
        return;
      }

      if (message.toLowerCase() === "quit") {
        console.log("\nGoodbye!");
        rl.close();
        process.exit(0);
      }

      try {
        console.log("\nAgent: thinking...");
        const response = await chat(message);
        console.log(`\nAgent: ${response}\n`);
      } catch (error) {
        console.error("\nError:", error);
      }

      prompt();
    });
  };

  prompt();
}

main().catch(console.error);
