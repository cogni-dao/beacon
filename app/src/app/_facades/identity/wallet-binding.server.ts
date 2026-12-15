// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Authenticated HTTP composition for the published wallet challenge and binding service. */
import { walletBindHttp, walletChallengeHttp } from "@cogni/agent-grants/wallet";
import { NextResponse } from "next/server";
import { resolveRequestVia } from "@/app/_lib/auth/request-identity";
import { getSessionUser } from "@/app/_lib/auth/session";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { sessionMutationOrigin } from "@/bootstrap/http/request-origin";
import { resolveWalletBindingService } from "@/bootstrap/identity";
import { serverEnv } from "@/shared/env";
import { type EventName, logEvent } from "@/shared/observability";

function fallbackDomain(): string | null {
  const env = serverEnv();
  const raw = env.APP_BASE_URL ?? process.env.NEXTAUTH_URL;
  if (!raw) {
    return env.APP_ENV === "production" ? null : "localhost:3000";
  }
  try {
    return new URL(raw).host;
  } catch {
    return null;
  }
}

export function walletBindingRoute(action: "challenge" | "bind") {
  return wrapRouteHandlerWithLogging(
    {
      routeId: `identity.wallet.${action}`,
      bearerWrite:
        action === "challenge"
          ? "mints a nonce owned by the caller and touches no one else's data; binding it still needs the wallet's own signature"
          : "binds a wallet to the caller's own principal after the wallet signs for it; touches no one else's data",
      auth: { mode: "required", getSessionUser },
    },
    async (ctx, request, user) => {
      const started = Date.now();
      const via = resolveRequestVia(request);
      if (via === "session") {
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
      let service: ReturnType<typeof resolveWalletBindingService>;
      try {
        service = resolveWalletBindingService();
      } catch (err) {
        if (
          err instanceof Error &&
          err.name === "WalletSiweOriginUnavailableError"
        ) {
          return NextResponse.json(
            { error: "authz_unavailable" },
            { status: 503, headers: { "cache-control": "no-store" } },
          );
        }
        throw err;
      }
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
      const domain =
        (service as { domain?: string }).domain ?? fallbackDomain();
      if (!domain) {
        return NextResponse.json(
          { error: "authz_unavailable" },
          { status: 503, headers: { "cache-control": "no-store" } },
        );
      }
      let input: { json: true; body: unknown } | { json: false };
      try {
        input = { json: true, body: await request.json() };
      } catch {
        input = { json: false };
      }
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
