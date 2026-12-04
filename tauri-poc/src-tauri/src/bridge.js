// Injetado antes da interface carregar: o mesmo `window.wincare` que o
// electron/preload.cjs expõe.
//
// Só algumas funções já existem em Rust (IMPL). As outras não podem faltar no
// objeto: quando falta, várias telas caem nos dados de demonstração do
// navegador e mostram números falsos. Então toda função ainda não migrada
// existe e responde "ainda não disponível nesta versão", e a tela mostra o erro.
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  let locale = null;
  try {
    locale = window.localStorage.getItem("wincare-locale");
  } catch {
    /* sem armazenamento */
  }
  const MESSAGES = {
    "pt-BR": "Ainda não disponível na versão Tauri do WinCare.",
    en: "Not available in the Tauri version of WinCare yet.",
    es: "Aún no disponible en la versión Tauri de WinCare.",
  };
  const unavailable = (name) => {
    let current = locale;
    try {
      current = window.localStorage.getItem("wincare-locale") || locale;
    } catch {
      /* usa o inicial */
    }
    const error = new Error(MESSAGES[current] || MESSAGES["pt-BR"]);
    error.code = "unavailable";
    error.feature = name;
    return error;
  };

  const IMPL = {
    locale,
    setLocale: async () => ({ ok: true }),
    getAppVersion: () => invoke("app_version"),
    systemInfo: () => invoke("system_info"),
    disks: () => invoke("disks"),
    topProcesses: () => invoke("top_processes"),
    processes: () => invoke("processes"),
    cpuBreakdown: () => invoke("cpu_breakdown"),
    // Só ajustam a aparência da janela no Electron: aqui não fazem nada.
    setNativeTheme: async () => ({ ok: true }),
    setZoomFactor: () => {},
    isElevated: async () => false,
    // Chamadas que a interface faz sem tratar erro: respostas neutras.
    setBackgroundSettings: async () => null,
    shortcuts: async () => ({ supported: false }),
    takeTrayCommand: async () => null,
  };

  window.wincare = new Proxy(IMPL, {
    get(target, prop) {
      if (prop in target) return target[prop];
      // Não é uma promessa nem um objeto serializável.
      if (typeof prop !== "string" || prop === "then" || prop === "toJSON") return undefined;
      // Eventos (onTrayCommand, onUpdateProgress…): nunca disparam.
      if (/^on[A-Z]/.test(prop)) return () => () => {};
      return () => Promise.reject(unavailable(prop));
    },
    has() {
      return true;
    },
  });
})();
