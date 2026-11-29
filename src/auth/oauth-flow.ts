import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  clearCredentials,
  readCredentials,
  writeCredentials,
  type StoredOAuthCredentials,
} from "./credentials.js";
import { generateOAuthState, generatePkcePair } from "./pkce.js";

export interface OAuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

function openBrowser(url: string): void {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  execFile(cmd, args, (error) => {
    if (error) {
      process.stderr.write(`Open this URL in your browser to authorize Sellrush MCP:\n${url}\n`);
    }
  });
}

export async function discoverOAuthMetadata(baseUrl: string): Promise<OAuthServerMetadata> {
  const protectedRes = await fetch(`${baseUrl}/.well-known/oauth-protected-resource`);
  let authOrigin = baseUrl;
  if (protectedRes.ok) {
    const protectedJson = (await protectedRes.json()) as { authorization_servers?: string[] };
    if (protectedJson.authorization_servers?.[0]) {
      authOrigin = protectedJson.authorization_servers[0].replace(/\/+$/, "");
    }
  }
  const authRes = await fetch(`${authOrigin}/.well-known/oauth-authorization-server`);
  if (!authRes.ok) {
    throw new Error(`Failed to discover OAuth metadata from ${authOrigin} (${authRes.status})`);
  }
  return (await authRes.json()) as OAuthServerMetadata;
}

async function registerDynamicClient(registrationEndpoint: string, redirectUri: string): Promise<string> {
  const response = await fetch(registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Sellrush MCP CLI",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
    }),
  });
  if (!response.ok) {
    throw new Error(`Dynamic client registration failed (${response.status})`);
  }
  const data = (await response.json()) as { client_id: string };
  return data.client_id;
}

async function waitForCallbackCode(expectedState: string): Promise<{
  redirectUri: string;
  waitForCode: Promise<string>;
  close: () => void;
}> {
  let resolveCode!: (code: string) => void;
  let rejectCode!: (err: Error) => void;
  const waitForCode = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get("error");
    const code = url.searchParams.get("code");
    const state = url.searchParams.get("state");
    if (error || !code || state !== expectedState) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>Authorization failed</h1><p>You may close this window.</p>");
      rejectCode(new Error(error || "Invalid OAuth callback state or missing code."));
      return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>Sellrush MCP authorized</h1><p>You can close this tab and return to your editor.</p>");
    resolveCode(code);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    redirectUri: `http://127.0.0.1:${port}/callback`,
    waitForCode,
    close: () => server.close(),
  };
}

export async function loginWithOAuth(baseUrl: string): Promise<StoredOAuthCredentials> {
  const metadata = await discoverOAuthMetadata(baseUrl);
  if (!metadata.registration_endpoint) {
    throw new Error("Server does not expose an OAuth registration_endpoint.");
  }

  const state = generateOAuthState();
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const listener = await waitForCallbackCode(state);

  try {
    const clientId = await registerDynamicClient(metadata.registration_endpoint, listener.redirectUri);
    const authorizeUrl = new URL(metadata.authorization_endpoint);
    authorizeUrl.searchParams.set("response_type", "code");
    authorizeUrl.searchParams.set("client_id", clientId);
    authorizeUrl.searchParams.set("redirect_uri", listener.redirectUri);
    authorizeUrl.searchParams.set("code_challenge", codeChallenge);
    authorizeUrl.searchParams.set("code_challenge_method", "S256");
    authorizeUrl.searchParams.set("state", state);

    process.stderr.write(`Opening Sellrush login & authorization page: ${authorizeUrl.toString()}\n`);
    openBrowser(authorizeUrl.toString());

    const code = await listener.waitForCode;
    const tokenRes = await fetch(metadata.token_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: listener.redirectUri,
        client_id: clientId,
        code_verifier: codeVerifier,
      }),
    });
    if (!tokenRes.ok) {
      throw new Error(`OAuth token exchange failed (${tokenRes.status})`);
    }
    const tokenData = (await tokenRes.json()) as TokenResponse;
    const creds: StoredOAuthCredentials = {
      clientId,
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token || "",
      expiresAt: Date.now() + (tokenData.expires_in ?? 3600) * 1000,
    };
    writeCredentials(baseUrl, creds);
    return creds;
  } finally {
    listener.close();
  }
}

async function refreshStoredCredentials(
  baseUrl: string,
  creds: StoredOAuthCredentials,
): Promise<StoredOAuthCredentials | null> {
  if (!creds.refreshToken) return null;
  const metadata = await discoverOAuthMetadata(baseUrl);
  const response = await fetch(metadata.token_endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: creds.refreshToken,
      client_id: creds.clientId,
    }),
  });
  if (!response.ok) return null;
  const data = (await response.json()) as TokenResponse;
  const updated: StoredOAuthCredentials = {
    clientId: creds.clientId,
    accessToken: data.access_token,
    refreshToken: data.refresh_token || creds.refreshToken,
    expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  writeCredentials(baseUrl, updated);
  return updated;
}

let inFlightAuth: Promise<string> | null = null;

export async function getValidAccessToken(baseUrl: string): Promise<string> {
  const apiKey = process.env.SELLRUSH_API_KEY?.trim();
  if (apiKey) return apiKey;

  const stored = readCredentials(baseUrl);
  if (stored && stored.expiresAt > Date.now() + 60_000) {
    return stored.accessToken;
  }

  if (!inFlightAuth) {
    inFlightAuth = (async () => {
      if (stored) {
        const refreshed = await refreshStoredCredentials(baseUrl, stored);
        if (refreshed) return refreshed.accessToken;
      }
      const loggedIn = await loginWithOAuth(baseUrl);
      return loggedIn.accessToken;
    })().finally(() => {
      inFlightAuth = null;
    });
  }
  return inFlightAuth;
}

export async function logoutOAuth(baseUrl: string): Promise<void> {
  const stored = readCredentials(baseUrl);
  if (stored) {
    try {
      const metadata = await discoverOAuthMetadata(baseUrl);
      if (metadata.revocation_endpoint) {
        await fetch(metadata.revocation_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: stored.refreshToken || stored.accessToken }),
        });
      }
    } catch {
      // Best-effort remote revocation before clearing local credentials.
    }
  }
  clearCredentials(baseUrl);
}
