import { describe, expect, it } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { torCurl, torCurlToFile } from '../../scripts/tor-curl';

describe('Tor curl boundary validation', () => {
  it('rejects cleartext, embedded credentials, and non-loopback SOCKS proxies before spawning curl', async () => {
    await expect(torCurl({ url: 'http://example.test' })).rejects.toThrow('non-HTTPS');
    await expect(torCurl({ url: 'https://secret@example.test' })).rejects.toThrow('embedded credentials');
    await expect(torCurl({ url: 'https://example.test', torSocks: '10.0.0.2:9050' })).rejects.toThrow('loopback');
    await expect(torCurl({ url: 'https://example.test', headers: { 'Bad\nHeader': 'x' } })).rejects.toThrow('Invalid HTTP header');
  });

  it('applies the same boundary validation to binary downloads', async () => {
    const outputPath = path.join(os.tmpdir(), `poli-track-invalid-download-${process.pid}`);
    await expect(torCurlToFile({
      url: 'http://example.test/dump.zst',
      outputPath,
      torSocks: '127.0.0.1:19050',
    })).rejects.toThrow('non-HTTPS');
    await expect(torCurlToFile({
      url: 'https://example.test/dump.zst',
      outputPath,
      torSocks: '192.168.1.2:9050',
    })).rejects.toThrow('loopback');
  });

  it('refuses unsafe binary download limits and existing output files before spawning curl', async () => {
    const existingPath = import.meta.filename;
    await expect(torCurlToFile({
      url: 'https://example.test/dump.zst',
      outputPath: path.join(os.tmpdir(), `poli-track-invalid-limit-${process.pid}`),
      maxBytes: 0,
    })).rejects.toThrow('maxBytes');
    await expect(torCurlToFile({
      url: 'https://example.test/dump.zst',
      outputPath: existingPath,
    })).rejects.toThrow('Refusing to overwrite');
  });
});
