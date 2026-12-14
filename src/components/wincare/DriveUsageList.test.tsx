import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { DiskDrive } from "@/lib/wincare/types";
import { DriveUsageList } from "./DriveUsageList";

const disk = (letter: string, totalGb: number, freeGb: number): DiskDrive => ({
  letter,
  model: `Disco ${letter}`,
  type: "SSD",
  smart: "OK",
  totalGb,
  freeGb,
});

describe("DriveUsageList", () => {
  it("uma linha por unidade, com medidor e espaço livre", () => {
    render(
      <DriveUsageList
        disks={[disk("C:", 476.9, 30), disk("D:", 931.5, 600), disk("E:", 0.5, 0.25)]}
      />,
    );
    const list = screen.getByRole("list", { name: "Uso das unidades" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);

    const meters = screen.getAllByRole("meter");
    expect(meters).toHaveLength(3);
    expect(meters[0]).toHaveAttribute("aria-valuenow", "94");
    expect(meters[2]).toHaveAccessibleName(/E:/);
    expect(screen.getByText(/1 quase cheia/)).toBeInTheDocument();
    expect(screen.getByText(/256 MB livres de 512 MB/)).toBeInTheDocument();
  });

  it("muitas unidades continuam numa lista simples", () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      disk(`${String.fromCharCode(67 + i)}:`, 100, 50),
    );
    render(<DriveUsageList disks={many} />);
    expect(screen.getAllByRole("meter")).toHaveLength(12);
    expect(screen.queryByText(/quase cheia/)).not.toBeInTheDocument();
  });
});
