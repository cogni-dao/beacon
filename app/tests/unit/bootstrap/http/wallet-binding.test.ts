// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Wallet HTTP wiring authenticates the caller, enforces browser Origin, emits terminal events and maps service refusals. */
import { WALLET_EVENTS } from "@cogni/agent-grants/wallet";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  challenge: vi.fn(),
  bind: vi.fn(),
  origin: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));
vi.mock("@/app/_lib/auth/session", () => ({ getSessionUser: vi.fn() }));
vi.mock("@/bootstrap/identity", () => ({
  resolveWalletBindingService: () => ({
    challenge: mocks.challenge,
    bind: mocks.bind,
    domain: "localhost:3000",
  }),
}));
vi.mock("@/bootstrap/http/request-origin", () => ({
  sessionMutationOrigin: mocks.origin,
}));
vi.mock("@/bootstrap/http", () => ({
  wrapRouteHandlerWithLogging:
    (
      options: { routeId: string },
      handler: (ctx: unknown, req: Request, user: unknown) => unknown,
    ) =>
    (req: Request) =>
      handler(
        {
          reqId: "req-wallet-1",
          routeId: options.routeId,
          log: { info: mocks.info, warn: mocks.warn, error: mocks.error },
        },
        req,
        { id: "existing-agent" },
      ),
}));
import { walletBindingRoute } from "@/app/_facades/identity/wallet-binding.server";
import { EVENT_NAMES } from "@/shared/observability";
const request = (body: unknown, bearer = true) =>
  new Request("https://beacon.example/api/v1/identity/wallet/bind", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(bearer ? { authorization: "Bearer token" } : {}),
    },
    body: JSON.stringify(body),
  });
describe("wallet route composition", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.origin.mockReturnValue("allow");
  });
  it("registers package-owned wallet event names in EVENT_NAMES", () => {
    expect({
      challenge: EVENT_NAMES.IDENTITY_WALLET_CHALLENGE_COMPLETE,
      bind: EVENT_NAMES.IDENTITY_WALLET_BIND_COMPLETE,
    }).toEqual(WALLET_EVENTS);
  });
  it("creates a challenge for the authenticated principal and emits telemetry", async () => {
    mocks.challenge.mockResolvedValue({
      nonce: "abc",
      expiresAt: new Date("2026-01-01T00:00:00Z"),
      message: {},
    });
    const response = await walletBindingRoute("challenge")(
      request({}) as never,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.challenge).toHaveBeenCalledWith("existing-agent");
    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: WALLET_EVENTS.challenge,
        reqId: "req-wallet-1",
        routeId: "identity.wallet.challenge",
        userId: "existing-agent",
        via: "bearer",
        status: 200,
        outcome: "success",
      }),
      WALLET_EVENTS.challenge,
    );
  });
  it("rejects an untrusted browser Origin before calling the service", async () => {
    mocks.origin.mockReturnValue("forbidden");
    const response = await walletBindingRoute("bind")(
      request({ message: "m", signature: "s" }, false) as never,
    );
    expect(response.status).toBe(403);
    expect(mocks.bind).not.toHaveBeenCalled();
  });
  it("treats an empty Bearer header as session and enforces Origin before calling service", async () => {
    mocks.origin.mockReturnValue("forbidden");
    const req = new Request("https://beacon.example/api/v1/identity/wallet/bind", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: "Bearer ",
      },
      body: JSON.stringify({ message: "m", signature: "s" }),
    });
    const response = await walletBindingRoute("bind")(req as never);
    expect(response.status).toBe(403);
    expect(mocks.bind).not.toHaveBeenCalled();
  });
  it("returns conflict and logs bind failure when the signed wallet already has another owner", async () => {
    mocks.bind.mockResolvedValue({
      status: "already_linked",
      address: "0xabc",
    });
    const response = await walletBindingRoute("bind")(
      request({ message: "m", signature: "s" }) as never,
    );
    expect(response.status).toBe(409);
    expect(mocks.bind).toHaveBeenCalledWith({
      userId: "existing-agent",
      message: "m",
      signature: "s",
      evidence: { domain: "localhost:3000", via: "bearer" },
    });
    expect(mocks.info).toHaveBeenCalledWith(
      expect.objectContaining({
        event: WALLET_EVENTS.bind,
        reqId: "req-wallet-1",
        routeId: "identity.wallet.bind",
        userId: "existing-agent",
        via: "bearer",
        status: 409,
        outcome: "error",
        errorCode: "already_linked",
      }),
      WALLET_EVENTS.bind,
    );
  });
});
