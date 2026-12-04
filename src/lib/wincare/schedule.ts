import type { ScheduleConfig, ScheduleJob } from "./types";

import { t } from "@/lib/i18n";
/*
 * Vocabulário das rotinas agendadas, usado pela tela Agendamento e pela
 * introdução (sugestão de limpeza semanal).
 */

export const JOB_TEXT: Record<
  ScheduleJob,
  { title: string; description: string; includes: string[] }
> = {
  get cleanup() {
    return {
      title: t("Limpeza automática"),
      description: t("Libera espaço sem pedir nada e sem mexer nos seus dados de navegação."),
      includes: [
        t("Temporários com mais de 24 horas"),
        t("Cache de navegadores e apps que estiverem fechados"),
        t("Cookies, histórico e senhas ficam intactos"),
      ],
    };
  },
  get "full-check"() {
    return {
      title: t("Verificação completa"),
      description: t(
        "Procura e corrige problemas no Windows. Pode levar até 1 hora em segundo plano.",
      ),
      includes: [
        t("Ponto de restauração antes de tudo"),
        "SFC e DISM (verifica e repara a imagem)",
        t("Verificação de disco somente leitura"),
      ],
    };
  },
};

export const FREQUENCIES: { value: ScheduleConfig["frequency"]; label: string }[] = [
  {
    value: "daily",
    get label() {
      return t("Todo dia");
    },
  },
  {
    value: "weekly",
    get label() {
      return t("Toda semana");
    },
  },
  {
    value: "monthly",
    get label() {
      return t("Todo mês");
    },
  },
];

/* Funções (não listas fixas): o nome do dia segue o idioma atual. */
const weekDayNames = () => [
  t("domingo"),
  t("segunda"),
  t("terça"),
  t("quarta"),
  t("quinta"),
  t("sexta"),
  t("sábado"),
];
const weekDayShort = () => [t("Dom"), t("Seg"), t("Ter"), t("Qua"), t("Qui"), t("Sex"), t("Sáb")];

/** Chips curtos ("Dom") com nome completo para o leitor de tela. */
export const WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6].map((value) => ({
  value,
  get label() {
    return weekDayShort()[value];
  },
  get ariaLabel() {
    return weekDayNames()[value];
  },
}));

export const MONTH_DAYS = [1, 5, 10, 15, 20, 25].map((d) => ({
  value: d,
  get label() {
    return t("Dia {d}", { d });
  },
}));

export const TIMES = ["08:00", "12:00", "18:00", "20:00", "22:00"].map((t) => ({
  value: t,
  label: t,
}));

/** Sugestão da introdução: toda semana, domingo ao meio-dia. */
export const DEFAULT_WEEKLY_CLEANUP: ScheduleConfig = {
  frequency: "weekly",
  weekDay: 0,
  monthDay: 1,
  time: "12:00",
};

/** "Todo domingo às 12:00", "Toda segunda às 08:00", "Todo dia 5 do mês às 20:00". */
export function describeConfig(config: ScheduleConfig) {
  if (config.frequency === "daily") return t("Todo dia às {time}", { time: config.time });
  if (config.frequency === "weekly") {
    const day = weekDayNames()[config.weekDay];
    return config.weekDay === 0 || config.weekDay === 6
      ? t("Todo {day} às {time}", { day, time: config.time })
      : t("Toda {day} às {time}", { day, time: config.time });
  }
  return t("Todo dia {monthDay} do mês às {time}", {
    monthDay: config.monthDay,
    time: config.time,
  });
}
