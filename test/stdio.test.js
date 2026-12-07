import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

async function fixture(t, configure = origin => ({ SOURCEDEVS_API_URL: origin })) {
  const requests = [];
  const backend = createServer(async (req, res) => {
    const request = { method: req.method, url: req.url, authorization: req.headers.authorization };
    requests.push(request);
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      request.body = JSON.parse(raw);
      request.contentType = req.headers['content-type'];
      request.idempotencyKey = req.headers['idempotency-key'];
      if (request.body.query === 'disconnect') {
        req.socket.destroy();
        return;
      }
      if (request.body.query === 'unsupported') {
        res.writeHead(404).end();
        return;
      }
    }
    if (req.url === '/api/v1/company/search-history/redirect' || request.body?.query === 'redirect') {
      res.writeHead(302, { Location: '/should-not-be-requested' }).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/company/repositories/company-repo/maintainers') {
      res.end(JSON.stringify({ status: 'success', data: { maintainers: [{
        id: 'maintainer', name: 'Maintainer', email: 'private@example.com', label: 'private@example.com', commitCount: 4, lastCommitAt: null,
      }] } }));
      return;
    }
    const result = req.url === '/api/v1/dev/stats' || request.body?.query === 'no credits'
      ? { status: 'error', message: 'internal error details' }
      : { status: 'success', data: req.method === 'POST' ? { search: { id: 'saved-search' } } : { summary: { remaining: 3 }, plans: ['example'] } };
    res.end(JSON.stringify(result));
  });
  await new Promise(resolve => backend.listen(0, '127.0.0.1', resolve));
  const client = new Client({ name: 'integration-test', version: '1.0.0' });
  t.after(async () => {
    await client.close();
    await new Promise(resolve => backend.close(resolve));
  });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/index.js', import.meta.url))],
    env: configure(`http://127.0.0.1:${backend.address().port}`),
  }));
  return { client, requests };
}

test('discovery instructions connect public results to follow-ups and explain company search costs', async t => {
  const { client } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  assert.match(client.getInstructions(), /up to 10 matches/);
  assert.match(client.getInstructions(), /explicit user approval/);
  const { tools } = await client.listTools();
  const description = name => tools.find(tool => tool.name === name).description;
  assert.match(description('public_find_developers'), /up to 10 matches.*developerId.*public_developer_profile/);
  assert.match(description('public_company_profile'), /companyId from public_find_companies/);
  assert.match(description('company_search_replacement'), /company_repository_maintainers.*one company search credit.*company_billing_summary.*reuse the same requestId/);
});

test('public-only tools validate input and forward the backend query parameters', async t => {
  const { client, requests } = await fixture(t);
  assert.equal(client.getServerVersion()?.name, 'sourcedevs');
  const { tools } = await client.listTools();
  assert.equal(tools.length, 9);
  assert.ok(tools.every(tool => tool.name.startsWith('public_') && tool.annotations.readOnlyHint));
  const invalid = await client.callTool({ name: 'public_top_developers', arguments: { limit: 11 } });
  assert.equal(invalid.isError, true);
  const traversal = await client.callTool({ name: 'public_company_profile', arguments: { id: '..' } });
  assert.equal(traversal.isError, true);
  const result = await client.callTool({ name: 'public_top_developers', arguments: { package: '@scope/pkg', limit: 10 } });
  assert.equal(result.structuredContent.data.summary.remaining, 3);
  assert.deepEqual(requests, [{ method: 'GET', url: '/api/v1/public/top/developers?package=%40scope%2Fpkg&limit=10', authorization: undefined }]);
});

test('signed-in calls send only the raw credential and do not follow redirects', async t => {
  const { client, requests } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  const { tools } = await client.listTools();
  assert.ok(tools.some(tool => tool.name === 'developer_preferences'));
  assert.ok(tools.every(tool => !tool.name.includes('export')));
  await client.callTool({ name: 'public_find_companies', arguments: { query: 'Go & Rust' } });
  const billing = await client.callTool({ name: 'company_billing_summary' });
  assert.deepEqual(billing.structuredContent, { data: { remaining: 3 } });
  const denied = await client.callTool({ name: 'developer_stats' });
  assert.equal(denied.isError, true);
  assert.doesNotMatch(denied.content[0].text, /internal error details|fake-session/);
  const redirected = await client.callTool({ name: 'company_search_history_item', arguments: { id: 'redirect' } });
  assert.equal(redirected.isError, true);
  assert.deepEqual(requests, [
    { method: 'GET', url: '/api/v1/public/companies/search?query=Go+%26+Rust', authorization: undefined },
    { method: 'GET', url: '/api/v1/payment/company/billing', authorization: 'fake-session' },
    { method: 'GET', url: '/api/v1/dev/stats', authorization: 'fake-session' },
    { method: 'GET', url: '/api/v1/company/search-history/redirect', authorization: 'fake-session' },
  ]);
});

test('legacy clients can still sign in without SourceDevs variables', async t => {
  const { client, requests } = await fixture(t, origin => ({ AI_HIRING_API_URL: origin, AI_HIRING_TOKEN: 'legacy-session' }));
  const result = await client.callTool({ name: 'company_billing_summary' });
  assert.equal(result.isError, undefined);
  assert.equal(requests[0].authorization, 'legacy-session');
});

test('the new API origin does not use a legacy credential', async t => {
  const { client } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, AI_HIRING_TOKEN: 'legacy-session' }));
  const { tools } = await client.listTools();
  assert.ok(tools.every(tool => tool.name.startsWith('public_')));
});

test('maintainer lookup returns IDs for replacement searches without exposing emails or labels', async t => {
  const { client, requests } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  const { tools } = await client.listTools();
  const name = 'company_repository_maintainers';
  assert.equal(tools.find(tool => tool.name === name).annotations.readOnlyHint, true);
  const result = await client.callTool({ name, arguments: { id: 'company-repo' } });
  assert.deepEqual(result.structuredContent, { data: { maintainers: [{ id: 'maintainer', name: 'Maintainer', commitCount: 4, lastCommitAt: null }] } });
  assert.doesNotMatch(result.content[0].text, /private@example\.com/);
  assert.deepEqual(requests, [{ method: 'GET', url: '/api/v1/company/repositories/company-repo/maintainers', authorization: 'fake-session' }]);
});

const requestId = 'e4497787-285e-4b01-a511-56c5c3e08ad8';
const searchCases = [
  ['developer_search_text', { query: '  Rust teams  ' }, { mode: 'text', query: 'Rust teams' }],
  ['developer_search_repository', { repoId: 'dev-repo' }, { mode: 'repository', repoId: 'dev-repo' }],
  ['company_search_text', { query: 'Go engineers' }, { mode: 'text', query: 'Go engineers' }],
  ['company_search_repository', { repoId: 'company-repo' }, { mode: 'repository', repoId: 'company-repo' }],
  ['company_search_replacement', { repoId: 'company-repo', contributorId: 'maintainer' }, { mode: 'replacement', repoId: 'company-repo', contributorId: 'maintainer' }],
];

test('signed-in searches use fixed POST routes, mode-specific JSON and company idempotency headers', async t => {
  const { client, requests } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.filter(tool => !tool.annotations.readOnlyHint).map(tool => tool.name), searchCases.map(([name]) => name));
  for (const [index, [name, args, body]] of searchCases.entries()) {
    const company = name.startsWith('company_');
    const tool = tools.find(tool => tool.name === name);
    assert.match(tool.description, /explicit user approval/);
    assert.equal(tool.inputSchema.required.includes('requestId'), company);
    if (company) assert.match(tool.description, /one company search credit/);
    const key = company ? randomUUID() : undefined;
    const result = await client.callTool({ name, arguments: { ...args, approved: true, ...(company ? { requestId: key } : {}) } });
    assert.deepEqual(result.structuredContent, { data: { search: { id: 'saved-search' } } });
    assert.deepEqual(requests[index], {
      method: 'POST',
      url: company ? '/api/v1/company/search/idempotent' : '/api/v1/dev/search',
      authorization: 'fake-session',
      contentType: 'application/json',
      idempotencyKey: key,
      body,
    });
  }
  assert.equal(requests.length, searchCases.length);
});

test('invalid search arguments are rejected before contacting the backend', async t => {
  const { client, requests } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  const invalid = [
    ['developer_search_text', { query: 'Rust' }],
    ['developer_search_text', { query: 'Rust', approved: false }],
    ['developer_search_text', { query: '  ', approved: true }],
    ['developer_search_repository', { repoId: 'https://example.org/repo', approved: true }],
    ['company_search_text', { query: 'Rust', approved: true }],
    ['company_search_text', { query: 'Rust', approved: true, requestId: 'not-a-uuid' }],
    ['company_search_repository', { repoId: 'repo', query: 'Rust', approved: true, requestId }],
    ['company_search_replacement', { repoId: 'repo', approved: true, requestId }],
    ['company_search_text', { query: 'Rust', code: 'raw code', approved: true, requestId }],
  ];
  for (const [name, args] of invalid) {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, true);
  }
  assert.deepEqual(requests, []);
});

test('company failures do not retry or fall back to a different route', async t => {
  const { client, requests } = await fixture(t, origin => ({ SOURCEDEVS_API_URL: origin, SOURCEDEVS_TOKEN: 'fake-session' }));
  const name = 'company_search_text';
  for (const query of ['no credits', 'redirect', 'unsupported']) {
    const result = await client.callTool({ name, arguments: { query, approved: true, requestId: randomUUID() } });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /reuse the same requestId/);
    assert.doesNotMatch(result.content[0].text, /internal error details|fake-session/);
    if (query === 'unsupported') assert.match(result.content[0].text, /supports the idempotent endpoint/);
  }
  const retry = { name, arguments: { query: 'disconnect', approved: true, requestId } };
  const result = await client.callTool(retry);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /outcome is unknown.*reuse the same requestId/);
  assert.equal(requests.length, 4);
  await client.callTool(retry);
  assert.equal(requests.length, 5);
  assert.deepEqual(requests[4], requests[3]);
  assert.ok(requests.every(request => request.url === '/api/v1/company/search/idempotent'));
});
