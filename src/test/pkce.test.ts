import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { clearCredentials, readCredentials, writeCredentials } from "../auth/credentials.js";
import { generateOAuthState, generatePkcePair } from "../auth/pkce.js";

test("generatePkcePair produces valid RFC 7636 S256 challenge", () => {
  const { codeVerifier, codeChallenge } = generatePkcePair();
  assert.ok(codeVerifier.length >= 43 && codeVerifier.length <= 128);
  const expected = createHash("sha256").update(codeVerifier).digest("base64url");
  assert.equal(codeChallenge, expected);
});

test("generateOAuthState produces non-empty URL-safe state", () => {
  const state = generateOAuthState();
  assert.match(state, /^[A-Za-z0-9_-]{24,}$/);
});

test("credentials store reads, writes, and clears per-origin tokens", () => {
  const dir = mkdtempSync(join(tmpdir(), "sellrush-mcp-test-"));
  const previous = process.env.SELLRUSH_CONFIG_DIR;
  process.env.SELLRUSH_CONFIG_DIR = dir;

  try {
    assert.equal(readCredentials("https://app.sellrush.com"), null);
    writeCredentials("https://app.sellrush.com", {
      clientId: "sr_mcp_123",
      accessToken: "ayn_oauth_v1_abc",
      refreshToken: "ayn_rt_v1_def",
      expiresAt: Date.now() + 60_000,
    });
    const stored = readCredentials("https://app.sellrush.com");
    assert.equal(stored?.clientId, "sr_mcp_123");
    clearCredentials("https://app.sellrush.com");
    assert.equal(readCredentials("https://app.sellrush.com"), null);
  } finally {
    if (previous === undefined) delete process.env.SELLRUSH_CONFIG_DIR;
    else process.env.SELLRUSH_CONFIG_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
