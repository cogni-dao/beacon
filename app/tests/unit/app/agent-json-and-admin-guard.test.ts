// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  adminDecision: "denied" as "allow" | "denied" | "unavailable",
  throws: false,
}));

vi.mock("@/shared/env", () => ({
  serverEnv: () => ({ APP_BUILD_SHA: "test-sha" }),
}));

vi.mock("@/shared/config", () => ({
  getLedgerApprovers: () => ["0x0000000000000000000000000000000000000001"],
}));

vi.mock("@/shared/config/repoSpec.server", () => ({
  getNodeBrandColor: () => "#000000",
  getNodeBrandIcon: () => "circle",
  getNodeHook: () => "Test hook",
  getNodeMission: () => "Test mission",
  getNodeName: () => "Beacon test",
  getNodeThumbnail: () => null,
}));

vi.mock("@/shared/observability", () => ({
  makeLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
  logRequestWarn: vi.fn(),
}));

vi.mock("@/bootstrap/agent-authority", () => ({
  resolveAgentAuthority: () => ({
    permissions: [
      {
        scope: "work_item:transition",
        kind: "node",
        subject: "member",
        label: "Transition work items",
        description: "Manage work items",
      },
      {
        scope: "account:read",
        kind: "account",
        subject: "owner",
        label: "Read account",
        description: "Read balance",
      },
    ],
    adminCheck: async () => {
      if (state.throws) throw new Error("db down");
      return state.adminDecision;
    },
  }),
}));

import { GET as getAgentJson } from "@/app/.well-known/agent.json/route";
import { denyUnlessNodeAdmin } from "@/app/api/v1/attribution/_lib/approver-guard";

describe("agent.json permissions discovery and attribution ONE_ADMIN_CHECK guard", () => {
  beforeEach(() => {
    state.adminDecision = "denied";
    state.throws = false;
  });

  it("publishes askable permissions with approvalLink metadata and wallet/access endpoints", async () => {
    const res = await getAgentJson(
      new Request("http://0.0.0.0:3000/.well-known/agent.json", {
        headers: {
          "x-forwarded-host": "beacon-test.cognidao.org",
          "x-forwarded-proto": "https",
        },
      }),
    );
    const body = await res.json();
    expect(body.endpoints.agentMe).toBe(
      "https://beacon-test.cognidao.org/api/v1/agent/me",
    );
    expect(body.endpoints.accessRequests).toBe(
      "https://beacon-test.cognidao.org/api/v1/agent/access-requests",
    );
    expect(body.endpoints.walletChallenge).toBe(
      "https://beacon-test.cognidao.org/api/v1/identity/wallet/challenge",
    );
    expect(body.endpoints.walletBind).toBe(
      "https://beacon-test.cognidao.org/api/v1/identity/wallet/bind",
    );
    expect(body.permissions).toHaveLength(2);
    expect(body.permissions[0].approvalLink.page).toBe(
      "https://beacon-test.cognidao.org/admin/ai-access",
    );
    expect(body.permissions[1].approvalLink.page).toBe(
      "https://beacon-test.cognidao.org/profile",
    );
    expect(body.actions.requestPermission.method).toBe("POST");
    expect(body.actions.listMyPermissions.method).toBe("GET");
    expect(body.endpoints.mcp).toBe("https://beacon-test.cognidao.org/api/v1/mcp");
    expect(body.mcp).toMatchObject({
      endpoint: "https://beacon-test.cognidao.org/api/v1/mcp",
      transport: "streamable-http",
      stateless: true,
    });
    expect(body.mcp.readTools).toHaveLength(10);
    expect(Object.keys(body.mcp.writeTools)).toHaveLength(4);
  });

  it("enforces ONE_ADMIN_CHECK with allow/denied/unavailable semantics", async () => {
    const ctx = { log: { warn: vi.fn() } } as never;
    const denied = await denyUnlessNodeAdmin(ctx, { id: "agent-1" });
    expect(denied?.status).toBe(403);
    expect(await denied?.json()).toEqual({
      error: "Not authorized as ledger approver",
    });

    state.adminDecision = "allow";
    expect(await denyUnlessNodeAdmin(ctx, { id: "agent-1" })).toBeNull();

    state.throws = true;
    const outage = await denyUnlessNodeAdmin(ctx, { id: "agent-1" });
    expect(outage?.status).toBe(503);
    expect(await outage?.json()).toEqual({ error: "authz_unavailable" });
  });
});
