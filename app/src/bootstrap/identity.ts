// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/** Composition-only identity binding dependencies; contains no use-case policy. */

import { randomUUID } from "node:crypto";
import { createWalletBindingService } from "@cogni/agent-grants/wallet";
import { CHAIN_ID } from "@cogni/node-shared";
import { WalletBindingRepository } from "@/adapters/server/identity/wallet-binding.adapter";

import { getServiceDb } from "@/adapters/server/db/drizzle.service-client";
import { DrizzleIdentityBindingRepository } from "@/adapters/server/identity/identity-binding.adapter";
import { getContainer } from "@/bootstrap/container";
import { serverEnv } from "@/shared/env";

export class WalletSiweOriginUnavailableError extends Error {
  constructor() {
    super("Canonical node URL is not configured for wallet SIWE verification");
    this.name = "WalletSiweOriginUnavailableError";
  }
}

export function resolveIdentityBindingDependencies() {
  return {
    repository: new DrizzleIdentityBindingRepository(getServiceDb()),
    clock: getContainer().clock,
    createNonceId: randomUUID,
  };
}

function resolveWalletSiweUrl(): URL {
  const env = serverEnv();
  const raw = env.APP_BASE_URL ?? process.env.NEXTAUTH_URL;
  if (!raw) {
    if (env.APP_ENV === "production") {
      throw new WalletSiweOriginUnavailableError();
    }
    return new URL("http://localhost:3000");
  }
  try {
    return new URL(raw);
  } catch {
    throw new WalletSiweOriginUnavailableError();
  }
}

/** Node-local SQL and issuer wiring for the released wallet binding service. */
export function resolveWalletBindingService() {
  const nodeUrl = resolveWalletSiweUrl();
  const service = createWalletBindingService({
    repository: new WalletBindingRepository(getServiceDb()),
    clock: getContainer().clock,
    createNonceId: randomUUID,
    issued: { domain: nodeUrl.host, uri: nodeUrl.origin, chainId: CHAIN_ID },
  });
  return { ...service, domain: nodeUrl.host };
}
