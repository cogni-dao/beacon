// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/**
 * Module: `@app/_lib/ApprovalScrub.client`
 * Purpose: Mounts the shared `ApprovalFragmentScrub` in the root layout with the router's pathname,
 *   so a one-time AI access approval link opened on any other route strips `#agent-request=`.
 * Scope: Client boundary only. Touches only the `agent-request` URL fragment key.
 * Side-effects: history.replaceState
 * @internal
 */

"use client";

import { ApprovalFragmentScrub } from "@cogni/knowledge-base-ui";
import { usePathname } from "next/navigation";
import type { ReactElement } from "react";

export function ApprovalScrub(): ReactElement {
  return <ApprovalFragmentScrub pathname={usePathname()} />;
}
