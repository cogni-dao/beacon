// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Mount the published access lifecycle: node auth, canonical Origin and response wiring only. */
import {
  accessRequestCreateHttp,
  accessRequestListHttp,
  adminAiAccessHttp,
  agentMeHttp,
  mineHttp,
  type AdminAiAccessCall,
  type MineCall,
} from "@cogni/agent-grants/http";
import { NextResponse } from "next/server";
import { resolveRequestVia } from "@/app/_lib/auth/request-identity";
import { getSessionUser } from "@/app/_lib/auth/session";
import { resolveAgentAuthority } from "@/bootstrap/agent-authority";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { sessionMutationOrigin } from "@/bootstrap/http/request-origin";
import { serverEnv } from "@/shared/env";
import { EVENT_NAMES } from "@/shared/observability";

type Door = "requests" | "admin" | "mine" | "me";

function resolveApprovalOrigin(request: Request): string {
  const configured = serverEnv().APP_BASE_URL;
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      // Fall back to request host headers below if APP_BASE_URL is malformed.
    }
  }
  const url = new URL(request.url);
  const host =
    request.headers.get("x-forwarded-host") ??
    request.headers.get("host") ??
    url.host;
  const proto =
    request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  return `${proto}://${host}`;
}

export function agentAccessRoute(
  door: Door,
  call: AdminAiAccessCall | MineCall,
) {
  const bearerWrite =
    door === "requests"
      ? "self-service access request door: writes one pending row owned by the authenticated principal and grants no authority"
      : door === "admin"
        ? "admin gate enforces ONE_ADMIN_CHECK on the caller's bound wallets before acting"
        : undefined;
  return wrapRouteHandlerWithLogging(
    {
      routeId: `agent-access.${door}.${call}`,
      ...(bearerWrite ? { bearerWrite } : {}),
      auth: { mode: "required", getSessionUser },
    },
    async (ctx, request, user) => {
      const refuse = (error: string, status: number) =>
        NextResponse.json(
          { error },
          { status, headers: { "cache-control": "no-store" } },
        );
      const via = resolveRequestVia(request);
      if (via === "session" && request.method !== "GET") {
        const origin = sessionMutationOrigin(request);
        if (origin !== "allow")
          return refuse(
            origin === "unavailable" ? "authz_unavailable" : "forbidden",
            origin === "unavailable" ? 503 : 403,
          );
      }
      const deps = {
        onUnavailable: (routeId: string, error: unknown) =>
          ctx.log.error(
            {
              event: EVENT_NAMES.AGENT_ROLES_UNAVAILABLE,
              routeId,
              errorName: error instanceof Error ? error.name : "unknown",
            },
            EVENT_NAMES.AGENT_ROLES_UNAVAILABLE,
          ),
      };
      try {
        const authority = resolveAgentAuthority();
        const body: unknown =
          request.method === "GET"
            ? undefined
            : await request.json().catch(() => undefined);
        if (door === "requests") {
          const result =
            call === "list"
              ? await accessRequestListHttp(deps, {
                  via,
                  principalUserId: user.id,
                  authority,
                })
              : await accessRequestCreateHttp(deps, {
                  via,
                  principalUserId: user.id,
                  body,
                  origin: resolveApprovalOrigin(request),
                  authority,
                });
          return NextResponse.json(result.body, result);
        }
        if (door === "me") {
          const result = await agentMeHttp(deps, {
            userId: user.id,
            via,
            authority,
          });
          return NextResponse.json(result.body, result);
        }
        if (door === "mine") {
          if (via !== "session") return refuse("human_session_required", 403);
          const result = await mineHttp(deps, call, {
            me: { userId: user.id, admin: null },
            via,
            body,
            authority,
          });
          return NextResponse.json(result.body, result);
        }
        const admin = await authority.adminCheck(user.id);
        if (admin !== "allow")
          return refuse(
            admin === "unavailable" ? "authz_unavailable" : "authz_denied",
            admin === "unavailable" ? 503 : 403,
          );
        const me = { userId: user.id, admin: {} };
        const result = await adminAiAccessHttp(deps, call, {
          body,
          calls: {
            list: () => authority.listNodeAi(),
            preview: (token) =>
              authority.previewAsk({ token, resource: "node" }),
            on: async ({ ref, scope }) => {
              const r = await authority.grantRole({ ...ref, scope, me });
              return { principalUserId: r.principalUserId, changed: r.created };
            },
            off: async ({ ref, scope }) => {
              const r = await authority.revokeRole({ ...ref, scope, me });
              return { principalUserId: r.principalUserId, changed: r.revoked };
            },
            dismiss: async ({ ref, scope }) => {
              const r = await authority.denyRequest({ ...ref, scope, me });
              return { principalUserId: r.principalUserId, changed: r.denied };
            },
          },
        });
        return NextResponse.json(result.body, result);
      } catch (error) {
        deps.onUnavailable(`agent-access.${door}.${call}`, error);
        return refuse("authz_unavailable", 503);
      }
    },
  );
}
