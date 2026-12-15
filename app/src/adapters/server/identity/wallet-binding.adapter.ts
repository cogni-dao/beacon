// SPDX-License-Identifier: LicenseRef-PolyForm-Shield-1.0.0
/** Beacon SQL wiring for the published wallet service; nonce replacement and redemption share a per-user lock. */
import { randomUUID } from "node:crypto";
import type {
  WalletRepository,
  WalletTransaction,
} from "@cogni/agent-grants/wallet";
import type { Database } from "@cogni/db-client";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import {
  identityEvents,
  linkTransactions,
  userBindings,
} from "@/shared/db/schema";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
const lock = (tx: Tx, userId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`wallet:${userId}`}, 0))`,
  );

export class WalletBindingRepository implements WalletRepository {
  constructor(private readonly db: Database) {}
  async insertNonce(input: {
    nonce: string;
    userId: string;
    expiresAt: Date;
    provider: "wallet";
  }) {
    await this.db.transaction(async (tx) => {
      await lock(tx, input.userId);
      await tx
        .update(linkTransactions)
        .set({ consumedAt: new Date() })
        .where(
          and(
            eq(linkTransactions.userId, input.userId),
            eq(linkTransactions.provider, "wallet"),
            isNull(linkTransactions.consumedAt),
          ),
        );
      await tx
        .insert(linkTransactions)
        .values({
          id: input.nonce,
          userId: input.userId,
          provider: input.provider,
          expiresAt: input.expiresAt,
        });
    });
  }
  transaction<T>(run: (tx: WalletTransaction) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) =>
      run({
        consumeNonce: async ({ nonce, userId, now }) => {
          await lock(tx, userId);
          const rows = await tx
            .update(linkTransactions)
            .set({ consumedAt: now })
            .where(
              and(
                eq(linkTransactions.id, nonce),
                eq(linkTransactions.userId, userId),
                eq(linkTransactions.provider, "wallet"),
                isNull(linkTransactions.consumedAt),
                gt(linkTransactions.expiresAt, now),
              ),
            )
            .returning({ id: linkTransactions.id });
          return rows.length === 1;
        },
        findWalletBinding: async (address) => {
          const [row] = await tx
            .select({ userId: userBindings.userId })
            .from(userBindings)
            .where(
              and(
                eq(userBindings.provider, "wallet"),
                sql`lower(${userBindings.externalId}) = ${address}`,
              ),
            )
            .limit(1);
          return row ?? null;
        },
        createWalletBinding: async ({ userId, address, evidence }) => {
          const [inserted] = await tx
            .insert(userBindings)
            .values({
              id: randomUUID(),
              userId,
              provider: "wallet",
              externalId: address,
            })
            .onConflictDoNothing()
            .returning({ id: userBindings.id });
          if (!inserted) return false;
          await tx
            .insert(identityEvents)
            .values({
              id: randomUUID(),
              userId,
              eventType: "bind",
              payload: {
                provider: "wallet",
                external_id: address,
                method: "siwe_bind",
                ...evidence,
              },
            });
          return true;
        },
      }),
    );
  }
}
