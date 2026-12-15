// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
// SPDX-FileCopyrightText: 2026 Cogni-DAO

/**
 * Module: `@tests/component/db/claimant-wallet-resolver-agent.int.test`
 * Purpose: AGENT_WALLET_IS_NOT_A_PAYEE on the claimant path: a claimant whose user is an agent principal resolves to no wallet, even with a wallet bound.
 * Scope: DrizzleClaimantWalletResolver over a real Postgres (service role). Also exercises the payout-table triggers as the service role.
 * Invariants: RESOLVER_NULL_IS_UNRESOLVED; AGENT_WALLET_IS_NOT_A_PAYEE.
 * Side-effects: IO (testcontainers Postgres)
 * @internal
 */

import { randomUUID } from "node:crypto";
import { DrizzleClaimantWalletResolver } from "@cogni/db-client";
import { getSeedDb } from "@tests/_fixtures/db/seed-client";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

describe("claimant wallet resolver skips agent-owned wallets (real Postgres)", () => {
  let service: Sql;
  const users: string[] = [];
  const addr = () =>
    `0x${randomUUID().replaceAll("-", "").padEnd(40, "0").slice(0, 40)}`;

  const makeUser = async (wallet: string, agent: boolean) => {
    const id = randomUUID();
    await service`INSERT INTO users (id, name) VALUES (${id}, ${`t-${id.slice(0, 6)}`})`;
    await service`INSERT INTO user_bindings (id, user_id, provider, external_id) VALUES (${randomUUID()}, ${id}, 'wallet', ${wallet})`;
    if (agent)
      await service`INSERT INTO agent_principals (kind, slug, user_id) VALUES ('external', NULL, ${id})`;
    users.push(id);
    return id;
  };

  beforeAll(() => {
    if (!process.env.DATABASE_SERVICE_URL)
      throw new Error("component PostgreSQL required");
    service = postgres(process.env.DATABASE_SERVICE_URL, { max: 2 });
  });

  afterAll(async () => {
    await service?.unsafe(
      "DELETE FROM agent_principals WHERE user_id = ANY($1)",
      [users],
    );
    await service?.unsafe("DELETE FROM user_bindings WHERE user_id = ANY($1)", [
      users,
    ]);
    await service?.unsafe("DELETE FROM users WHERE id = ANY($1)", [users]);
    await service?.end({ timeout: 1 });
  });

  it("resolves a human's wallet and leaves an agent's claimant unresolved", async () => {
    const humanWallet = addr();
    const human = await makeUser(humanWallet, false);
    const agent = await makeUser(addr(), true);

    const resolved = await new DrizzleClaimantWalletResolver(
      getSeedDb(),
    ).resolveWallets([`user:${human}`, `user:${agent}`]);

    expect(resolved).toEqual([
      { claimantKey: `user:${human}`, userId: human, wallet: humanWallet },
      { claimantKey: `user:${agent}`, userId: agent, wallet: null },
    ]);
  });

  it("denies a human binding when an agent display wallet owns the same address in another case", async () => {
    const shared = addr();
    const human = await makeUser(
      shared.toUpperCase().replace("0X", "0x"),
      false,
    );
    const agent = await makeUser(addr(), true);
    await service`UPDATE users SET wallet_address = ${shared.toLowerCase()} WHERE id = ${agent}`;
    const [resolved] = await new DrizzleClaimantWalletResolver(
      getSeedDb(),
    ).resolveWallets([`user:${human}`]);
    expect(resolved).toMatchObject({
      claimantKey: `user:${human}`,
      userId: human,
      wallet: null,
    });
  });

  it("rejects a second wallet binding that differs only in case", async () => {
    const wallet = addr().toLowerCase();
    const user = await makeUser(wallet, false);
    await expect(service`INSERT INTO user_bindings (id, user_id, provider, external_id)
      VALUES (${randomUUID()}, ${user}, 'wallet', ${wallet.toUpperCase().replace("0X", "0x")})`).rejects.toMatchObject(
      { code: "23505" },
    );
  });

  it("rejects agent-owned addresses in both payout leaf tables as the service role", async () => {
    const wallet = addr();
    await makeUser(wallet, true);
    await expect(service`INSERT INTO epoch_distribution_leaves
      (node_id, manifest_id, epoch_id, leaf_index, claimant_key, account, account_lower, amount, leaf_hash, proof_json)
      VALUES (${randomUUID()}, ${randomUUID()}, 1, 0, 'user:test', ${wallet}, ${wallet.toLowerCase()}, 1, 'hash', '[]'::jsonb)`).rejects.toMatchObject(
      { constraint_name: "agent_wallet_is_not_a_payee" },
    );
    await expect(service`INSERT INTO distribution_settlement_leaves
      (revision_id, leaf_index, claimant_key, account, account_lower, cumulative_amount, delta_amount, receipt_ids_json, leaf_hash, proof_json)
      VALUES (${randomUUID()}, 0, 'user:test', ${wallet}, ${wallet.toLowerCase()}, 1, 1, '[]'::jsonb, 'hash', '[]'::jsonb)`).rejects.toMatchObject(
      { constraint_name: "agent_wallet_is_not_a_payee" },
    );
  });

  it("denies a mixed-case agent wallet binding even when the agent has no display wallet", async () => {
    const agent = await makeUser(
      addr().toUpperCase().replace("0X", "0x"),
      true,
    );
    const [resolved] = await new DrizzleClaimantWalletResolver(
      getSeedDb(),
    ).resolveWallets([`user:${agent}`]);
    expect(resolved).toMatchObject({ userId: agent, wallet: null });
  });
});

describe("legacy agent principal backfill", () => {
  it("preserves existing principals and excludes every human identity trace", async () => {
    const { readFile } = await import("node:fs/promises");
    const migration = await readFile(
      new URL(
        "../../../src/adapters/server/db/migrations/0049_sweet_surge.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const statement = migration
      .split("--> statement-breakpoint")
      .find((s) => s.includes('INSERT INTO "agent_principals"'));
    if (!statement) throw new Error("backfill statement missing");
    const url = process.env.DATABASE_SERVICE_URL;
    if (!url) throw new Error("component PostgreSQL required");
    const db = postgres(url, { max: 1 });
    const rollback = new Error("rollback fixture");
    try {
      await db.begin(async (tx) => {
        const systemId = "00000000-0000-4000-a000-000000000001";
        await tx`INSERT INTO users (id) VALUES (${systemId}) ON CONFLICT DO NOTHING`;
        const ids = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ] as const;
        for (const id of ids) await tx`INSERT INTO users (id) VALUES (${id})`;
        await tx`UPDATE users SET wallet_address = ${`0x${"a".repeat(40)}`} WHERE id = ${ids[1]}`;
        await tx`INSERT INTO user_bindings (id, user_id, provider, external_id) VALUES (${randomUUID()}, ${ids[2]}, 'github', ${randomUUID()})`;
        await tx`INSERT INTO user_profiles (user_id) VALUES (${ids[3]})`;
        await tx`INSERT INTO identity_events (id, user_id, event_type, payload) VALUES (${randomUUID()}, ${ids[4]}, 'bind', '{}'::jsonb)`;
        await tx`INSERT INTO agent_principals (user_id, kind, slug) VALUES (${ids[5]}, 'internal', ${randomUUID()}), (${ids[6]}, 'external', NULL)`;
        await tx.unsafe(statement);
        await tx.unsafe(statement);
        const rows =
          await tx`SELECT user_id, kind FROM agent_principals WHERE user_id = ANY(${ids})`;
        expect(rows.map((r) => [r.user_id, r.kind]).sort()).toEqual(
          [
            [ids[0], "external"],
            [ids[5], "internal"],
            [ids[6], "external"],
          ].sort(),
        );
        const system =
          await tx`SELECT user_id FROM agent_principals WHERE user_id = ${systemId}`;
        expect(system).toHaveLength(0);
        const flags =
          await tx`SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('users', 'user_bindings', 'user_profiles', 'identity_events', 'agent_principals')`;
        expect(flags).toHaveLength(5);
        expect(flags.every((r) => r.relforcerowsecurity)).toBe(true);
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    } finally {
      await db.end();
    }
  });
});

describe("wallet challenge SQL adapter", () => {
  it("serializes concurrent replacement and makes redemption single-use", async () => {
    const { WalletBindingRepository } = await import(
      "@/adapters/server/identity/wallet-binding.adapter"
    );
    const db = getSeedDb();
    const url = process.env.DATABASE_SERVICE_URL;
    if (!url) throw new Error("component PostgreSQL required");
    const service = postgres(url, { max: 2 });
    const userId = randomUUID();
    const nonces = [
      randomUUID().replaceAll("-", ""),
      randomUUID().replaceAll("-", ""),
    ];
    const expiresAt = new Date(Date.now() + 60_000);
    try {
      await service`INSERT INTO users (id) VALUES (${userId})`;
      const repository = new WalletBindingRepository(db);
      await Promise.all(
        nonces.map((nonce) =>
          repository.insertNonce({
            nonce,
            userId,
            expiresAt,
            provider: "wallet",
          }),
        ),
      );
      const open =
        await service`SELECT id FROM link_transactions WHERE user_id = ${userId} AND provider = 'wallet' AND consumed_at IS NULL`;
      expect(open).toHaveLength(1);
      const nonce = open[0]?.id;
      if (typeof nonce !== "string") throw new Error("open nonce missing");
      const consume = () =>
        repository.transaction((tx) =>
          tx.consumeNonce({
            nonce,
            userId,
            now: new Date(),
            provider: "wallet",
          }),
        );
      expect((await Promise.all([consume(), consume()])).sort()).toEqual([
        false,
        true,
      ]);
    } finally {
      await service`DELETE FROM link_transactions WHERE user_id = ${userId}`;
      await service`DELETE FROM users WHERE id = ${userId}`;
      await service.end();
    }
  });
});
