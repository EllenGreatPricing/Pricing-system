import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setup, teardown, type Harness } from './helpers';

describe('serving the web app from the API origin', () => {
  let h: Harness;
  beforeAll(async () => {
    const dist = mkdtempSync(path.join(tmpdir(), 'egf-web-'));
    mkdirSync(path.join(dist, 'assets'));
    writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>app</title>');
    writeFileSync(path.join(dist, 'assets', 'index-abc123.js'), 'console.log(1)');
    writeFileSync(path.join(dist, 'favicon.svg'), '<svg/>');
    writeFileSync(path.join(path.dirname(dist), 'outside-secret.txt'), 'secret');
    h = await setup({ env: { WEB_DIST: dist } });
  });
  afterAll(() => teardown(h));

  const get = (url: string) => h.app.inject({ method: 'GET', url });

  it('serves the page and hashed assets with the right caching', async () => {
    const page = await get('/');
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    expect(page.headers['cache-control']).toBe('no-cache');
    const asset = await get('/assets/index-abc123.js');
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['content-type']).toMatch(/javascript/);
    expect(asset.headers['cache-control']).toMatch(/immutable/);
    expect((await get('/favicon.svg')).headers['content-type']).toBe('image/svg+xml');
  });

  it('hands any page address to the app router', async () => {
    for (const url of ['/staff', '/portal/recipes', '/onboarding/abc?token=x']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('<title>app</title>');
    }
  });

  it('keeps API addresses and missing assets as JSON 404s, not the page', async () => {
    for (const url of ['/v1/nothing-here', '/v1', '/assets/missing.js']) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.json().code).toBe('NOT_FOUND');
    }
    expect((await h.app.inject({ method: 'POST', url: '/staff' })).statusCode).toBe(404);
    expect((await get('/health')).json()).toEqual({ ok: true });
  });

  it('never serves files outside the build folder', async () => {
    for (const url of ['/../outside-secret.txt', '/%2e%2e/outside-secret.txt', '/assets/..%2f..%2foutside-secret.txt']) {
      const res = await get(url);
      expect(res.body, url).not.toContain('secret');
    }
  });
});
