import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export type TorCurlRequest = {
  url: string;
  method?: 'GET' | 'POST' | 'PATCH';
  headers?: Record<string, string>;
  body?: string;
  torSocks?: string;
  timeoutSeconds?: number;
  retries?: number;
  followRedirects?: boolean;
};

export type TorCurlResponse = {
  status: number;
  body: string;
};

export type TorCurlDownloadRequest = Omit<TorCurlRequest, 'body' | 'method'> & {
  outputPath: string;
  maxBytes?: number;
};

export type TorCurlDownloadResponse = {
  status: number;
  bytes: number;
};

function configValue(value: string) {
  if (/[\r\n\0]/.test(value)) throw new Error('curl configuration values cannot contain control characters');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function validateSocks(value: string) {
  if (!/^(?:127\.0\.0\.1|localhost):\d{2,5}$/.test(value)) {
    throw new Error('Tor SOCKS proxy must be a loopback host and port, for example 127.0.0.1:19050');
  }
  const port = Number(value.slice(value.lastIndexOf(':') + 1));
  if (port < 1 || port > 65535) throw new Error('Tor SOCKS proxy port is invalid');
}

function curlConfig(request: TorCurlRequest) {
  const parsedUrl = new URL(request.url);
  if (parsedUrl.protocol !== 'https:') throw new Error(`Refusing non-HTTPS request: ${parsedUrl.origin}`);
  if (parsedUrl.username || parsedUrl.password) throw new Error('Refusing a URL with embedded credentials');
  if (request.torSocks) validateSocks(request.torSocks);

  return [
    'silent',
    'show-error',
    ...(request.followRedirects ? ['location'] : []),
    'compressed',
    'proto = "=https"',
    'proto-redir = "=https"',
    `connect-timeout = ${Math.min(request.timeoutSeconds ?? 60, 30)}`,
    `max-time = ${request.timeoutSeconds ?? 60}`,
    `retry = ${request.retries ?? 2}`,
    'retry-delay = 2',
    'retry-all-errors',
    `url = ${configValue(parsedUrl.toString())}`,
    `request = ${configValue(request.method ?? 'GET')}`,
    ...(request.torSocks ? [`socks5-hostname = ${configValue(request.torSocks)}`] : []),
    ...Object.entries(request.headers ?? {}).map(([name, value]) => {
      if (!/^[A-Za-z0-9-]+$/.test(name)) throw new Error(`Invalid HTTP header name: ${name}`);
      return `header = ${configValue(`${name}: ${value}`)}`;
    }),
  ].join('\n');
}

async function runCurl(args: string[], config: string, maximumOutputBytes: number) {
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn('curl', args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let exceededOutputLimit = false;
    child.stdout.on('data', (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > maximumOutputBytes) {
        exceededOutputLimit = true;
        child.kill('SIGKILL');
        return;
      }
      stdout.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => resolve({
      stdout: Buffer.concat(stdout).toString('utf8'),
      stderr: exceededOutputLimit
        ? 'curl output exceeded the configured in-memory limit'
        : Buffer.concat(stderr).toString('utf8'),
      code,
    }));
    child.stdin.end(`${config}\n`);
  });
}

function curlStatus(result: { stdout: string; stderr: string; code: number | null }, marker: string) {
  const markerIndex = result.stdout.lastIndexOf(`\n${marker}`);
  if (markerIndex < 0) {
    throw new Error(`curl did not return an HTTP status${result.stderr ? `: ${result.stderr.trim()}` : ''}`);
  }
  const status = Number(result.stdout.slice(markerIndex + marker.length + 1));
  if (result.code !== 0 || !Number.isInteger(status)) {
    throw new Error(`curl request failed${result.stderr ? `: ${result.stderr.trim()}` : ''}`);
  }
  return { markerIndex, status };
}

export async function torCurl(request: TorCurlRequest): Promise<TorCurlResponse> {
  const marker = '__POLI_TRACK_HTTP_STATUS__:';
  const config = curlConfig(request);

  let temporaryDirectory: string | null = null;
  const args = ['--config', '-', '--write-out', `\n${marker}%{http_code}`];
  if (request.body !== undefined) {
    temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'poli-track-curl-'));
    fs.chmodSync(temporaryDirectory, 0o700);
    const bodyPath = path.join(temporaryDirectory, 'request-body');
    fs.writeFileSync(bodyPath, request.body, { mode: 0o600 });
    args.push('--data-binary', `@${bodyPath}`);
  }

  try {
    const result = await runCurl(args, config, 64 * 1024 * 1024);
    const { markerIndex, status } = curlStatus(result, marker);
    const body = result.stdout.slice(0, markerIndex);
    return { status, body };
  } finally {
    if (temporaryDirectory) fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  }
}

export async function torCurlToFile(request: TorCurlDownloadRequest): Promise<TorCurlDownloadResponse> {
  const maximumBytes = request.maxBytes ?? 512 * 1024 * 1024;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 1 || maximumBytes > 2 * 1024 * 1024 * 1024) {
    throw new Error('Download maxBytes must be an integer between 1 byte and 2 GiB');
  }

  const outputPath = path.resolve(request.outputPath);
  if (fs.existsSync(outputPath)) throw new Error(`Refusing to overwrite an existing download: ${outputPath}`);
  const outputDirectory = path.dirname(outputPath);
  if (!fs.existsSync(outputDirectory) || !fs.statSync(outputDirectory).isDirectory()) {
    throw new Error(`Download directory does not exist: ${outputDirectory}`);
  }

  const marker = '__POLI_TRACK_HTTP_STATUS__:';
  const config = curlConfig({ ...request, method: 'GET' });
  const args = [
    '--config', '-',
    '--output', outputPath,
    '--max-filesize', String(maximumBytes),
    '--write-out', `\n${marker}%{http_code}`,
  ];

  const reservedFile = fs.openSync(outputPath, 'wx', 0o600);
  fs.closeSync(reservedFile);
  try {
    const result = await runCurl(args, config, 1024 * 1024);
    const { status } = curlStatus(result, marker);
    if (status < 200 || status >= 300) throw new Error(`Download returned HTTP ${status}`);
    const bytes = fs.statSync(outputPath).size;
    if (bytes < 1 || bytes > maximumBytes) throw new Error(`Downloaded file size ${bytes} is outside the allowed range`);
    fs.chmodSync(outputPath, 0o600);
    return { status, bytes };
  } catch (error) {
    fs.rmSync(outputPath, { force: true });
    throw error;
  }
}

export function assertSuccessful(response: TorCurlResponse, context: string): string {
  if (response.status < 200 || response.status >= 300) {
    const safeBody = response.body.replace(/[\r\n]+/g, ' ').slice(0, 500);
    throw new Error(`${context} returned HTTP ${response.status}${safeBody ? `: ${safeBody}` : ''}`);
  }
  return response.body;
}
