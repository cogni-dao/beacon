// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/**
 * Module: `@tests/unit/app/mcp-ports`
 * Purpose: Unit checks for Beacon's `/api/v1/mcp` route wiring, `skill_list`/`knowledge_read`
 *   port contracts, `install-node-mcp.sh` TOML dedup, and `cogni-mcp-bridge.mjs` fail-closed slug parsing.
 * Scope: Hermetic subprocess and mocked-handler unit tests only.
 * Side-effects: Temp directories under OS tmpdir cleaned up in afterEach.
 * @internal
 */

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	sessionUser: null as { id: string; walletAddress: string | null } | null,
	cognitionUrl: "",
	knowledgeUrl: "",
	searchRows: [] as Array<{
		id: string;
		domain: string;
		entryType: string;
		title: string;
		useWhen: string | null;
	}>,
}));

vi.mock("@/app/_lib/auth/session", () => ({
	getSessionUser: async () => state.sessionUser,
}));

vi.mock("@/bootstrap/agent-authority", () => ({
	resolveAgentAuthority: () => ({
		authorizeRoute: async () => ({ decision: "allow" }),
	}),
	routeAuthorityId: () => undefined,
}));

vi.mock("@/bootstrap/container", () => ({
	getContainer: () => ({
		config: { unhandledErrorPolicy: "rethrow" },
		log: {
			info: vi.fn(),
			warn: vi.fn(),
			error: vi.fn(),
			debug: vi.fn(),
			child: function () {
				return this;
			},
		},
		clock: { now: () => Date.now() },
		knowledgeStorePort: {
			searchKnowledge: async () => state.searchRows,
			listDomains: async () => ["build-core"],
		},
		workItemArtifacts: undefined,
	}),
}));

vi.mock("@/app/api/v1/agent/me/route", () => ({
	GET: async () => NextResponse.json({ userId: "u1" }),
}));
vi.mock("@/app/api/v1/citations/[id]/route", () => ({
	GET: async () => NextResponse.json({ items: [], nextCursor: null }),
}));
vi.mock("@/app/api/v1/cognition/route", () => ({
	GET: async (req: Request) => {
		state.cognitionUrl = req.url;
		return NextResponse.json({
			governingIndex: [
				{
					id: "beacon-skill",
					domain: "build-core",
					entryType: "skill",
					useWhen: "testing",
				},
				{
					id: "beacon-guide",
					domain: "build-core",
					entryType: "guide",
					useWhen: "reading",
				},
			],
		});
	},
}));
vi.mock("@/app/api/v1/knowledge/[id]/route", () => ({
	GET: async (req: Request) => {
		state.knowledgeUrl = req.url;
		return NextResponse.json({
			id: "beacon-skill",
			entryType: "skill",
			links: { items: [], nextCursor: null },
		});
	},
}));
vi.mock("@/app/api/v1/knowledge/index/route", () => ({
	GET: async () => NextResponse.json({ items: [], domains: [], total: 0 }),
}));
vi.mock("@/app/api/v1/knowledge/contributions/route", () => ({
	GET: async () => NextResponse.json({ items: [] }),
}));
vi.mock("@/app/api/v1/knowledge/contributions/_handlers", () => ({
	handleCreate: async () => NextResponse.json({ ok: true }, { status: 201 }),
	handleGetById: async () => NextResponse.json({ id: "c1", status: "open" }),
	handleAppendCommit: async () => NextResponse.json({ ok: true }),
	handleListCommits: async () => NextResponse.json({ items: [] }),
	handleDiff: async () => NextResponse.json({ files: [] }),
	handleMerge: async () => NextResponse.json({ ok: true }),
	handleClose: async () => NextResponse.json({ ok: true }),
}));
vi.mock("@/app/api/v1/metrics/goals/route", () => ({
	GET: async () => NextResponse.json({ goals: [] }),
}));
vi.mock("@/app/api/v1/work/items/[id]/route", () => ({
	GET: async () => NextResponse.json({ id: "task.0001" }),
}));
vi.mock("@/app/api/v1/work/summaries/route", () => ({
	GET: async () => NextResponse.json({ items: [] }),
}));
vi.mock("@/app/_facades/work/items.server", () => ({
	createWorkItem: async () => ({ id: "task.0002" }),
	patchWorkItem: async () => ({ id: "task.0002" }),
	NodeAdminRequiredError: class NodeAdminRequiredError extends Error {
		status = 403;
		errorCode = "authz_denied";
		action = "ask";
	},
	WorkItemForbiddenError: class WorkItemForbiddenError extends Error {},
	WorkItemNotFoundError: class WorkItemNotFoundError extends Error {},
}));

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, "../../../..");
const INSTALL_SCRIPT = path.join(
	REPO_ROOT,
	"scripts/agent/install-node-mcp.sh",
);
const BRIDGE_SCRIPT = path.join(
	REPO_ROOT,
	"scripts/agent/cogni-mcp-bridge.mjs",
);

const dirs: string[] = [];
function tmpDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	state.sessionUser = null;
	state.cognitionUrl = "";
	state.knowledgeUrl = "";
	state.searchRows = [];
	for (const d of dirs.splice(0)) rmSync(d, { force: true, recursive: true });
});

describe("Beacon MCP wiring", () => {
	it("POST /api/v1/mcp fails closed with 401 when unauthenticated", async () => {
		const { POST } = await import("@/app/api/v1/mcp/route");
		const req = new NextRequest("https://beacon.cognidao.org/api/v1/mcp", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
		});
		const res = await POST(req);
		expect(res.status).toBe(401);
	});

	it("delegates skill_list via governingIndex, forwards include=links, and bounds knowledge_search", async () => {
		const { nodeMcpPorts } = await import("@/app/api/v1/mcp/_ports");
		const ports = nodeMcpPorts(
			{
				id: "u1",
				walletAddress: null,
				displayName: null,
				avatarColor: null,
			},
			{
				reqId: "req-1",
				routeId: "mcp",
				log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
			} as never,
		);
		const req = new Request("https://beacon.cognidao.org/api/v1/mcp", {
			method: "POST",
			headers: { authorization: "Bearer test-key" },
		});

		const skills = await ports.reads.skill_list({}, { request: req } as never);
		expect(skills.status).toBe(200);
		expect(skills.body).toEqual({
			items: [
				{
					id: "beacon-skill",
					domain: "build-core",
					entryType: "skill",
					useWhen: "testing",
				},
			],
		});

		const atom = await ports.reads.knowledge_read({ id: "beacon-skill" }, {
			request: req,
		} as never);
		expect(atom.status).toBe(200);
		expect(state.knowledgeUrl).toContain("?include=links");

		state.searchRows = [
			{
				id: "a",
				domain: "build-core",
				entryType: "guide",
				title: "A",
				useWhen: null,
			},
			{
				id: "b",
				domain: "build-core",
				entryType: "guide",
				title: "B",
				useWhen: null,
			},
		];
		const search = await ports.reads.knowledge_search(
			{ domain: "build-core", query: "test", limit: 1 },
			{ request: req } as never,
		);
		expect(search.status).toBe(200);
		expect(search.body).toMatchObject({ hasMore: true });
		expect((search.body as { items: unknown[] }).items).toHaveLength(1);
	});

	it("install-node-mcp.sh preserves quoted dotted tables, multiline strings, and array tables", () => {
		const home = tmpDir("cogni-install-");
		const codexDir = path.join(home, ".codex");
		mkdirSync(codexDir, { recursive: true });
		const configPath = path.join(codexDir, "config.toml");
		writeFileSync(
			configPath,
			[
				'model = "gpt-5.5"',
				'note = """',
				"[mcp_servers.cogni-node]",
				"# BEGIN COGNI CODEX MCP",
				'"""',
				"",
				"[mcp_servers.cogni-node] # trailing comment",
				'command = "old"',
				"",
				'[mcp_servers."cogni-node.extra"]',
				'keep = "dotted-table"',
				"",
				'[mcp_servers."foo]bar"]',
				'keep = "bracket-in-quote"',
				"",
				"[[hooks.SessionStart]]",
				'matcher = "startup"',
				"",
				"# BEGIN COGNI CODEX MCP",
				"[mcp_servers.cogni-node]",
				'command = "stale"',
				"# END COGNI CODEX MCP",
			].join("\n"),
		);

		execFileSync("bash", [INSTALL_SCRIPT], {
			cwd: home,
			env: {
				...process.env,
				COGNI_HOME: path.join(home, ".cogni"),
				GEMINI_HOME: path.join(home, ".gemini"),
				CODEX_HOME: codexDir,
				CLAUDE_CONFIG_PATH: path.join(home, ".claude.json"),
			},
		});

		const out = readFileSync(configPath, "utf8");
		expect(out).toContain('keep = "dotted-table"');
		expect(out).toContain('keep = "bracket-in-quote"');
		expect(out).toContain("[[hooks.SessionStart]]");
		expect(out).toContain('matcher = "startup"');
		expect(out).not.toContain('command = "old"');
		expect(out).not.toContain('command = "stale"');
		// One preserved literally inside the `note = """..."""` string, one managed block appended at EOF.
		expect(out.match(/^# BEGIN COGNI CODEX MCP$/gm)).toHaveLength(2);
		expect(out.match(/^# END COGNI CODEX MCP$/gm)).toHaveLength(1);
	});

	it("cogni-mcp-bridge.mjs fails closed when repo-spec intent.name is missing", () => {
		const repo = tmpDir("cogni-bridge-");
		mkdirSync(path.join(repo, ".cogni"), { recursive: true });
		writeFileSync(
			path.join(repo, ".cogni/repo-spec.yaml"),
			"intent:\n  hook: test\n",
		);
		writeFileSync(
			path.join(repo, ".env.cogni"),
			"COGNI_NODE_API_KEY=dummy-key\n",
		);

		const out = execFileSync("node", [BRIDGE_SCRIPT, "--warm"], {
			cwd: repo,
			env: {
				...process.env,
				CONDUCTOR_WORKSPACE_PATH: repo,
				COGNI_HOME: path.join(repo, ".cogni-home"),
				COGNI_MCP_URL: "",
			},
			encoding: "utf8",
		});
		expect(out).toContain("skip: not an active Cogni node");
	});
});
