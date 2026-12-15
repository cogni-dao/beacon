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

export function resolveIdentityBindingDependencies() {
	return {
		repository: new DrizzleIdentityBindingRepository(getServiceDb()),
		clock: getContainer().clock,
		createNonceId: randomUUID,
	};
}

/** Node-local SQL and issuer wiring for the released wallet binding service. */
export function resolveWalletBindingService() {
	const nodeUrl = new URL(process.env.NEXTAUTH_URL ?? "http://localhost:3000");
	return createWalletBindingService({
		repository: new WalletBindingRepository(getServiceDb()),
		clock: getContainer().clock,
		createNonceId: randomUUID,
		issued: { domain: nodeUrl.host, uri: nodeUrl.origin, chainId: CHAIN_ID },
	});
}
