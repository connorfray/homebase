// homebase-auth: the sign-in server for homebase-memory.
// It lets exactly one person in: the GitHub account whose numeric id is ALLOWED_GITHUB_ID.
// Flow: consent page (per client) -> GitHub sign-in -> id check -> token for the memory server.
// Nothing from GitHub is kept: the GitHub token is used once to read the account id and then dropped.
import {
    AuthorizationError,
    CimdFetchError,
    OAuthAuthorizationServer,
    authorizationErrorRedirect,
    type ConsentDescription,
} from '@cloudflare/workers-oauth-provider';
import { env, WorkerEntrypoint } from 'cloudflare:workers';

interface Env {
    OAUTH_KV: KVNamespace;
    ISSUER: string;
    MCP_SERVER_URL: string;
    ALLOWED_GITHUB_ID: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET?: string;
}

const SCOPES = ['memory', 'offline_access'];

const authorizationServer = new OAuthAuthorizationServer<Env>({
    issuer: (env as unknown as Env).ISSUER,
    resources: [(env as unknown as Env).MCP_SERVER_URL],
    scopesSupported: SCOPES,
    clientIdMetadataDocumentEnabled: true,
    clientRegistrationEndpoint: '/oauth/register',
});

const esc = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
    headers.set('Content-Type', 'text/html; charset=utf-8');
    headers.set('Cache-Control', 'no-store');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Referrer-Policy', 'no-referrer');
    if (!headers.has('Content-Security-Policy')) headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https://github.com; frame-ancestors 'none'");
    const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}</style>
<h1>${esc(title)}</h1>${body}`;
    return new Response(html, { status, headers });
}

function consentPage(d: ConsentDescription, handle: string): string {
    const origin = d.clientDomain
        ? `Published by <strong>${esc(d.clientDomain)}</strong>.`
        : 'This app registered itself. Its name is not verified.';
    return `<p><strong>${esc(d.clientName)}</strong> wants to read and change your homebase memory.</p>
<p>${origin} Access will be sent to <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p><strong>This sends access to an app on your computer.</strong> Continue only if you just started signing in from it.</p>' : ''}
<p>Next step: sign in with GitHub. Only the owner's account is accepted.</p>
<form method="post"><input type="hidden" name="handle" value="${esc(handle)}">
<p><button name="decision" value="approve">Allow and sign in</button><button name="decision" value="deny">Deny</button></p></form>`;
}

async function s256(verifier: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function authorize(request: Request, e: Env): Promise<Response> {
    const oauth = authorizationServer.getOAuthApi(e);
    if (!e.GITHUB_CLIENT_ID || !e.GITHUB_CLIENT_SECRET) return page('Sign-in is not set up yet', '<p>The owner has not finished setting up this server.</p>', 503);

    if (request.method === 'GET') {
        const authRequest = await oauth.parseAuthRequest(request);
        const details = await oauth.describeConsent(authRequest);
        const consent = await oauth.beginConsent(authRequest);
        return page('Allow access to homebase memory?', consentPage(details, consent.handle), 200, consent.headers);
    }
    if (request.method === 'POST') {
        const form = await request.formData();
        const handle = String(form.get('handle') ?? '');
        if (form.get('decision') !== 'approve') {
            const denied = await oauth.denyConsent(request, handle);
            return new Response(null, { status: 302, headers: denied.headers });
        }
        const approved = await oauth.approveConsent(request, handle, { scope: SCOPES });
        const verifier = crypto.randomUUID() + crypto.randomUUID();
        const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
        const gh = new URL('https://github.com/login/oauth/authorize');
        gh.searchParams.set('client_id', e.GITHUB_CLIENT_ID);
        gh.searchParams.set('redirect_uri', `${e.ISSUER}/callback`);
        gh.searchParams.set('state', state);
        gh.searchParams.set('allow_signup', 'false');
        gh.searchParams.set('code_challenge', await s256(verifier));
        gh.searchParams.set('code_challenge_method', 'S256');
        headers.set('Location', gh.toString());
        return new Response(null, { status: 302, headers });
    }
    return new Response('Method not allowed', { status: 405 });
}

async function callback(request: Request, e: Env): Promise<Response> {
    const oauth = authorizationServer.getOAuthApi(e);
    const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
    const params = new URL(request.url).searchParams;
    const code = params.get('code');
    if (params.get('error') || !code) {
        headers.set('Location', authorizationErrorRedirect(original, 'access_denied'));
        return new Response(null, { status: 302, headers });
    }

    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'homebase-auth' },
        body: JSON.stringify({ client_id: e.GITHUB_CLIENT_ID, client_secret: e.GITHUB_CLIENT_SECRET, code, redirect_uri: `${e.ISSUER}/callback`, code_verifier: data.verifier }),
    });
    const token = (await tokenRes.json().catch(() => ({}))) as { access_token?: string };
    if (!tokenRes.ok || !token.access_token) return page('Sign-in failed', '<p>GitHub did not confirm the sign-in. Close this page and try again.</p>', 502, headers);

    const userRes = await fetch('https://api.github.com/user', {
        headers: { Authorization: `Bearer ${token.access_token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'homebase-auth' },
    });
    const user = (await userRes.json().catch(() => ({}))) as { id?: number; login?: string };
    if (!userRes.ok || typeof user.id !== 'number') return page('Sign-in failed', '<p>GitHub did not return an account. Close this page and try again.</p>', 502, headers);

    // The one check that matters: only the owner's GitHub account id gets a token.
    if (!e.ALLOWED_GITHUB_ID || String(user.id) !== e.ALLOWED_GITHUB_ID) {
        console.log(`refused github id ${user.id}`);
        return page('This server is private', '<p>That GitHub account is not allowed here.</p>', 403, headers);
    }

    const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId: String(user.id),
        metadata: {},
        scope: SCOPES,
        props: { userId: String(user.id), login: user.login ?? '' },
    });
    headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers });
}

async function guarded(run: () => Promise<Response>): Promise<Response> {
    try {
        return await run();
    } catch (error) {
        if (error instanceof AuthorizationError && error.redirectTo) return Response.redirect(error.redirectTo, 302);
        if (error instanceof AuthorizationError) return page('This sign-in page cannot be used', `<p>${esc(error.description ?? 'It expired, was already used, or was opened in another browser.')}</p><p>Go back to the app and start again.</p>`, 400);
        if (error instanceof CimdFetchError) return page('This app could not be verified', '<p>Go back to the app and start again.</p>', 400);
        throw error;
    }
}

export default class AuthServer extends WorkerEntrypoint<Env> {
    fetch(request: Request): Response | Promise<Response> {
        const path = new URL(request.url).pathname;
        if (path === '/authorize') return guarded(() => authorize(request, this.env));
        if (path === '/callback') return guarded(() => callback(request, this.env));
        if (path === '/') return new Response('homebase-auth\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
        return authorizationServer.fetch(request, this.env, this.ctx);
    }

    // The memory server calls this over its Service Binding.
    validateToken(resource: string, token: string) {
        return authorizationServer.validateToken(resource, token, this.env);
    }
}
