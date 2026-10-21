/**
 * @vitest-environment node
 *
 * Teste de integração: dados pessoais (email, nome, foto) não podem sair
 * nos logs. Usa o `logger` real (`src/lib/observability/logger.ts`, que
 * escreve JSON no stdout/stderr além de mandar para o OTLP) e o
 * `PrismaUserRepository` real contra Postgres. O único dublê é o gateway de
 * pagamento, que falha para forçar o caminho do log de erro do
 * `SyncUserUseCase` (stripeCustomerId sentinela).
 *
 * O que se captura é a linha que o logger realmente escreve no console, ou
 * seja, o mesmo texto que vai parar no Loki/stdout em produção.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { db } from "~/server/db";
import { PrismaUserRepository } from "~/infrastructure/database/repositories/prisma-user.repository";
import { SyncUserUseCase } from "~/application/use-cases/users/sync-user.use-case";
import type { IPaymentGateway } from "~/domain/ports/payment-gateway";
import { useRollbackTransactionPerTest } from "../helpers/with-rollback-transaction";

const failingPaymentGateway: IPaymentGateway = {
  async createCustomer() {
    throw new Error("Stripe indisponível (503)");
  },
  async createCheckoutSession() {
    return "";
  },
  async createBillingPortalSession() {
    return "";
  },
  async cancelSubscription() {
    // no-op
  },
};

describe("Logs sem dados pessoais - SyncUserUseCase com logger real (Postgres via transação revertida)", () => {
  useRollbackTransactionPerTest();

  let consoleSpies: Array<ReturnType<typeof vi.spyOn>>;

  beforeEach(() => {
    consoleSpies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method).mockImplementation(() => {})
    );
  });

  afterEach(() => {
    consoleSpies.forEach((spy) => spy.mockRestore());
  });

  const capturedOutput = () =>
    consoleSpies
      .flatMap((spy) => spy.mock.calls)
      .map((args) => args.map(String).join(" "))
      .join("\n");

  it("loga a falha do gateway com clerkUserId e sentinela, sem email, nome ou foto do usuário", async () => {
    const suffix = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const clerkUserId = `user_clerk_logs_pii_${suffix}`;
    const email = `pessoa-real-${suffix}@example.com`;
    const name = `Maria da Silva ${suffix}`;
    const image = `https://img.clerk.com/avatar-${suffix}.png`;

    const sut = new SyncUserUseCase(
      new PrismaUserRepository(),
      failingPaymentGateway
    );

    const result = await sut.execute({ clerkUserId, email, name, image });

    // Comportamento inalterado: o usuário é criado com o sentinela.
    expect(result.stripeCustomerId).toMatch(
      new RegExp(`^cus_fallback_${clerkUserId}_\\d+$`)
    );
    const persisted = await db.user.findUnique({ where: { id: clerkUserId } });
    expect(persisted?.email).toBe(email);

    const output = capturedOutput();
    expect(output).toContain("Falha ao criar cliente no gateway de pagamento");
    expect(output).toContain(clerkUserId);
    expect(output).not.toContain(email);
    expect(output).not.toContain(name);
    expect(output).not.toContain(image);
  });
});
