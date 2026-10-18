/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  MAX_BACKEND_JOB_CALLBACK_BYTES,
  signBackendJobPayload,
} from "~/infrastructure/backend-jobs/backend-job-signature";

const SECRET = "test-backend-webhook-secret-0123456789abcdef";

vi.mock("~/env", () => ({
  env: { BACKEND_WEBHOOK_SECRET: "test-backend-webhook-secret-0123456789abcdef" },
}));

const mockExecute = vi.fn();
vi.mock("~/infrastructure/factories/use-case-factories", () => ({
  makeCompleteBackendJobUseCase: () => ({ execute: mockExecute }),
}));

const { POST } = await import(
  "~/app/api/webhooks/backend-jobs/route"
);

const UUID = "3f2b8c1e-9a4d-4e6b-8f1a-2c3d4e5f6a7b";
const okBody = {
  job_id: "proc_file123_run456",
  job_type: "process_video",
  status: "succeeded",
  result: { success: true, clips: [{ s3_key: `clips/${UUID}/clip_0.mp4` }] },
  error: null,
};

function signedRequest(
  body: unknown,
  { secret = SECRET, t = Math.floor(Date.now() / 1000), header }: { secret?: string; t?: number; header?: string | null } = {},
) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const headers: Record<string, string> = { "content-type": "application/json" };
  const sig = header === undefined ? signBackendJobPayload(secret, raw, t) : header;
  if (sig !== null) headers["x-backend-signature"] = sig;
  return new Request("http://localhost:3000/api/webhooks/backend-jobs", {
    method: "POST",
    headers,
    body: raw,
  });
}

describe("POST /api/webhooks/backend-jobs", () => {
  beforeEach(() => {
    mockExecute.mockReset();
    mockExecute.mockResolvedValue("completed");
  });

  it("200 com assinatura válida e repassa o resultado ao use case", async () => {
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(mockExecute).toHaveBeenCalledWith({
      jobId: "proc_file123_run456",
      jobType: "process_video",
      outcome: { status: "succeeded", result: okBody.result },
    });
  });

  it("repassa falha com status_code/detail", async () => {
    await POST(
      signedRequest({
        job_id: "dl_file123_run456",
        job_type: "download_youtube",
        status: "failed",
        result: null,
        error: { status_code: 404, detail: "Video unavailable" },
      }),
    );
    expect(mockExecute).toHaveBeenCalledWith({
      jobId: "dl_file123_run456",
      jobType: "download_youtube",
      outcome: { status: "failed", errorStatus: 404, errorDetail: "Video unavailable" },
    });
  });

  it("200 também para callback repetido (duplicate)", async () => {
    mockExecute.mockResolvedValue("duplicate");
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(200);
  });

  it.each([
    ["sem header", { header: null }],
    ["segredo errado", { secret: SECRET + "x" }],
    ["timestamp expirado", { t: Math.floor(Date.now() / 1000) - 600 }],
  ])("401 com %s e não chama o use case", async (_label, opts) => {
    const res = await POST(signedRequest(okBody, opts));
    expect(res.status).toBe(401);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("401 se o corpo foi adulterado depois de assinado", async () => {
    const t = Math.floor(Date.now() / 1000);
    const header = signBackendJobPayload(SECRET, JSON.stringify(okBody), t);
    const tampered = JSON.stringify({ ...okBody, status: "failed" });
    const res = await POST(signedRequest(tampered, { header }));
    expect(res.status).toBe(401);
  });

  it("400 com JSON inválido (assinado)", async () => {
    const res = await POST(signedRequest("{not json"));
    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("400 com corpo fora do contrato (assinado)", async () => {
    const res = await POST(signedRequest({ ...okBody, job_type: "rm_rf" }));
    expect(res.status).toBe(400);
  });

  it("404 para job desconhecido", async () => {
    mockExecute.mockResolvedValue("not_found");
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(404);
  });

  it("409 para job_type divergente", async () => {
    mockExecute.mockResolvedValue("type_mismatch");
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(409);
  });

  it("409 para job já encerrado por timeout (callback tardio)", async () => {
    mockExecute.mockResolvedValue("timed_out");
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(409);
  });

  it("400 se o result não respeita o contrato do job_type (B2), sem chamar o use case", async () => {
    const res = await POST(
      signedRequest({ ...okBody, result: { clips: [{ s3_key: `youtube/${UUID}/original.mp4` }] } }),
    );
    expect(res.status).toBe(400);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("413 acima de 4 MB, antes de verificar assinatura", async () => {
    expect(MAX_BACKEND_JOB_CALLBACK_BYTES).toBe(4 * 1024 * 1024);
    const big = JSON.stringify({ ...okBody, result: { pad: "x".repeat(MAX_BACKEND_JOB_CALLBACK_BYTES) } });
    const res = await POST(signedRequest(big, { header: "t=1,v1=" + "0".repeat(64) }));
    expect(res.status).toBe(413);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it("413 pelo content-length declarado, sem ler o corpo", async () => {
    const req = new Request("http://localhost:3000/api/webhooks/backend-jobs", {
      method: "POST",
      headers: { "content-length": String(MAX_BACKEND_JOB_CALLBACK_BYTES + 1) },
      body: "{}",
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
  });

  it("413 lendo o corpo em stream (sem content-length) assim que passa do teto", async () => {
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        // Nunca termina sozinho: a rota precisa abortar ao passar do teto.
        controller.enqueue(chunk);
      },
    });
    const req = new Request("http://localhost:3000/api/webhooks/backend-jobs", {
      method: "POST",
      body: stream,
      // @ts-expect-error duplex é exigido pelo undici para corpo em stream
      duplex: "half",
    });
    const res = await POST(req);
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThanOrEqual(8);
    expect(mockExecute).not.toHaveBeenCalled();
  });

  it.each(["abc", "-1", "1.5", ""])("400 com Content-Length inválido (%j)", async (value) => {
    const req = new Request("http://localhost:3000/api/webhooks/backend-jobs", {
      method: "POST",
      body: "{}",
    });
    // Request normaliza content-length; força o header bruto como chegaria pela rede.
    const headers = new Headers(req.headers);
    headers.set("content-length", value);
    const res = await POST({ headers, body: req.body } as unknown as Request);
    expect(res.status).toBe(400);
  });

  it("500 se o use case falhar (ex.: envio ao Inngest), para o backend reenviar", async () => {
    mockExecute.mockRejectedValue(new Error("inngest down"));
    const res = await POST(signedRequest(okBody));
    expect(res.status).toBe(500);
  });
});
