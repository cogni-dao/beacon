// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Public HTTP seam: live scope, canonical session Origin and shared approval lifecycle. */
import type { AgentGrantsStore } from "@cogni/agent-grants";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  live: false,
  outage: false,
  admin: false,
  user: "caller",
  grants: vi.fn(),
  asks: vi.fn(),
}));
vi.mock("@/bootstrap/container", () => ({
  getContainer: () => ({
    log: {},
    clock: {},
    config: { unhandledErrorPolicy: "rethrow" },
  }),
}));
vi.mock("@/bootstrap/otel", () => ({
  withRootSpan: (
    _name: string,
    _fields: unknown,
    fn: (ctx: unknown) => unknown,
  ) => fn({ traceId: "trace", span: { setAttribute: vi.fn() } }),
}));
vi.mock("@/shared/env", () => ({
  serverEnv: () => ({ APP_BASE_URL: "https://beacon.example" }),
}));
vi.mock("@/shared/observability", () => ({
  createRequestContext: () => ({
    reqId: "request",
    log: { info: vi.fn(), error: vi.fn() },
  }),
  logRequestStart: vi.fn(),
  logRequestEnd: vi.fn(),
  logRequestError: vi.fn(),
  makeLogger: vi.fn(),
  statusBucket: String,
  httpRequestsTotal: { inc: vi.fn() },
  httpRequestDurationMs: { observe: vi.fn() },
}));
vi.mock("@/app/_lib/auth/session", () => ({
  getSessionUser: async () => ({ id: state.user }),
}));
vi.mock("@/bootstrap/agent-authority", async () => {
  const { authorizeCaller, canApprove } = await import("@cogni/agent-grants");
  return {
    routeAuthorityId: (id: string) =>
      id === "work.items.patch" ? "core__work_item_update" : undefined,
    resolveAgentAuthority: () => ({
      authorizeRoute: async ({
        userId,
        via,
      }: {
        userId: string;
        via: "bearer" | "session";
      }) => {
        if (state.outage) throw new Error("SQL unavailable");
        return authorizeCaller(
          { hasLiveRole: async () => state.live } as AgentGrantsStore,
          async () => "denied",
          {
            userId,
            via,
            requires: {
              scope: "work_item:transition",
              kind: "node",
              subject: "member",
            },
          },
        );
      },
      adminCheck: async () => (state.admin ? "allow" : "denied"),
      listNodeAi: async () => ({ permissions: [], more: 0 }),
      requestAccess: state.asks,
      grantRole: async (input: {
        principalUserId: string;
        me: { userId: string; admin: object | null };
      }) => {
        const allowed = await canApprove({} as AgentGrantsStore, input.me, {
          resource: "node",
          principalUserId: input.principalUserId,
        });
        if (!allowed) throw new Error("self_approval");
        state.grants(input);
        return { principalUserId: input.principalUserId, created: true };
      },
    }),
  };
});
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http/wrapRouteHandlerWithLogging";
import { agentAccessRoute } from "@/app/_facades/agent-access.server";
const user = {
  id: "caller",
  walletAddress: null,
  displayName: null,
  avatarColor: null,
};
const request = (
  body: unknown = {},
  headers: Record<string, string> = { authorization: "Bearer verified" },
) =>
  new NextRequest("https://beacon.example/api/v1/work/items/task.1", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
beforeEach(() => {
  state.live = false;
  state.outage = false;
  state.admin = false;
  state.user = "caller";
  vi.clearAllMocks();
});
describe("HTTP authorization before effects", () => {
  it("allows a live grant, then refuses its revocation and a store outage", async () => {
    const effect = vi.fn(async () => NextResponse.json({ saved: true }));
    const route = wrapRouteHandlerWithLogging(
      {
        routeId: "work.items.patch",
        auth: { mode: "required", getSessionUser: async () => user },
      },
      effect,
    );
    expect((await route(request())).status).toBe(403);
    state.live = true;
    expect((await route(request())).status).toBe(200);
    state.live = false;
    expect((await route(request())).status).toBe(403);
    state.outage = true;
    expect((await route(request())).status).toBe(503);
    expect(effect).toHaveBeenCalledTimes(1);
  });
  it("requires exact canonical Origin on session writes before the handler", async () => {
    const effect = vi.fn(async () => NextResponse.json({ saved: true }));
    const route = wrapRouteHandlerWithLogging(
      {
        routeId: "work.items.patch",
        auth: { mode: "required", getSessionUser: async () => user },
      },
      effect,
    );
    for (const origin of [
      undefined,
      "https://foreign.example",
      "http://beacon.example",
    ]) {
      expect((await route(request({}, origin ? { origin } : {}))).status).toBe(
        403,
      );
    }
    expect(
      (await route(request({}, { origin: "https://beacon.example" }))).status,
    ).toBe(200);
    expect(effect).toHaveBeenCalledOnce();
  });
  it("mounts admin lifecycle behind DAO authority and session Origin", async () => {
    const route = agentAccessRoute("admin", "on");
    const body = { principalUserId: "node-ai", scope: "work_item:transition" };
    expect((await route(request(body))).status).toBe(403);
    state.admin = true;
    expect((await route(request(body, {}))).status).toBe(403);
    expect(
      (await route(request(body, { origin: "https://beacon.example" }))).status,
    ).toBe(200);
    expect(state.grants).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        principalUserId: "node-ai",
        me: { userId: "caller", admin: {} },
      }),
    );
  });
  it("does not approve the caller's own role", async () => {
    state.admin = true;
    const response = await agentAccessRoute(
      "admin",
      "on",
    )(request({ principalUserId: "caller", scope: "work_item:transition" }));
    expect(response.status).not.toBe(200);
    expect(state.grants).not.toHaveBeenCalled();
  });
});
