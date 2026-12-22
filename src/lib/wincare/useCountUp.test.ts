import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useCountUp } from "./useCountUp";

afterEach(() => document.documentElement.removeAttribute("data-motion"));

describe("useCountUp", () => {
  it("com menos animação no app, mostra o valor final na hora", () => {
    document.documentElement.dataset.motion = "reduced";
    const { result, rerender } = renderHook(({ n }) => useCountUp(n, 0), {
      initialProps: { n: 65 },
    });
    expect(result.current).toBe(65);
    rerender({ n: 80 });
    expect(result.current).toBe(80);
  });
});
