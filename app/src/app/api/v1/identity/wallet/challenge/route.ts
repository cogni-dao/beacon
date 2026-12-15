// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
import { walletBindingRoute } from "@/app/_facades/identity/wallet-binding.server";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const POST = walletBindingRoute("challenge");
