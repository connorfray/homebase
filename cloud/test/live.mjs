// Live checks against the deployed Workers. No sign-in is used: everything here must be refused or be public metadata.
// Run: npm test
// Set these two to your own deployed Workers.
const MEM = process.env.HOMEBASE_MEMORY_URL ?? 'https://homebase-memory.YOUR-SUBDOMAIN.workers.dev';
const AUTH = process.env.HOMEBASE_AUTH_URL ?? 'https://homebase-auth.YOUR-SUBDOMAIN.workers.dev';
let fail = 0;
const check = (what, ok, detail = '') => {
    if (!ok) fail++;
    console.log(`${ok ? 'PASS' : 'FAIL'} | ${what}${detail ? ' | ' + detail : ''}`);
};
const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-test', version: '0' } } };
const post = (url, headers = {}, body = init) =>
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body), redirect: 'manual' });

let r = await post(`${MEM}/mcp`);
check('memory: no token gives 401', r.status === 401, `status ${r.status}`);
check('memory: 401 points at the resource metadata', /resource_metadata=/.test(r.headers.get('www-authenticate') ?? ''));

r = await post(`${MEM}/mcp`, { Authorization: 'Bearer not-a-real-token' });
check('memory: made-up token gives 401', r.status === 401, `status ${r.status}`);

r = await post(`${MEM}/mcp`, {}, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_list', arguments: {} } });
check('memory: tool call without token gives 401', r.status === 401, `status ${r.status}`);
const leaked = await r.text();
check('memory: refusal carries no memory text', !/laptop|project|career/i.test(leaked));

r = await fetch(`${MEM}/mcp`, { redirect: 'manual' });
check('memory: GET without token gives 401', r.status === 401, `status ${r.status}`);

r = await fetch(`${MEM}/.well-known/oauth-protected-resource/mcp`);
const prm = r.ok ? await r.json() : {};
check('memory: resource metadata names this server', prm.resource === `${MEM}/mcp`, String(prm.resource));
check('memory: resource metadata names the sign-in server', Array.isArray(prm.authorization_servers) && prm.authorization_servers[0] === AUTH);

r = await fetch(`${AUTH}/.well-known/oauth-authorization-server`);
const asm = r.ok ? await r.json() : {};
check('auth: metadata issuer is right', asm.issuer === AUTH, String(asm.issuer));
check('auth: authorize endpoint is on the sign-in server', String(asm.authorization_endpoint).startsWith(`${AUTH}/`));
check('auth: PKCE S256 is offered', (asm.code_challenge_methods_supported ?? []).includes('S256'));

r = await fetch(`${AUTH}/authorize`, { redirect: 'manual' });
check('auth: bare /authorize gives no token and no redirect', r.status >= 400 && r.status < 600 && !r.headers.get('location'), `status ${r.status}`);

r = await fetch(`${AUTH}/callback?code=abc&state=made-up`, { redirect: 'manual' });
check('auth: forged callback is refused', r.status === 400 && !r.headers.get('location'), `status ${r.status}`);

r = await fetch(`${AUTH}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=authorization_code&code=made-up&client_id=x&redirect_uri=https://example.com/cb&code_verifier=x' });
check('auth: made-up code gets no token', r.status >= 400 && !/access_token/.test(await r.text()), `status ${r.status}`);

r = await post(`${MEM}/sync`, {}, { push: [] });
check('sync: no key gives 401', r.status === 401, `status ${r.status}`);
r = await post(`${MEM}/sync`, { Authorization: 'Bearer ' + 'x'.repeat(43) }, { push: [] });
check('sync: wrong key gives 401', r.status === 401, `status ${r.status}`);
check('sync: refusal carries no memory text', !/laptop|project|career/i.test(await r.text()));
r = await fetch(`${MEM}/sync`, { redirect: 'manual' });
check('sync: GET is refused', r.status === 405 || r.status === 401, `status ${r.status}`);

for (const p of ['/', '/memories', '/sync/x', '/mcp/x']) {
    r = await fetch(`${MEM}${p}`, { redirect: 'manual' });
    check(`memory: ${p} gives nothing without token`, r.status === 401 || r.status === 404, `status ${r.status}`);
}

console.log(fail === 0 ? '\nLIVE: ALL PASS' : `\nLIVE: ${fail} FAILED`);
process.exit(fail);
