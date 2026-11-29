// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
"use client";
import {
  AgentAccessSection,
  useApprovalFragment,
} from "@cogni/knowledge-base-ui";
import { PageContainer } from "@/components";
export function AccessView() {
  const token = useApprovalFragment();
  return (
    <PageContainer>
      <AgentAccessSection
        token={token}
        endpoints={{
          roles: "/api/v1/admin/ai-access",
          preview: "/api/v1/admin/ai-access/preview",
        }}
      />
    </PageContainer>
  );
}
