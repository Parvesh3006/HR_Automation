// Microsoft Entra ID (Azure AD) sign-in using the OpenID Connect authorization
// code flow with PKCE. Configure the values in .env once the app is registered
// in Microsoft Entra (see .env.example).

import { ConfidentialClientApplication, CryptoProvider } from '@azure/msal-node';

const SCOPES = ['openid', 'profile', 'email', 'User.Read'];

export const entra = {
  tenantId: process.env.ENTRA_TENANT_ID || '',
  clientId: process.env.ENTRA_CLIENT_ID || '',
  clientSecret: process.env.ENTRA_CLIENT_SECRET || '',
  redirectUri: process.env.ENTRA_REDIRECT_URI || 'http://localhost:3001/auth/callback',
  allowedDomains: splitList(process.env.ALLOWED_EMAIL_DOMAINS),
  allowedEmails: splitList(process.env.ALLOWED_EMAILS),
};

function splitList(value) {
  return String(value || '')
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
}

export const devBypassEnabled =
  process.env.AUTH_DEV_BYPASS === 'true' && process.env.NODE_ENV !== 'production';

export const entraConfigured = Boolean(entra.tenantId && entra.clientId && entra.clientSecret);

const cryptoProvider = new CryptoProvider();
const msal = entraConfigured
  ? new ConfidentialClientApplication({
      auth: {
        clientId: entra.clientId,
        authority: `https://login.microsoftonline.com/${entra.tenantId}`,
        clientSecret: entra.clientSecret,
      },
    })
  : null;

export function currentUser(req) {
  return req.session?.user || null;
}

export function requireAuth(req, res, next) {
  if (currentUser(req)) return next();
  if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'Please sign in again.' });
  return res.redirect('/login');
}

// With no allow rules set, any account in the tenant can sign in. Otherwise the
// account must be in ALLOWED_EMAILS or belong to one of ALLOWED_EMAIL_DOMAINS.
function domainAllowed(email) {
  if (!entra.allowedEmails.length && !entra.allowedDomains.length) return true;
  if (entra.allowedEmails.includes(email)) return true;
  const domain = email.split('@')[1]?.toLowerCase();
  return Boolean(domain) && entra.allowedDomains.includes(domain);
}

export async function startMicrosoftLogin(req, res) {
  if (!msal) return res.redirect('/login?error=notconfigured');
  const { verifier, challenge } = await cryptoProvider.generatePkceCodes();
  const state = cryptoProvider.createNewGuid();
  req.session.pkce = { verifier, state };
  const url = await msal.getAuthCodeUrl({
    scopes: SCOPES,
    redirectUri: entra.redirectUri,
    codeChallenge: challenge,
    codeChallengeMethod: 'S256',
    state,
    prompt: 'select_account',
  });
  req.session.save(() => res.redirect(url));
}

export async function finishMicrosoftLogin(req, res) {
  const pkce = req.session.pkce;
  delete req.session.pkce;
  if (req.query.error) return res.redirect('/login?error=cancelled');
  if (!msal || !pkce || req.query.state !== pkce.state || !req.query.code) {
    return res.redirect('/login?error=invalid');
  }
  try {
    const result = await msal.acquireTokenByCode({
      code: String(req.query.code),
      scopes: SCOPES,
      redirectUri: entra.redirectUri,
      codeVerifier: pkce.verifier,
    });
    const claims = result.idTokenClaims || {};
    const email = String(claims.preferred_username || claims.email || '').toLowerCase();
    if (!email || !domainAllowed(email)) return res.redirect('/login?error=domain');
    req.session.regenerate((err) => {
      if (err) return res.redirect('/login?error=invalid');
      req.session.user = { name: claims.name || email, email, oid: claims.oid || '', tid: claims.tid || '' };
      req.session.save(() => res.redirect('/'));
    });
  } catch (err) {
    console.error('Microsoft sign-in failed:', err.message);
    res.redirect('/login?error=invalid');
  }
}

// Local testing only. Enabled with AUTH_DEV_BYPASS=true and never in production.
export function devLogin(req, res) {
  if (!devBypassEnabled) return res.status(404).end();
  const email = String(req.query.email || 'tester@example.com').toLowerCase();
  req.session.regenerate((err) => {
    if (err) return res.status(500).end();
    req.session.user = { name: String(req.query.name || 'Test User'), email, oid: 'dev', tid: 'dev' };
    req.session.save(() => res.redirect('/'));
  });
}
