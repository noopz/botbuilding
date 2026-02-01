# Basic Self-Learning Agent Template

A complete, working template for a self-learning agent using the Claude Agent SDK.

## Quick Start

```bash
# Install dependencies
npm install

# Run the agent
npx tsx src/agent.ts
```

## Directory Structure

```
basic-agent/
├── src/
│   ├── agent.ts              # Main agent code
│   └── security.ts           # Security utilities (prompt injection protection)
├── agent-data/
│   ├── persona.md            # Agent identity (edit this!)
│   ├── learned-patterns.md   # Patterns the agent discovers
│   ├── memories/             # Daily memory logs (agent writes here)
│   ├── relationships/        # Per-entity relationship notes
│   └── session.json          # Current session ID (auto-generated)
├── .claude/
│   └── skills/               # Agent-created skills
├── tools/                    # MCP server implementations (optional)
├── plugins/                  # Agent-created plugins (optional)
└── package.json
```

## Customization

### 1. Edit the Persona

Edit `agent-data/persona.md` to define your agent's identity:

```markdown
# Your Identity

You are a [description of your agent].

## Personality
- [trait 1]
- [trait 2]

## Capabilities
- [what it can do]

## Guidelines
- [rules to follow]
```

### 2. Add Tools (Optional)

Create MCP servers in `tools/` and register them in `src/agent.ts`:

```typescript
mcpServers: {
  "my-tools": {
    command: "node",
    args: ["./tools/my-server.js"]
  }
}
```

### 3. Customize Allowed Tools

Edit the `allowedTools` array in `src/agent.ts`:

```typescript
allowedTools: [
  "Skill",
  "Read",
  "Write",
  "Edit",
  "Bash",        // Add for command execution
  "WebSearch",   // Add for web search
  "mcp__*",      // Add for MCP tools
]
```

## How It Works

1. **Every turn**, the agent loads context fresh from disk
2. Context includes: persona, memories, learned patterns, relationships
3. Agent can **write to disk** to remember things
4. **Next turn** picks up those changes automatically

This creates a learning loop where the agent improves over time.

## Testing the Learning Loop

1. Start the agent: `npx tsx src/agent.ts`
2. Tell it: "Remember that my favorite color is blue"
3. Stop the agent (Ctrl+C)
4. Start it again
5. Ask: "What's my favorite color?"

The agent should remember because it wrote to `agent-data/memories/`.
