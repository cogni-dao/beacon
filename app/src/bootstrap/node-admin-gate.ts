// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/**
 * Module: `@bootstrap/node-admin-gate`
 * Purpose: This node's implementation of the shared `NodeAdminAuthority` seam
 *   (`@cogni/knowledge-store`) — the one check behind the goal-layer
 *   privileges: merging a goal-layer change and setting priority <= 1.
 * Scope: Composition only. `createApproversNodeAdminAuthority` reads the repo-spec
 *   `activity_ledger.approvers` + steward wallet roster and is wired ONLY into
 *   `resolveAgentAuthority()` (`ONE_ADMIN_CHECK`). `createAdminCheckNodeAdminAuthority`
 *   delegates to `agentAuthority.adminCheck(userId)` so knowledge merge/close and
 *   privileged priority gates decide on bound wallets for sessions and bearers alike.
 * Invariants:
 *   - ONE_ADMIN_CHECK / GOAL_CHANGE_IS_NODE_ADMIN / P0P1_IS_NODE_ADMIN.
 *   - FAIL_CLOSED_WITH_DISTINCTION: no wallet / non-admin → `authz_denied`;
 *     no configured admin wallets → `authz_unavailable`.
 * Side-effects: none (reads cached repo-spec config or delegates to adminCheck)
 * Links: https://cognidao.org/work/items/story.5101, src/shared/config/repoSpec.server.ts
 * @public
 */

import type { AdminCheck } from "@cogni/agent-grants";
import type { NodeAdminAuthority } from "@cogni/knowledge-store";
import { getLedgerApprovers, isDaoAdmin } from "@/shared/config";

/** Repo-spec admin wallets as the roster authority beneath `agentAuthority.adminCheck`. */
export function createApproversNodeAdminAuthority(): NodeAdminAuthority {
	return {
		async check(actor) {
			if (getLedgerApprovers().length === 0) {
				return {
					ok: false,
					errorCode: "authz_unavailable",
					reason: "no_node_admins_configured",
				};
			}
			return isDaoAdmin(actor.walletAddress)
				? { ok: true }
				: { ok: false, errorCode: "authz_denied" };
		},
	};
}

/**
 * ONE_ADMIN_CHECK: decides on the caller's `userId` alone via `agentAuthority.adminCheck`,
 * reading bound wallets from Postgres so sessions and bearers take the same check.
 */
export function createAdminCheckNodeAdminAuthority(
	adminCheck: () => AdminCheck,
): NodeAdminAuthority {
	return {
		async check(actor) {
			const decision = await adminCheck()(actor.userId);
			if (decision === "allow") return { ok: true };
			if (decision === "unavailable") {
				return {
					ok: false,
					errorCode: "authz_unavailable",
					reason: "admin_check_unavailable",
				};
			}
			return { ok: false, errorCode: "authz_denied" };
		},
	};
}
