// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
import { agentAccessRoute } from "@/app/_facades/agent-access.server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = agentAccessRoute("mine", "list");
export const POST = agentAccessRoute("mine", "on");
export const DELETE = agentAccessRoute("mine", "off");
