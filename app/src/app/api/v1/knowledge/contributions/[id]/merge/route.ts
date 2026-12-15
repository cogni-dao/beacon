// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/api/v1/knowledge/contributions/[id]/merge/route`
 * Purpose: POST to merge a contribution branch into main.
 * Scope: Auth-protected POST. Merging requires the one admin check (`agentAuthority.adminCheck`, ONE_ADMIN_CHECK), whatever the credential (session or bearer).
 * Invariants: VALIDATE_IO, AUTH_VIA_GETSESSIONUSER, ONE_ADMIN_CHECK, MERGE_IS_NODE_ADMIN (bug.0044).
 * Side-effects: IO (HTTP response, Doltgres dolt_merge + dolt_commit via container service)
 * @public
 */

import { getSessionUser } from "@/app/_lib/auth/session";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { guardSessionMutationOrigin, handleMerge } from "../../_handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = wrapRouteHandlerWithLogging<{
  params: Promise<{ id: string }>;
}>(
  {
    routeId: "knowledge.contributions.merge",
    bearerWrite:
      "merging runs ONE_ADMIN_CHECK (agentAuthority.adminCheck) on the caller's own userId in ContributionService for session and bearer alike",
    auth: { mode: "required", getSessionUser },
  },
  async (_ctx, request, sessionUser, context) => {
    if (!context) throw new Error("context required for dynamic routes");
    const originRefusal = guardSessionMutationOrigin(request);
    if (originRefusal) return originRefusal;
    const { id } = await context.params;
    return handleMerge(request, id, sessionUser);
  }
);
