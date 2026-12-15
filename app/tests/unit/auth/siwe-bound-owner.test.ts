// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** SIWE keeps a previously bound wallet on its existing principal. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  binding: vi.fn(),
  user: vi.fn(),
  insert: vi.fn(),
  createBinding: vi.fn(),
}));
vi.mock("@cogni/agent-grants/wallet", () => ({
  siweMessageAddress: () => "0xAbCd000000000000000000000000000000000000",
  verifySiwe: async () => ({
    ok: true,
    address: "0xAbCd000000000000000000000000000000000000",
    walletKey: "0xabcd000000000000000000000000000000000000",
    nonce: "nonce",
  }),
}));
vi.mock("next-auth/react", () => ({
  getCsrfToken: vi.fn().mockResolvedValue("nonce"),
}));
vi.mock("@/adapters/server/db/drizzle.service-client", () => ({
  getServiceDb: () => ({
    query: {
      userBindings: { findFirst: mocks.binding },
      users: { findFirst: mocks.user },
    },
    insert: mocks.insert,
  }),
}));
vi.mock("@/adapters/server/identity/create-binding", () => ({
  createBinding: mocks.createBinding,
}));
vi.mock("@/shared/observability", () => ({
  makeLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn(),
  }),
  makeNoopLogger: vi.fn(),
}));
vi.mock("@/shared/config", () => ({
  getNodeId: vi.fn(),
  isLedgerApprover: vi.fn(),
}));
vi.mock("@/app/_facades/identity/operator-attested-binding.server", () => ({
  consumeSigninChallenge: vi.fn(),
  resolveAttestedGithubUser: vi.fn(),
}));
vi.mock("@/app/_lib/auth/operator-attestation", () => ({
  verifyOperatorAttestation: vi.fn(),
}));
vi.mock("@/bootstrap/settlement-runtime", () => ({
  reconcileSettlementsAfterBinding: vi.fn(),
}));
import { authOptions } from "@/auth";

// NextAuth stores this provider's supplied authorize function in options.
const provider = authOptions.providers[0] as unknown as {
  options: {
    authorize: (credentials: unknown, request: unknown) => Promise<unknown>;
  };
};
const authorize = () =>
  provider.options.authorize(
    { message: "signed", signature: "signature" },
    { headers: {} },
  );
describe("SIWE wallet ownership", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.binding.mockResolvedValue({ userId: "existing-agent" });
    mocks.user.mockResolvedValue({ id: "existing-agent" });
    mocks.createBinding.mockResolvedValue({ created: false, eventId: null });
  });
  it("signs in as the bound owner without creating a user", async () => {
    expect(await authorize()).toMatchObject({ id: "existing-agent" });
    expect(mocks.insert).not.toHaveBeenCalled();
    expect(mocks.createBinding).toHaveBeenCalledWith(
      expect.anything(),
      "existing-agent",
      "wallet",
      "0xabcd000000000000000000000000000000000000",
      expect.anything(),
    );
  });
  it("refuses a session when a concurrent binding has a different owner", async () => {
    mocks.binding
      .mockResolvedValueOnce({ userId: "existing-agent" })
      .mockResolvedValueOnce({ userId: "other-owner" });
    expect(await authorize()).toBeNull();
  });
});
