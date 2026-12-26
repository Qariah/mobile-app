// @ai
//
// scripts/lib/redact.mjs
// ----------------------
// One redaction helper for the error text of the API clients in scripts/lib/
// (thread retro 2026-12-13, lesson 20: "An error path prints no token"). On
// 2026-12-05 an `ascGet` error printed an App Store Connect JWT.
//
// redactSecrets(text, {values}) replaces, in this order:
//   1. each known secret value in `values` (for example the JWT or the token
//      that the request used), when it has 8 characters or more;
//   2. the value of an `Authorization` header or field
//      (`Authorization: Bearer x`, `"authorization":"Basic x"`);
//   3. `Bearer <token>`;
//   4. a JWT-shaped string: `eyJ…` and two more base64url parts, or only one
//      (a JWT that a slice cut);
//   5. a PEM private key block, also a block that a slice cut;
//   6. tokens with a known prefix: GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`,
//      `ghr_`, `github_pat_`), Google OAuth (`ya29.`), PostHog (`phx_`), Sentry
//      (`sntrys_`, `sntryu_`);
//   7. the value of a secret JSON field or URL parameter (`access_token`,
//      `refresh_token`, `id_token`, `client_secret`, `private_key`, `api_key`,
//      `token`, `password`).
// Each match becomes `[REDACTED]`. Redact the full text first, then cut it to
// its length limit: a cut token can lose the shape that the rules match.
// Pure; no I/O.

export const REDACTED = '[REDACTED]';

const RULES = [
  // 2. An Authorization header or field: the whole value, up to a quote, a
  //    comma, a closing bracket or the end of the line.
  [
    /\b(authorization)(["']?\s*[:=]\s*["']?)([^"'\r\n,})\]]+)/gi,
    (m, k, sep) => `${k}${sep}${REDACTED}`,
  ],
  // 3. Bearer <token>.
  [
    /\b(Bearer)\s+(?!\[REDACTED\])[^\s"',;)}\]]+/gi,
    (m, k) => `${k} ${REDACTED}`,
  ],
  // 4. A JWT: header.payload[.signature], base64url.
  [/eyJ[\w-]{4,}\.[\w-]{4,}(?:\.[\w-]*)?/g, () => REDACTED],
  // 5. A PEM private key.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    () => REDACTED,
  ],
  // 6. Tokens with a known prefix.
  [
    /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|ya29\.[\w.-]{10,}|phx_[A-Za-z0-9]{10,}|sntry[su]_[\w=+/.-]{10,})/g,
    () => REDACTED,
  ],
  // 7. A secret JSON field ("token": "x") or URL parameter (token=x).
  [
    /("(?:access_token|refresh_token|id_token|client_secret|private_key|api_key|apikey|token|password)"\s*:\s*")[^"]*(")/gi,
    (m, a, b) => `${a}${REDACTED}${b}`,
  ],
  [
    /\b((?:access_token|refresh_token|id_token|client_secret|api_key|apikey|token|password)=)[^&\s"']+/gi,
    (m, a) => `${a}${REDACTED}`,
  ],
];

/**
 * The text with every secret that the rules find replaced by `[REDACTED]`.
 * @param {unknown} text
 * @param {{values?: (string|null|undefined)[]}} [o]
 *   values — the exact secrets of this call (a token, a JWT). A value with
 *   fewer than 8 characters is not used: it can match ordinary text.
 * @returns {string}
 */
export function redactSecrets(text, {values = []} = {}) {
  let s = String(text ?? '');
  for (const v of values || []) {
    if (typeof v === 'string' && v.length >= 8) s = s.split(v).join(REDACTED);
  }
  for (const [re, fn] of RULES) s = s.replace(re, fn);
  return s;
}
