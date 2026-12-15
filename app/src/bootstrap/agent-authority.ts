// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Node-owned dependency composition for the released authority. No grants are created here. */
import { composeAgentRoutes } from "@cogni/agent-grants";
import {
  buildRequiresById,
  createAgentToolAuthority,
} from "@cogni/agent-grants/host";
import { LANGGRAPH_CATALOG } from "@cogni/node-template-graphs";
import { getServiceDb } from "@/adapters/server/db/drizzle.service-client";
import { nodeExtensions } from "@/node-extensions";
import { BEACON_CORE_TOOL_BUNDLE } from "./ai/evaluation-baseline";
import { getContainer } from "./container";
import { createApproversNodeAdminAuthority } from "./node-admin-gate";

export function resolveAgentAuthority() {
  const container = getContainer();
  return createAgentToolAuthority({
    sql: getServiceDb().$client,
    routes: nodeExtensions.routes,
    nodeAdmin: createApproversNodeAdminAuthority(),
    log: container.log,
    tools: BEACON_CORE_TOOL_BUNDLE.map(({ contract }) => ({
      id: contract.name,
      ...("requires" in contract ? { requires: contract.requires } : {}),
    })),
    graphs: Object.values(LANGGRAPH_CATALOG),
    systemUserIds: [],
    ensureBillingAccount: async (userId) =>
      (
        await container.serviceAccountService.getOrCreateBillingAccountForUser({
          userId,
        })
      ).id,
  });
}

const routes = composeAgentRoutes(nodeExtensions.routes);
const requires = buildRequiresById(
  BEACON_CORE_TOOL_BUNDLE.map(({ contract }) => ({
    id: contract.name,
    ...("requires" in contract ? { requires: contract.requires } : {}),
  })),
);

/** Mount only declared twins of tools Beacon actually offers, plus route-only capabilities. */
export function routeAuthorityId(routeId: string): string | undefined {
  for (const [id, declaration] of Object.entries(routes.sameDoorRoutes)) {
    if (!declaration.routes.includes(routeId) || !requires[id]) continue;
    if (requires[id]?.scope !== declaration.scope)
      throw new Error("route_scope_mismatch");
    return id;
  }
  return Object.entries(routes.routeOnlyCapabilities).find(([, declaration]) =>
    declaration.routes.includes(routeId),
  )?.[0];
}
