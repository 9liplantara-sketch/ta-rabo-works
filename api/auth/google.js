import { OAuth2Client } from 'google-auth-library';
import { getGoogleOAuthClient, sanitizeReturnOrigin } from '../../lib/auth.js';
import { withCors } from '../../lib/http.js';

const ALLOWED_NEXT = new Set([
  'index.html',
  'lab_manager.html',
  'lab_expression.html',
  'lesson_design.html',
  'vtype-connect.html',
  'vtype.html',
]);

function sanitizeNext(raw) {
  const value = String(raw || 'lab_manager.html').trim();
  if (ALLOWED_NEXT.has(value)) return value;
  return 'lab_manager.html';
}

export default withCors(async (req, res) => {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const { clientId, clientSecret, redirectUri } = getGoogleOAuthClient();
  const client = new OAuth2Client(clientId, clientSecret, redirectUri);
  const next = sanitizeNext(req.query?.next);
  const origin = sanitizeReturnOrigin(req.query?.return_origin);
  const state = origin ? `${origin}|${next}` : next;

  const url = client.generateAuthUrl({
    access_type: 'online',
    prompt: 'select_account',
    scope: ['openid', 'email', 'profile'],
    state,
  });

  res.redirect(302, url);
});
