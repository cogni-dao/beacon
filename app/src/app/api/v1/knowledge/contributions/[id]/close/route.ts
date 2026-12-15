// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/api/v1/knowledge/contributions/[id]/close/route`
 * Purpose: POST to reject + close a contribution without merging.
 * Scope: Auth-protected POST. An owner closes its own inbox; closing another principal's inbox requires the one admin check (`agentAuthority.adminCheck`, ONE_ADMIN_CHECK), whatever the credential (session or bearer).
 * Invariants: VALIDATE_IO, AUTH_VIA_GETSESSIONUSER, ONE_ADMIN_CHECK, MERGE_IS_NODE_ADMIN (bug.0044).
 * Side-effects: IO (HTTP response, Doltgres dolt_branch -D + UPDATE via container service)
 * @public
 */

import { getSessionUser } from "@/app/_lib/auth/session";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { guardSessionMutationOrigin, handleClose } from "../../_handlers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export const POST = wrapRouteHandlerWithLogging<{
  params: Promise<{ id: string }>;
}>(
  {
    routeId: "knowledge.contributions.close",
    bearerWrite:
      "an owner closes their own contribution; closing another principal's contribution runs ONE_ADMIN_CHECK in ContributionService",
    auth: { mode: "required", getSessionUser },
  },
  async (_ctx, request, sessionUser, context) => {
    if (!context) throw new Error("context required for dynamic routes");
    const originRefusal = guardSessionMutationOrigin(request);
    if (originRefusal) return originRefusal;
    const { id } = await context.params;
    return handleClose(request, id, sessionUser);
  }
);
