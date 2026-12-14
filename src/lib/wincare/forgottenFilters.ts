import type { ForgottenItem } from "./explorer";

export type SizeFilter = "all" | "10mb" | "100mb" | "1gb";
export type FileSort = "size" | "old" | "name";

const MB = 1024 ** 2;
const MIN_BYTES: Record<SizeFilter, number> = {
  all: 0,
  "10mb": 10 * MB,
  "100mb": 100 * MB,
  "1gb": 1024 * MB,
};

/** Filtro por tamanho mínimo e ordem, iguais nas duas listas. */
export function arrangeFiles(items: ForgottenItem[], size: SizeFilter, sort: FileSort) {
  const min = MIN_BYTES[size];
  const list = items.filter((i) => i.sizeBytes >= min);
  return list.sort((a, b) =>
    sort === "old"
      ? a.modifiedAt - b.modifiedAt
      : sort === "name"
        ? a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true })
        : b.sizeBytes - a.sizeBytes,
  );
}
