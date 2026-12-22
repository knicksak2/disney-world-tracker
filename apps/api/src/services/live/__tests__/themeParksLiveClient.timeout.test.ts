import { describe, expect, it, vi } from 'vitest';

import { UpstreamError, type FetchLike } from '../../catalog/themeparks.js';
import { createThemeParksLiveClient } from '../themeParksLiveClient.js';

describe('createThemeParksLiveClient — request timeout & abort forwarding', () => {
  it('aborts a hung fetch after requestTimeoutMs with UpstreamError(aborted)', async () => {
    const fetchMock = vi.fn<FetchLike>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(init.signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
        });
      });
    });

    const client = createThemeParksLiveClient({
      fetch: fetchMock,
      requestTimeoutMs: 25,
    });

    await expect(client.getEntityLive('park-1')).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('aborts a hung response.json() body read after requestTimeoutMs', async () => {
    const fetchMock = vi.fn<FetchLike>(async (_url, init) => ({
      ok: true,
      status: 200,
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    }) as unknown as Response);

    const client = createThemeParksLiveClient({
      fetch: fetchMock,
      requestTimeoutMs: 25,
    });

    await expect(client.getEntitySchedule('park-1')).rejects.toBeInstanceOf(UpstreamError);
  });

  it('forwards caller-supplied AbortSignal to abort early', async () => {
    const fetchMock = vi.fn<FetchLike>((_url, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('caller aborted'), { name: 'AbortError' }));
        });
      });
    });

    const client = createThemeParksLiveClient({
      fetch: fetchMock,
      requestTimeoutMs: 5_000,
    });

    const controller = new AbortController();
    const promise = client.getEntityLive('park-1', controller.signal);
    controller.abort();

    await expect(promise).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });
  });

  it('handles an already-aborted caller signal immediately', async () => {
    const fetchMock = vi.fn<FetchLike>((_url, init) => {
      expect(init?.signal?.aborted).toBe(true);
      return Promise.reject(Object.assign(new Error('already aborted'), { name: 'AbortError' }));
    });

    const client = createThemeParksLiveClient({
      fetch: fetchMock,
      requestTimeoutMs: 5_000,
    });

    const controller = new AbortController();
    controller.abort();

    await expect(client.getEntityLive('park-1', controller.signal)).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });
  });
});
