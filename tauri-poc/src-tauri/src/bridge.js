// Injetado antes da interface carregar: o mesmo `window.wincare` que o
// electron/preload.cjs expõe, só com as funções desta prova de conceito.
// O que falta aqui a interface já trata como "indisponível".
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  let locale = null;
  try {
    locale = window.localStorage.getItem("wincare-locale");
  } catch {
    /* sem armazenamento */
  }
  window.wincare = {
    locale,
    setLocale: async () => ({ ok: true }),
    getAppVersion: () => invoke("app_version"),
    systemInfo: () => invoke("system_info"),
    disks: () => invoke("disks"),
    topProcesses: () => invoke("top_processes"),
  };
})();
