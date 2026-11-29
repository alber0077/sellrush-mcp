import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface StoredOAuthCredentials {
  clientId: string;
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
}

type CredentialStore = Record<string, StoredOAuthCredentials>;

function credentialsDir(): string {
  return process.env.SELLRUSH_CONFIG_DIR || join(homedir(), ".sellrush");
}

function credentialsFile(): string {
  return join(credentialsDir(), "mcp-credentials.json");
}

function readStore(): CredentialStore {
  const file = credentialsFile();
  if (!existsSync(file)) return {};
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as CredentialStore) : {};
  } catch {
    return {};
  }
}

function writeStore(store: CredentialStore): void {
  const dir = credentialsDir();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = credentialsFile();
  writeFileSync(file, JSON.stringify(store, null, 2), { encoding: "utf8", mode: 0o600 });
  chmodSync(file, 0o600);
}

export function readCredentials(baseUrl: string): StoredOAuthCredentials | null {
  return readStore()[baseUrl] ?? null;
}

export function writeCredentials(baseUrl: string, creds: StoredOAuthCredentials): void {
  const store = readStore();
  store[baseUrl] = creds;
  writeStore(store);
}

export function clearCredentials(baseUrl: string): void {
  const store = readStore();
  delete store[baseUrl];
  writeStore(store);
}
