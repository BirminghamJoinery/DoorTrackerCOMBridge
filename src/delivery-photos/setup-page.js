'use strict';

// The iPad's one-time certificate setup page, served ONLY by the plain-HTTP
// bootstrap listener (http-server.js, port + 1) at /setup.
//
// Why plain HTTP: a brand-new iPad does not trust this program's local CA
// yet (certs.js), so it cannot open the real HTTPS Delivery Photos page at
// all - this page, and the /trust.mobileconfig download it links to, are
// the only things it can reach before that. Neither ever touches a
// photograph, a pairing code or a device token, so neither needs pairing.
//
// Everything on this page is public: the CA's certificate fingerprint (the
// same public certificate the profile carries - never its private key), the
// hostname and the ports. It has no scripts at all, and is served with a
// Content-Security-Policy that would refuse any.

const { X509Certificate } = require('node:crypto');
const { CA_COMMON_NAME } = require('./certs');

const PROFILE_PATH = '/trust.mobileconfig';
const SETUP_PATH = '/setup';

const SETUP_PAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer'
};

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// "AB:CD:..." - the SHA-256 fingerprint of the CA certificate, shown so
// someone can compare it with what Settings displays for the installed
// certificate if they want to.
function caFingerprint(caCertPem) {
  return new X509Certificate(caCertPem).fingerprint256;
}

function appUrl({ hostname, port }) {
  return `https://${hostname}:${port}/`;
}

function setupUrl({ hostname, port }) {
  return `http://${hostname}:${port + 1}${SETUP_PATH}`;
}

function renderSetupPage({ hostname, port, caCertPem }) {
  const app = escapeHtml(appUrl({ hostname, port }));
  const fingerprint = escapeHtml(caFingerprint(caCertPem));
  const caName = escapeHtml(CA_COMMON_NAME);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>iPad Certificate Setup - Delivery Photos</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; background: #0b0d10; color: #f2f3f5; font: 17px/1.45 -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif; }
  main { max-width: 680px; margin: 0 auto; padding: 24px 18px 40px; }
  h1 { font-size: 26px; margin: 0 0 6px; color: #4ade80; }
  .lead { color: #9aa3ad; margin: 0 0 20px; }
  .install { display: block; text-align: center; padding: 20px; font-size: 20px; font-weight: 700; border-radius: 14px; background: #2f7ff2; color: #fff; text-decoration: none; }
  .install:active { background: #1f63c9; }
  .panel { background: #16191d; border: 1px solid #2a2f36; border-radius: 14px; padding: 14px 16px; margin: 18px 0; }
  ol { margin: 0; padding-left: 1.4em; }
  li { margin: 6px 0; }
  .path { font-weight: 600; color: #f2f3f5; }
  a { color: #2f7ff2; }
  .address { font-size: 19px; font-weight: 700; word-break: break-all; }
  .note { color: #9aa3ad; font-size: 15px; }
  .fingerprint { font: 12px/1.4 ui-monospace, Menlo, monospace; color: #9aa3ad; word-break: break-all; }
</style>
</head>
<body>
<main>
  <h1>iPad Certificate Setup</h1>
  <p class="lead">Delivery Photos needs this iPad to trust the workshop PC's certificate before the camera will work. Open this page in <strong>Safari</strong> - other browsers cannot install profiles.</p>

  <a class="install" href="${PROFILE_PATH}">Install iPad Certificate</a>

  <div class="panel">
    <ol>
      <li>Tap <strong>Install iPad Certificate</strong> above.</li>
      <li>Tap <strong>Allow</strong> when Safari asks to download a configuration profile.</li>
      <li>Open the iPad <strong>Settings</strong> app.</li>
      <li>Go to <span class="path">General → VPN &amp; Device Management</span>.</li>
      <li>Tap the downloaded profile and <strong>Install</strong> it.</li>
      <li>Then go to <span class="path">General → About → Certificate Trust Settings</span>.</li>
      <li>Turn on full trust for <strong>${caName}</strong> (the COM Bridge root certificate).</li>
      <li>Return to Delivery Photos.</li>
    </ol>
  </div>

  <div class="panel">
    <p style="margin-top:0">After installing, Delivery Photos is at:</p>
    <p class="address"><a href="${app}">${app}</a></p>
    <p class="note" style="margin-bottom:0">Installing the certificate is normally a one-time setup per iPad. Installing it again is harmless - it replaces the same profile.</p>
  </div>

  <p class="note">Certificate: ${caName}<br />SHA-256 fingerprint:</p>
  <p class="fingerprint">${fingerprint}</p>
</main>
</body>
</html>
`;
}

module.exports = { renderSetupPage, setupUrl, appUrl, caFingerprint, SETUP_PAGE_HEADERS, PROFILE_PATH, SETUP_PATH };
