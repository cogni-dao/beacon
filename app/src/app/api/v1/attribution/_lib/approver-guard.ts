// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/api/v1/attribution/_lib/approver-guard`
 * Purpose: Checks if a SIWE session wallet is in the ledger approvers allowlist.
 * Scope: For non-open epochs with pinned approvers, checks against the pinned set. For open epochs or when no epoch is provided, checks against repo-spec config. Does not perform database access.
 * Invariants: WRITE_ROUTES_APPROVER_GATED, APPROVERS_PINNED_AT_REVIEW
 * Side-effects: none
 * Links: https://github.com/cogni-dao/cogni/blob/2321821e61dd12aa0cf75d235bd668ff65739109/docs/spec/attribution-ledger.md, .cogni/repo-spec.yaml
 * @internal
 */

import { NextResponse } from "next/server";
import { resolveAgentAuthority } from "@/bootstrap/agent-authority";
import { getLedgerApprovers } from "@/shared/config";
import type { RequestContext } from "@/shared/observability";
import { logRequestWarn } from "@/shared/observability";

/**
 * ONE_ADMIN_CHECK for attribution routes: checks the caller's bound wallets via
 * `resolveAgentAuthority().adminCheck(user.id)` (same answer for session or bearer).
 * Pinned epoch approvers are still verified against `signerAddress` inside `finalizeEpochInProcess`.
 */
export async function denyUnlessNodeAdmin(
  ctx: RequestContext,
  user: { readonly id: string } | null | undefined,
): Promise<NextResponse | null> {
  if (!user?.id) {
    logRequestWarn(ctx.log, {}, "LEDGER_NOT_APPROVER");
    return NextResponse.json(
      { error: "Not authorized as ledger approver" },
      { status: 403 },
    );
  }
  const decision = await resolveAgentAuthority()
    .adminCheck(user.id)
    .catch(() => "unavailable" as const);
  if (decision === "allow") return null;
  if (decision === "unavailable") {
    logRequestWarn(
      ctx.log,
      { userId: user.id },
      "LEDGER_ADMIN_CHECK_UNAVAILABLE",
    );
    return NextResponse.json({ error: "authz_unavailable" }, { status: 503 });
  }
  logRequestWarn(ctx.log, { userId: user.id }, "LEDGER_NOT_APPROVER");
  return NextResponse.json(
    { error: "Not authorized as ledger approver" },
    { status: 403 },
  );
}

/**
 * Returns a 403 response if the session wallet is not in the ledger approvers list.
 * Returns null if the caller is authorized.
 *
 * If `epoch` is provided and has pinned approvers (non-open), checks against those.
 * Otherwise falls back to repo-spec `getLedgerApprovers()`.
 */
export function checkApprover(
  ctx: RequestContext,
  walletAddress: string | null | undefined,
  epoch?: { readonly approvers: readonly string[] | null } | null
): NextResponse | null {
  if (!walletAddress) {
    logRequestWarn(ctx.log, { walletAddress }, "LEDGER_NO_WALLET");
    return NextResponse.json(
      { error: "Wallet address required" },
      { status: 403 }
    );
  }

  if (epoch && (!epoch.approvers || epoch.approvers.length === 0)) {
    logRequestWarn(ctx.log, {}, "LEDGER_NO_PINNED_APPROVERS");
    return NextResponse.json(
      { error: "Not authorized as ledger approver" },
      { status: 403 }
    );
  }

  const approvers = epoch?.approvers ?? getLedgerApprovers();

  const normalizedApprovers = approvers.map((a) => a.toLowerCase());

  if (!normalizedApprovers.includes(walletAddress.toLowerCase())) {
    logRequestWarn(
      ctx.log,
      { walletAddress: `${walletAddress.slice(0, 10)}...` },
      "LEDGER_NOT_APPROVER"
    );
    return NextResponse.json(
      { error: "Not authorized as ledger approver" },
      { status: 403 }
    );
  }

  return null;
}
