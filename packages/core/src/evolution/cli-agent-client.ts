import { execFileSync } from "node:child_process";
import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../ports/index.js";
import { OpenAICompatibleClient, resolveLLMApiKey } from "./llm-client.js";

/** Headless CLI executor (`claude -p` or `codex`) implementing LLMPort for users without API keys. */
export class CliAgentClient implements LLMPort {
  private readonly binary: "claude" | "codex";

  constructor(binary?: "claude" | "codex") {
    this.binary = binary ?? CliAgentClient.detectBinary();
  }

  public static detectBinary(): "claude" | "codex" {
    for (const bin of ["claude", "codex"] as const) {
      try {
        execFileSync(bin, ["--version"], { stdio: "ignore", timeout: 3000 });
        return bin;
      } catch {
        // continue
      }
    }
    throw new Error("cli_agent executor selected, but neither `claude` nor `codex` CLI was found in PATH.");
  }

  public async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
    const prompt = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join("\n\n");
    const args = this.binary === "claude" ? ["-p", prompt] : ["exec", prompt];
    const raw = execFileSync(this.binary, args, {
      encoding: "utf-8",
      timeout: 60_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const match = raw.match(/\{[\s\S]*\}/);
    const jsonText = (match ? match[0] : raw).trim();
    return schema.parse(JSON.parse(jsonText));
  }
}

/** Factory selecting OpenAI-compatible API (default) or headless cli_agent based on config.yaml. */
export function createLLMClient(config: MnemosConfig): LLMPort | undefined {
  if (config.evolution_service.executor === "cli_agent") {
    return new CliAgentClient();
  }
  const resolvedKey = resolveLLMApiKey(config.evolution_service);
  return resolvedKey ? new OpenAICompatibleClient(config.evolution_service, resolvedKey) : undefined;
}
