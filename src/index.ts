#!/usr/bin/env node

import { loginWithOAuth, logoutOAuth } from "./auth/oauth-flow.js";
import { runStdioBridge } from "./bridge.js";

const DEFAULT_BASE_URL = "https://app.sellrush.com";

function resolveBaseUrl(): string {
  return (process.env.SELLRUSH_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, "");
}

async function main(): Promise<void> {
  const command = process.argv[2];
  const baseUrl = resolveBaseUrl();

  if (command === "login") {
    await loginWithOAuth(baseUrl);
    process.stdout.write(`Authenticated with Sellrush at ${baseUrl}\n`);
    return;
  }

  if (command === "logout") {
    await logoutOAuth(baseUrl);
    process.stdout.write(`Logged out from Sellrush at ${baseUrl}\n`);
    return;
  }

  await runStdioBridge({
    baseUrl,
    brandId: process.env.SELLRUSH_BRAND_ID?.trim() || undefined,
    locale: process.env.SELLRUSH_LOCALE?.trim() || undefined,
  });
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`sellrush-mcp error: ${message}\n`);
  process.exit(1);
});
