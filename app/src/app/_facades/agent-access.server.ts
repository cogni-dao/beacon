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
import { getSessionUser } from "@/app/_lib/auth/session";
import { resolveAgentAuthority } from "@/bootstrap/agent-authority";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import { sessionMutationOrigin } from "@/bootstrap/http/request-origin";
import { serverEnv } from "@/shared/env";

type Door = "requests" | "admin" | "mine" | "me";
export function agentAccessRoute(
  door: Door,
  call: AdminAiAccessCall | MineCall,
) {
  return wrapRouteHandlerWithLogging(
    {
      routeId: `agent-access.${door}.${call}`,
      auth: { mode: "required", getSessionUser },
    },
    async (ctx, request, user) => {
      const refuse = (error: string, status: number) =>
        NextResponse.json(
          { error },
          { status, headers: { "cache-control": "no-store" } },
        );
      const via = request.headers
        .get("authorization")
        ?.toLowerCase()
        .startsWith("bearer ")
        ? ("bearer" as const)
        : ("session" as const);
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
              event: "agent.roles.unavailable",
              routeId,
              errorName: error instanceof Error ? error.name : "unknown",
            },
            "agent.roles.unavailable",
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
                  origin: new URL(serverEnv().APP_BASE_URL ?? "").origin,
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
            admin === "unavailable" ? "authz_unavailable" : "forbidden",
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
