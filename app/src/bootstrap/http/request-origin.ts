// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Canonical deployment Origin for cookie-authenticated mutations; missing configuration fails closed. */
import { serverEnv } from "@/shared/env";
export function sessionMutationOrigin(
  request: Request,
): "allow" | "forbidden" | "unavailable" {
  try {
    const base = serverEnv().APP_BASE_URL;
    if (!base) return "unavailable";
    return request.headers.get("origin") === new URL(base).origin
      ? "allow"
      : "forbidden";
  } catch {
    return "unavailable";
  }
}
