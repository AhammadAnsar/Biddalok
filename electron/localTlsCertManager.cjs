/**
 * Biddalok Offline Local Trusted CA & LAN TLS Certificate Manager
 *
 * Generates a standards-compliant RFC 5280 X.509 v3 Institution Root CA and
 * CA-signed LAN Server Leaf Certificate (with IP/DNS SubjectAltName and <= 820-day
 * validity for Android Chrome & iOS Safari compatibility) using only Node's built-in
 * `crypto` module — zero external binaries, zero internet, zero recurring cost.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const tls = require('tls');

// ============================================================================
// Minimal RFC 5280 ASN.1 DER Encoder
// ============================================================================
function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content);
  return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

function derSeq(items) {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items) {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(bufOrNum) {
  let buf;
  if (typeof bufOrNum === 'number') {
    if (bufOrNum === 0) {
      buf = Buffer.from([0]);
    } else {
      const arr = [];
      let n = bufOrNum;
      while (n > 0) {
        arr.unshift(n & 0xff);
        n = Math.floor(n / 256);
      }
      buf = Buffer.from(arr);
    }
  } else {
    buf = Buffer.from(bufOrNum);
  }
  // Strip leading redundant 0x00 bytes
  let start = 0;
  while (start < buf.length - 1 && buf[start] === 0x00 && (buf[start + 1] & 0x80) === 0) {
    start += 1;
  }
  buf = buf.subarray(start);
  if (buf[0] & 0x80) {
    buf = Buffer.concat([Buffer.from([0x00]), buf]);
  }
  return derTag(0x02, buf);
}

function derBitString(buf, unusedBits = 0) {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), buf]));
}

function derOctetString(buf) {
  return derTag(0x04, buf);
}

function derNull() {
  return Buffer.from([0x05, 0x00]);
}

function derOid(oidStr) {
  const parts = oidStr.split('.').map((p) => Number(p));
  const out = [parts[0] * 40 + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let v = parts[i];
    if (v === 0) {
      out.push(0);
      continue;
    }
    const enc = [];
    while (v > 0) {
      enc.unshift(v & 0x7f);
      v >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j += 1) {
      enc[j] |= 0x80;
    }
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtf8String(str) {
  return derTag(0x0c, Buffer.from(str, 'utf8'));
}

function derBoolean(val) {
  return derTag(0x01, Buffer.from([val ? 0xff : 0x00]));
}

function derUtcOrGenTime(date) {
  const y = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mi = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  if (y >= 1950 && y <= 2049) {
    const yy = String(y).slice(-2);
    return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
  }
  return derTag(0x18, Buffer.from(`${y}${mm}${dd}${hh}${mi}${ss}Z`, 'ascii'));
}

function derExplicit(tagNum, inner) {
  return derTag(0xa0 | tagNum, inner);
}

function derName(attrs) {
  const rdns = attrs.map(([oid, val]) => derSet([derSeq([derOid(oid), derUtf8String(val)])]));
  return derSeq(rdns);
}

function derExtension(oid, critical, valueBuf) {
  const parts = [derOid(oid)];
  if (critical) parts.push(derBoolean(true));
  parts.push(derOctetString(valueBuf));
  return derSeq(parts);
}

function buildSanExtensionValue(dnsNames, ipv4Addresses) {
  const items = [];
  for (const dns of dnsNames) {
    const clean = String(dns || '').trim();
    if (!clean) continue;
    items.push(derTag(0x82, Buffer.from(clean, 'ascii'))); // dNSName [2]
  }
  for (const ip of ipv4Addresses) {
    const parts = String(ip || '')
      .trim()
      .split('.')
      .map((x) => Number(x));
    if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      items.push(derTag(0x87, Buffer.from(parts))); // iPAddress [7]
    }
  }
  return derSeq(items);
}

function derToPem(derBuf, label) {
  const b64 = derBuf.toString('base64');
  const lines = b64.match(/.{1,64}/g) || [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

const OID_SHA256_WITH_RSA = '1.2.840.113549.1.1.11';
const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const OID_SUBJECT_KEY_ID = '2.5.29.14';
const OID_KEY_USAGE = '2.5.29.15';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const OID_BASIC_CONSTRAINTS = '2.5.29.19';
const OID_AUTH_KEY_ID = '2.5.29.35';
const OID_EXT_KEY_USAGE = '2.5.29.37';
const OID_SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

function buildSignedX509Cert({
  subjectAttrs,
  issuerAttrs,
  subjectPublicKeyObj,
  issuerPrivateKeyObj,
  notBefore,
  notAfter,
  extensions,
}) {
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f; // Ensure positive ASN.1 integer
  if (serial[0] === 0) serial[0] = 0x01;

  const spkiDer = subjectPublicKeyObj.export({ type: 'spki', format: 'der' });
  const sigAlg = derSeq([derOid(OID_SHA256_WITH_RSA), derNull()]);

  const tbs = derSeq([
    derExplicit(0, derInteger(2)), // v3
    derInteger(serial),
    sigAlg,
    derName(issuerAttrs),
    derSeq([derUtcOrGenTime(notBefore), derUtcOrGenTime(notAfter)]),
    derName(subjectAttrs),
    spkiDer,
    derExplicit(3, derSeq(extensions)),
  ]);

  const signer = crypto.createSign('SHA256');
  signer.update(tbs);
  signer.end();
  const signature = signer.sign(issuerPrivateKeyObj);

  const certDer = derSeq([tbs, sigAlg, derBitString(signature, 0)]);
  return derToPem(certDer, 'CERTIFICATE');
}

function computePublicKeySki(publicKeyObj) {
  const spkiDer = publicKeyObj.export({ type: 'spki', format: 'der' });
  return crypto.createHash('sha1').update(spkiDer).digest();
}

/**
 * Generates (or reuses existing) Institution Local Root CA and signs a fresh LAN
 * server certificate valid for all provided IPv4 addresses + localhost (820-day lifetime).
 */
function ensureLocalTrustedCaAndLanCert({
  certDir,
  institutionName = 'Biddalok',
  lanIps = [],
  dnsNames = ['localhost'],
  forceRegenerateCa = false,
}) {
  fs.mkdirSync(certDir, { recursive: true });

  const caCertPath = path.join(certDir, 'biddalok-local-ca.crt');
  const caKeyPath = path.join(certDir, 'biddalok-local-ca.key');
  const serverCertPath = path.join(certDir, 'biddalok-lan-server.pem');
  const serverKeyPath = path.join(certDir, 'biddalok-lan-server-key.pem');

  let caCertPem;
  let caPrivateKey;
  let caPublicKey;
  let caSubjectAttrs;

  const cleanInst = String(institutionName || 'Biddalok').replace(/[^\w\s.-]/g, '').trim() || 'Biddalok';
  const defaultCaSubject = [
    [OID_O, cleanInst.slice(0, 48)],
    [OID_CN, 'Biddalok Local Attendance CA'],
  ];

  if (!forceRegenerateCa && fs.existsSync(caCertPath) && fs.existsSync(caKeyPath)) {
    try {
      caCertPem = fs.readFileSync(caCertPath, 'utf8');
      const existingX509 = new crypto.X509Certificate(caCertPem);
      caPrivateKey = crypto.createPrivateKey(fs.readFileSync(caKeyPath, 'utf8'));
      if (existingX509.checkPrivateKey(caPrivateKey) && Date.parse(existingX509.validTo) > Date.now() + 86_400_000) {
        caPublicKey = existingX509.publicKey;
        caSubjectAttrs = defaultCaSubject;
      } else {
        caCertPem = null;
      }
    } catch {
      caCertPem = null;
    }
  }

  if (!caCertPem) {
    const caKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    caPrivateKey = caKeys.privateKey;
    caPublicKey = caKeys.publicKey;
    caSubjectAttrs = defaultCaSubject;

    const caSki = computePublicKeySki(caPublicKey);
    const now = new Date();
    const notBefore = new Date(now.getTime() - 5 * 60_000);
    const notAfter = new Date(now.getTime() + 3650 * 86_400_000); // 10 years

    const caExtensions = [
      // BasicConstraints: CA=TRUE, pathLen=0 (critical)
      derExtension(OID_BASIC_CONSTRAINTS, true, derSeq([derBoolean(true), derInteger(0)])),
      // KeyUsage: keyCertSign (bit 5) | cRLSign (bit 6) => 0x06, unusedBits=1 (critical)
      derExtension(OID_KEY_USAGE, true, derBitString(Buffer.from([0x06]), 1)),
      // SubjectKeyIdentifier
      derExtension(OID_SUBJECT_KEY_ID, false, derOctetString(caSki)),
    ];

    caCertPem = buildSignedX509Cert({
      subjectAttrs: caSubjectAttrs,
      issuerAttrs: caSubjectAttrs,
      subjectPublicKeyObj: caPublicKey,
      issuerPrivateKeyObj: caPrivateKey,
      notBefore,
      notAfter,
      extensions: caExtensions,
    });

    const caKeyPem = caPrivateKey.export({ type: 'pkcs8', format: 'pem' });
    fs.writeFileSync(caCertPath, caCertPem, { mode: 0o644 });
    fs.writeFileSync(caKeyPath, caKeyPem, { mode: 0o600 });
  }

  // Generate fresh leaf cert signed by the Local Root CA for current LAN IPs
  const uniqueIps = Array.from(new Set([...(Array.isArray(lanIps) ? lanIps : []), '127.0.0.1'].filter(Boolean)));
  const uniqueDns = Array.from(new Set([...(Array.isArray(dnsNames) ? dnsNames : []), 'localhost'].filter(Boolean)));
  const primaryCn = uniqueIps[0] || 'localhost';

  const leafKeys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const caSki = computePublicKeySki(caPublicKey);
  const leafSki = computePublicKeySki(leafKeys.publicKey);
  const now = new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + 820 * 86_400_000); // 820 days (Apple/Android compliant)

  const leafExtensions = [
    // BasicConstraints: CA=FALSE (critical)
    derExtension(OID_BASIC_CONSTRAINTS, true, derSeq([])),
    // KeyUsage: digitalSignature (bit 0 = 0x80) | keyEncipherment (bit 2 = 0x20) => 0xa0, unusedBits=5 (critical)
    derExtension(OID_KEY_USAGE, true, derBitString(Buffer.from([0xa0]), 5)),
    // ExtendedKeyUsage: id-kp-serverAuth
    derExtension(OID_EXT_KEY_USAGE, false, derSeq([derOid(OID_SERVER_AUTH)])),
    // SubjectAltName: all current LAN IPs + 127.0.0.1 + localhost
    derExtension(OID_SUBJECT_ALT_NAME, false, buildSanExtensionValue(uniqueDns, uniqueIps)),
    // SubjectKeyIdentifier
    derExtension(OID_SUBJECT_KEY_ID, false, derOctetString(leafSki)),
    // AuthorityKeyIdentifier: keyIdentifier [0]
    derExtension(OID_AUTH_KEY_ID, false, derSeq([derTag(0x80, caSki)])),
  ];

  const leafCertPem = buildSignedX509Cert({
    subjectAttrs: [
      [OID_O, cleanInst.slice(0, 48)],
      [OID_CN, primaryCn],
    ],
    issuerAttrs: caSubjectAttrs,
    subjectPublicKeyObj: leafKeys.publicKey,
    issuerPrivateKeyObj: caPrivateKey,
    notBefore,
    notAfter,
    extensions: leafExtensions,
  });
  const leafKeyPem = leafKeys.privateKey.export({ type: 'pkcs8', format: 'pem' });

  // Write fullchain (leaf + CA) so browsers can inspect the issuing CA cleanly
  fs.writeFileSync(serverCertPath, `${leafCertPem}\n${caCertPem}`, { mode: 0o644 });
  fs.writeFileSync(serverKeyPath, leafKeyPem, { mode: 0o600 });

  // Self-verify using Node's native X509Certificate & TLS context
  const x509Leaf = new crypto.X509Certificate(leafCertPem);
  const x509Ca = new crypto.X509Certificate(caCertPem);
  if (!x509Leaf.verify(x509Ca.publicKey)) {
    throw new Error('Generated LAN TLS certificate failed cryptographic CA verification.');
  }
  tls.createSecureContext({ cert: fs.readFileSync(serverCertPath), key: fs.readFileSync(serverKeyPath) });

  return {
    caCertPath,
    serverCertPath,
    serverKeyPath,
    lanIps: uniqueIps,
    dnsNames: uniqueDns,
    subject: x509Leaf.subject,
    issuer: x509Leaf.issuer,
    subjectAltName: x509Leaf.subjectAltName || '',
    validFrom: x509Leaf.validFrom,
    validTo: x509Leaf.validTo,
    fingerprint256: x509Ca.fingerprint256,
  };
}

module.exports = {
  ensureLocalTrustedCaAndLanCert,
};
