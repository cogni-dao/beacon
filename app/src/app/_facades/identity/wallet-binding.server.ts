// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Authenticated HTTP composition for the published wallet challenge and binding service. */
import { walletBindHttp, walletChallengeHttp } from "@cogni/agent-grants/wallet";
import { NextResponse } from "next/server";
import { getSessionUser } from "@/app/_lib/auth/session";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { sessionMutationOrigin } from "@/bootstrap/http/request-origin";
import { resolveWalletBindingService } from "@/bootstrap/identity";
import { type EventName, logEvent } from "@/shared/observability";

export function walletBindingRoute(action: "challenge" | "bind") {
  return wrapRouteHandlerWithLogging(
    {
      routeId: `identity.wallet.${action}`,
      auth: { mode: "required", getSessionUser },
    },
    async (ctx, request, user) => {
      const started = Date.now();
      const authorization = request.headers.get("authorization") ?? "";
      const bearer =
        authorization.toLowerCase().startsWith("bearer ") &&
        authorization.slice(7).trimStart().length > 0;
      const via = bearer ? ("bearer" as const) : ("session" as const);
      if (!bearer) {
        const origin = sessionMutationOrigin(request);
        if (origin !== "allow")
          return NextResponse.json(
            {
              error:
                origin === "unavailable" ? "authz_unavailable" : "forbidden",
            },
            {
              status: origin === "unavailable" ? 503 : 403,
              headers: { "cache-control": "no-store" },
            },
          );
      }
      const service = resolveWalletBindingService();
      const actor = { userId: user.id, via };
      if (action === "challenge") {
        const result = await walletChallengeHttp(service.challenge, actor);
        const { name, ...event } = result.event;
        logEvent(ctx.log, name as EventName, {
          ...event,
          reqId: ctx.reqId,
          routeId: ctx.routeId,
          durationMs: Date.now() - started,
        });
        return NextResponse.json(result.body, {
          status: result.status,
          headers: { "cache-control": "no-store" },
        });
      }
      let input: { json: true; body: unknown } | { json: false };
      try {
        input = { json: true, body: await request.json() };
      } catch {
        input = { json: false };
      }
      const domain = new URL(
        process.env.NEXTAUTH_URL ?? "http://localhost:3000",
      ).host;
      const result = await walletBindHttp(service.bind, actor, input, () => ({
        domain,
        via,
      }));
      const { name, ...event } = result.event;
      logEvent(ctx.log, name as EventName, {
        ...event,
        reqId: ctx.reqId,
        routeId: ctx.routeId,
        durationMs: Date.now() - started,
      });
      return NextResponse.json(result.body, {
        status: result.status,
        headers: { "cache-control": "no-store" },
      });
    },
  );
}
