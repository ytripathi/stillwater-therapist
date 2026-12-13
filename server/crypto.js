'use strict';

const crypto = require('node:crypto');

const KDF_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  maxmem: 64 * 1024 * 1024,
};

const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 12; // 96-bit standard GCM nonce
const SALT_LENGTH = 32;
const VERIFY_SENTINEL = 'STILLWATER_VAULT_VERIFIED_V1';
const DEK_AAD = 'stillwater:dek:v1';
const VERIFY_AAD = 'stillwater:verify:v1';

/**
 * Derive a 256-bit Key Encryption Key (KEK) from a user passphrase using scrypt.
 */
function deriveKey(passphrase, saltHex) {
  if (typeof passphrase !== 'string' || passphrase.length === 0) {
    throw new Error('Passphrase is required');
  }
  const salt = Buffer.from(saltHex, 'hex');
  return crypto.scryptSync(passphrase.normalize('NFKC'), salt, KEY_LENGTH, KDF_PARAMS);
}

/**
 * Encrypt UTF-8 string or Buffer with AES-256-GCM and Associated Authenticated Data (AAD).
 */
function encryptPayload(key, plaintext, aad = '') {
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
    throw new Error('Vault is locked or encryption key is invalid');
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  const input = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(String(plaintext), 'utf8');
  const encrypted = Buffer.concat([cipher.update(input), cipher.final()]);
  const tag = cipher.getAuthTag();

  return JSON.stringify({
    v: 1,
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ct: encrypted.toString('hex'),
  });
}

/**
 * Decrypt AES-256-GCM payload JSON back to a UTF-8 string (or Buffer if asBuffer=true).
 */
function decryptPayload(key, serialized, aad = '', asBuffer = false) {
  if (!Buffer.isBuffer(key) || key.length !== KEY_LENGTH) {
    throw new Error('Vault is locked or encryption key is invalid');
  }
  const parsed = typeof serialized === 'string' ? JSON.parse(serialized) : serialized;
  if (!parsed || parsed.v !== 1 || !parsed.iv || !parsed.tag || typeof parsed.ct !== 'string') {
    throw new Error('Invalid encrypted payload format');
  }

  const iv = Buffer.from(parsed.iv, 'hex');
  const tag = Buffer.from(parsed.tag, 'hex');
  const ct = Buffer.from(parsed.ct, 'hex');

  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, 'utf8'));
  }
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ct), decipher.final()]);
  return asBuffer ? decrypted : decrypted.toString('utf8');
}

/**
 * Create a brand-new encrypted vault metadata bundle using envelope encryption:
 *   Passphrase -> KEK (scrypt) -> wraps random 256-bit DEK
 *   DEK -> encrypts sentinel + all user data records
 */
function createVaultMaterial(passphrase) {
  const saltHex = crypto.randomBytes(SALT_LENGTH).toString('hex');
  const dek = crypto.randomBytes(KEY_LENGTH);
  const kek = deriveKey(passphrase, saltHex);

  try {
    const wrappedDek = encryptPayload(kek, dek, DEK_AAD);
    const verifyToken = encryptPayload(dek, VERIFY_SENTINEL, VERIFY_AAD);
    return {
      dek,
      meta: {
        saltHex,
        kdfParams: JSON.stringify(KDF_PARAMS),
        wrappedDek,
        verifyToken,
      },
    };
  } finally {
    kek.fill(0);
  }
}

/**
 * Unlock an existing vault by unwrapping the DEK with the passphrase-derived KEK.
 * Throws if passphrase is incorrect or vault metadata was tampered with.
 */
function unlockVaultMaterial(passphrase, meta) {
  const kek = deriveKey(passphrase, meta.saltHex);
  let dek = null;
  try {
    dek = decryptPayload(kek, meta.wrappedDek, DEK_AAD, true);
    const sentinel = decryptPayload(dek, meta.verifyToken, VERIFY_AAD, false);
    if (sentinel !== VERIFY_SENTINEL) {
      throw new Error('Vault verification failed');
    }
    return dek;
  } catch (err) {
    if (dek && Buffer.isBuffer(dek)) {
      dek.fill(0);
    }
    throw new Error('Incorrect passphrase');
  } finally {
    kek.fill(0);
  }
}

/**
 * Re-wrap the existing DEK with a newly derived KEK for a passphrase change.
 * No need to re-encrypt every record in SQLite.
 */
function rewrapDek(dek, newPassphrase) {
  if (!Buffer.isBuffer(dek) || dek.length !== KEY_LENGTH) {
    throw new Error('Vault must be unlocked to change passphrase');
  }
  const saltHex = crypto.randomBytes(SALT_LENGTH).toString('hex');
  const newKek = deriveKey(newPassphrase, saltHex);
  try {
    const wrappedDek = encryptPayload(newKek, dek, DEK_AAD);
    return {
      saltHex,
      kdfParams: JSON.stringify(KDF_PARAMS),
      wrappedDek,
    };
  } finally {
    newKek.fill(0);
  }
}

function generateId(prefix = '') {
  const raw = crypto.randomUUID();
  return prefix ? `${prefix}_${raw}` : raw;
}

function generateSessionToken() {
  return crypto.randomBytes(32).toString('hex');
}

function zeroBuffer(buf) {
  if (Buffer.isBuffer(buf)) {
    buf.fill(0);
  }
}

module.exports = {
  KDF_PARAMS,
  deriveKey,
  encryptPayload,
  decryptPayload,
  createVaultMaterial,
  unlockVaultMaterial,
  rewrapDek,
  generateId,
  generateSessionToken,
  zeroBuffer,
};
