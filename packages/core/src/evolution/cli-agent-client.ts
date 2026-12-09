import { execFileSync } from "node:child_process";
import type { z } from "zod";
import type { MnemosConfig } from "@mnemos/shared";
import type { LLMMessage, LLMPort } from "../ports/index.js";
import { OpenAICompatibleClient, extractJsonObject, resolveLLMApiKey } from "./llm-client.js";

export interface CliBinarySpec {
  kind: "claude" | "codex";
  command: string;
  useShell: boolean;
}

export type ExecFileLike = (
  file: string,
  args: readonly string[],
  options: {
    encoding?: BufferEncoding;
    input?: string;
    stdio?: "ignore" | "pipe";
    timeout?: number;
    maxBuffer?: number;
    shell?: boolean;
  },
) => string | Buffer;

/** Headless CLI executor (`claude -p` or `codex exec -`) implementing LLMPort for users without API keys. */
export class CliAgentClient implements LLMPort {
  private readonly spec: CliBinarySpec;
  private readonly execFn: ExecFileLike;

  constructor(spec?: CliBinarySpec | "claude" | "codex", execFn?: ExecFileLike) {
    this.execFn = execFn ?? ((file, args, opts) => execFileSync(file, args, opts));
    if (typeof spec === "string") {
      const isWin = process.platform === "win32";
      this.spec = {
        kind: spec,
        command: isWin ? `${spec}.cmd` : spec,
        useShell: isWin,
      };
    } else {
      this.spec = spec ?? CliAgentClient.detectBinary(process.platform, this.execFn);
    }
  }

  public static detectBinary(
    platform: NodeJS.Platform = process.platform,
    execFn: ExecFileLike = (file, args, opts) => execFileSync(file, args, opts),
  ): CliBinarySpec {
    const candidates: CliBinarySpec[] =
      platform === "win32"
        ? [
            { kind: "claude", command: "claude.cmd", useShell: true },
            { kind: "claude", command: "claude.exe", useShell: false },
            { kind: "claude", command: "claude", useShell: false },
            { kind: "codex", command: "codex.cmd", useShell: true },
            { kind: "codex", command: "codex.exe", useShell: false },
            { kind: "codex", command: "codex", useShell: false },
          ]
        : [
            { kind: "claude", command: "claude", useShell: false },
            { kind: "codex", command: "codex", useShell: false },
          ];

    for (const c of candidates) {
      try {
        execFn(c.command, ["--version"], {
          stdio: "ignore",
          timeout: 3000,
          shell: c.useShell,
        });
        return c;
      } catch {
        // try next candidate
      }
    }
    throw new Error(
      "cli_agent executor selected, but neither `claude` nor `codex` CLI was found in PATH.",
    );
  }

  public async completeJson<T>(messages: LLMMessage[], schema: z.ZodType<T>): Promise<T> {
    const prompt = messages.map((m) => `[${m.role.toUpperCase()}]\n${m.content}`).join("\n\n");
    // Pass prompt via stdin (`input`) rather than argv to avoid Windows 8191-char limit & shell escaping issues.
    const args = this.spec.kind === "claude" ? ["-p"] : ["exec", "-"];
    const raw = String(
      this.execFn(this.spec.command, args, {
        encoding: "utf-8",
        input: prompt,
        timeout: 60_000,
        maxBuffer: 2 * 1024 * 1024,
        shell: this.spec.useShell,
      }),
    );
    return schema.parse(extractJsonObject(raw));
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
