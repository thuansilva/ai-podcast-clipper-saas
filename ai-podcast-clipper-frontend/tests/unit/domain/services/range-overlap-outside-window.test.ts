import { describe, it, expect } from "vitest";
import { rangesOutsideWindow } from "~/domain/services/range-overlap.service";

describe("rangesOutsideWindow", () => {
  it("devolve o antes e o depois da janela dentro do vídeo", () => {
    expect(rangesOutsideWindow({ start: 200, end: 400 }, 3600)).toEqual([
      { start: 0, end: 200 },
      { start: 400, end: 3600 },
    ]);
  });

  it("omite o trecho vazio quando a janela encosta no início ou no fim", () => {
    expect(rangesOutsideWindow({ start: 0, end: 400 }, 3600)).toEqual([
      { start: 400, end: 3600 },
    ]);
    expect(rangesOutsideWindow({ start: 200, end: 3600 }, 3600)).toEqual([
      { start: 0, end: 200 },
    ]);
  });

  it("recorta a janela que passa do fim do vídeo (sem intervalo invertido)", () => {
    expect(rangesOutsideWindow({ start: 3000, end: 99999 }, 3600)).toEqual([
      { start: 0, end: 3000 },
    ]);
  });

  it("duração desconhecida (0): só o trecho antes da janela", () => {
    expect(rangesOutsideWindow({ start: 200, end: 400 }, 0)).toEqual([
      { start: 0, end: 200 },
    ]);
  });
});
