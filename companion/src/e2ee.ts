import { createHash, randomUUID } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { link, lstat, open, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Decrypter, Encrypter, generateIdentity, identityToRecipient } from "age-encryption";

const MAXIMUM_RECIPIENTS = 64;
const DEFAULT_MAXIMUM_PLAINTEXT_BYTES = 2 * 1024 ** 3;
const recipientPattern = /^age1[a-z0-9]{20,4096}$/;
const identityPattern = /^AGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{20,4096}$/;

export async function generateAgeDeviceIdentity(): Promise<{ identity: string; recipient: string }> {
  const identity = await generateIdentity();
  return { identity, recipient: await deriveAgeRecipient(identity) };
}

export async function deriveAgeRecipient(identity: string): Promise<string> {
  if (!identityPattern.test(identity)) throw new Error("INVALID_AGE_IDENTITY");
  const recipient = await identityToRecipient(identity);
  if (!recipientPattern.test(recipient)) throw new Error("INVALID_AGE_RECIPIENT");
  return recipient;
}

export async function encryptEvidenceFile(options: {
  inputPath: string;
  outputPath: string;
  authorizedRecipients: string[];
  recoveryRecipient: string;
  maximumPlaintextBytes?: number;
}): Promise<{ plaintextSha256: string; ciphertextSha256: string; recipients: string[] }> {
  const maximum = boundedMaximum(options.maximumPlaintextBytes);
  const authorized = [...new Set(options.authorizedRecipients)];
  if (!authorized.length || authorized.length >= MAXIMUM_RECIPIENTS) throw new Error("INVALID_AGE_RECIPIENT_COUNT");
  if (authorized.includes(options.recoveryRecipient)) throw new Error("RECOVERY_RECIPIENT_MUST_BE_DISTINCT");
  const recipients = [...authorized, options.recoveryRecipient];
  if (recipients.some((recipient) => !recipientPattern.test(recipient))) throw new Error("INVALID_AGE_RECIPIENT");

  const input = await openRegularNoFollow(options.inputPath, maximum);
  let plaintextSha256: string;
  let ciphertextSha256: string;
  try {
    const before = await input.handle.stat();
    const encrypter = new Encrypter();
    for (const recipient of recipients) encrypter.addRecipient(recipient);
    const source = Readable.toWeb(input.handle.createReadStream({ autoClose: false })) as ReadableStream<Uint8Array>;
    const plaintext = sha256Stream(source);
    const encrypted = await encrypter.encrypt(plaintext.stream);
    const ciphertext = sha256Stream(encrypted);
    await writePrivateAtomic(options.outputPath, ciphertext.stream, encrypted.size(before.size));
    plaintextSha256 = plaintext.digest();
    ciphertextSha256 = ciphertext.digest();
    const after = await input.handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
      await unlink(options.outputPath).catch(() => undefined);
      throw new Error("PLAINTEXT_CHANGED_DURING_ENCRYPTION");
    }
  } finally {
    await input.handle.close();
  }
  return {
    plaintextSha256,
    ciphertextSha256,
    recipients,
  };
}

export async function decryptEvidenceFile(options: {
  inputPath: string;
  outputPath: string;
  identity: string;
  maximumPlaintextBytes?: number;
}): Promise<{ plaintextSha256: string; ciphertextSha256: string }> {
  if (!identityPattern.test(options.identity)) throw new Error("INVALID_AGE_IDENTITY");
  const maximum = boundedMaximum(options.maximumPlaintextBytes);
  const input = await openRegularNoFollow(options.inputPath, maximum + 1024 * 1024);
  let plaintextSha256: string;
  let ciphertextSha256: string;
  try {
    const before = await input.handle.stat();
    const decrypter = new Decrypter();
    decrypter.addIdentity(options.identity);
    const source = Readable.toWeb(input.handle.createReadStream({ autoClose: false })) as ReadableStream<Uint8Array>;
    const ciphertext = sha256Stream(source);
    const decrypted = await decrypter.decrypt(ciphertext.stream);
    const expectedSize = decrypted.size(before.size);
    if (expectedSize > maximum) throw new Error("DECRYPTED_EVIDENCE_TOO_LARGE");
    const plaintext = sha256Stream(decrypted);
    await writePrivateAtomic(options.outputPath, plaintext.stream, expectedSize);
    plaintextSha256 = plaintext.digest();
    ciphertextSha256 = ciphertext.digest();
  } finally {
    await input.handle.close();
  }
  return {
    plaintextSha256,
    ciphertextSha256,
  };
}

function boundedMaximum(value = DEFAULT_MAXIMUM_PLAINTEXT_BYTES): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > DEFAULT_MAXIMUM_PLAINTEXT_BYTES) {
    throw new Error("INVALID_EVIDENCE_SIZE_BOUND");
  }
  return value;
}

async function openRegularNoFollow(filePath: string, maximumBytes: number) {
  if (!path.isAbsolute(filePath)) throw new Error("EVIDENCE_PATH_MUST_BE_ABSOLUTE");
  const handle = await open(filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maximumBytes) throw new Error("UNSUPPORTED_OR_OVERSIZED_EVIDENCE");
    return { handle };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function writePrivateAtomic(outputPath: string, stream: ReadableStream<Uint8Array>, expectedBytes: number): Promise<void> {
  if (!path.isAbsolute(outputPath)) throw new Error("EVIDENCE_PATH_MUST_BE_ABSOLUTE");
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || expectedBytes > DEFAULT_MAXIMUM_PLAINTEXT_BYTES + 1024 * 1024) {
    throw new Error("INVALID_AGE_OUTPUT_SIZE");
  }
  const parent = await realpath(path.dirname(outputPath));
  const output = path.join(parent, path.basename(outputPath));
  if (output !== path.resolve(outputPath)) throw new Error("UNSAFE_EVIDENCE_OUTPUT_PATH");
  try {
    await lstat(output);
    throw new Error("EVIDENCE_OUTPUT_EXISTS");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = path.join(parent, `.${path.basename(output)}.tmp-${process.pid}-${randomUUID()}`);
  try {
    await pipeline(
      Readable.fromWeb(stream),
      (await open(temporary, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY | (fsConstants.O_NOFOLLOW ?? 0), 0o600)).createWriteStream(),
    );
    const tempHandle = await open(temporary, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    try {
      const result = await tempHandle.stat();
      if (!result.isFile() || result.size !== expectedBytes) throw new Error("AGE_OUTPUT_SIZE_MISMATCH");
      await tempHandle.sync();
    } finally {
      await tempHandle.close();
    }
    await link(temporary, output);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}

function sha256Stream(stream: ReadableStream<Uint8Array>): {
  stream: ReadableStream<Uint8Array>;
  digest: () => string;
} {
  const hash = createHash("sha256");
  let finalized = false;
  return {
    stream: stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        hash.update(chunk);
        controller.enqueue(chunk);
      },
    })),
    digest: () => {
      if (finalized) throw new Error("SHA256_STREAM_ALREADY_FINALIZED");
      finalized = true;
      return hash.digest("hex");
    },
  };
}
