'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const nodePath = require('node:path');
const { X509Certificate } = require('node:crypto');

const { ensureCertificates, CA_COMMON_NAME } = require('./certs');
const { renderSetupPage, setupUrl, appUrl, caFingerprint, SETUP_PAGE_HEADERS, PROFILE_PATH, SETUP_PATH } = require('./setup-page');

function scratch() {
  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), 'dp-setup-'));
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

// A line from the middle of a PEM body - enough to spot the key anywhere.
const pemBodyLine = (pem) => pem.trim().split(/\r?\n/)[2];

test('the setup page links the profile, gives every install step, and names the certificate to fully trust', () => {
  const s = scratch();
  try {
    const { caCert } = ensureCertificates(s.dir, 'door-tracker.local');
    const html = renderSetupPage({ hostname: 'door-tracker.local', port: 8443, caCertPem: caCert });

    assert.match(html, /^<!doctype html>/i);
    assert.match(html, new RegExp(`<a class="install" href="${PROFILE_PATH}">Install iPad Certificate</a>`));
    assert.match(html, /General → VPN &amp; Device Management/);
    assert.match(html, /General → About → Certificate Trust Settings/);
    assert.ok(html.includes(CA_COMMON_NAME));
    assert.match(html, /one-time setup per iPad/);
    assert.ok(html.includes('https://door-tracker.local:8443/'), 'shows the address to use after installing');
    assert.ok(html.includes(new X509Certificate(caCert).fingerprint256), 'shows the CA fingerprint');
    assert.doesNotMatch(html, /<script/i, 'no scripts at all on a plain-HTTP page');
  } finally {
    s.cleanup();
  }
});

test('the setup page never contains any private key - not the CA\'s, not the leaf\'s', () => {
  const s = scratch();
  try {
    const { caCert, key } = ensureCertificates(s.dir, 'door-tracker.local');
    const caKey = fs.readFileSync(nodePath.join(s.dir, 'ca-key.pem'), 'utf8');
    const html = renderSetupPage({ hostname: 'door-tracker.local', port: 8443, caCertPem: caCert });
    assert.doesNotMatch(html, /PRIVATE KEY/);
    assert.ok(!html.includes(pemBodyLine(caKey)));
    assert.ok(!html.includes(pemBodyLine(key)));
  } finally {
    s.cleanup();
  }
});

test('the setup page escapes the hostname it shows', () => {
  const s = scratch();
  try {
    const { caCert } = ensureCertificates(s.dir, 'door-tracker.local');
    const html = renderSetupPage({ hostname: '<b>"x"</b>', port: 8443, caCertPem: caCert });
    assert.ok(!html.includes('<b>"x"</b>'));
    assert.ok(html.includes('&lt;b&gt;&quot;x&quot;&lt;/b&gt;'));
  } finally {
    s.cleanup();
  }
});

test('setup URLs: the setup page is on the plain-HTTP bootstrap port (HTTPS port + 1)', () => {
  assert.equal(SETUP_PATH, '/setup');
  assert.equal(setupUrl({ hostname: 'door-tracker.local', port: 8443 }), 'http://door-tracker.local:8444/setup');
  assert.equal(appUrl({ hostname: 'door-tracker.local', port: 8443 }), 'https://door-tracker.local:8443/');
});

test('the setup page is served with a no-script Content-Security-Policy and is never cached', () => {
  assert.equal(SETUP_PAGE_HEADERS['Content-Type'], 'text/html; charset=utf-8');
  assert.equal(SETUP_PAGE_HEADERS['Cache-Control'], 'no-store');
  assert.match(SETUP_PAGE_HEADERS['Content-Security-Policy'], /default-src 'none'/);
  assert.doesNotMatch(SETUP_PAGE_HEADERS['Content-Security-Policy'], /script-src/);
});

test('caFingerprint is the CA certificate\'s SHA-256 fingerprint', () => {
  const s = scratch();
  try {
    const { caCert } = ensureCertificates(s.dir, 'door-tracker.local');
    assert.match(caFingerprint(caCert), /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  } finally {
    s.cleanup();
  }
});
