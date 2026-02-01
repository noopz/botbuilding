# Long-Running Agents

Patterns and templates for building AI agents that maintain consistent identity, memory, and behavior across extended conversations.

## Quick Start

```bash
npm install @anthropic-ai/claude-agent-sdk
```

See [docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md](docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md) for the complete guide.

## Documentation

| Document | Description |
|----------|-------------|
| [Agent SDK Self-Learning Patterns](docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md) | Building self-learning agents with the Claude Agent SDK |
| [Building Long-Running Agents](docs/BUILDING-LONG-RUNNING-AGENTS.md) | Framework-agnostic patterns for session persistence, memory, concurrency |
| [Security: Prompt Injection](docs/SECURITY-PROMPT-INJECTION.md) | Protecting agents from prompt injection attacks |

## Key Concepts

### The Problem
Long-running agents "forget" their identity because context window limits cause amnesia. Most tutorials show single-turn interactions, but real agents need architecture that accounts for memory limitations from day one.

### The Solution
**Rebuild the agent's complete context on every turn:**

1. Load identity fresh from disk (not from memory cache)
2. Search for relevant memories
3. Inject via `systemPrompt.append`
4. Agent can write to memory files
5. Next turn loads those changes

### Architecture

```
my-agent/
├── .claude/
│   └── skills/                    # Agent-created skills
│       └── learned-skill/
│           └── SKILL.md
├── agent-data/
│   ├── persona.md                 # Core identity
│   ├── learned-patterns.md        # Accumulated knowledge
│   ├── memories/                  # Daily memory logs
│   │   └── YYYY-MM-DD.md
│   └── session.json               # Current session ID
├── tools/                         # MCP server implementations
└── src/
    └── agent.ts                   # Main agent class
```

### Core Patterns

| Pattern | Implementation |
|---------|----------------|
| Hot-reload identity | `systemPrompt.append` + read from disk each turn |
| Dynamic tools | MCP servers registered per query via `options.mcpServers` |
| Persistent skills | Agent writes `.claude/skills/*/SKILL.md`, loaded via `settingSources` |
| Memory | Agent writes to `memories/`, loaded via `append` next turn |
| Session continuity | `resume: sessionId` |

### Important: Plugins vs SDK

**Claude Code plugins are NOT suitable for self-learning agents** - they're loaded once per session and cached.

For hot-reload and self-learning, use SDK options (`systemPrompt.append`, `mcpServers`, `settingSources`) which are evaluated fresh on each `query()` call. See the [Agent SDK Patterns doc](docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md#pattern-6-plugins-vs-sdk---critical-distinction) for details.

## For New Claude Instances

Point a new Claude instance at these docs (after cloning):

```
docs/AGENT-SDK-SELF-LEARNING-PATTERNS.md
docs/BUILDING-LONG-RUNNING-AGENTS.md
```

## Official Documentation

- [Claude Agent SDK](https://docs.anthropic.com/en/docs/claude-code/sdk) - Official SDK reference
- [MCP Integration](https://docs.anthropic.com/en/docs/claude-code/mcp) - MCP server setup
- [Claude Code Plugins](https://docs.anthropic.com/en/docs/claude-code/plugins) - Plugin architecture (for distribution, not hot-reload)
- [MCP Quickstart](https://modelcontextprotocol.io/quickstart) - Building MCP servers

## License

MIT
