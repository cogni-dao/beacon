// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
"use client";
/** Helps an account owner decide which AI may access their account. */
import {
  AgentAccessSection,
  useApprovalFragment,
} from "@cogni/knowledge-base-ui";
import { PageContainer } from "@/components";
export function AccountAccessView() {
  const token = useApprovalFragment();
  return (
    <PageContainer maxWidth="2xl">
      <AgentAccessSection
        mode="account"
        token={token}
        endpoints={{
          roles: "/api/v1/agent-access/mine",
          preview: "/api/v1/agent-access/mine/preview",
        }}
      />
    </PageContainer>
  );
}
