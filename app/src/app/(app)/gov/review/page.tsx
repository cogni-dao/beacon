// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/(app)/gov/review/page`
 * Purpose: Server entrypoint for the Finish Epoch workspace.
 * Scope: Resolves the signed-in wallet (the finalize signer) and the one node-admin check for client-side action eligibility.
 * Invariants: Unauthorized users may inspect progress; mutation routes remain the authorization boundary. ONE_ADMIN_CHECK: `isCurrentApprover` comes from `resolveAgentAuthority().adminCheck(user.id)`.
 * Side-effects: IO (auth session read, bound-wallet read)
 * Links: src/app/api/v1/attribution/_lib/approver-guard.ts
 * @public
 */

import type { ReactElement } from "react";

import { resolveAgentAuthority } from "@/bootstrap/agent-authority";
import { getServerSessionUser } from "@/lib/auth/server";
import { getNodeId } from "@/shared/config";

import { ReviewView } from "./view";

export default async function ReviewPage(): Promise<ReactElement> {
  const user = await getServerSessionUser();
  const walletAddress = user?.walletAddress?.toLowerCase() ?? null;
  const isCurrentApprover = user
    ? (await resolveAgentAuthority()
        .adminCheck(user.id)
        .catch(() => "unavailable" as const)) === "allow"
    : false;

  return (
    <ReviewView
      walletAddress={walletAddress}
      isCurrentApprover={isCurrentApprover}
      operatorSetupUrl={`https://cognidao.org/nodes/${getNodeId()}`}
    />
  );
}
