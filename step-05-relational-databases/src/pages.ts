import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import type { Auth } from "./auth";

// Three tiny pages for the OAuth sign-in flow: sign in, pick a company, consent.
// Plain HTML + a few lines of script, so a learner can read all of it. Every page
// carries the signed `oauth_query` back to Better Auth, which verifies it.

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string, script: string): Response {
  const nonce = btoa(crypto.randomUUID());
  const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>body{font:16px system-ui,sans-serif;max-width:30rem;margin:4rem auto;padding:0 1rem}button{font:inherit;padding:.6rem 1rem;margin:.25rem .25rem .25rem 0;cursor:pointer}#msg{color:#b00020}li{margin:.4rem 0}</style></head>
<body><h1>${esc(title)}</h1>${body}<p id="msg" role="alert"></p>
<script nonce="${nonce}">const q=location.search.slice(1);const msg=t=>document.getElementById('msg').textContent=t;
async function post(path,data){const r=await fetch('/api/auth'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...data,oauth_query:q})});const j=await r.json().catch(()=>({}));if(!r.ok)throw new Error(j.message||('Request failed ('+r.status+')'));return j}
${script}</script></body></html>`;
  return new Response(doc, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

export const html = (r: Response) => r;

export function signInPage(): Response {
  return page(
    "Sign in to Stockroom",
    `<p>Sign in to connect your notes.</p><button id="gh">Continue with GitHub</button>`,
    `document.getElementById('gh').onclick=async()=>{try{const j=await post('/sign-in/social',{provider:'github',callbackURL:location.pathname+location.search});location.href=j.url}catch(e){msg(e.message)}}`,
  );
}

// Lists the person's companies and sets one active, then resumes the flow.
// The server checks membership again, so a tampered id is refused there.
export function selectOrganizationPage(): Response {
  return page(
    "Choose a company",
    `<p>Which company are you connecting for?</p><ul id="orgs">Loading...</ul>`,
    `(async()=>{try{const r=await fetch('/api/auth/organization/list');const orgs=await r.json();const ul=document.getElementById('orgs');ul.textContent='';
for(const o of orgs){const li=document.createElement('li');const b=document.createElement('button');b.textContent=o.name;b.onclick=async()=>{try{await post('/organization/set-active',{organizationId:o.id});const j=await post('/oauth2/continue',{postLogin:true});location.href=j.url}catch(e){msg(e.message)}};li.appendChild(b);ul.appendChild(li)}}catch(e){msg(e.message)}})()`,
  );
}

export async function consentPage(auth: Auth, request: Request): Promise<Response> {
  // Only trust the query if Better Auth's signature on it checks out.
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([k]) => signed.has(k))).toString();
  const { secret } = await auth.$context;
  if (!(await verifyOAuthQueryParams(query, secret))) {
    return new Response("Invalid or expired sign-in request. Start again from your AI app.", { status: 400 });
  }
  const verified = new URLSearchParams(query);
  const clientId = verified.get("client_id") ?? "";
  const redirect = verified.get("redirect_uri") ?? "";
  const scope = (verified.get("scope") ?? "").split(" ").filter(Boolean);
  // Client names and logos are claims the client makes about itself, so we show
  // only what is verifiable: the host of its client_id and of the redirect.
  const host = (u: string) => {
    try { return new URL(u).host || u; } catch { return u; }
  };
  return page(
    "Allow access?",
    `<p>An app wants to read and change <b>your notes</b> in your chosen company.</p>
<ul><li>App id host: <b>${esc(host(clientId))}</b></li><li>Returns you to: <b>${esc(host(redirect))}</b></li>
<li>Permissions: ${scope.map((s) => `<code>${esc(s)}</code>`).join(" ")}</li></ul>
<button id="yes">Allow</button><button id="no">Deny</button>`,
    `for(const [id,accept] of [['yes',true],['no',false]])document.getElementById(id).onclick=async()=>{try{const j=await post('/oauth2/consent',{accept});location.href=j.url}catch(e){msg(e.message)}}`,
  );
}
