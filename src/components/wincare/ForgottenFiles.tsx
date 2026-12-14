import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDownWideNarrow,
  Download,
  FolderOpen,
  Loader2,
  MoreHorizontal,
  PackageOpen,
  PackageX,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  forgottenFiles,
  revealItem,
  trashItems,
  type ForgottenAge,
  type ForgottenItem,
  type ForgottenResult,
} from "@/lib/wincare/explorer";
import { cn } from "@/lib/utils";
import { listPrograms } from "@/lib/wincare/bridge";
import { arrangeFiles, type FileSort, type SizeFilter } from "@/lib/wincare/forgottenFilters";
import { programForInstaller } from "@/lib/wincare/installerMatch";
import type { InstalledProgram } from "@/lib/wincare/types";
import { useRevealOnArrival } from "@/lib/wincare/useRevealOnArrival";
import { formatAge } from "@/lib/wincare/format";
import { formatBytes } from "@/lib/wincare/report";
import { ChoiceChips } from "./ChoiceChips";
import { ConfirmModal } from "./ConfirmModal";
import { ContextMenu, type ContextMenuItem } from "./ContextMenu";
import { UninstallWizard } from "./ProgramUninstaller";
import { ListPanel, Panel, PanelHeader } from "./Panel";
import { EmptyState, ErrorState, LoadingState } from "./States";

import { t, tn } from "@/lib/i18n";

/** As duas listas são lugares diferentes: cada uma tem a sua seleção. */
type ListKind = "installers" | "old";
const emptySelection = (): Record<ListKind, Set<string>> => ({
  installers: new Set(),
  old: new Set(),
});

interface MenuState {
  list: ListKind;
  item: ForgottenItem;
  x: number;
  y: number;
}

/**
 * Instaladores já usados e downloads antigos esquecidos em Downloads e na
 * Área de Trabalho. Mostra tudo antes; você marca o que sai (vai para a Lixeira).
 */
export function ForgottenFiles() {
  const [age, setAge] = useState<ForgottenAge>("180d");
  const [data, setData] = useState<ForgottenResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Nada vem marcado: só o que a pessoa escolher (ou "Selecionar todos").
  const [selected, setSelected] = useState(emptySelection);
  // Arquivos esperando a confirmação para ir à Lixeira (seleção, um só ou os marcados).
  const [confirm, setConfirm] = useState<ForgottenItem[] | null>(null);
  const [trashing, setTrashing] = useState(false);
  const [reload, setReload] = useState(0);
  const [size, setSize] = useState<SizeFilter>("all");
  const [sort, setSort] = useState<FileSort>("size");
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [programs, setPrograms] = useState<InstalledProgram[] | null>(null);
  const [programsError, setProgramsError] = useState(false);
  const loadingPrograms = useRef(false);
  const [uninstall, setUninstall] = useState<{
    program: InstalledProgram;
    file: ForgottenItem;
  } | null>(null);
  const reveal = useRevealOnArrival(!data);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    forgottenFiles(age)
      .then((out) => {
        if (!alive) return;
        if (!out.ok) setError(out.reason || t("Não foi possível verificar."));
        else {
          setError(null);
          setData(out);
          setSelected(emptySelection());
        }
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : t("Falha ao verificar.")))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [age, reload]);

  const all = useMemo(() => [...(data?.installers ?? []), ...(data?.oldDownloads ?? [])], [data]);
  const installers = useMemo(
    () => arrangeFiles([...(data?.installers ?? [])], size, sort),
    [data, size, sort],
  );
  const oldDownloads = useMemo(
    () => arrangeFiles([...(data?.oldDownloads ?? [])], size, sort),
    [data, size, sort],
  );
  const lists: Record<ListKind, ForgottenItem[]> = { installers, old: oldDownloads };
  // Só o que está na tela e marcado nesta lista vai para a Lixeira.
  const chosenIn = (list: ListKind) => lists[list].filter((i) => selected[list].has(i.id));

  // Lista de programas instalados: lida só quando alguém abre o menu.
  const ensurePrograms = () => {
    if (programs || loadingPrograms.current) return;
    loadingPrograms.current = true;
    setProgramsError(false);
    listPrograms()
      .then((out) => {
        if (out.ok) setPrograms(out.items);
        else setProgramsError(true);
      })
      .catch(() => setProgramsError(true))
      .finally(() => {
        loadingPrograms.current = false;
      });
  };

  const openMenu = (list: ListKind, item: ForgottenItem, x: number, y: number) => {
    ensurePrograms();
    setMenu({ list, item, x, y });
  };

  const menuItems = ({ list, item }: MenuState): ContextMenuItem[] => {
    const chosen = chosenIn(list);
    const match = programs ? programForInstaller(item.name, programs) : null;
    const items: ContextMenuItem[] = [];
    // Só aparece "Desinstalar" quando o arquivo é de um programa instalado.
    if (!programs) {
      items.push({
        id: "uninstall",
        icon: programsError ? PackageX : Loader2,
        label: programsError
          ? t("Não foi possível ler os programas instalados")
          : t("Procurando o programa deste arquivo…"),
        disabled: true,
      });
    } else if (match) {
      items.push({
        id: "uninstall",
        icon: PackageX,
        label: t("Desinstalar {name}", { name: match.name }),
        hint: t("Só este programa. O arquivo continua na pasta."),
        destructive: true,
        onSelect: () => setUninstall({ program: match, file: item }),
      });
    }
    items.push({
      id: "trash",
      icon: Trash2,
      label: t("Mover para a Lixeira"),
      hint: t("Só este arquivo ({size}).", { size: formatBytes(item.sizeBytes) }),
      destructive: true,
      onSelect: () => setConfirm([item]),
    });
    // Clicou num dos marcados: dá para mandar todos os marcados de uma vez.
    if (selected[list].has(item.id) && chosen.length > 1) {
      items.push({
        id: "trash-selected",
        icon: Trash2,
        label: t("Mover os {n} selecionados para a Lixeira", { n: chosen.length }),
        hint: formatBytes(chosen.reduce((n, i) => n + i.sizeBytes, 0)),
        destructive: true,
        onSelect: () => setConfirm(chosen),
      });
    }
    items.push({
      id: "reveal",
      icon: FolderOpen,
      label: t("Mostrar no Explorador"),
      onSelect: () => void revealItem(item.id),
    });
    return items;
  };

  const toggle = (list: ListKind, id: string) =>
    setSelected((prev) => {
      const next = new Set(prev[list]);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { ...prev, [list]: next };
    });

  /** "Selecionar todos": marca (ou desmarca) só o que está visível nesta lista. */
  const toggleAll = (list: ListKind, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev[list]);
      for (const item of lists[list]) {
        if (on) next.add(item.id);
        else next.delete(item.id);
      }
      return { ...prev, [list]: next };
    });

  const doTrash = async (targets: ForgottenItem[]) => {
    setConfirm(null);
    setTrashing(true);
    try {
      const out = await trashItems(
        targets.map((i) => i.id),
        "forgotten",
      );
      if (out.removed) {
        toast.success(
          t("{plural} para a Lixeira.", {
            plural: tn(out.removed, "{n} arquivo enviado", "{n} arquivos enviados"),
          }),
          {
            description: t("{size} liberados.", { size: formatBytes(out.freedBytes) }),
          },
        );
      }
      if (out.failed.length) toast.warning(out.failed[0].reason);
      setReload((n) => n + 1);
    } finally {
      setTrashing(false);
    }
  };

  return (
    <Panel>
      <PanelHeader
        icon={PackageOpen}
        title={t("Arquivos esquecidos")}
        description={t(
          "Instaladores que já cumpriram o papel e downloads antigos em Downloads e na Área de Trabalho.",
        )}
        actions={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="rounded-full"
            disabled={loading}
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw className={loading ? "animate-spin" : undefined} /> {t("Verificar de novo")}
          </Button>
        }
      />

      {error && !data ? (
        <ErrorState description={error} onRetry={() => setReload((n) => n + 1)} />
      ) : !data ? (
        <LoadingState label={t("Procurando instaladores e downloads antigos…")} rows={3} />
      ) : all.length === 0 && age === "90d" ? (
        <EmptyState
          icon={PackageOpen}
          title={t("Nada esquecido por aqui")}
          description={t(
            "Downloads e Área de Trabalho estão sem instaladores velhos ou arquivos antigos.",
          )}
        />
      ) : (
        <div className={cn("space-y-4", reveal && "animate-content-in")}>
          <div
            role="group"
            aria-label={t("Filtrar e ordenar os arquivos")}
            className="flex flex-wrap items-center gap-x-4 gap-y-3"
          >
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <SlidersHorizontal aria-hidden className="size-3.5" />
                {t("Tamanho")}
              </span>
              <ChoiceChips
                variant="segmented"
                label={t("Tamanho mínimo dos arquivos")}
                value={size}
                options={[
                  { value: "all", label: t("Todos") },
                  { value: "10mb", label: t("10 MB ou mais") },
                  { value: "100mb", label: t("100 MB ou mais") },
                  { value: "1gb", label: t("1 GB ou mais") },
                ]}
                onChange={setSize}
              />
            </div>
            <span aria-hidden className="hidden h-6 w-px bg-border/70 @3xl/main:block" />
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ArrowDownWideNarrow aria-hidden className="size-3.5" />
                {t("Ordem")}
              </span>
              <ChoiceChips
                variant="segmented"
                label={t("Ordem dos arquivos")}
                value={sort}
                options={[
                  { value: "size", label: t("Maiores primeiro") },
                  { value: "old", label: t("Mais antigos") },
                  { value: "name", label: t("Nome") },
                ]}
                onChange={setSort}
              />
            </div>
          </div>
          <Section
            title={t("Instaladores já usados")}
            hint={t(
              "Programas costumam ser instalados uma vez só. Mais de 2 semanas na pasta e o instalador vira peso morto.",
            )}
            items={installers}
            totalCount={data.installers.length}
            totalBytes={data.installersBytes}
            selected={selected.installers}
            onToggle={(id) => toggle("installers", id)}
            onToggleAll={(on) => toggleAll("installers", on)}
            onMenu={(item, x, y) => openMenu("installers", item, x, y)}
            onTrash={() => setConfirm(chosenIn("installers"))}
            trashing={trashing}
            icon={PackageOpen}
          />
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">
                {t("Downloads sem mexer há")}
              </span>
              <ChoiceChips
                variant="segmented"
                label={t("Idade dos downloads")}
                value={age}
                options={[
                  { value: "90d", label: t("3 meses") },
                  { value: "180d", label: t("6 meses") },
                  { value: "1y", label: t("1 ano") },
                ]}
                onChange={setAge}
              />
            </div>
            <Section
              title={t("Downloads antigos")}
              hint={t(
                "Confira antes: podem ser documentos que você ainda quer guardar em outro lugar.",
              )}
              items={oldDownloads}
              totalCount={data.oldDownloads.length}
              totalBytes={data.oldDownloadsBytes}
              selected={selected.old}
              onToggle={(id) => toggle("old", id)}
              onToggleAll={(on) => toggleAll("old", on)}
              onMenu={(item, x, y) => openMenu("old", item, x, y)}
              onTrash={() => setConfirm(chosenIn("old"))}
              trashing={trashing}
              icon={Download}
            />
          </div>
        </div>
      )}

      <ConfirmModal
        open={confirm !== null}
        title={t("Mover para a Lixeira?")}
        confirmLabel={t("Mover para a Lixeira")}
        onConfirm={() => confirm && void doTrash(confirm)}
        onCancel={() => setConfirm(null)}
      >
        {confirm?.length === 1 && (
          <p className="text-sm font-medium break-all">{confirm[0].name}</p>
        )}
        <p className="text-sm text-muted-foreground">
          {tn(confirm?.length ?? 0, "{n} arquivo vai", "{n} arquivos vão")}{" "}
          {t("para a Lixeira ({selectedBytes}). Até esvaziar a Lixeira, dá para restaurar.", {
            selectedBytes: formatBytes((confirm ?? []).reduce((n, i) => n + i.sizeBytes, 0)),
          })}
        </p>
      </ConfirmModal>

      <ContextMenu
        at={menu && { x: menu.x, y: menu.y }}
        label={menu ? t("Opções de {name}", { name: menu.item.name }) : ""}
        items={menu ? menuItems(menu) : []}
        onClose={() => setMenu(null)}
      />

      {uninstall && (
        <UninstallWizard
          program={uninstall.program}
          note={
            <p className="surface-inset px-3 py-2 text-xs text-muted-foreground">
              {t("Programa encontrado pelo arquivo {file}.", { file: uninstall.file.name })}{" "}
              {[
                uninstall.program.publisher,
                uninstall.program.version &&
                  t("versão {version}", {
                    version: uninstall.program.version,
                  }),
              ]
                .filter(Boolean)
                .join(" · ")}
              {". "}
              {t("Só este programa é desinstalado; o arquivo continua na pasta.")}
            </p>
          }
          onClose={() => setUninstall(null)}
          onFinished={() => setPrograms(null)}
        />
      )}
    </Panel>
  );
}

function Section({
  title,
  hint,
  items,
  totalCount,
  totalBytes,
  selected,
  onToggle,
  onToggleAll,
  onMenu,
  onTrash,
  trashing,
  icon: Icon,
}: {
  title: string;
  hint: string;
  /** Já filtrados e ordenados. */
  items: ForgottenItem[];
  /** Antes do filtro de tamanho. */
  totalCount: number;
  totalBytes: number;
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (on: boolean) => void;
  onMenu: (item: ForgottenItem, x: number, y: number) => void;
  onTrash: () => void;
  trashing: boolean;
  icon: typeof Download;
}) {
  const filtered = items.length !== totalCount;
  const shownBytes = items.reduce((n, i) => n + i.sizeBytes, 0);
  const chosen = items.filter((i) => selected.has(i.id));
  const chosenBytes = chosen.reduce((n, i) => n + i.sizeBytes, 0);
  const allState =
    chosen.length === 0 ? false : chosen.length === items.length ? true : "indeterminate";
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Icon aria-hidden className="size-4 text-primary" /> {title}
        </h3>
        <span className="text-xs text-muted-foreground">
          {filtered
            ? t("{shown} de {total} · {size}", {
                shown: items.length,
                total: tn(totalCount, "{n} arquivo", "{n} arquivos"),
                size: formatBytes(shownBytes),
              })
            : `${tn(items.length, "{n} arquivo", "{n} arquivos")} · ${formatBytes(totalBytes)}`}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      {items.length === 0 ? (
        <p className="rounded-xl border border-dashed border-border/70 px-3 py-2 text-xs text-muted-foreground">
          {filtered
            ? t("Nenhum arquivo desse tamanho nesta categoria.")
            : t("Nenhum arquivo nessa categoria.")}
        </p>
      ) : (
        <>
          <label className="flex w-fit cursor-pointer items-center gap-2.5 px-4 text-xs font-medium text-muted-foreground hover:text-foreground">
            <Checkbox
              checked={allState}
              onCheckedChange={() => onToggleAll(allState !== true)}
              aria-label={t("Selecionar todos em {list}", { list: title })}
            />
            {t("Selecionar todos")}
          </label>
          <ListPanel label={title} className="max-h-72 overflow-y-auto">
            {items.map((item) => (
              <li
                key={item.id}
                className="flex items-center gap-3 px-4 py-2"
                onContextMenu={(e) => {
                  e.preventDefault();
                  onMenu(item, e.clientX, e.clientY);
                }}
              >
                <Checkbox
                  checked={selected.has(item.id)}
                  onCheckedChange={() => onToggle(item.id)}
                  aria-label={t("Selecionar {name}", { name: item.name })}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm" title={item.path}>
                    {item.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("{where} · alterado {modifiedAt}", {
                      where: item.where,
                      modifiedAt: formatAge(item.modifiedAt),
                    })}
                  </p>
                </div>
                <span className="shrink-0 text-xs font-semibold tabular-nums">
                  {formatBytes(item.sizeBytes)}
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 shrink-0 rounded-full"
                  aria-label={t("Mostrar {name} no Explorador", { name: item.name })}
                  title={t("Mostrar no Explorador")}
                  onClick={() => void revealItem(item.id)}
                >
                  <FolderOpen />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="size-8 shrink-0 rounded-full"
                  aria-label={t("Mais opções para {name}", { name: item.name })}
                  aria-haspopup="menu"
                  title={t("Mais opções (ou clique com o botão direito)")}
                  onClick={(e) => {
                    const box = e.currentTarget.getBoundingClientRect();
                    onMenu(item, box.left, box.bottom + 4);
                  }}
                >
                  <MoreHorizontal />
                </Button>
              </li>
            ))}
          </ListPanel>
          <div className="flex justify-end">
            <Button type="button" disabled={!chosen.length || trashing} onClick={onTrash}>
              {trashing ? <Loader2 className="animate-spin" /> : <Trash2 />}
              {chosen.length
                ? t("Mover {plural} para a Lixeira ({selectedBytes})", {
                    plural: tn(chosen.length, "{n} arquivo", "{n} arquivos"),
                    selectedBytes: formatBytes(chosenBytes),
                  })
                : t("Mover para a Lixeira")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
