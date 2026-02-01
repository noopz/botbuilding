# Self-Learning Agents with Claude Agent SDK

This guide documents patterns for building agents that learn and improve over time using the Claude Agent SDK (`@anthropic-ai/claude-agent-sdk`). These patterns work for any domain - customer service bots, coding assistants, game NPCs, research agents, etc.

## Installation

```bash
npm install @anthropic-ai/claude-agent-sdk
```

**Prerequisites:**
- Claude Code CLI installed (`curl -fsSL https://claude.ai/install.sh | bash`)
- Run `claude` once to authenticate
- Node.js 18+

---

## Table of Contents

1. [Core Concepts](#core-concepts)
2. [Pattern 1: Dynamic Context Injection](#pattern-1-dynamic-context-injection)
3. [Pattern 2: MCP Servers for Dynamic Tools](#pattern-2-mcp-servers-for-dynamic-tools)
4. [Pattern 3: Filesystem Skills](#pattern-3-filesystem-skills)
5. [Pattern 4: Memory and Learning](#pattern-4-memory-and-learning)
6. [Pattern 5: Session Management](#pattern-5-session-management)
7. [Pattern 6: Plugins vs SDK - Critical Distinction](#pattern-6-plugins-vs-sdk---critical-distinction)
8. [Complete Architecture](#complete-architecture)
9. [Reference Implementation](#reference-implementation)

---

## Core Concepts

### The Agent SDK Model

The Claude Agent SDK calls the `claude` CLI binary. Each `query()` call can:

- **Resume a session** - Continue an existing conversation
- **Append to system prompt** - Inject dynamic context
- **Register MCP servers** - Add custom tools programmatically
- **Load filesystem skills** - Via `settingSources`
- **Load plugins** - Via `plugins` option

### Self-Learning Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    SELF-LEARNING AGENT                          │
├─────────────────────────────────────────────────────────────────┤
│                                                                 │
│  ┌─────────────┐     ┌─────────────┐     ┌─────────────┐       │
│  │ Identity    │     │ Memory      │     │ Skills      │       │
│  │ (persona.md)│     │ (memories/) │     │ (.claude/)  │       │
│  └──────┬──────┘     └──────┬──────┘     └──────┬──────┘       │
│         │                   │                   │               │
│         │ read              │ read              │ via           │
│         │ each turn         │ each turn         │ settingSources│
│         ▼                   ▼                   ▼               │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    query() call                          │   │
│  │                                                          │   │
│  │  systemPrompt: {                                        │   │
│  │    type: "preset",                                      │   │
│  │    preset: "claude_code",                               │   │
│  │    append: buildDynamicContext()  ← HOT RELOAD HERE    │   │
│  │  }                                                      │   │
│  │                                                          │   │
│  │  mcpServers: { ... }  ← DYNAMIC TOOLS HERE              │   │
│  │                                                          │   │
│  └─────────────────────────────────────────────────────────┘   │
│         │                                                       │
│         │ agent can write                                       │
│         ▼                                                       │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │  Agent writes to:                                        │   │
│  │  - memories/2024-01-31.md (new learnings)               │   │
│  │  - .claude/skills/new-skill/SKILL.md (new capabilities) │   │
│  │  - persona.md (personality updates)                      │   │
│  └─────────────────────────────────────────────────────────┘   │
│                                                                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Pattern 1: Dynamic Context Injection

The `append` option in `systemPrompt` is your hot-reload mechanism. Load context fresh from disk on every query.

### Implementation

```typescript
import { query } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";

interface AgentContext {
  persona: string;
  memories: string[];
  learnedPatterns: string[];
  currentMood?: string;
}

async function loadAgentContext(agentDir: string): Promise<AgentContext> {
  // Always read from disk - this enables hot reload
  const persona = await fs.readFile(`${agentDir}/persona.md`, "utf-8")
    .catch(() => "You are a helpful assistant.");

  const memoriesDir = `${agentDir}/memories`;
  const memoryFiles = await fs.readdir(memoriesDir).catch(() => []);
  const memories = await Promise.all(
    memoryFiles.slice(-5).map(f =>
      fs.readFile(`${memoriesDir}/${f}`, "utf-8")
    )
  );

  const patterns = await fs.readFile(`${agentDir}/learned-patterns.md`, "utf-8")
    .catch(() => "");

  return {
    persona,
    memories,
    learnedPatterns: patterns.split("\n").filter(Boolean),
  };
}

function buildSystemPromptAppend(context: AgentContext): string {
  return `
## YOUR IDENTITY (never forget this)
${context.persona}

## YOUR RECENT MEMORIES
${context.memories.map((m, i) => `### Memory ${i + 1}\n${m}`).join("\n\n")}

## PATTERNS YOU'VE LEARNED
${context.learnedPatterns.map(p => `- ${p}`).join("\n")}

## IMPORTANT
- You can update your memories by writing to the memories/ directory
- You can update your learned patterns by editing learned-patterns.md
- Your changes will take effect on the next turn
`;
}

async function chat(
  sessionId: string | undefined,
  userMessage: string,
  agentDir: string
): Promise<{ response: string; newSessionId: string }> {

  // Load context fresh every turn (hot reload!)
  const context = await loadAgentContext(agentDir);
  const appendPrompt = buildSystemPromptAppend(context);

  let response = "";
  let newSessionId = sessionId;

  for await (const message of query({
    prompt: userMessage,
    options: {
      resume: sessionId,  // Continue session if exists
      systemPrompt: {
        type: "preset",
        preset: "claude_code",
        append: appendPrompt,  // Injected fresh each turn
      },
      allowedTools: ["Read", "Write", "Edit"],
    },
  })) {
    if (message.type === "system" && message.subtype === "init") {
      newSessionId = message.session_id;
    }
    if (message.type === "assistant" && message.message?.content) {
      for (const block of message.message.content) {
        if (block.type === "text") {
          response += block.text;
        }
      }
    }
  }

  return { response, newSessionId: newSessionId! };
}
```

### Key Points

1. **Read from disk every turn** - Not from memory cache
2. **`append` is evaluated per query** - Changes take effect immediately
3. **Agent can write to these files** - Self-modification works
4. **No restart needed** - Next query sees updates

---

## Pattern 2: MCP Servers for Dynamic Tools

Use MCP servers to give the agent custom tools. Register them programmatically via `options.mcpServers` for hot-reload support.

### Why Programmatic Registration?

MCP servers can be defined two ways:
1. **In a Claude Code plugin** (`.mcp.json`) - loaded once at session start, **no hot-reload**
2. **Via SDK `options.mcpServers`** - fresh on each `query()` call, **supports hot-reload**

For self-learning agents, use the SDK approach so tools can evolve.

### Basic Registration

```typescript
for await (const message of query({
  prompt: "Use my custom tools",
  options: {
    mcpServers: {
      "my-tools": {
        command: "node",
        args: ["./tools/my-mcp-server.js"],
      },
    },
    allowedTools: ["mcp__my-tools__*"],
  },
})) {
  // ...
}
```

### Dynamic Tool Registration (Hot-Reload Pattern)

```typescript
// Tools loaded fresh each turn based on agent's learned capabilities
async function buildMcpServers(agentDir: string) {
  const servers: Record<string, any> = {};

  // Check what the agent has learned
  const patterns = await fs.readFile(`${agentDir}/learned-patterns.md`, "utf-8")
    .catch(() => "");

  // Conditionally add tools based on learned capabilities
  if (patterns.includes("database")) {
    servers["database"] = {
      command: "node",
      args: ["./tools/database-tools.js"],
    };
  }

  return servers;
}

// Each query() call gets fresh tool configuration
const mcpServers = await buildMcpServers(agentDir);
for await (const message of query({
  prompt: userMessage,
  options: { mcpServers },
})) { ... }
```

### MCP Server Implementation

For creating MCP servers, see the official documentation:
- [MCP Server Quickstart](https://modelcontextprotocol.io/quickstart/server)
- [Claude Code MCP Integration](https://docs.anthropic.com/en/docs/claude-code/mcp)
- [Agent SDK MCP Options](https://docs.anthropic.com/en/docs/claude-code/sdk/mcp)

---

## Pattern 3: Filesystem Skills

Skills are `.SKILL.md` files that Claude loads via `settingSources`. The agent can create these.

### Skill File Structure

```
.claude/
└── skills/
    └── my-skill/
        └── SKILL.md
```

### SKILL.md Format

```markdown
---
name: database-query
description: Query the application database for user and order information
allowed_tools:
  - Bash
  - Read
---

When querying the database:

1. Use the `db-query` CLI tool: `db-query "SELECT * FROM users WHERE ..."`
2. Always limit results to 100 rows unless specified
3. Format output as markdown tables
4. Never expose raw credentials in queries

## Examples

- Find user by email: `db-query "SELECT * FROM users WHERE email = 'user@example.com'"`
- Recent orders: `db-query "SELECT * FROM orders ORDER BY created_at DESC LIMIT 10"`
```

### Agent Creates Skills

```typescript
// The agent can write skill files
const skillContent = `---
name: ${skillName}
description: ${skillDescription}
allowed_tools:
  - Read
  - Write
---

${skillInstructions}
`;

// Agent writes this via the Write tool
await fs.mkdir(`.claude/skills/${skillName}`, { recursive: true });
await fs.writeFile(`.claude/skills/${skillName}/SKILL.md`, skillContent);

// Next query with settingSources: ["project"] will load it
```

### Loading Skills

```typescript
for await (const message of query({
  prompt: userMessage,
  options: {
    settingSources: ["project", "user"],  // Load from .claude/skills/
    allowedTools: ["Skill", "Read", "Write"],  // Enable Skill tool
  },
})) {
  // Claude can now invoke skills via the Skill tool
}
```

---

## Pattern 4: Memory and Learning

### Memory File Structure

```
agent-data/
├── persona.md              # Core identity
├── learned-patterns.md     # Patterns discovered over time
├── memories/
│   ├── 2024-01-30.md      # Daily memory logs
│   └── 2024-01-31.md
└── relationships/
    ├── user-alice.md      # Per-user relationship notes
    └── user-bob.md
```

### Memory Update Pattern

The agent writes memories, which are injected on the next turn:

```typescript
// Agent's perspective (via tools):
// 1. Agent realizes something important
// 2. Agent uses Write tool to save to memories/
// 3. Next turn, buildSystemPromptAppend() loads this
// 4. Agent now "remembers" it

// Your code ensures this loop works:
async function buildSystemPromptAppend(context: AgentContext): string {
  // Load memories from disk (written by agent on previous turns)
  const recentMemories = await loadRecentMemories();

  return `
## YOUR MEMORIES
${recentMemories}

## HOW TO REMEMBER THINGS
To remember something important, write it to memories/YYYY-MM-DD.md
Your memories will be available on your next response.
`;
}
```

### Learning Loop

```
Turn 1: Agent encounters new situation
         ↓
Turn 1: Agent writes to learned-patterns.md
         ↓
Turn 2: buildSystemPromptAppend() loads learned-patterns.md
         ↓
Turn 2: Agent now has this knowledge in context
         ↓
Turn 2: Agent applies learning, discovers more
         ↓
(cycle continues)
```

---

## Pattern 5: Session Management

### Session Continuation

```typescript
class AgentSession {
  private sessionId?: string;
  private agentDir: string;

  constructor(agentDir: string) {
    this.agentDir = agentDir;
  }

  async chat(userMessage: string): Promise<string> {
    const context = await loadAgentContext(this.agentDir);
    let response = "";

    for await (const message of query({
      prompt: userMessage,
      options: {
        resume: this.sessionId,  // Continue if exists
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: buildSystemPromptAppend(context),
        },
        settingSources: ["project"],
        allowedTools: ["Skill", "Read", "Write", "Edit"],
      },
    })) {
      if (message.type === "system" && message.subtype === "init") {
        this.sessionId = message.session_id;
      }
      // ... collect response
    }

    return response;
  }

  // Fork session for "what if" scenarios
  async fork(): Promise<AgentSession> {
    const forked = new AgentSession(this.agentDir);
    // Query with forkSession: true to branch
    return forked;
  }

  // Reset session (new conversation, same identity)
  reset(): void {
    this.sessionId = undefined;
  }
}
```

### Session Persistence

```typescript
// Save session ID for later resumption
async function saveSessionState(agentId: string, sessionId: string) {
  await fs.writeFile(
    `agent-data/${agentId}/session.json`,
    JSON.stringify({ sessionId, updatedAt: Date.now() })
  );
}

// Resume from saved state
async function loadSessionState(agentId: string): Promise<string | undefined> {
  try {
    const data = await fs.readFile(`agent-data/${agentId}/session.json`, "utf-8");
    return JSON.parse(data).sessionId;
  } catch {
    return undefined;
  }
}
```

---

## Pattern 6: Plugins vs SDK - Critical Distinction

**This is critical for self-learning agents**: Plugins and SDK programmatic options serve different purposes.

### Plugins: For Distribution, NOT Hot-Reload

Claude Code plugins are **loaded once per session** and cached. They're designed for:
- Sharing capabilities across teams
- Distributing tools via marketplace
- Bundling stable, tested functionality

**Plugins do NOT support hot-reload.** Changes to plugin files require restarting the Claude Code session.

### SDK Options: For Hot-Reload and Self-Learning

SDK options (`systemPrompt.append`, `mcpServers`, etc.) are evaluated **fresh on each `query()` call**. This enables:
- Reading updated context from disk each turn
- Dynamically adding/removing tools based on learned capabilities
- True self-learning where the agent evolves at runtime

### When to Use Each

| Use Case | Approach | Why |
|----------|----------|-----|
| **Self-learning agent** | SDK `systemPrompt.append` + `mcpServers` | Hot-reload on each turn |
| **Distribute tools to team** | Claude Code plugin | Static, shared, versioned |
| **Agent creates new skills** | Write `.claude/skills/*/SKILL.md` + `settingSources` | Skills reload via SDK |
| **Agent creates hooks** | Not recommended for self-learning | Hooks are plugin-level only |

### Plugin Structure (Reference Only)

For distributing stable capabilities, plugins use this structure:

```
my-plugin/
├── .claude-plugin/
│   └── plugin.json          # Required manifest
├── commands/                 # Custom slash commands
├── agents/                   # Custom subagents
├── skills/                   # Agent Skills
├── hooks/                    # Event handlers
└── .mcp.json                # MCP server definitions
```

For full plugin documentation, see:
- [Claude Code Plugins Guide](https://docs.anthropic.com/en/docs/claude-code/plugins)
- [Plugin Reference](https://docs.anthropic.com/en/docs/claude-code/plugins-reference)

### Skills: The Exception

Skills (`.claude/skills/*/SKILL.md`) are a special case. They can be:
1. **Bundled in plugins** - loaded once at session start
2. **Loaded via `settingSources: ["project"]`** - reloaded each `query()` call

For self-learning agents, use option 2:

```typescript
// Agent writes skill via Write tool
// .claude/skills/new-capability/SKILL.md

// Next query() loads it fresh
for await (const message of query({
  prompt: userMessage,
  options: {
    settingSources: ["project"],  // Reloads skills each query
    allowedTools: ["Skill"],
  },
})) {
  // Agent can now invoke the new skill
}
```

### Summary: Self-Learning Architecture

For agents that learn and evolve, use this pattern:

```typescript
for await (const message of query({
  prompt: userMessage,
  options: {
    // Hot-reload context (identity, memories, patterns)
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: await loadContextFromDisk(),  // Fresh each turn
    },
    // Hot-reload tools based on learned capabilities
    mcpServers: await loadMcpServersFromState(),  // Fresh each turn
    // Hot-reload skills agent has created
    settingSources: ["project"],  // Reloads .claude/skills/
    // Session continuity
    resume: sessionId,
  },
})) {
  // Agent responds, may write to disk
  // Next turn loads those changes
}
```

**Do NOT rely on plugins for self-learning** - they're cached per session.

---

## Complete Architecture

### Directory Structure

```
my-agent/
├── .claude/
│   └── skills/                    # Agent-created skills (git-tracked)
│       └── learned-skill-1/
│           └── SKILL.md
├── agent-data/
│   ├── persona.md                 # Core identity
│   ├── learned-patterns.md        # Accumulated knowledge
│   ├── memories/                  # Daily memory logs
│   │   └── YYYY-MM-DD.md
│   ├── relationships/             # Per-entity relationship notes
│   │   └── entity-name.md
│   └── session.json               # Current session ID
├── plugins/                       # Agent-created plugins
│   └── learned-plugin/
│       ├── .claude-plugin/
│       │   └── plugin.json
│       └── skills/
├── tools/                         # MCP server implementations
│   ├── core-tools.js
│   └── domain-specific-tools.js
├── src/
│   ├── agent.ts                   # Main agent class
│   ├── context-builder.ts         # Builds dynamic context
│   └── memory-manager.ts          # Memory operations
└── CLAUDE.md                      # Project-level instructions
```

### Data Flow

```
User Input
    │
    ▼
┌─────────────────────────────────────────┐
│ 1. Load Context (from disk)             │
│    - persona.md                         │
│    - memories/*.md                      │
│    - learned-patterns.md                │
│    - relationships/*.md                 │
└─────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────┐
│ 2. Build System Prompt Append           │
│    - Format identity section            │
│    - Format memories section            │
│    - Format learned patterns            │
│    - Add self-modification instructions │
└─────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────┐
│ 3. query() with:                        │
│    - resume: sessionId                  │
│    - systemPrompt.append: dynamicCtx    │
│    - mcpServers: dynamicTools           │
│    - settingSources: ["project"]        │
│    - plugins: [...]                     │
└─────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────┐
│ 4. Agent Processes & Responds           │
│    - May use tools                      │
│    - May write to memory files          │
│    - May create new skills              │
│    - May create new plugins             │
│    - May update persona                 │
└─────────────────────────────────────────┘
    │
    ▼
┌─────────────────────────────────────────┐
│ 5. Next Turn                            │
│    - Context reloaded from disk         │
│    - Agent's changes now in context     │
│    - Learning loop continues            │
└─────────────────────────────────────────┘
```

---

## Reference Implementation

### Complete Agent Class

```typescript
import { query } from "@anthropic-ai/claude-agent-sdk";
import fs from "node:fs/promises";
import path from "node:path";

interface AgentConfig {
  agentDir: string;
  projectDir: string;
  model?: string;
}

export class SelfLearningAgent {
  private config: AgentConfig;
  private sessionId?: string;

  constructor(config: AgentConfig) {
    this.config = config;
  }

  async chat(userMessage: string): Promise<string> {
    // 1. Load context fresh from disk (hot reload)
    const dynamicContext = await this.buildDynamicContext();

    // 2. Build MCP servers based on learned capabilities
    const mcpServers = await this.buildMcpServers();

    // 3. Build plugins list (including agent-created ones)
    const plugins = await this.buildPlugins();

    // 4. Execute query
    let response = "";

    for await (const message of query({
      prompt: userMessage,
      options: {
        cwd: this.config.projectDir,
        resume: this.sessionId,
        model: this.config.model ?? "claude-sonnet-4-20250514",
        systemPrompt: {
          type: "preset",
          preset: "claude_code",
          append: dynamicContext,
        },
        mcpServers,
        plugins,
        settingSources: ["project"],
        allowedTools: [
          "Skill",
          "Read",
          "Write",
          "Edit",
          "Bash",
          "mcp__*",
        ],
      },
    })) {
      // Capture session ID
      if (message.type === "system" && message.subtype === "init") {
        this.sessionId = message.session_id;
        await this.saveSessionId();
      }

      // Collect response text
      if (message.type === "assistant" && message.message?.content) {
        for (const block of message.message.content) {
          if (block.type === "text") {
            response += block.text;
          }
        }
      }
    }

    return response;
  }

  private async buildDynamicContext(): Promise<string> {
    const { agentDir } = this.config;

    // Load all context files
    const [persona, patterns, memories, relationships] = await Promise.all([
      this.loadFile(`${agentDir}/persona.md`),
      this.loadFile(`${agentDir}/learned-patterns.md`),
      this.loadRecentMemories(),
      this.loadRelationships(),
    ]);

    return `
## YOUR IDENTITY
${persona || "You are a helpful assistant."}

## PATTERNS YOU'VE LEARNED
${patterns || "No patterns learned yet."}

## YOUR RECENT MEMORIES
${memories || "No memories yet."}

## YOUR RELATIONSHIPS
${relationships || "No relationship notes yet."}

## SELF-IMPROVEMENT INSTRUCTIONS
You can improve yourself by:
1. Writing to ${agentDir}/memories/YYYY-MM-DD.md to remember important things
2. Writing to ${agentDir}/learned-patterns.md to record patterns you discover
3. Creating skills in .claude/skills/<skill-name>/SKILL.md for new capabilities
4. Creating plugins in plugins/<plugin-name>/ for bundled capabilities
5. Updating ${agentDir}/persona.md if your identity evolves

Changes take effect on your next response.
`;
  }

  private async buildMcpServers() {
    const servers: Record<string, any> = {};

    // Core tools always available
    const coreToolsPath = path.join(this.config.projectDir, "tools/core.js");
    if (await this.fileExists(coreToolsPath)) {
      servers["core"] = {
        command: "node",
        args: [coreToolsPath],
      };
    }

    // Check for learned capabilities and add relevant tools
    const patterns = await this.loadFile(`${this.config.agentDir}/learned-patterns.md`);

    if (patterns?.includes("database")) {
      servers["database"] = {
        command: "node",
        args: [path.join(this.config.projectDir, "tools/database.js")],
      };
    }

    return servers;
  }

  private async buildPlugins() {
    const plugins: Array<{ type: "local"; path: string }> = [];

    // Check for agent-created plugins
    const pluginsDir = path.join(this.config.projectDir, "plugins");
    try {
      const entries = await fs.readdir(pluginsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const pluginPath = path.join(pluginsDir, entry.name);
          const manifestPath = path.join(pluginPath, ".claude-plugin/plugin.json");
          if (await this.fileExists(manifestPath)) {
            plugins.push({ type: "local", path: pluginPath });
          }
        }
      }
    } catch {
      // No plugins directory
    }

    return plugins;
  }

  private async loadRecentMemories(): Promise<string> {
    const memoriesDir = `${this.config.agentDir}/memories`;
    try {
      const files = await fs.readdir(memoriesDir);
      const recent = files.sort().slice(-5);  // Last 5 days

      const memories = await Promise.all(
        recent.map(async (f) => {
          const content = await fs.readFile(`${memoriesDir}/${f}`, "utf-8");
          return `### ${f.replace(".md", "")}\n${content}`;
        })
      );

      return memories.join("\n\n");
    } catch {
      return "";
    }
  }

  private async loadRelationships(): Promise<string> {
    const relDir = `${this.config.agentDir}/relationships`;
    try {
      const files = await fs.readdir(relDir);

      const relationships = await Promise.all(
        files.map(async (f) => {
          const content = await fs.readFile(`${relDir}/${f}`, "utf-8");
          const name = f.replace(".md", "").replace(/-/g, " ");
          return `### ${name}\n${content}`;
        })
      );

      return relationships.join("\n\n");
    } catch {
      return "";
    }
  }

  private async loadFile(filePath: string): Promise<string | null> {
    try {
      return await fs.readFile(filePath, "utf-8");
    } catch {
      return null;
    }
  }

  private async fileExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  private async saveSessionId(): Promise<void> {
    if (!this.sessionId) return;

    await fs.mkdir(this.config.agentDir, { recursive: true });
    await fs.writeFile(
      `${this.config.agentDir}/session.json`,
      JSON.stringify({ sessionId: this.sessionId, updatedAt: Date.now() })
    );
  }

  async loadSavedSession(): Promise<void> {
    try {
      const data = await fs.readFile(`${this.config.agentDir}/session.json`, "utf-8");
      this.sessionId = JSON.parse(data).sessionId;
    } catch {
      // No saved session
    }
  }

  resetSession(): void {
    this.sessionId = undefined;
  }
}
```

### Usage

```typescript
const agent = new SelfLearningAgent({
  agentDir: "./agent-data/my-agent",
  projectDir: process.cwd(),
  model: "claude-sonnet-4-20250514",
});

// Optionally resume previous session
await agent.loadSavedSession();

// Chat loop
const response = await agent.chat("Hello! What do you remember about me?");
console.log(response);

// Agent may have written to memories/ during that turn
// Next chat() call will load those memories automatically
```

---

## Complete Component Reference

| What | Format | Location | Loaded Via | Agent Can Create? |
|------|--------|----------|------------|-------------------|
| Identity | Markdown | `agent-data/persona.md` | `systemPrompt.append` | Yes |
| Memories | Markdown | `agent-data/memories/*.md` | `systemPrompt.append` | Yes |
| Patterns | Markdown | `agent-data/learned-patterns.md` | `systemPrompt.append` | Yes |
| Skills | SKILL.md | `.claude/skills/*/SKILL.md` | `settingSources` | Yes |
| Plugins | Directory | `plugins/*/` | `options.plugins` | Yes |
| MCP Servers | Code/Config | `tools/*.js` or `.mcp.json` | `options.mcpServers` | No* |
| Subagents | Markdown | `agents/*.md` or inline | `options.agents` | Yes |
| Session | JSON | `agent-data/session.json` | `options.resume` | N/A |

*MCP servers require code, but the agent can write the `.mcp.json` config that references existing servers.

---

## Summary

| Goal | Agent SDK Pattern |
|------|-------------------|
| Hot-reload identity/context | `systemPrompt.append` with disk reads each turn |
| Dynamic tools | MCP servers registered per query |
| Persistent skills | Agent writes to `.claude/skills/`, loads via `settingSources` |
| Bundled capabilities | Agent creates plugins in `plugins/` |
| Memory | Agent writes to `memories/`, loaded via `append` next turn |
| Session continuity | `resume: sessionId` |
| Learning loop | Write → next turn loads → apply → write more |

**The key insight**: `systemPrompt.append` + reading from disk every turn = hot reload.

---

## Related Documentation

### This Project
- [Building Long-Running Agents](./BUILDING-LONG-RUNNING-AGENTS.md) - Framework-agnostic core patterns
- [Security: Prompt Injection](./SECURITY-PROMPT-INJECTION.md) - Protecting agents from injection attacks

### Official Claude Documentation
- [Claude Agent SDK](https://docs.anthropic.com/en/docs/claude-code/sdk) - Official SDK reference
- [MCP Integration](https://docs.anthropic.com/en/docs/claude-code/mcp) - MCP server setup
- [Claude Code Plugins](https://docs.anthropic.com/en/docs/claude-code/plugins) - Plugin architecture
- [Skills Reference](https://docs.anthropic.com/en/docs/claude-code/skills) - SKILL.md format

### MCP Protocol
- [MCP Quickstart](https://modelcontextprotocol.io/quickstart) - Building MCP servers
- [MCP Specification](https://modelcontextprotocol.io/specification) - Protocol details
