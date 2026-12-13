'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { EncryptedVault } = require('../server/db');
const { detectCrisisSignal, buildSystemPrompt } = require('../server/prompt');
const { createAppServer } = require('../server/index');

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stillwater-verify-'));
  const dbPath = path.join(tmpDir, 'test-sanctuary.db');

  console.log('1. Testing AES-256-GCM envelope encryption, unlock, and ciphertext-at-rest...');
  const vault = new EncryptedVault(dbPath);
  assert.equal(vault.isInitialized(), false);

  const secretPass = 'quiet-waters-2026!';
  vault.setupVault(secretPass, 'llama3.1:latest');
  assert.equal(vault.isInitialized(), true);
  assert.equal(vault.isUnlocked(), true);

  const session = vault.createSession('Heavy Tuesday Evening');
  const sensitiveUserText = 'My throat feels tight whenever I set a boundary with my manager.';
  const sensitiveMemoryText = 'Tends to fawn when people raise their voice.';
  const sensitiveSomaticNote = 'Chest tightness started right after the 4pm call.';

  vault.addMessage(session.id, 'user', sensitiveUserText, { somaticCues: ['Tight throat'] });
  vault.addMemoryNote({ category: 'pattern', text: sensitiveMemoryText });
  vault.addSomaticCheckin({ sessionId: session.id, cues: ['Tight throat', 'Heavy chest'], intensity: 4, note: sensitiveSomaticNote });

  // Lock and verify memory key is cleared
  vault.lock();
  assert.equal(vault.isUnlocked(), false);
  assert.throws(() => vault.listSessions(), /Vault is locked/);

  // Wrong passphrase must fail
  assert.throws(() => vault.unlock('wrong-passphrase-123'), /Incorrect passphrase/);

  // Inspect raw SQLite bytes on disk — NONE of the sensitive plaintext may appear!
  const rawDbText = fs.readFileSync(dbPath).toString('latin1');
  assert.equal(rawDbText.includes(sensitiveUserText), false, 'User message leaked as plaintext on disk!');
  assert.equal(rawDbText.includes(sensitiveMemoryText), false, 'Memory note leaked as plaintext on disk!');
  assert.equal(rawDbText.includes(sensitiveSomaticNote), false, 'Somatic note leaked as plaintext on disk!');
  assert.equal(rawDbText.includes('Heavy Tuesday Evening'), false, 'Session title leaked as plaintext on disk!');
  assert.equal(rawDbText.includes(secretPass), false, 'Passphrase leaked on disk!');

  // Unlock with correct passphrase and verify full round-trip
  vault.unlock(secretPass);
  assert.equal(vault.listSessions()[0].title, 'Heavy Tuesday Evening');
  assert.equal(vault.listMessages(session.id)[0].content, sensitiveUserText);
  assert.equal(vault.listMemoryNotes()[0].text, sensitiveMemoryText);
  assert.equal(vault.listSomaticCheckins()[0].note, sensitiveSomaticNote);

  // Test passphrase change (DEK re-wrap)
  const newPass = 'steady-breath-2027!';
  vault.changePassphrase(secretPass, newPass);
  vault.lock();
  assert.throws(() => vault.unlock(secretPass), /Incorrect passphrase/);
  vault.unlock(newPass);
  assert.equal(vault.listMessages(session.id)[0].content, sensitiveUserText);
  vault.close();
  console.log('   ✓ Envelope encryption, ciphertext-at-rest audit, and passphrase change passed.');

  console.log('2. Testing crisis signal detector & prompt builder...');
  assert.equal(detectCrisisSignal('I feel really overwhelmed at work today.'), false);
  assert.equal(detectCrisisSignal('I am dying of laughter right now'), false);
  assert.equal(detectCrisisSignal("I don't want to live anymore, I want to end my life."), true);
  assert.equal(detectCrisisSignal('Having thoughts of self-harm tonight.'), true);

  const sysPrompt = buildSystemPrompt({
    preferredName: 'Asha',
    memoryNotes: [{ category: 'pattern', text: 'Fawning under conflict' }],
    currentSomaticCues: ['Tight throat'],
    crisisDetected: true,
  });
  assert.ok(sysPrompt.includes('Tele-MANAS'));
  assert.ok(sysPrompt.includes('14416'));
  assert.ok(sysPrompt.includes('+91 9999 666 555'));
  assert.ok(sysPrompt.includes('findahelpline.com'));
  assert.ok(sysPrompt.includes('Tight throat'));
  assert.ok(sysPrompt.includes('Fawning under conflict'));
  console.log('   ✓ Crisis detection and therapeutic prompt context passed.');

  console.log('3. Testing HTTP server security headers, Host/Origin checks, and auth flow...');
  const httpDbPath = path.join(tmpDir, 'http-sanctuary.db');
  const { server, closeServer } = createAppServer({ dbPath: httpDbPath });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Verify strict CSP & headers on index.html
    const htmlRes = await fetch(`${baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const csp = htmlRes.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"), 'Missing strict CSP default-src');
    assert.ok(csp.includes("connect-src 'self'"), 'Missing strict CSP connect-src');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
    assert.equal(htmlRes.headers.get('referrer-policy'), 'no-referrer');

    // Verify cross-origin request is blocked
    const evilOriginRes = await fetch(`${baseUrl}/api/status`, {
      headers: { Origin: 'https://evil-third-party.example' },
    });
    assert.equal(evilOriginRes.status, 403);

    // Verify unauthenticated access to sessions is blocked
    const lockedRes = await fetch(`${baseUrl}/api/sessions`);
    assert.equal(lockedRes.status, 401);

    // Setup vault via API
    const setupRes = await fetch(`${baseUrl}/api/vault/setup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase: 'my-safe-space-99', preferredName: 'Sam' }),
    });
    assert.equal(setupRes.status, 201);
    const setCookie = setupRes.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('SameSite=Strict'));
    const cookiePair = setCookie.split(';')[0];

    // Create a session with cookie
    const createSesRes = await fetch(`${baseUrl}/api/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ title: 'Evening Reflection' }),
    });
    assert.equal(createSesRes.status, 201);
    const { session: createdSes } = await createSesRes.json();
    assert.equal(createdSes.title, 'Evening Reflection');

    // Lock vault and verify cookie no longer grants access
    const lockRes = await fetch(`${baseUrl}/api/vault/lock`, {
      method: 'POST',
      headers: { Cookie: cookiePair },
    });
    assert.equal(lockRes.status, 200);

    const afterLockRes = await fetch(`${baseUrl}/api/sessions`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLockRes.status, 401);
    console.log('   ✓ HTTP security headers, CSRF/Origin blocking, and vault auth lifecycle passed.');
  } finally {
    await closeServer();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\nAll Stillwater local privacy, encryption, and API checks passed!\n');
}

runTests().catch((err) => {
  console.error('Verification failed:', err);
  process.exit(1);
});
