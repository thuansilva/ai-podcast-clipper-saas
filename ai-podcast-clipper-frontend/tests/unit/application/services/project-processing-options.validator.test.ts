import { describe, it, expect } from "vitest";
import { assertProcessingOptionsAllowed } from "~/application/services/project-processing-options.validator";
import { DomainError } from "~/domain/errors/domain-error";
import type { ProcessingOption } from "~/application/services/processing-options.service";

function option(type: string, value: string): ProcessingOption {
  return { id: `${type}-${value}`, type, value, label: value, order: 0, isActive: true, isDefault: false };
}

const OPTIONS: Record<string, ProcessingOption[]> = {
  GENRE: [option("GENRE", "podcast")],
  ASPECT_RATIO: [option("ASPECT_RATIO", "9:16")],
  CLIP_MODEL: [option("CLIP_MODEL", "auto")],
};

describe("assertProcessingOptionsAllowed", () => {
  it("aceita valores cadastrados e campos ausentes", () => {
    expect(() =>
      assertProcessingOptionsAllowed({ genre: "podcast", aspectRatio: "9:16", clipModel: "auto" }, OPTIONS),
    ).not.toThrow();
    expect(() => assertProcessingOptionsAllowed({}, OPTIONS)).not.toThrow();
  });

  it.each([
    ["gênero", { genre: "terror" }, "Invalid genre"],
    ["aspect ratio", { aspectRatio: "1:1" }, "Invalid aspect ratio"],
    ["modelo de clipe", { clipModel: "x" }, "Invalid clip model"],
  ])("recusa %s fora da lista vigente", (_label, input, message) => {
    expect(() => assertProcessingOptionsAllowed(input, OPTIONS)).toThrow(DomainError);
    expect(() => assertProcessingOptionsAllowed(input, OPTIONS)).toThrow(message);
  });

  it("tipo sem opções cadastradas recusa qualquer valor informado", () => {
    expect(() => assertProcessingOptionsAllowed({ genre: "podcast" }, {})).toThrow("Invalid genre");
  });
});
