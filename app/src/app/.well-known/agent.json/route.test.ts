// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

import { describe, expect, it, vi } from "vitest";

vi.mock("@/shared/env", () => ({
  serverEnv: () => ({ APP_BUILD_SHA: "test-sha" }),
}));

vi.mock("@/bootstrap/agent-authority", () => ({
  resolveAgentAuthority: () => ({
    permissions: [
      {
        scope: "work_item:transition",
        kind: "node",
        subject: "member",
        label: "Work items",
        description: "Manage work items",
      },
      {
        scope: "account:read",
        kind: "account",
        subject: "owner",
        label: "Account balance",
        description: "Read account credits",
      },
    ],
  }),
}));

vi.mock("@/shared/observability", () => ({
  makeLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }),
}));

vi.mock("@/shared/config/repoSpec.server", () => ({
  getNodeBrandColor: () => "#000000",
  getNodeBrandIcon: () => "circle",
  getNodeHook: () => "Test hook",
  getNodeMission: () => "Test mission",
  getNodeName: () => "Test node",
  getNodeThumbnail: () => null,
}));

describe("GET /.well-known/agent.json", () => {
  it("publishes node-relative work-item write actions from typed contracts", async () => {
    const { GET } = await import("./route");
    const response = await GET(
      new Request("http://0.0.0.0:3000/.well-known/agent.json", {
        headers: {
          "x-forwarded-host": "node.example",
          "x-forwarded-proto": "https",
        },
      })
    );
    const body = await response.json();

    expect(body.endpoints.openapi).toBe("https://node.example/openapi.json");
    expect(body.endpoints.agentMe).toBe("https://node.example/api/v1/agent/me");
    expect(body.endpoints.accessRequests).toBe(
      "https://node.example/api/v1/agent/access-requests"
    );
    expect(body.endpoints.walletChallenge).toBe(
      "https://node.example/api/v1/identity/wallet/challenge"
    );
    expect(body.endpoints.walletBind).toBe(
      "https://node.example/api/v1/identity/wallet/bind"
    );
    expect(body.permissions).toEqual([
      expect.objectContaining({
        scope: "work_item:transition",
        kind: "node",
        approvalLink: {
          page: "https://node.example/admin/ai-access",
          fragment: "#agent-request=<one-time token>",
          decidedBy: "a node admin",
        },
      }),
      expect.objectContaining({
        scope: "account:read",
        kind: "account",
        approvalLink: {
          page: "https://node.example/profile",
          fragment: "#agent-request=<one-time token>",
          decidedBy: "the account owner",
        },
      }),
    ]);
    expect(typeof body.permissionsHow).toBe("string");
    expect(body.actions.requestPermission.method).toBe("POST");
    expect(body.actions.listMyPermissions.method).toBe("GET");
    expect(body.endpoints.workItems).toBe(
      "https://node.example/api/v1/work/items"
    );
    expect(body.actions.createWorkItem).toMatchObject({
      method: "POST",
      endpoint: "https://node.example/api/v1/work/items",
      auth: { type: "bearer" },
      inputSchema: { type: "object", required: ["type", "title"] },
    });
    expect(
      body.actions.createWorkItem.inputSchema.properties.type.enum
    ).toEqual(["task", "bug", "story", "spike", "subtask"]);
    expect(body.actions.listWorkItems.method).toBe("GET");
    expect(body.actions.getWorkItem.method).toBe("GET");
    expect(body.actions.updateWorkItem).toMatchObject({
      method: "PATCH",
      endpoint: "https://node.example/api/v1/work/items/{id}",
      auth: { type: "bearer" },
    });
    expect(body.actions.updateWorkItem.inputSchema.properties).toHaveProperty(
      "set"
    );
    expect(body.actions.deleteWorkItem).toBeUndefined();
    expect(body.actions.claimWorkItem).toMatchObject({
      method: "POST",
      endpoint: "https://node.example/api/v1/work/items/{id}/claims",
      auth: { type: "bearer" },
    });
    expect(body.actions.heartbeatWorkItem.method).toBe("POST");
    expect(body.actions.releaseWorkItem.method).toBe("DELETE");
    expect(body.actions.getWorkItemCoordination.method).toBe("GET");
    expect(body.endpoints.mcp).toBe("https://node.example/api/v1/mcp");
    expect(body.mcp).toMatchObject({
      endpoint: "https://node.example/api/v1/mcp",
      transport: "streamable-http",
      stateless: true,
    });
    expect(body.mcp.readTools).toHaveLength(10);
    expect(Object.keys(body.mcp.writeTools)).toHaveLength(4);
  });
});
