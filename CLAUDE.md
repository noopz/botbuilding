# Long-Running Agents Project

This project contains patterns and templates for building self-learning AI agents using the Claude Agent SDK.

## Project Structure

```
longrunningagents/
├── CLAUDE.md                              # This file - project instructions
├── README.md                              # Overview and quick start
├── docs/
│   ├── AGENT-SDK-SELF-LEARNING-PATTERNS.md  # Primary guide - Agent SDK specific
│   ├── BUILDING-LONG-RUNNING-AGENTS.md      # Framework-agnostic patterns
│   └── SECURITY-PROMPT-INJECTION.md         # Security patterns
├── templates/
│   └── basic-agent/                       # Copy this to start a new agent
│       ├── package.json
│       ├── src/
│       │   ├── agent.ts                   # Main agent code
│       │   └── security.ts                # Security utilities (from OpenClaw)
│       ├── agent-data/
│       │   ├── persona.md
│       │   ├── learned-patterns.md
│       │   └── memories/.gitkeep
│       └── .claude/
│           └── skills/.gitkeep
```

## Key Concepts

### The Claude Agent SDK

- **Package**: `@anthropic-ai/claude-agent-sdk`
- **Prerequisite**: Claude Code CLI (`curl -fsSL https://claude.ai/install.sh | bash`)
- **How it works**: Calls the `claude` CLI binary via `query()`

### Hot-Reload Pattern

The core pattern for self-learning agents:

```typescript
for await (const message of query({
  prompt: userMessage,
  options: {
    resume: sessionId,
    systemPrompt: {
      type: "preset",
      preset: "claude_code",
      append: await loadContextFromDisk()  // Read fresh every turn!
    },
    settingSources: ["project"],
    plugins: [{ type: "local", path: "./plugins/learned" }]
  }
})) {
  // Agent can write to disk, changes load next turn
}
```

### Self-Improvement Mechanisms

| Mechanism | How It Works |
|-----------|--------------|
| **Memory** | Agent writes to `memories/*.md`, loaded via `append` next turn |
| **Skills** | Agent writes `.claude/skills/*/SKILL.md`, loaded via `settingSources` |
| **Patterns** | Agent writes to `learned-patterns.md`, loaded via `append` |

### Critical: Plugins vs SDK for Hot-Reload

**Plugins are NOT for self-learning agents.** They're loaded once per session and cached.

For hot-reload (self-learning), use SDK options:
- `systemPrompt.append` - context injected fresh each `query()` call
- `mcpServers` - tools registered fresh each `query()` call
- `settingSources: ["project"]` - skills reloaded each `query()` call

See `docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md` Pattern 6 for details.

## Creating a New Agent

1. Copy `templates/basic-agent/` to your new project
2. Edit `agent-data/persona.md` with your agent's identity
3. Run `npm install`
4. Run `npx tsx src/agent.ts`

## Documentation Priority

When creating a new agent, read docs in this order:

1. `docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md` - Agent SDK specifics
2. `docs/BUILDING-LONG-RUNNING-AGENTS.md` - Core patterns (session, memory, concurrency)
3. `docs/SECURITY-PROMPT-INJECTION.md` - Security patterns (prompt injection protection)

## Common Patterns

### Per-Turn Context Injection

```typescript
async function buildDynamicContext(agentDir: string): Promise<string> {
  const persona = await fs.readFile(`${agentDir}/persona.md`, "utf-8");
  const memories = await loadRecentMemories(agentDir);
  const patterns = await fs.readFile(`${agentDir}/learned-patterns.md`, "utf-8");

  return `
## YOUR IDENTITY
${persona}

## YOUR MEMORIES
${memories}

## PATTERNS YOU'VE LEARNED
${patterns}
`;
}
```

### Session Continuation

```typescript
// Save session
await fs.writeFile("agent-data/session.json", JSON.stringify({
  sessionId,
  updatedAt: Date.now()
}));

// Resume session
const { sessionId } = JSON.parse(await fs.readFile("agent-data/session.json", "utf-8"));
query({ prompt, options: { resume: sessionId } });
```

### Agent-Created Skills

```typescript
// Agent writes this via Write tool:
// .claude/skills/new-capability/SKILL.md

// Next query with settingSources: ["project"] loads it automatically
```

## Testing Agents

1. Start with simple prompts to verify identity injection
2. Test memory by asking agent to remember something, then asking about it next turn
3. Test skills by having agent create one, then invoke it
4. Test session continuity by stopping and resuming

## Debugging

- Check `agent-data/session.json` for session ID
- Check `agent-data/memories/` for what agent has written
- Check `.claude/skills/` for agent-created skills
- Use `includePartialMessages: true` to see streaming output

## Security

When processing untrusted external content (emails, webhooks, API responses), use the security utilities in `templates/basic-agent/src/security.ts`:

```typescript
import {
  wrapExternalContent,
  detectSuspiciousPatterns,
  isDangerousBashCommand,
  validateInput,
} from "./security.js";

// Wrap untrusted content before passing to agent
const safeContent = wrapExternalContent(emailBody, {
  source: "email",
  sender: "user@example.com",
  subject: "Help request"
});

// Detect potential injection attempts (log, don't block)
const suspicious = detectSuspiciousPatterns(userInput);
if (suspicious.length > 0) {
  console.warn("Suspicious patterns:", suspicious);
}

// Check bash commands before execution
const { dangerous, matchedPatterns } = isDangerousBashCommand(command);
if (dangerous) {
  // Block or require approval
}
```

These patterns are battle-tested from the OpenClaw codebase (`src/security/external-content.ts`).

See `docs/SECURITY-PROMPT-INJECTION.md` for comprehensive security guidance.
