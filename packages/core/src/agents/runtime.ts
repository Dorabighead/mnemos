import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { LLMMessage, LLMPort } from "../ports/index.js";
import { LLMHttpError } from "../evolution/llm-client.js";
import { utcNowIso } from "../storage/markdown.js";

export interface AgentTool<TInput = any> {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  execute: (input: TInput) => Promise<unknown> | unknown;
}

export function defineAgentTool<TInput>(tool: AgentTool<TInput>): AgentTool {
  return tool;
}

export interface TraceEvent {
  runId: string;
  timestamp: string;
  agent: string;
  step: number;
  kind: "start" | "tool_call" | "tool_result" | "final" | "error" | "gate";
  thought?: string;
  toolName?: string;
  durationMs?: number;
  payload?: unknown;
}

export class TraceLogger {
  public readonly runId: string;
  public readonly filePath: string;
  private readonly events: TraceEvent[] = [];
  private readonly onEvent?: (event: TraceEvent) => void;

  constructor(stateDir: string, runId?: string, onEvent?: (event: TraceEvent) => void) {
    this.runId = runId ?? `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    this.onEvent = onEvent;
    const dir = path.join(path.resolve(stateDir), "traces");
    fs.mkdirSync(dir, { recursive: true });
    this.filePath = path.join(dir, `${this.runId}.jsonl`);
  }

  public log(event: Omit<TraceEvent, "runId" | "timestamp">): void {
    const full: TraceEvent = {
      runId: this.runId,
      timestamp: utcNowIso(),
      ...event,
    };
    this.events.push(full);
    fs.appendFileSync(this.filePath, `${JSON.stringify(full)}\n`, "utf-8");
    this.onEvent?.(full);
  }

  public getEvents(): TraceEvent[] {
    return [...this.events];
  }
}

export function listTraceRuns(stateDir: string, limit = 20): Array<{ runId: string; updatedAt: string; steps: number }> {
  const dir = path.join(path.resolve(stateDir), "traces");
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .map((f) => {
      const full = path.join(dir, f);
      const stat = fs.statSync(full);
      const lines = fs
        .readFileSync(full, "utf-8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0).length;
      return {
        runId: f.slice(0, -6),
        updatedAt: stat.mtime.toISOString(),
        steps: lines,
        mtimeMs: stat.mtimeMs,
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit);

  return files.map(({ runId, updatedAt, steps }) => ({ runId, updatedAt, steps }));
}

export function readTraceRun(stateDir: string, runId: string): TraceEvent[] {
  const safeId = runId.replace(/[^a-zA-Z0-9_-]/g, "");
  const filePath = path.join(path.resolve(stateDir), "traces", `${safeId}.jsonl`);
  if (!fs.existsSync(filePath)) return [];
  return fs
    .readFileSync(filePath, "utf-8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as TraceEvent);
}

const StepEnvelopeSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("tool_call"),
    thought: z.string().default(""),
    toolName: z.string(),
    toolInput: z.unknown().default({}),
  }),
  z.object({
    type: z.literal("final"),
    thought: z.string().default(""),
    result: z.unknown(),
  }),
]);

/**
 * Multi-step ReAct Tool-Use Agent Runtime:
 * - Supports iterative tool exploration with strict Zod validation
 * - Enforces maxSteps hard guardrail
 * - Persists every thought, tool call, observation, and final result to TraceLogger
 */
export class AgentRuntime {
  constructor(
    private readonly llm: LLMPort,
    private readonly trace: TraceLogger,
  ) {}

  public async run<TResult>(opts: {
    agentName: string;
    systemPrompt: string;
    userPrompt: string;
    tools: AgentTool[];
    outputSchema: z.ZodType<TResult, z.ZodTypeDef, unknown>;
    maxSteps?: number;
  }): Promise<{ result: TResult; stepsUsed: number }> {
    const maxSteps = Math.max(1, opts.maxSteps ?? 5);
    const toolMap = new Map(opts.tools.map((t) => [t.name, t]));
    const toolCatalog = opts.tools
      .map((t) => `- ${t.name}: ${t.description}`)
      .join("\n");

    const protocolInstruction = [
      opts.systemPrompt,
      "",
      "Available read-only tools:",
      toolCatalog || "(none)",
      "",
      "Respond in STRICT JSON using ONE of two envelopes:",
      '1) To call a tool: {"type":"tool_call","thought":"why you need this","toolName":"<name>","toolInput":{...}}',
      '2) When ready to finish: {"type":"final","thought":"summary of reasoning","result":<final JSON matching required schema>}',
    ].join("\n");

    const messages: LLMMessage[] = [
      { role: "system", content: protocolInstruction },
      { role: "user", content: opts.userPrompt },
    ];

    this.trace.log({
      agent: opts.agentName,
      step: 0,
      kind: "start",
      payload: { maxSteps, toolCount: opts.tools.length },
    });

    for (let step = 1; step <= maxSteps; step++) {
      if (step === maxSteps) {
        messages.push({
          role: "user",
          content: 'Step budget reached. You MUST now return {"type":"final","thought":"...","result":{...}}.',
        });
      }

      const stepStart = Date.now();
      let envelope: z.infer<typeof StepEnvelopeSchema> | null = null;
      let lastParseErr: unknown = null;

      // Self-repair loop: if LLM emits invalid JSON or schema mismatch, feed error back up to 2 retries
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const raw = await this.llm.completeJson(messages, StepEnvelopeSchema);
          envelope = StepEnvelopeSchema.parse(raw);
          break;
        } catch (err) {
          if (err instanceof LLMHttpError && err.status >= 400 && err.status < 500) {
            throw err;
          }
          lastParseErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          this.trace.log({
            agent: opts.agentName,
            step,
            kind: "error",
            durationMs: Date.now() - stepStart,
            payload: { phase: "envelope_parse", attempt, error: msg },
          });
          if (attempt < 3) {
            messages.push({
              role: "user",
              content:
                `Your previous response failed strict JSON/schema validation (${msg}). ` +
                `Repair it immediately and output ONLY a valid {"type":"tool_call",...} or {"type":"final",...} JSON object.`,
            });
          }
        }
      }

      if (!envelope) {
        throw lastParseErr instanceof Error ? lastParseErr : new Error(String(lastParseErr));
      }

      if (envelope.type === "final") {
        let parsed: TResult;
        try {
          parsed = opts.outputSchema.parse(envelope.result);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.trace.log({
            agent: opts.agentName,
            step,
            kind: "error",
            durationMs: Date.now() - stepStart,
            payload: { phase: "final_schema", error: msg },
          });
          messages.push({ role: "assistant", content: JSON.stringify(envelope) });
          messages.push({
            role: "user",
            content: `Final result did not match required output schema (${msg}). Please fix and return {"type":"final","thought":"...","result":{...}}.`,
          });
          continue;
        }
        this.trace.log({
          agent: opts.agentName,
          step,
          kind: "final",
          thought: envelope.thought,
          durationMs: Date.now() - stepStart,
          payload: parsed,
        });
        return { result: parsed, stepsUsed: step };
      }

      const tool = toolMap.get(envelope.toolName);
      this.trace.log({
        agent: opts.agentName,
        step,
        kind: "tool_call",
        thought: envelope.thought,
        toolName: envelope.toolName,
        durationMs: Date.now() - stepStart,
        payload: envelope.toolInput,
      });

      if (!tool) {
        messages.push({
          role: "assistant",
          content: JSON.stringify(envelope),
        });
        messages.push({
          role: "user",
          content: `Tool '${envelope.toolName}' does not exist. Choose from: ${[...toolMap.keys()].join(", ")}`,
        });
        continue;
      }

      try {
        const validatedInput = tool.inputSchema.parse(envelope.toolInput);
        const observation = await tool.execute(validatedInput);
        const obsJson = JSON.stringify(observation).slice(0, 3500);
        this.trace.log({
          agent: opts.agentName,
          step,
          kind: "tool_result",
          toolName: tool.name,
          payload: observation,
        });
        messages.push({ role: "assistant", content: JSON.stringify(envelope) });
        messages.push({
          role: "user",
          content: `Observation from ${tool.name}:\n${obsJson}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.trace.log({
          agent: opts.agentName,
          step,
          kind: "error",
          toolName: tool.name,
          payload: { error: msg },
        });
        messages.push({ role: "assistant", content: JSON.stringify(envelope) });
        messages.push({ role: "user", content: `Tool error: ${msg}` });
      }
    }

    throw new Error(`Agent '${opts.agentName}' exhausted maxSteps (${maxSteps}) without producing final output.`);
  }
}
