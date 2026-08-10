import { spawn } from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import process from "node:process";

export type DeviceSecrets = {
  request_private_key_pem: string;
  age_identity: string;
};

export interface DeviceSecretStore {
  put(itemId: string, secrets: DeviceSecrets): Promise<void>;
  get(itemId: string): Promise<DeviceSecrets>;
  clear(itemId: string): Promise<void>;
}

type CommandResult = { stdout: Buffer; exitCode: number | null; signal: NodeJS.Signals | null };

function validateItemId(itemId: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(itemId)) {
    throw new Error("INVALID_SECRET_ITEM_ID");
  }
}

export function parseDeviceSecrets(value: unknown): DeviceSecrets {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("INVALID_DEVICE_SECRET");
  const candidate = value as Partial<DeviceSecrets>;
  if (typeof candidate.request_private_key_pem !== "string"
      || !candidate.request_private_key_pem.startsWith("-----BEGIN PRIVATE KEY-----")
      || candidate.request_private_key_pem.length > 16_384
      || typeof candidate.age_identity !== "string"
      || !/^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{20,4096}$/.test(candidate.age_identity)) {
    throw new Error("INVALID_DEVICE_SECRET");
  }
  return {
    request_private_key_pem: candidate.request_private_key_pem,
    age_identity: candidate.age_identity,
  };
}

function executableFromEnvironment(): string {
  const configured = process.env.POLI_COMPANION_SECRET_TOOL;
  if (configured === undefined) return "/usr/bin/secret-tool";
  if (!configured.startsWith("/") || configured.length > 4096 || configured.includes("\0")) {
    throw new Error("INVALID_SECRET_TOOL_PATH");
  }
  return configured;
}

function validateExecutable(executable: string): string {
  let resolved: string;
  try {
    resolved = realpathSync(executable);
    const file = lstatSync(resolved);
    const currentUid = typeof process.getuid === "function" ? process.getuid() : undefined;
    if (!file.isFile() || (file.mode & 0o022) !== 0
        || currentUid !== undefined && file.uid !== 0 && file.uid !== currentUid) {
      throw new Error("unsafe");
    }
  } catch {
    throw new Error("SECRET_STORE_UNAVAILABLE");
  }
  return resolved;
}

function secretToolEnvironment(): NodeJS.ProcessEnv {
  const allowed = [
    "DBUS_SESSION_BUS_ADDRESS", "HOME", "XDG_RUNTIME_DIR", "LANG", "LC_ALL",
    "DISPLAY", "WAYLAND_DISPLAY",
  ];
  return Object.fromEntries(allowed.flatMap((name) =>
    process.env[name] === undefined ? [] : [[name, process.env[name]]]
  ));
}

export class SecretServiceStore implements DeviceSecretStore {
  readonly #executable: string;
  readonly #timeoutMilliseconds: number;

  constructor(executable = executableFromEnvironment(), timeoutMilliseconds = 120_000) {
    if (!executable.startsWith("/") || executable.includes("\0") || executable.length > 4096
        || !Number.isSafeInteger(timeoutMilliseconds)
        || timeoutMilliseconds < 1_000 || timeoutMilliseconds > 300_000) {
      throw new Error("INVALID_SECRET_STORE_CONFIGURATION");
    }
    this.#executable = validateExecutable(executable);
    this.#timeoutMilliseconds = timeoutMilliseconds;
  }

  async #run(arguments_: string[], stdin?: Buffer): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.#executable, arguments_, {
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        env: secretToolEnvironment(),
      });
      const stdout: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let settled = false;
      const wipeChunks = () => {
        for (const chunk of stdout) chunk.fill(0);
        stdout.length = 0;
      };
      const finish = (error?: Error, result?: CommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          wipeChunks();
          reject(error);
        }
        else resolve(result!);
      };
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(new Error("SECRET_STORE_TIMEOUT"));
      }, this.#timeoutMilliseconds);
      timer.unref();
      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > 128 * 1024) {
          chunk.fill(0);
          child.kill("SIGKILL");
          finish(new Error("SECRET_STORE_RESPONSE_TOO_LARGE"));
          return;
        }
        const copy = Buffer.from(chunk);
        chunk.fill(0);
        stdout.push(copy);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        chunk.fill(0);
        if (stderrBytes > 128 * 1024) {
          child.kill("SIGKILL");
          finish(new Error("SECRET_STORE_RESPONSE_TOO_LARGE"));
        }
      });
      child.once("error", () => finish(new Error("SECRET_STORE_UNAVAILABLE")));
      child.once("close", (exitCode, signal) => {
        const combined = Buffer.concat(stdout);
        wipeChunks();
        finish(undefined, { stdout: combined, exitCode, signal });
      });
      child.stdin.once("error", () => {
        child.kill("SIGKILL");
        finish(new Error("SECRET_STORE_UNAVAILABLE"));
      });
      child.stdin.end(stdin);
    });
  }

  #attributes(itemId: string): string[] {
    validateItemId(itemId);
    return ["application", "poli-track-os", "purpose", "newsroom-companion", "device-id", itemId];
  }

  async put(itemId: string, secrets: DeviceSecrets): Promise<void> {
    const validated = parseDeviceSecrets(secrets);
    const payload = Buffer.from(JSON.stringify(validated), "utf8");
    try {
      const result = await this.#run([
        "store", `--label=Poli-Track newsroom companion ${itemId}`,
        ...this.#attributes(itemId),
      ], payload);
      try {
        if (result.exitCode !== 0 || result.signal !== null) throw new Error("SECRET_STORE_WRITE_FAILED");
      } finally {
        result.stdout.fill(0);
      }
    } finally {
      payload.fill(0);
    }
  }

  async get(itemId: string): Promise<DeviceSecrets> {
    const result = await this.#run(["lookup", ...this.#attributes(itemId)]);
    if (result.exitCode !== 0 || result.signal !== null || result.stdout.length === 0) {
      result.stdout.fill(0);
      throw new Error("DEVICE_SECRET_NOT_FOUND");
    }
    try {
      return parseDeviceSecrets(JSON.parse(result.stdout.toString("utf8")) as unknown);
    } catch (error) {
      if (error instanceof Error && error.message === "INVALID_DEVICE_SECRET") throw error;
      throw new Error("INVALID_DEVICE_SECRET");
    } finally {
      result.stdout.fill(0);
    }
  }

  async clear(itemId: string): Promise<void> {
    const result = await this.#run(["clear", ...this.#attributes(itemId)]);
    result.stdout.fill(0);
    if (result.exitCode !== 0 || result.signal !== null) throw new Error("SECRET_STORE_CLEAR_FAILED");
  }
}

export function secretServiceStore(): DeviceSecretStore {
  return new SecretServiceStore();
}
