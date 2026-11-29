import { createHash, randomBytes } from "node:crypto";

export interface PkcePair {
  codeVerifier: string;
  codeChallenge: string;
}

/** Generates a PKCE S256 verifier/challenge pair per RFC 7636. */
export function generatePkcePair(): PkcePair {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
  return { codeVerifier, codeChallenge };
}

/** Generates an opaque OAuth state parameter. */
export function generateOAuthState(): string {
  return randomBytes(24).toString("base64url");
}
