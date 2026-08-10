import { describe, expect, it, vi } from 'vitest';
import { ApiClient, ApiError } from '../../mcp-server/src/api-client';
import { relationshipsPropose } from '../../mcp-server/src/tools/relationships-propose';

describe('MCP proposal API client', () => {
  it('posts a proposal payload with a bearer access token', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      submission_id: '00000000-0000-4000-8000-000000000010',
      proposal_count: 1,
      status: 'quarantined',
    }), { status: 202, headers: { 'Content-Type': 'application/json' } }));
    const api = new ApiClient({
      baseUrl: 'https://data.example.test/functions/v1',
      accessToken: 'short-lived-oauth-token',
      fetchImpl: fetchImpl as typeof fetch,
    });
    const payload = { idempotency_key: 'proposal-test-0001' };

    const response = await api.post('/relationship-proposals', payload);

    expect(response.status).toBe('quarantined');
    expect(fetchImpl).toHaveBeenCalledOnce();
    const call = fetchImpl.mock.calls[0];
    expect(call).toBeDefined();
    const [url, init] = call!;
    expect(init).toBeDefined();
    expect(url).toBe('https://data.example.test/functions/v1/relationship-proposals');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toMatchObject({
      Authorization: 'Bearer short-lived-oauth-token',
      'Content-Type': 'application/json',
    });
    expect(JSON.parse(String(init?.body))).toEqual(payload);
  });

  it('surfaces only the endpoint error envelope on rejected proposals', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      error: { code: '42501', message: 'Writer grant or predicate permission denied' },
    }), { status: 403, headers: { 'Content-Type': 'application/json' } }));
    const api = new ApiClient({
      baseUrl: 'https://data.example.test/functions/v1',
      accessToken: 'denied-token',
      fetchImpl: fetchImpl as typeof fetch,
    });

    const error = await api.post('/relationship-proposals', {}).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: '42501',
      message: 'Writer grant or predicate permission denied',
      httpStatus: 403,
    });
  });

  it('routes the stdio writer tool only through the proposal endpoint', async () => {
    const calls: Array<{ path: string; payload: Record<string, unknown> }> = [];
    const api = {
      post: async (path: string, payload: Record<string, unknown>) => {
        calls.push({ path, payload });
        return {
          submission_id: '00000000-0000-4000-8000-000000000011',
          proposal_count: 1,
          status: 'quarantined',
        };
      },
    } as unknown as ApiClient;
    const input = {
      idempotency_key: 'proposal-test-0002',
      evidence: {
        source_type: 'official_registry' as const,
        source_uri: 'https://registry.example.test/1',
        media_type: 'text/plain',
        content_base64: 'ZXZpZGVuY2U=',
        content_sha256: 'ab'.repeat(32),
        retrieved_at: '2026-08-02T12:00:00Z',
        connector_name: 'test',
        connector_version: '1.0.0',
      },
      proposals: [{
        subject_entity_id: '00000000-0000-4000-8000-000000000001',
        predicate: 'director_of',
        object_entity_id: '00000000-0000-4000-8000-000000000002',
        evidence_locator: { line: 1 },
      }],
    };

    const result = await relationshipsPropose.handler(input, { api });

    expect(calls).toEqual([{ path: '/relationship-proposals', payload: input }]);
    expect(result.text).toContain('Quarantined 1 relationship proposal');
  });
});
