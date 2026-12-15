// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/**
 * Module: `@tests/unit/app/api/knowledge-merge-node-admin`
 * Purpose: handleMerge and handleClose enforce ONE_ADMIN_CHECK on actor.userId for both sessions
 *   and bearer callers, preserve canonical browser Origin protection, and map refusals safely.
 * Scope: Route handlers with mocked container service and Origin helper. No Doltgres.
 * Invariants: ONE_ADMIN_CHECK, MERGE_IS_NODE_ADMIN, GOAL_CHANGE_IS_NODE_ADMIN, FAIL_CLOSED_WITH_DISTINCTION.
 * Side-effects: none
 * Links: src/app/api/v1/knowledge/contributions/_handlers.ts, story.5101
 * @internal
 */

import {
  HypothesisMissingEvaluateAtError,
  NodeAdminRequiredError,
} from "@cogni/knowledge-store";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  merge: vi.fn(),
  close: vi.fn(),
  warn: vi.fn(),
  origin: vi.fn(),
}));
vi.mock("@/bootstrap/container", () => ({
  getContainer: () => ({
    knowledgeContributionService: { merge: mocks.merge, close: mocks.close },
    log: { warn: mocks.warn },
  }),
}));
vi.mock("@/bootstrap/http/request-origin", () => ({
  sessionMutationOrigin: mocks.origin,
}));

import {
  guardSessionMutationOrigin,
  handleClose,
  handleMerge,
} from "@/app/api/v1/knowledge/contributions/_handlers";

const { merge, close, warn, origin } = mocks;

const session = {
  id: "user-1",
  walletAddress: "0x070075F1389Ae1182aBac722B36CA12285d0c949",
  displayName: null,
} as never;
const bearerSession = {
  id: "agent-1",
  walletAddress: null,
  displayName: "waggle-queen-paperclip",
} as never;
const mergeReq = (bearer = false) =>
  new Request("http://x/api/v1/knowledge/contributions/c1/merge", {
    method: "POST",
    ...(bearer ? { headers: { authorization: "Bearer token" } } : {}),
    body: "{}",
  });
const closeReq = (bearer = false) =>
  new Request("http://x/api/v1/knowledge/contributions/c1/close", {
    method: "POST",
    ...(bearer ? { headers: { authorization: "Bearer token" } } : {}),
    body: JSON.stringify({ reason: "superseded" }),
  });

describe("handleMerge & handleClose — ONE_ADMIN_CHECK wiring (story.5101)", () => {
  beforeEach(() => {
    merge.mockReset();
    close.mockReset();
    warn.mockReset();
    origin.mockReset();
    origin.mockReturnValue("allow");
  });

  it("passes actor.userId on merge for both session and bearer callers", async () => {
    merge.mockResolvedValue({ commitHash: "m1" });
    expect((await handleMerge(mergeReq(false), "c1", session)).status).toBe(200);
    expect(merge.mock.calls[0]?.[0]).toMatchObject({
      contributionId: "c1",
      actor: { userId: "user-1" },
    });

    expect((await handleMerge(mergeReq(true), "c1", bearerSession)).status).toBe(
      200
    );
    expect(merge.mock.calls[1]?.[0]).toMatchObject({
      principal: { kind: "agent" },
      contributionId: "c1",
      actor: { userId: "agent-1" },
    });
  });

  it("passes actor.userId on close for both session and bearer callers", async () => {
    close.mockResolvedValue(undefined);
    expect((await handleClose(closeReq(false), "c1", session)).status).toBe(200);
    expect(close.mock.calls[0]?.[0]).toMatchObject({
      contributionId: "c1",
      actor: { userId: "user-1" },
      reason: "superseded",
    });

    expect((await handleClose(closeReq(true), "c1", bearerSession)).status).toBe(
      200
    );
    expect(close.mock.calls[1]?.[0]).toMatchObject({
      principal: { kind: "agent" },
      contributionId: "c1",
      actor: { userId: "agent-1" },
      reason: "superseded",
    });
  });

  it("rejects browser session mutations with untrusted Origin while allowing bearer calls", () => {
    origin.mockReturnValue("forbidden");
    expect(guardSessionMutationOrigin(mergeReq(false))?.status).toBe(403);
    expect(guardSessionMutationOrigin(mergeReq(true))).toBeNull();
    origin.mockReturnValue("unavailable");
    expect(guardSessionMutationOrigin(closeReq(false))?.status).toBe(503);
  });

  it("maps a denial to 403 authz_denied and logs it on merge and close", async () => {
    const err = new NodeAdminRequiredError(
      { ok: false, errorCode: "authz_denied" },
      "knowledge.contributions.merge"
    );
    merge.mockRejectedValue(err);
    const res = await handleMerge(mergeReq(), "c1", session);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ errorCode: "authz_denied" });

    close.mockRejectedValue(err);
    const resClose = await handleClose(closeReq(true), "c1", bearerSession);
    expect(resClose.status).toBe(403);
    expect(await resClose.json()).toMatchObject({ errorCode: "authz_denied" });
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("maps an outage to 503 authz_unavailable without echoing the raw cause", async () => {
    merge.mockRejectedValue(
      new NodeAdminRequiredError(
        {
          ok: false,
          errorCode: "authz_unavailable",
          reason: "ECONNREFUSED 10.0.0.7",
        },
        "knowledge.contributions.merge"
      )
    );
    const res = await handleMerge(mergeReq(), "c1", session);
    expect(res.status).toBe(503);
    expect(JSON.stringify(await res.json())).not.toContain("ECONNREFUSED");
  });

  it("maps a goal write without a deadline to 400", async () => {
    merge.mockRejectedValue(new HypothesisMissingEvaluateAtError("goal-x", "goal"));
    const res = await handleMerge(mergeReq(), "c1", session);
    expect(res.status).toBe(400);
  });
});
