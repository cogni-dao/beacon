// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/api/v1/agent/register`
 * Purpose: Machine-actor registration endpoint — mints a user row, a billing
 *   account, and a 30-day HMAC-signed API key for agents that can reach the
 *   node without a browser session.
 * Scope: Instrumented via wrapRouteHandlerWithLogging so every attempt hits
 *   the structured log envelope (request received / request complete) and
 *   the http_requests_total / http_request_duration_ms metrics like every
 *   other /api/v1/* route. auth.mode=none because the endpoint is the
 *   onboarding seam itself — callers can't present credentials they haven't
 *   been issued yet. Security hardening (invitation token) tracked in bug.0297.
 * Links: https://github.com/cogni-dao/cogni/blob/2321821e61dd12aa0cf75d235bd668ff65739109/docs/spec/security-auth.md, bug.0297
 * @public
 */

import { randomUUID } from "node:crypto";
import { hasHiddenCharacters } from "@cogni/agent-grants";
import { registerAgentOperation } from "@cogni/node-contracts";
import { NextResponse } from "next/server";
import { issueAgentApiKey } from "@/app/_lib/auth/request-identity";
import { getContainer } from "@/bootstrap/container";
import { resolveAgentAuthority } from "@/bootstrap/agent-authority";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";

export const runtime = "nodejs";

export const POST = wrapRouteHandlerWithLogging(
  { routeId: "agent.register", auth: { mode: "none" } },
  async (_ctx, request) => {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    const parsed = registerAgentOperation.input.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    if (hasHiddenCharacters(parsed.data.name)) {
      return NextResponse.json({ error: "Invalid request" }, { status: 400 });
    }
    const input = {
      ...parsed.data,
      name: parsed.data.name.trim().replace(/\s+/g, " "),
    };

    const authority = resolveAgentAuthority();
    if (await authority.nameTaken(input.name)) return NextResponse.json({ error: "name_taken" }, { status: 409 });
    const id = randomUUID();

    await authority.registerAgent({ userId: id, name: input.name });

    const container = getContainer();
    const billingAccount =
      await container.serviceAccountService.getOrCreateBillingAccountForUser({
        userId: id,
        displayName: input.name,
      });

    const apiKey = issueAgentApiKey({
      userId: id,
      displayName: input.name,
    });

    return NextResponse.json(
      registerAgentOperation.output.parse({
        userId: id,
        apiKey,
        billingAccountId: billingAccount.id,
      }),
      { status: 201 }
    );
  }
);
