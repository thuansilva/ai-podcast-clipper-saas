import { describe, expect, it } from "vitest";

import { deriveBackendEndpoint } from "~/inngest/backend-jobs";

describe("deriveBackendEndpoint", () => {
  it("Modal (hífen no host): gera o nome com hífen, como o Modal publica", () => {
    const process = "https://acme--ai-podcast-clipper-process-video.modal.run";
    expect(deriveBackendEndpoint(process, "cancel_job")).toBe(
      "https://acme--ai-podcast-clipper-cancel-job.modal.run",
    );
    expect(deriveBackendEndpoint(process, "download_youtube")).toBe(
      "https://acme--ai-podcast-clipper-download-youtube.modal.run",
    );
  });

  it("local_server (underscore no caminho): mantém o underscore", () => {
    const process = "http://localhost:8000/process_video";
    expect(deriveBackendEndpoint(process, "cancel_job")).toBe("http://localhost:8000/cancel_job");
    expect(deriveBackendEndpoint(process, "download_youtube")).toBe(
      "http://localhost:8000/download_youtube",
    );
  });

  it("probe_video (upload direto): mesma regra de separador", () => {
    expect(
      deriveBackendEndpoint("https://acme--ai-podcast-clipper-process-video.modal.run", "probe_video"),
    ).toBe("https://acme--ai-podcast-clipper-probe-video.modal.run");
    expect(deriveBackendEndpoint("http://localhost:8000/process_video", "probe_video")).toBe(
      "http://localhost:8000/probe_video",
    );
  });

  it("caminho sem separador (processvideo) usa underscore", () => {
    expect(deriveBackendEndpoint("http://h/processvideo", "cancel_job")).toBe("http://h/cancel_job");
  });
});
