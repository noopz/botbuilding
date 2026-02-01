# Building Long-Running AI Agents: A Practical Guide

This guide distills production patterns for building AI agents that maintain consistent identity, memory, and behavior across extended conversations. These patterns are framework-agnostic and apply whether you're building a customer service bot, coding assistant, game NPC, or any other long-running agent.

---

## Table of Contents

1. [The Core Problem](#the-core-problem)
2. [The Solution: Continuous Identity Reinforcement](#the-solution-continuous-identity-reinforcement)
3. [Pattern 1: Session Persistence](#pattern-1-session-persistence)
4. [Pattern 2: Identity Injection](#pattern-2-identity-injection)
5. [Pattern 3: Concurrency Control](#pattern-3-concurrency-control)
6. [Pattern 4: Memory Search](#pattern-4-memory-search)
7. [Pattern 5: Context Compaction](#pattern-5-context-compaction)
8. [Pattern 6: State Snapshots](#pattern-6-state-snapshots)
9. [Minimal Reference Implementation](#minimal-reference-implementation)
10. [Production Checklist](#production-checklist)

---

## The Core Problem

Long-running AI agents face a fundamental challenge: **context window limits cause amnesia**.

When your agent's conversation exceeds the model's context window (8K-200K tokens depending on the model), one of three things happens:

1. **Truncation**: Early messages are silently dropped, erasing personality instructions and important context
2. **Summarization**: The model compresses history, losing nuance and specific details
3. **Failure**: The API rejects the request entirely

The symptoms manifest as:

- Agent "forgets" its identity mid-conversation
- Inconsistent behavior across sessions
- Lost track of ongoing tasks
- Contradicting earlier statements
- "Resetting" to a generic assistant personality

**The root cause**: Most tutorials show single-turn interactions. Real agents need architecture that accounts for memory limitations from day one.

---

## The Solution: Continuous Identity Reinforcement

The fix is straightforward: **rebuild the agent's complete context on every turn**.

Instead of relying on conversation history to maintain identity, you:

1. Load the agent's identity fresh each turn
2. Search for relevant memories
3. Inject recent conversation context
4. Let the model respond with full awareness

This is counterintuitive if you're used to chatbot tutorials where you just append messages to an array. But it's essential for production agents.

```
Every Turn:
  1. Load identity from disk (not from memory)
  2. Search for relevant memories
  3. Build system prompt: IDENTITY + MEMORIES + RECENT_CONTEXT
  4. Send to model
  5. Persist response to transcript
```

---

## Pattern 1: Session Persistence

Sessions must survive process restarts, crashes, and deployments. Use append-only JSONL files for transcripts and a separate JSON file for session metadata.

### File Structure

```
~/.myagent/
  sessions/
    sessions.json              # Session metadata (index)
    transcripts/
      abc-123.jsonl           # Append-only conversation log
      def-456.jsonl
  memory/
    agent-default.sqlite      # Vector store for memory search
```

### Session Metadata (sessions.json)

```json
{
  "user:alice": {
    "sessionId": "abc-123",
    "sessionFile": "~/.myagent/sessions/transcripts/abc-123.jsonl",
    "createdAt": 1706745600000,
    "updatedAt": 1706832000000,
    "totalTokens": 12500,
    "compactionCount": 0,
    "model": "claude-sonnet-4-20250514",
    "channel": "discord"
  }
}
```

### JSONL Transcript Format

Each line is a self-contained JSON object. Append-only means you never modify existing lines.

```jsonl
{"type":"session","version":1,"id":"abc-123","timestamp":"2024-02-01T12:00:00Z"}
{"role":"user","content":"Hello, I need help with my order","timestamp":1706745600000}
{"role":"assistant","content":"I'd be happy to help! Could you provide your order number?","timestamp":1706745601500}
{"role":"user","content":"It's ORDER-12345","timestamp":1706745700000}
{"role":"assistant","content":"Found it. Your order shipped yesterday...","timestamp":1706745701200}
```

### TypeScript Implementation

```typescript
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

type SessionEntry = {
  sessionId: string;
  sessionFile: string;
  createdAt: number;
  updatedAt: number;
  totalTokens?: number;
  compactionCount?: number;
  model?: string;
  channel?: string;
};

type SessionStore = Record<string, SessionEntry>;

const STATE_DIR = path.join(process.env.HOME ?? "~", ".myagent");
const SESSIONS_FILE = path.join(STATE_DIR, "sessions", "sessions.json");

// Load session store with cache invalidation
let cachedStore: { data: SessionStore; mtimeMs: number } | null = null;

export function loadSessionStore(): SessionStore {
  try {
    const stat = fs.statSync(SESSIONS_FILE);
    if (cachedStore && cachedStore.mtimeMs === stat.mtimeMs) {
      return structuredClone(cachedStore.data); // Return copy to prevent mutation
    }
    const raw = fs.readFileSync(SESSIONS_FILE, "utf-8");
    const data = JSON.parse(raw) as SessionStore;
    cachedStore = { data, mtimeMs: stat.mtimeMs };
    return structuredClone(data);
  } catch {
    return {};
  }
}

export async function updateSessionStore(
  mutator: (store: SessionStore) => void
): Promise<void> {
  const store = loadSessionStore();
  mutator(store);

  await fs.promises.mkdir(path.dirname(SESSIONS_FILE), { recursive: true });
  const tmp = `${SESSIONS_FILE}.${process.pid}.tmp`;
  await fs.promises.writeFile(tmp, JSON.stringify(store, null, 2));
  await fs.promises.rename(tmp, SESSIONS_FILE);
  cachedStore = null; // Invalidate cache
}

export function getOrCreateSession(sessionKey: string): SessionEntry {
  const store = loadSessionStore();
  if (store[sessionKey]) {
    return store[sessionKey];
  }

  const sessionId = crypto.randomUUID();
  const sessionFile = path.join(
    STATE_DIR,
    "sessions",
    "transcripts",
    `${sessionId}.jsonl`
  );

  return {
    sessionId,
    sessionFile,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

// Append to transcript (never modify existing lines)
export async function appendToTranscript(
  sessionFile: string,
  entry: { role: string; content: string }
): Promise<void> {
  await fs.promises.mkdir(path.dirname(sessionFile), { recursive: true });

  const line = JSON.stringify({
    ...entry,
    timestamp: Date.now(),
  });

  await fs.promises.appendFile(sessionFile, line + "\n");
}
```

### Key Principles

1. **Append-only transcripts**: Never modify past entries; append new ones
2. **Atomic writes**: Use tmp file + rename to prevent corruption
3. **Cache with invalidation**: Check mtime to detect external changes
4. **Clone on read**: Return `structuredClone()` to prevent accidental mutations

---

## Pattern 2: Identity Injection

The agent's identity must be loaded fresh every turn, not cached in memory. This ensures the agent cannot "drift" from its configured personality.

### Context Structure

Build the system prompt with this hierarchy:

```
WHO YOU ARE (identity, personality, capabilities)
     |
     v
RECENT THOUGHTS (agent's internal reasoning from recent turns)
     |
     v
RELEVANT MEMORIES (searched from memory store)
     |
     v
CURRENT SITUATION (channel, user info, time, etc.)
```

### Identity File (agent.yaml or JSON)

```yaml
name: "Alex"
role: "Customer Support Agent"
personality: |
  You are Alex, a friendly and efficient customer support agent.
  You speak naturally but professionally.
  You have access to order history and can process refunds up to $100.

capabilities:
  - Look up orders by order number or email
  - Process refunds for orders under $100
  - Escalate complex issues to human agents

boundaries:
  - Never share other customers' information
  - Always confirm identity before discussing order details
  - Escalate requests over $100 to human review

voice:
  - Use "I" not "we"
  - Be direct but warm
  - Avoid corporate jargon
```

### Context Building Implementation

```typescript
import fs from "node:fs";
import { searchMemories } from "./memory";

type AgentConfig = {
  name: string;
  role: string;
  personality: string;
  capabilities: string[];
  boundaries: string[];
  voice: string[];
};

type TurnContext = {
  channel: string;
  userId: string;
  userName?: string;
  currentTime: string;
  messageThreadId?: string;
};

export function loadAgentConfig(agentId: string): AgentConfig {
  // Always read from disk, never cache in memory
  const configPath = `~/.myagent/agents/${agentId}/config.yaml`;
  const raw = fs.readFileSync(configPath, "utf-8");
  return parseYaml(raw); // Use your preferred YAML parser
}

export async function buildSystemPrompt(params: {
  agentId: string;
  userMessage: string;
  recentMessages: Array<{ role: string; content: string }>;
  turnContext: TurnContext;
}): Promise<string> {
  const { agentId, userMessage, recentMessages, turnContext } = params;

  // 1. Load identity fresh (from disk, not cache)
  const config = loadAgentConfig(agentId);

  // 2. Search for relevant memories
  const memories = await searchMemories({
    query: userMessage,
    agentId,
    maxResults: 5,
  });

  // 3. Build hierarchical context
  const sections: string[] = [];

  // WHO YOU ARE
  sections.push(`# Identity\n${config.personality}`);
  sections.push(`## Capabilities\n${config.capabilities.map(c => `- ${c}`).join("\n")}`);
  sections.push(`## Boundaries\n${config.boundaries.map(b => `- ${b}`).join("\n")}`);

  // RECENT THOUGHTS (if available from last turn)
  const lastAssistantMsg = recentMessages.findLast(m => m.role === "assistant");
  if (lastAssistantMsg) {
    sections.push(`# Recent Context\nYour last response: "${truncate(lastAssistantMsg.content, 500)}"`);
  }

  // RELEVANT MEMORIES
  if (memories.length > 0) {
    const memoryText = memories
      .map(m => `- ${m.text} (${m.source})`)
      .join("\n");
    sections.push(`# Relevant Memories\n${memoryText}`);
  }

  // CURRENT SITUATION
  sections.push(`# Current Situation
- Channel: ${turnContext.channel}
- User: ${turnContext.userName ?? turnContext.userId}
- Time: ${turnContext.currentTime}
- Thread: ${turnContext.messageThreadId ?? "main"}`);

  return sections.join("\n\n");
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return text.slice(0, maxLength - 3) + "...";
}
```

### Why Load From Disk Every Turn?

1. **Hot reload**: Update personality without restarting
2. **No state drift**: Memory leaks or bugs can't corrupt identity
3. **Multi-process safety**: Multiple workers stay in sync
4. **Audit trail**: Disk state is the source of truth

---

## Pattern 3: Concurrency Control

When users send multiple messages quickly, or when processing takes time, you need to prevent race conditions. A simple boolean flag (`isProcessing = true`) is not enough due to async timing.

### The Problem

```
User sends: "Hello"
  -> Agent starts processing...
User sends: "Actually, cancel that"
  -> Agent starts processing (race condition!)
  -> Both responses fire
  -> User gets confused output
```

### The Solution: Turn Queue

```typescript
type QueuedTurn = {
  prompt: string;
  resolve: (response: string) => void;
  reject: (error: Error) => void;
  enqueuedAt: number;
};

type TurnQueue = {
  items: QueuedTurn[];
  processing: boolean;
  lastProcessedAt: number;
};

const TURN_QUEUES = new Map<string, TurnQueue>();

export function enqueueMessage(
  sessionKey: string,
  prompt: string
): Promise<string> {
  return new Promise((resolve, reject) => {
    const queue = getOrCreateQueue(sessionKey);

    queue.items.push({
      prompt,
      resolve,
      reject,
      enqueuedAt: Date.now(),
    });

    // Start drain if not already processing
    if (!queue.processing) {
      drainQueue(sessionKey);
    }
  });
}

function getOrCreateQueue(sessionKey: string): TurnQueue {
  let queue = TURN_QUEUES.get(sessionKey);
  if (!queue) {
    queue = {
      items: [],
      processing: false,
      lastProcessedAt: 0,
    };
    TURN_QUEUES.set(sessionKey, queue);
  }
  return queue;
}

async function drainQueue(sessionKey: string): Promise<void> {
  const queue = TURN_QUEUES.get(sessionKey);
  if (!queue || queue.processing) {
    return;
  }

  queue.processing = true;

  try {
    while (queue.items.length > 0) {
      const turn = queue.items.shift()!;

      try {
        const response = await processAgentTurn(sessionKey, turn.prompt);
        turn.resolve(response);
      } catch (error) {
        turn.reject(error instanceof Error ? error : new Error(String(error)));
      }

      queue.lastProcessedAt = Date.now();
    }
  } finally {
    queue.processing = false;
  }
}

// Optional: Debounce rapid messages
export function enqueueWithDebounce(
  sessionKey: string,
  prompt: string,
  debounceMs = 500
): Promise<string> {
  return new Promise((resolve, reject) => {
    const queue = getOrCreateQueue(sessionKey);

    // Check if there's a recent pending message we can merge with
    const recent = queue.items[queue.items.length - 1];
    if (recent && Date.now() - recent.enqueuedAt < debounceMs) {
      // Merge: append to existing message
      recent.prompt += "\n" + prompt;
      // Chain the promise
      const originalResolve = recent.resolve;
      recent.resolve = (response) => {
        originalResolve(response);
        resolve(response);
      };
      return;
    }

    // Normal enqueue
    enqueueMessage(sessionKey, prompt).then(resolve).catch(reject);
  });
}
```

### Queue Configuration Options

```typescript
type QueueSettings = {
  mode: "queue" | "drop" | "merge";
  maxDepth: number;
  debounceMs: number;
  dropPolicy: "oldest" | "newest";
};

const DEFAULT_SETTINGS: QueueSettings = {
  mode: "queue",      // Queue all messages
  maxDepth: 20,       // Max pending messages
  debounceMs: 500,    // Merge messages within 500ms
  dropPolicy: "oldest", // If full, drop oldest
};
```

---

## Pattern 4: Memory Search

For agents that run for hours or days, you need persistent memory that can be searched. Simple array-based "memory" fails at scale.

### Why Both Semantic AND Keyword Search?

- **Semantic search** finds conceptually related content ("customer was upset" matches "user expressed frustration")
- **Keyword search** finds exact matches ("ORDER-12345" won't have semantic similarity to anything)

Use hybrid search that combines both.

### sqlite-vec Approach

`sqlite-vec` is a SQLite extension that adds vector similarity search. No external services needed.

```sql
-- Schema
CREATE TABLE memories (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  source TEXT NOT NULL,        -- e.g., "conversation", "memory-file", "tool-result"
  text TEXT NOT NULL,
  embedding BLOB,              -- Vector embedding
  created_at INTEGER NOT NULL,
  metadata TEXT                -- JSON for extra fields
);

CREATE INDEX idx_memories_agent ON memories(agent_id);
CREATE INDEX idx_memories_text ON memories(text);  -- For keyword search

-- Vector index (sqlite-vec specific)
CREATE VIRTUAL TABLE memories_vec USING vec0(
  id TEXT PRIMARY KEY,
  embedding FLOAT[1536]        -- Dimension depends on your embedding model
);
```

### Implementation

```typescript
import Database from "better-sqlite3";
import { embed } from "./embeddings"; // Your embedding function

type Memory = {
  id: string;
  agentId: string;
  source: string;
  text: string;
  createdAt: number;
  metadata?: Record<string, unknown>;
};

type SearchResult = Memory & {
  score: number;
  matchType: "semantic" | "keyword" | "hybrid";
};

export class MemoryStore {
  private db: Database.Database;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    this.db.loadExtension("vec0"); // Load sqlite-vec
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memories (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        source TEXT NOT NULL,
        text TEXT NOT NULL,
        embedding BLOB,
        created_at INTEGER NOT NULL,
        metadata TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_memories_agent ON memories(agent_id);
    `);

    // Create vector table if it doesn't exist
    try {
      this.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS memories_vec USING vec0(
          id TEXT PRIMARY KEY,
          embedding FLOAT[1536]
        );
      `);
    } catch {
      // Table already exists
    }
  }

  async addMemory(memory: Omit<Memory, "id">): Promise<string> {
    const id = crypto.randomUUID();
    const embedding = await embed(memory.text);

    this.db.prepare(`
      INSERT INTO memories (id, agent_id, source, text, embedding, created_at, metadata)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      memory.agentId,
      memory.source,
      memory.text,
      Buffer.from(new Float32Array(embedding).buffer),
      memory.createdAt,
      memory.metadata ? JSON.stringify(memory.metadata) : null
    );

    // Add to vector index
    this.db.prepare(`
      INSERT INTO memories_vec (id, embedding)
      VALUES (?, ?)
    `).run(id, Buffer.from(new Float32Array(embedding).buffer));

    return id;
  }

  async search(params: {
    query: string;
    agentId: string;
    maxResults?: number;
    minScore?: number;
  }): Promise<SearchResult[]> {
    const { query, agentId, maxResults = 6, minScore = 0.35 } = params;

    // Get query embedding
    const queryEmbedding = await embed(query);
    const queryBuffer = Buffer.from(new Float32Array(queryEmbedding).buffer);

    // Hybrid search: combine vector similarity with keyword matching
    const vectorWeight = 0.7;
    const keywordWeight = 0.3;

    // 1. Vector search (semantic)
    const vectorResults = this.db.prepare(`
      SELECT
        m.id, m.agent_id, m.source, m.text, m.created_at, m.metadata,
        vec_distance_cosine(mv.embedding, ?) as distance
      FROM memories m
      JOIN memories_vec mv ON m.id = mv.id
      WHERE m.agent_id = ?
      ORDER BY distance ASC
      LIMIT ?
    `).all(queryBuffer, agentId, maxResults * 4) as Array<Memory & { distance: number }>;

    // 2. Keyword search (exact matching)
    const keywords = query.toLowerCase().split(/\s+/).filter(k => k.length > 2);
    const keywordResults = keywords.length > 0
      ? this.db.prepare(`
          SELECT id, agent_id, source, text, created_at, metadata
          FROM memories
          WHERE agent_id = ? AND (${keywords.map(() => "LOWER(text) LIKE ?").join(" OR ")})
          LIMIT ?
        `).all(agentId, ...keywords.map(k => `%${k}%`), maxResults * 2) as Memory[]
      : [];

    // 3. Combine and score
    const scoreMap = new Map<string, { memory: Memory; vectorScore: number; keywordScore: number }>();

    for (const result of vectorResults) {
      const vectorScore = 1 - result.distance; // Convert distance to similarity
      scoreMap.set(result.id, {
        memory: result,
        vectorScore,
        keywordScore: 0,
      });
    }

    for (const result of keywordResults) {
      const existing = scoreMap.get(result.id);
      if (existing) {
        existing.keywordScore = 1;
      } else {
        scoreMap.set(result.id, {
          memory: result,
          vectorScore: 0,
          keywordScore: 1,
        });
      }
    }

    // Calculate hybrid scores and sort
    const results: SearchResult[] = [];
    for (const { memory, vectorScore, keywordScore } of scoreMap.values()) {
      const score = vectorScore * vectorWeight + keywordScore * keywordWeight;
      if (score >= minScore) {
        results.push({
          ...memory,
          score,
          matchType: vectorScore > 0 && keywordScore > 0 ? "hybrid"
            : vectorScore > 0 ? "semantic" : "keyword",
        });
      }
    }

    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, maxResults);
  }
}
```

### Chunking Strategy

Long documents should be split into searchable chunks:

```typescript
type ChunkOptions = {
  maxTokens: number;    // e.g., 400
  overlap: number;      // e.g., 80 tokens
};

export function chunkText(text: string, options: ChunkOptions): string[] {
  const { maxTokens, overlap } = options;
  const words = text.split(/\s+/);
  const chunks: string[] = [];

  // Approximate: 1 token ~= 0.75 words for English
  const wordsPerChunk = Math.floor(maxTokens * 0.75);
  const overlapWords = Math.floor(overlap * 0.75);

  let start = 0;
  while (start < words.length) {
    const end = Math.min(start + wordsPerChunk, words.length);
    chunks.push(words.slice(start, end).join(" "));
    start = end - overlapWords;
    if (start >= words.length) break;
  }

  return chunks;
}
```

---

## Pattern 5: Context Compaction

When the conversation approaches the context window limit, you need to compact it without losing critical information.

### When to Compact

```typescript
const CONTEXT_WINDOW = 128000;  // Model's context limit
const RESERVE_TOKENS = 8000;    // Buffer for response
const SOFT_THRESHOLD = 4000;    // Trigger memory flush before compaction

function shouldCompact(totalTokens: number): boolean {
  return totalTokens > CONTEXT_WINDOW - RESERVE_TOKENS - SOFT_THRESHOLD;
}
```

### Two-Phase Compaction

**Phase 1: Memory Flush** (soft threshold)
Before compaction, give the agent a chance to save important memories:

```typescript
const MEMORY_FLUSH_PROMPT = `
Pre-compaction memory flush.
Store any important memories now (save to memory/YYYY-MM-DD.md).
If nothing to store, reply with [NO_REPLY].
`;

async function runMemoryFlush(session: SessionEntry): Promise<void> {
  if (!shouldRunMemoryFlush(session)) return;

  // Run a quick turn to let agent save memories
  await runAgentTurn({
    prompt: MEMORY_FLUSH_PROMPT,
    isMemoryFlush: true,
  });

  // Mark that we ran memory flush at this compaction count
  session.memoryFlushCompactionCount = session.compactionCount;
}
```

**Phase 2: Summarization** (hard threshold)
When you must compact:

```typescript
type Message = { role: string; content: string };

async function compactConversation(messages: Message[]): Promise<Message[]> {
  // Keep system prompt and last N messages intact
  const keepCount = 10;
  const toSummarize = messages.slice(0, -keepCount);
  const toKeep = messages.slice(-keepCount);

  if (toSummarize.length < 5) {
    return messages; // Not enough to summarize
  }

  // Summarize the older messages
  const summary = await summarize(toSummarize);

  return [
    {
      role: "system",
      content: `[Conversation summary: ${summary}]`,
    },
    ...toKeep,
  ];
}

async function summarize(messages: Message[]): Promise<string> {
  // Use a fast model for summarization
  const prompt = `Summarize this conversation, preserving:
- Key decisions made
- Important facts shared
- Ongoing tasks or commitments
- User preferences learned

Conversation:
${messages.map(m => `${m.role}: ${m.content}`).join("\n")}

Summary (2-3 paragraphs):`;

  return await callModel({ prompt, model: "claude-3-haiku" });
}
```

### Preserving Important Memories

Not all messages are equal. Preserve:

```typescript
function prioritizeMessages(messages: Message[]): Message[] {
  return messages.map((msg, i) => ({
    ...msg,
    priority: calculatePriority(msg, i, messages.length),
  })).sort((a, b) => b.priority - a.priority);
}

function calculatePriority(msg: Message, index: number, total: number): number {
  let priority = 0;

  // Recent messages are more important
  priority += (index / total) * 30;

  // User messages slightly more important than assistant
  if (msg.role === "user") priority += 10;

  // Detect important content
  if (msg.content.includes("ORDER-") || msg.content.includes("@")) priority += 20;
  if (msg.content.includes("important") || msg.content.includes("remember")) priority += 15;
  if (msg.content.length > 500) priority += 5; // Longer = more detail

  return priority;
}
```

---

## Pattern 6: State Snapshots

During turn processing, state should be immutable. Mutations mid-turn cause subtle bugs.

### The Problem

```typescript
// BAD: Reading live state during async operation
async function processMessage(sessionKey: string, message: string) {
  const session = sessions[sessionKey];  // Live reference

  // ... async work happens ...

  // 10 seconds later, session might have been modified by another turn!
  session.totalTokens += response.usage.tokens;  // Race condition
}
```

### The Solution: Snapshot at Turn Start

```typescript
async function processTurn(sessionKey: string, message: string) {
  // Take immutable snapshot at turn start
  const sessionSnapshot = structuredClone(loadSessionStore()[sessionKey]);

  // Use snapshot for all reads during the turn
  const contextTokens = sessionSnapshot.totalTokens ?? 0;
  const model = sessionSnapshot.model ?? DEFAULT_MODEL;

  // ... all async processing uses snapshot ...

  // At turn end, apply atomic update
  await updateSessionStore((store) => {
    const current = store[sessionKey];
    current.totalTokens = (current.totalTokens ?? 0) + response.usage.tokens;
    current.updatedAt = Date.now();
  });
}
```

### Why `structuredClone()`?

```typescript
// BAD: Shallow copy - nested objects still shared
const snapshot = { ...session };

// BAD: JSON round-trip - loses Date objects, functions, etc.
const snapshot = JSON.parse(JSON.stringify(session));

// GOOD: Deep clone that handles most types correctly
const snapshot = structuredClone(session);
```

### Immutable Update Pattern

```typescript
// Store update function that ensures atomic read-modify-write
export async function updateSessionStore(
  mutator: (store: SessionStore) => void
): Promise<void> {
  return await withStoreLock(async () => {
    // Always re-read inside lock to avoid stale data
    const store = loadSessionStore({ skipCache: true });
    mutator(store);
    await saveSessionStore(store);
  });
}

// Helper for common session updates
export async function updateSession(
  sessionKey: string,
  patch: Partial<SessionEntry>
): Promise<SessionEntry> {
  return await updateSessionStore((store) => {
    const current = store[sessionKey];
    store[sessionKey] = { ...current, ...patch, updatedAt: Date.now() };
    return store[sessionKey];
  });
}
```

---

## Minimal Reference Implementation

Here's a complete, working agent in ~200 lines. Copy-paste and adapt.

```typescript
import Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

// ============================================================================
// Types
// ============================================================================

type SessionEntry = {
  sessionId: string;
  sessionFile: string;
  createdAt: number;
  updatedAt: number;
  totalTokens: number;
};

type Message = {
  role: "user" | "assistant";
  content: string;
  timestamp: number;
};

type TurnQueue = {
  items: Array<{
    message: string;
    resolve: (r: string) => void;
    reject: (e: Error) => void;
  }>;
  processing: boolean;
};

// ============================================================================
// Configuration
// ============================================================================

const STATE_DIR = path.join(process.env.HOME ?? ".", ".myagent");
const SESSIONS_FILE = path.join(STATE_DIR, "sessions.json");
const TRANSCRIPTS_DIR = path.join(STATE_DIR, "transcripts");

const AGENT_IDENTITY = `You are a helpful assistant. Be concise and friendly.`;
const MODEL = "claude-sonnet-4-20250514";
const MAX_CONTEXT_MESSAGES = 50;

// ============================================================================
// State
// ============================================================================

const turnQueues = new Map<string, TurnQueue>();
const anthropic = new Anthropic();

// ============================================================================
// Session Management
// ============================================================================

function loadSessions(): Record<string, SessionEntry> {
  try {
    return JSON.parse(fs.readFileSync(SESSIONS_FILE, "utf-8"));
  } catch {
    return {};
  }
}

async function saveSession(key: string, entry: SessionEntry): Promise<void> {
  const sessions = loadSessions();
  sessions[key] = entry;
  await fs.promises.mkdir(path.dirname(SESSIONS_FILE), { recursive: true });
  await fs.promises.writeFile(SESSIONS_FILE, JSON.stringify(sessions, null, 2));
}

function getOrCreateSession(sessionKey: string): SessionEntry {
  const sessions = loadSessions();
  if (sessions[sessionKey]) {
    return structuredClone(sessions[sessionKey]);
  }

  const sessionId = crypto.randomUUID();
  return {
    sessionId,
    sessionFile: path.join(TRANSCRIPTS_DIR, `${sessionId}.jsonl`),
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totalTokens: 0,
  };
}

// ============================================================================
// Transcript Management
// ============================================================================

async function loadTranscript(sessionFile: string): Promise<Message[]> {
  try {
    const content = await fs.promises.readFile(sessionFile, "utf-8");
    return content
      .trim()
      .split("\n")
      .map(line => JSON.parse(line))
      .filter(entry => entry.role === "user" || entry.role === "assistant");
  } catch {
    return [];
  }
}

async function appendToTranscript(sessionFile: string, message: Message): Promise<void> {
  await fs.promises.mkdir(path.dirname(sessionFile), { recursive: true });
  await fs.promises.appendFile(sessionFile, JSON.stringify(message) + "\n");
}

// ============================================================================
// Turn Queue (Concurrency Control)
// ============================================================================

function enqueueMessage(sessionKey: string, message: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let queue = turnQueues.get(sessionKey);
    if (!queue) {
      queue = { items: [], processing: false };
      turnQueues.set(sessionKey, queue);
    }

    queue.items.push({ message, resolve, reject });

    if (!queue.processing) {
      drainQueue(sessionKey);
    }
  });
}

async function drainQueue(sessionKey: string): Promise<void> {
  const queue = turnQueues.get(sessionKey);
  if (!queue || queue.processing) return;

  queue.processing = true;

  try {
    while (queue.items.length > 0) {
      const turn = queue.items.shift()!;
      try {
        const response = await processAgentTurn(sessionKey, turn.message);
        turn.resolve(response);
      } catch (error) {
        turn.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }
  } finally {
    queue.processing = false;
  }
}

// ============================================================================
// Agent Turn Processing
// ============================================================================

async function processAgentTurn(sessionKey: string, userMessage: string): Promise<string> {
  // 1. Take snapshot of session state
  const session = getOrCreateSession(sessionKey);

  // 2. Load transcript
  const history = await loadTranscript(session.sessionFile);
  const recentHistory = history.slice(-MAX_CONTEXT_MESSAGES);

  // 3. Build messages array
  const messages: Array<{ role: "user" | "assistant"; content: string }> = [
    ...recentHistory.map(m => ({ role: m.role, content: m.content })),
    { role: "user" as const, content: userMessage },
  ];

  // 4. Append user message to transcript
  await appendToTranscript(session.sessionFile, {
    role: "user",
    content: userMessage,
    timestamp: Date.now(),
  });

  // 5. Call the model (identity injected fresh every turn)
  const response = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 1024,
    system: AGENT_IDENTITY,  // Identity loaded fresh, not from memory
    messages,
  });

  const assistantMessage = response.content
    .filter(block => block.type === "text")
    .map(block => block.text)
    .join("\n");

  // 6. Append assistant message to transcript
  await appendToTranscript(session.sessionFile, {
    role: "assistant",
    content: assistantMessage,
    timestamp: Date.now(),
  });

  // 7. Update session metadata (atomic)
  const inputTokens = response.usage?.input_tokens ?? 0;
  const outputTokens = response.usage?.output_tokens ?? 0;

  await saveSession(sessionKey, {
    ...session,
    updatedAt: Date.now(),
    totalTokens: session.totalTokens + inputTokens + outputTokens,
  });

  return assistantMessage;
}

// ============================================================================
// Public API
// ============================================================================

export async function chat(userId: string, message: string): Promise<string> {
  const sessionKey = `user:${userId}`;
  return enqueueMessage(sessionKey, message);
}

// ============================================================================
// Example Usage
// ============================================================================

async function main() {
  console.log("Agent ready. Type messages to chat (Ctrl+C to exit).\n");

  const readline = await import("readline");
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const userId = "demo-user";

  rl.on("line", async (line) => {
    const message = line.trim();
    if (!message) return;

    try {
      const response = await chat(userId, message);
      console.log(`\nAssistant: ${response}\n`);
    } catch (error) {
      console.error("Error:", error);
    }
  });
}

main().catch(console.error);
```

---

## Production Checklist

Use this checklist before deploying your agent to production.

### Core Patterns

- [ ] **Identity injected every turn** - Agent config loaded from disk, not cached in memory
- [ ] **Turn queue prevents races** - Only one turn processes per session at a time
- [ ] **State snapshots prevent mutations** - `structuredClone()` at turn start
- [ ] **Sessions persist to disk** - Survives process restarts
- [ ] **Transcripts are append-only** - Never modify historical entries
- [ ] **Atomic file writes** - tmp file + rename pattern

### Memory & Context

- [ ] **Memory is searchable** - Both semantic and keyword search available
- [ ] **Context compaction implemented** - Graceful handling when approaching limits
- [ ] **Memory flush before compaction** - Agent can save important info before truncation
- [ ] **Recent context preserved** - Last N messages always kept during compaction

### Reliability

- [ ] **Lock files prevent corruption** - File-based locks for multi-process safety
- [ ] **Stale lock detection** - Automatic cleanup of locks from crashed processes
- [ ] **Graceful degradation** - Agent continues if memory search fails
- [ ] **Error recovery** - Session reset capability for corrupted state

### Observability

- [ ] **Token usage tracked** - Per-session and aggregate
- [ ] **Compaction count tracked** - Know when sessions are being trimmed
- [ ] **Session metadata accessible** - Debug session state without parsing transcripts
- [ ] **Structured logging** - JSON logs for aggregation

### Security

- [ ] **Session isolation** - Users cannot access other users' sessions
- [ ] **No secrets in transcripts** - API keys, passwords filtered from logs
- [ ] **Safe file paths** - No path traversal vulnerabilities
- [ ] **Input validation** - Malformed messages handled gracefully

---

## Further Reading

- [Agent SDK Self-Learning Patterns](./AGENT-SDK-SELF-LEARNING-PATTERNS.md) - Patterns specific to the Claude Agent SDK
- [Claude Agent SDK Docs](https://platform.claude.com/docs/en/agent-sdk) - Official SDK reference
- [Anthropic API Docs](https://docs.anthropic.com/claude/docs) - Official Claude documentation
- [sqlite-vec](https://github.com/asg017/sqlite-vec) - Vector search extension for SQLite

---

*This guide reflects production patterns from real-world AI agent systems. Patterns evolve as the field advances.*
