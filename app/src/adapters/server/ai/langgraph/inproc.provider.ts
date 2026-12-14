// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Beacon host wiring for the released in-process provider, including product account boundaries. */
import { type GuardDeps, ToolAuthorityError } from "@cogni/agent-grants";
import type { AiEvent, BoundToolRuntime, ToolSourcePort } from "@cogni/ai-core";
import type { CatalogBoundTool } from "@cogni/beacon-ai-tools";
import { LANGGRAPH_CATALOG } from "@cogni/node-template-graphs";
import { createInProcGraphRunner } from "@cogni/shared-langgraph-graphs";
import {
  createLangGraphInProcProvider,
  type InProcProviderDeps,
} from "@cogni/shared-langgraph-graphs/inproc";
import { trace } from "@opentelemetry/api";
import {
  getExecutionScope,
  runInScope,
} from "@/adapters/server/ai/execution-scope";
import type {
  CompletionFinalResult,
  ExecutionContext,
  GraphExecutorPort,
  GraphRunRequest,
  GraphRunResult,
  LlmToolDefinition,
} from "@/ports";
import { isModelAllowed } from "@/shared/ai/model-catalog.server";
import { makeLogger } from "@/shared/observability";
import type { CompletionUnitParams } from "../inproc-completion-unit.adapter";

export const LANGGRAPH_PROVIDER_ID = "langgraph" as const;
export interface CompletionUnitAdapter {
  executeCompletionUnit(params: CompletionUnitParams): {
    stream: AsyncIterable<AiEvent>;
    final: Promise<CompletionFinalResult>;
  };
}

/** Resolve the subject-owned target separately from billing; shared code owns guard and run lifecycle. */
export class LangGraphInProcProvider implements GraphExecutorPort {
  readonly providerId = LANGGRAPH_PROVIDER_ID;
  constructor(
    private readonly completion: CompletionUnitAdapter,
    private readonly tools: ToolSourcePort,
    _mcpTools: () => Promise<ToolSourcePort | null> = () =>
      Promise.resolve(null),
    private readonly bundle: readonly CatalogBoundTool[] = [],
    private readonly identity: {
      readonly resolvePrincipal: (slug: string) => Promise<string | null>;
      readonly publishedToolIds: readonly string[];
      readonly guardDeps?: Omit<GuardDeps, "runAs">;
    } = { resolvePrincipal: async () => null, publishedToolIds: [] },
    private readonly programs: Pick<
      InProcProviderDeps<LlmToolDefinition>,
      "sourceContext" | "persistence"
    > = {},
  ) {}

  runGraph(req: GraphRunRequest, ctx?: ExecutionContext): GraphRunResult {
    const runScope = getExecutionScope();
    const start = (async () => {
      const guard = this.identity.guardDeps;
      const accountTools = new Map(
        this.bundle
          .filter(({ contract }) => contract.requires?.kind === "account")
          .map(({ contract }) => [
            contract.name,
            contract.requires?.scope ?? null,
          ]),
      );
      const graphName = req.graphId.startsWith("langgraph:")
        ? req.graphId.slice("langgraph:".length)
        : "";
      const entry = (
        LANGGRAPH_CATALOG as Record<
          string,
          { toolIds: readonly string[] } | undefined
        >
      )[graphName];
      const needsAccount =
        entry?.toolIds.some((id) => accountTools.has(id)) ?? false;
      let accountId: string | null = null;
      let accountUnavailable = false;
      if (needsAccount && runScope.subjectUserId && guard) {
        try {
          accountId = await guard.withStore((store) =>
            store.accountOf(runScope.subjectUserId as string),
          );
        } catch {
          accountUnavailable = true;
        }
      }
      const tools: ToolSourcePort = {
        listToolSpecs: () => this.tools.listToolSpecs(),
        hasToolId: (id) => this.tools.hasToolId(id),
        getBoundTool: (id) => {
          const runtime = this.tools.getBoundTool(id);
          if (!runtime || !accountTools.has(id)) return runtime;
          return {
            ...runtime,
            exec: async (
              ...[args, context, caps]: Parameters<BoundToolRuntime["exec"]>
            ) => {
              let matches = false;
              let unavailable = accountUnavailable;
              try {
                matches = !!(
                  accountId &&
                  runScope.subjectUserId &&
                  guard &&
                  (await guard.withStore((store) =>
                    store.ownsAccount(
                      runScope.subjectUserId as string,
                      accountId as string,
                    ),
                  ))
                );
              } catch {
                unavailable = true;
              }
              if (
                !matches ||
                typeof args !== "object" ||
                args === null ||
                !("accountId" in args) ||
                args.accountId !== accountId
              ) {
                const code = unavailable
                  ? "authz_unavailable"
                  : "policy_denied";
                guard?.onDecision?.({
                  principal: getExecutionScope().principalId ?? null,
                  subject: runScope.subjectUserId ?? null,
                  payer: runScope.billing.billingAccountId,
                  account: accountId,
                  tool: id,
                  runId: req.runId,
                  decision: "deny",
                  code,
                  reason: unavailable
                    ? "store_unavailable"
                    : "account_target_mismatch",
                });
                throw new ToolAuthorityError(
                  code,
                  id,
                  accountTools.get(id) ?? null,
                );
              }
              return runtime.exec(args, context, caps);
            },
          };
        },
      };
      const published = new Set(this.identity.publishedToolIds);
      const provider = createLangGraphInProcProvider<LlmToolDefinition>({
        catalog:
          LANGGRAPH_CATALOG as unknown as InProcProviderDeps<LlmToolDefinition>["catalog"],
        completion: this
          .completion as InProcProviderDeps<LlmToolDefinition>["completion"],
        tools: tools as InProcProviderDeps<LlmToolDefinition>["tools"],
        toolBundle: this
          .bundle as unknown as InProcProviderDeps<LlmToolDefinition>["toolBundle"],
        scope: {
          current: () => ({
            subjectUserId: runScope.subjectUserId,
            accountId: accountId ?? "",
            abortSignal: runScope.abortSignal,
            runAs: (acting, fn) => {
              const { principalId: _old, ...base } = runScope;
              return runInScope(
                {
                  ...base,
                  ...(acting.principalId
                    ? { principalId: acting.principalId }
                    : {}),
                  ...(acting.subjectUserId
                    ? { subjectUserId: acting.subjectUserId }
                    : {}),
                  runId: acting.runId,
                },
                fn,
              );
            },
          }),
        },
        ...(guard
          ? {
              authority: {
                resolvePrincipal: this.identity.resolvePrincipal,
                guardDeps: {
                  ...guard,
                  ...(accountUnavailable
                    ? {
                        withStore: async () => {
                          throw new Error("account_authority_unavailable");
                        },
                      }
                    : {}),
                  onDecision: (event) =>
                    guard.onDecision?.({
                      ...event,
                      payer: runScope.billing.billingAccountId,
                    }),
                },
              },
            }
          : {}),
        log: makeLogger({ component: "LangGraphInProcProvider" }),
        // MCP scopes do not exist yet; retain Beacon's fail-closed admission.
        mcpTools: async () => null,
        ...this.programs,
        isChildModelAllowed: isModelAllowed,
        traceId: () => trace.getActiveSpan()?.spanContext().traceId,
        createRunner: (options) => {
          const productSpecs = options.toolContracts
            .filter((contract) => !published.has(contract.name))
            .map((contract) => this.tools.getBoundTool(contract.name)?.spec)
            .filter((spec): spec is NonNullable<typeof spec> => !!spec);
          return createInProcGraphRunner({
            ...options,
            toolContracts: options.toolContracts.filter((contract) =>
              published.has(contract.name),
            ),
            mcpToolSpecs: [...(options.mcpToolSpecs ?? []), ...productSpecs],
            hostCompletion: true,
          }) as unknown as ReturnType<
            NonNullable<InProcProviderDeps<LlmToolDefinition>["createRunner"]>
          >;
        },
      });
      return runInScope(runScope, () => provider.runGraph(req, ctx));
    })();
    return {
      stream: (async function* () {
        try {
          yield* (await start).stream;
        } catch {
          yield { type: "error" as const, error: "internal" as const };
          yield { type: "done" as const };
        }
      })(),
      final: start.then(
        (result) => result.final,
        () => ({
          ok: false as const,
          runId: req.runId,
          requestId: ctx?.requestId ?? req.runId,
          error: "internal" as const,
        }),
      ),
    };
  }
}
