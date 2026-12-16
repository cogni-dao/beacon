// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2025 Cogni-DAO

/**
 * Module: `@app/api/v1/growth/campaigns/[campaignId]/generate`
 * Purpose: The GENERATE activity of the beacon growth loop, exposed on-demand (v0).
 *   `POST` loads the campaign's strategy (voice/core_topic/icp/objective/funnel_targets)
 *   AND its ranked next-post priorities / research `findings`, recalls generic
 *   brand-voice playbook from the Dolt knowledge hub, runs the pure `runGrowthGenerate`
 *   workflow (which POPULATES THE
 *   FUNNEL — a spread of drafts across TOFU/MOFU/BOFU, volume DERIVED from
 *   `funnel_targets`, never a hardcoded N), and PERSISTS the drafts as `posts`
 *   (status 'generated', score null, revision 0) account-scoped — then returns them.
 * Scope: HTTP boundary + auth + orchestration. The thinking lives in the pure
 *   `runGrowthGenerate` workflow (`@cogni/langgraph-graphs`); this route wires the
 *   real LLM + knowledge recall + RLS-scoped read/persist. No Temporal (v0 thin,
 *   on-demand — the loop's cron driver lands with the heartbeat PR).
 * Invariants:
 *   - AUTH_VIA_SESSION: session-cookie required (mirrors the research/campaigns routes).
 *   - RLS_SCOPED_READS_WRITES: the campaign read, the findings read, AND the posts
 *     insert all run inside `withTenantScope` under the session user's GUC — never
 *     service-role.
 *   - GENERATE_FILLS_QUEUE_ONLY: rows land as status 'generated' (the queue). This
 *     route NEVER posts/publishes — that is the later POST stage.
 *   - POSTS_ARE_TENANT_DATA: posts are written to Postgres only, NEVER Doltgres.
 *   - VOLUME_FROM_FUNNEL_TARGETS: the workflow derives per-layer count from
 *     `campaigns.funnel_targets`; this route does NOT impose a count.
 *   - PLAYBOOK_RECALL_FAIL_OPEN: a missing/empty knowledge hub degrades to no
 *     playbook (the workflow still produces drafts).
 *   - IDEMPOTENCY_APPEND_V0: each call appends fresh drafts (v0; de-dupe is later).
 * Side-effects: IO (HTTP, LLM completion, Doltgres read, Postgres read+write).
 * Links: ../research/route.ts, ../route.ts, https://beacon.cognidao.org/knowledge/growth-loop-contract,
 *   packages/langgraph-graphs/src/graphs/growth-generate/workflow.ts
 * @public
 */

import { randomUUID } from "node:crypto";
import { deriveMoltbookPayloadFromDraft } from "@cogni/beacon-ai-tools";
import { withTenantScope } from "@cogni/db-client";
import { toUserId, type UserId, userActor } from "@cogni/ids";
import {
  type CampaignStrategy,
  type FunnelTargets,
  type GenerateFinding,
  runGrowthGenerate,
} from "@cogni/langgraph-graphs";
import { asc, eq, inArray } from "drizzle-orm";
import { NextResponse } from "next/server";

import { chatCompletion } from "@/app/_facades/ai/completion.server";
import { getSessionUser } from "@/app/_lib/auth/session";
import { getContainer, resolveAppDb } from "@/bootstrap/container";
import { wrapRouteHandlerWithLogging } from "@/bootstrap/http";
import {
  campaignPostPriorities,
  campaigns,
  findings,
  posts,
} from "@/shared/db/schema";
import { EVENT_NAMES, logEvent } from "@/shared/observability";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Generic brand-voice playbook domain recalled to ground the generate activity. */
const DOMAIN_BRAND_VOICE = "beacon-brand-voice";
/** Default model for the v0 generate pass (cheap; the drafts are small). */
const GENERATE_MODEL = "gpt-4o-mini";
/** How many playbook notes to recall from the Dolt hub. */
const PLAYBOOK_RECALL_LIMIT = 5;
/** Cap on findings fed into the prompt (defensive context-size guard). */
const FINDINGS_CONTEXT_LIMIT = 20;
/** Cap on ranked next-post priorities fed before raw findings. */
const PRIORITIES_CONTEXT_LIMIT = 8;

/** Funnel layers the queue is classified into (matches the workflow + schema CHECK). */
type FunnelLayer = "tofu" | "mofu" | "bofu";

/**
 * Narrow the campaign's raw jsonb `funnel_targets` into the workflow's `FunnelTargets`
 * shape ({tofu?,mofu?,bofu?} of non-negative numbers). Unknown/garbage → undefined,
 * which the workflow handles by falling back to its modest per-layer default.
 */
function asFunnelTargets(raw: unknown): FunnelTargets | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const rec = raw as Record<string, unknown>;
  const out: FunnelTargets = {};
  for (const layer of ["tofu", "mofu", "bofu"] as const) {
    const v = rec[layer];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
      out[layer satisfies FunnelLayer] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

type PriorityContext = {
  id: string;
  rank: number;
  funnelLayer: string;
  topic: string | null;
  angle: string | null;
  premise: string;
  justification: string;
  kpiMetric: string;
};

/** Max chars of a capture seed we forward into the prompt (defensive size guard). */
const SEED_MAX_CHARS = 1200;

/**
 * Read the optional `{ seed }` capture note from the request body. Fail-open: a
 * missing/empty/non-JSON body yields `null` (the plain Generate path). Trimmed and
 * length-capped so a runaway voice transcript can't blow the prompt budget.
 */
async function parseSeed(request: Request): Promise<string | null> {
  try {
    const body = (await request.json()) as { seed?: unknown };
    if (typeof body?.seed !== "string") return null;
    const trimmed = body.seed.trim();
    return trimmed.length > 0 ? trimmed.slice(0, SEED_MAX_CHARS) : null;
  } catch {
    return null;
  }
}

function priorityToFinding(priority: PriorityContext): GenerateFinding {
  const topic = priority.topic ? ` topic=${priority.topic};` : "";
  const angle = priority.angle ? ` angle=${priority.angle};` : "";
  return {
    kind: "angle",
    content: [
      `Rank ${priority.rank} next-post priority`,
      `(${priority.funnelLayer.toUpperCase()}; KPI=${priority.kpiMetric};${topic}${angle})`,
      priority.premise,
      `Justification: ${priority.justification}`,
    ].join(" "),
  };
}

// ---------------------------------------------------------------------------
// POST /api/v1/growth/campaigns/[campaignId]/generate — run the activity
// ---------------------------------------------------------------------------

export const POST = wrapRouteHandlerWithLogging<{
  params: Promise<{ campaignId: string }>;
}>(
  {
    routeId: "growth.campaigns.generate",
    auth: { mode: "required", getSessionUser },
  },
  async (ctx, request, sessionUser, context) => {
    const startedAt = Date.now();
    const logComplete = (fields: Record<string, unknown>) =>
      logEvent(ctx.log, EVENT_NAMES.GROWTH_CAMPAIGN_GENERATE_COMPLETE, {
        reqId: ctx.reqId,
        routeId: ctx.routeId,
        durationMs: Date.now() - startedAt,
        ...fields,
      });
    if (!sessionUser) {
      logComplete({
        status: 401,
        outcome: "error",
        errorCode: "unauthorized",
        findingsCount: 0,
        postsCount: 0,
      });
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    if (!context) {
      logComplete({
        status: 400,
        outcome: "error",
        errorCode: "missing_route_context",
        findingsCount: 0,
        postsCount: 0,
      });
      return NextResponse.json(
        { error: "missing route context" },
        { status: 400 }
      );
    }
    const { campaignId } = await context.params;
    const slug = decodeURIComponent(campaignId);

    // OPTIONAL_SEED: the board's capture affordance (a typed idea or a transcribed
    // voice note) posts `{ seed }`. It is not persisted — it steers THIS generate
    // pass as the top-ranked finding so the drafts reflect the owner's latest intent.
    // The body is optional; a bodyless POST (the plain "Generate" button) still works.
    const seed = await parseSeed(request);

    const db = resolveAppDb();
    const actorId = userActor(sessionUser.id as UserId);

    // RLS_SCOPED_READS: load the campaign strategy + its findings under the user's
    // GUC; a non-owner sees the row filtered out → zero rows → 404 (no existence leak).
    const loaded = await withTenantScope(db, actorId, async (tx) => {
      const campaignRows = await tx
        .select({
          campaignId: campaigns.campaignId,
          brief: campaigns.brief,
          voice: campaigns.voice,
          coreTopic: campaigns.coreTopic,
          icp: campaigns.icp,
          objective: campaigns.objective,
          funnelTargets: campaigns.funnelTargets,
        })
        .from(campaigns)
        .where(eq(campaigns.campaignId, slug))
        .limit(1);
      const campaignRow = campaignRows[0];
      if (!campaignRow) {
        return {
          campaignRow: undefined,
          findingRows: [],
          priorityRows: [],
        };
      }

      const priorityRows = await tx
        .select({
          id: campaignPostPriorities.id,
          rank: campaignPostPriorities.rank,
          funnelLayer: campaignPostPriorities.funnelLayer,
          topic: campaignPostPriorities.topic,
          angle: campaignPostPriorities.angle,
          premise: campaignPostPriorities.premise,
          justification: campaignPostPriorities.justification,
          kpiMetric: campaignPostPriorities.kpiMetric,
        })
        .from(campaignPostPriorities)
        .where(eq(campaignPostPriorities.campaignId, slug))
        .orderBy(asc(campaignPostPriorities.rank))
        .limit(PRIORITIES_CONTEXT_LIMIT);

      const findingRows = await tx
        .select({ kind: findings.kind, content: findings.content })
        .from(findings)
        .where(eq(findings.campaignId, slug));

      return { campaignRow, findingRows, priorityRows };
    });

    if (!loaded.campaignRow) {
      logComplete({
        status: 404,
        outcome: "error",
        errorCode: "campaign_not_found",
        campaignId: slug,
        findingsCount: 0,
        postsCount: 0,
      });
      return NextResponse.json(
        { error: "campaign not found" },
        { status: 404 }
      );
    }
    const { campaignRow, findingRows, priorityRows } = loaded;

    const container = getContainer();

    // Resolve the owning billing account (tenancy axis for the persisted rows;
    // the LLM billing caller is resolved from the session inside the facade).
    const accountService = container.accountsForUser(toUserId(sessionUser.id));
    const account = await accountService.getOrCreateBillingAccountForUser({
      userId: sessionUser.id,
    });

    const strategy: CampaignStrategy = {
      campaignId: campaignRow.campaignId,
      brief: campaignRow.brief,
      voice: campaignRow.voice,
      coreTopic: campaignRow.coreTopic,
      icp: campaignRow.icp,
      objective: campaignRow.objective,
    };
    const funnelTargets = asFunnelTargets(campaignRow.funnelTargets);
    const priorityFindings = priorityRows.map(priorityToFinding);
    // SEED_LEADS: when the owner captured a note, it leads the context so this pass
    // is steered by their latest intent, ahead of ranked priorities and raw research.
    const seedFinding: GenerateFinding[] = seed
      ? [{ kind: "insight", content: `Owner's captured intent for this batch: ${seed}` }]
      : [];
    const generateFindings: GenerateFinding[] = [
      ...seedFinding,
      ...priorityFindings,
      ...findingRows.map((f) => ({ kind: f.kind, content: f.content })),
    ].slice(0, FINDINGS_CONTEXT_LIMIT);

    // Inject the real LLM through the BILLABLE_AI_THROUGH_EXECUTOR path: the
    // chatCompletion facade routes through GraphRunWorkflow → GraphExecutorPort,
    // so the preflight credit gate + usage-commit decorators run (bug.5042 — the
    // old direct non-streaming LlmService seam silently post-billed with no
    // credit check). Billing account is resolved from the session in the facade.
    const complete = async (input: {
      system: string;
      user: string;
    }): Promise<string> => {
      const result = await chatCompletion(
        {
          messages: [
            { role: "system", content: input.system },
            { role: "user", content: input.user },
          ],
          modelRef: { providerKey: "platform", modelId: GENERATE_MODEL },
          sessionUser,
        },
        ctx
      );
      const content = result.choices[0]?.message.content;
      return typeof content === "string" ? content : "";
    };

    // Inject Dolt recall (PLAYBOOK_RECALL_FAIL_OPEN handled inside the workflow):
    // generic brand-voice/playbook only — never tenant data.
    const store = container.knowledgeStorePort;
    const recallPlaybook = store
      ? async (query: string): Promise<string[]> => {
          const hits = await store.searchKnowledge(DOMAIN_BRAND_VOICE, query, {
            limit: PLAYBOOK_RECALL_LIMIT,
          });
          return hits.map((h) => `${h.title}: ${h.content}`.slice(0, 500));
        }
      : undefined;

    const drafts = await runGrowthGenerate({
      strategy,
      findings: generateFindings,
      ...(funnelTargets ? { funnelTargets } : {}),
      complete,
      ...(recallPlaybook ? { recallPlaybook } : {}),
    });

    // RLS_SCOPED_WRITES + POSTS_ARE_TENANT_DATA + GENERATE_FILLS_QUEUE_ONLY: persist
    // account-scoped to Postgres under the user's GUC as status 'generated' (the
    // queue), score null, revision 0. Never Dolt, never published.
    const persisted =
      drafts.length > 0
        ? await withTenantScope(db, actorId, async (tx) => {
            const inserted = await tx
              .insert(posts)
              .values(
                drafts.map((d) => {
                  const moltbook =
                    d.channel === "moltbook"
                      ? deriveMoltbookPayloadFromDraft({
                          text: d.text,
                          ...(d.title ? { title: d.title } : {}),
                          angle: d.angle,
                          topic: d.topic,
                        })
                      : null;
                  return {
                    id: randomUUID(),
                    accountId: account.id,
                    campaignId: slug,
                    // idea_key groups per-platform variants of one core idea; v0 is
                    // single-channel single-post, so each draft is its own idea.
                    ideaKey: randomUUID(),
                    funnelLayer: d.funnelLayer,
                    topic: d.topic,
                    angle: d.angle,
                    channel: d.channel,
                    kind: d.kind,
                    text: d.text,
                    moltbookSubmoltName: moltbook?.submoltName ?? null,
                    moltbookTitle: moltbook?.title ?? null,
                    moltbookContent: moltbook?.content ?? null,
                    moltbookType: moltbook?.type ?? null,
                    status: "generated" as const,
                    // The workflow stamps `revision` per draft: 0 = raw draft pass only,
                    // 1 = survived the critique→revise refine pass. Persist that so the
                    // queue reflects which posts went through the quality loop.
                    revision: d.revision,
                  };
                })
              )
              .returning({
                id: posts.id,
                funnelLayer: posts.funnelLayer,
                topic: posts.topic,
                angle: posts.angle,
                channel: posts.channel,
                text: posts.text,
                status: posts.status,
                createdAt: posts.createdAt,
              });

            const consumedPriorityIds = priorityRows.map((p) => p.id);
            if (consumedPriorityIds.length > 0) {
              await tx
                .update(campaignPostPriorities)
                .set({
                  status: "generated",
                  updatedAt: new Date(),
                })
                .where(inArray(campaignPostPriorities.id, consumedPriorityIds));
            }

            return inserted;
          })
        : [];

    logComplete({
      status: 200,
      outcome: "success",
      campaignId: slug,
      findingsCount: generateFindings.length,
      priorityCount: priorityRows.length,
      seedApplied: seed !== null,
      postsCount: persisted.length,
    });

    return NextResponse.json(
      {
        campaignId: slug,
        priorityCount: priorityRows.length,
        posts: persisted.map((p) => ({
          id: p.id,
          funnelLayer: p.funnelLayer,
          topic: p.topic,
          angle: p.angle,
          channel: p.channel,
          text: p.text,
          status: p.status,
          createdAt: p.createdAt.toISOString(),
        })),
      },
      { status: 200 }
    );
  }
);
