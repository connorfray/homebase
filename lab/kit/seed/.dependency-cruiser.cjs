// Architecture rules for the lab's Architecture check (lab/PROTOCOL.md section 5).
// The project owns this file once the installer has written it: add rules as pitfalls
// call for them. Every rule sets severity "error": a rule without a severity does not
// fail the check.
//
// Paths assume npm workspaces under apps/ and packages/, with Worker code in a folder
// named worker/ or workers/. Change the patterns to match the project.

const WORKER_CODE = '(^|/)(worker|workers)/';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'A cycle makes load order matter and hides which module owns what.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-app-to-app',
      comment: 'An app may import shared packages, never another app. Move shared code to packages/.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/[^/]+/', pathNot: '^apps/$1/' },
    },
    {
      name: 'no-react-in-worker',
      comment: 'Worker code runs without a DOM. React belongs in browser code.',
      severity: 'error',
      from: { path: WORKER_CODE },
      to: { path: '(^|/)node_modules/(react|react-dom)(/|$)' },
    },
    {
      name: 'no-worker-runtime-in-browser',
      comment: 'cloudflare:workers exists only in the Workers runtime.',
      severity: 'error',
      from: { pathNot: WORKER_CODE },
      to: { path: '^cloudflare:workers$' },
    },
  ],
  options: {
    doNotFollow: { path: '(^|/)node_modules/' },
    exclude: { path: '(^|/)(dist|coverage|lab-repro|\\.lab)/' },
    tsPreCompilationDeps: true,
  },
};
