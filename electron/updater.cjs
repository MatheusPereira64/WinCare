/**
 * Verifica releases no GitHub e aplica atualização no app portátil (ZIP).
 *
 * Fluxo de apply:
 * 1) Baixa WinCare-Windows-x64.zip
 * 2) Extrai em %TEMP%
 * 3) Abre o WinCare.exe NOVO (da pasta extraída) com --apply-update: ele espera
 *    este processo fechar, copia os arquivos e reabre o app (update-apply.cjs).
 *    Sem .cmd: o script antigo abria janelas de console e às vezes copiava
 *    antes do app fechar, deixando a versão antiga.
 * 4) Encerra o app
 */
const { app, net } = require("electron");
const { spawn, execFile } = require("child_process");
const fs = require("fs");
const fsp = require("fs").promises;
const https = require("https");
const http = require("http");
const os = require("os");
const path = require("path");
const logger = require("./logger.cjs");
const { buildApplyArgs } = require("./update-apply.cjs");
const { t } = require("./i18n.cjs");
const {
  ASAR_ASSET,
  MANIFEST_ASSET,
  buildStaging,
  planDelta,
  readLocalFiles,
  unpackAsar,
} = require("./update-delta.cjs");

const GITHUB_OWNER = "MatheusPereira64";
const GITHUB_REPO = "WinCare";
const ASSET_NAME = "WinCare-Windows-x64.zip";
const USER_AGENT = "WinCare-Updater";

function isReleaseBuild() {
  if (process.platform !== "win32") return false;
  const realAsar = path.join(path.dirname(process.execPath), "resources", "app.asar");
  const realApp = path.join(path.dirname(process.execPath), "resources", "app");
  return fs.existsSync(realAsar) || fs.existsSync(realApp);
}

function getInstallDir() {
  return path.dirname(process.execPath);
}

function getAppVersion() {
  return app.getVersion();
}

/** Compara SemVer simples (1.2.3). Retorna -1 / 0 / 1. */
function compareVersions(a, b) {
  const pa = String(a)
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((x) => Number.parseInt(x, 10) || 0);
  const pb = String(b)
    .replace(/^v/i, "")
    .split(/[.+-]/)
    .map((x) => Number.parseInt(x, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da < db) return -1;
    if (da > db) return 1;
  }
  return 0;
}

function stripVersion(tag) {
  return String(tag || "")
    .replace(/^v/i, "")
    .trim();
}

function githubHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": USER_AGENT,
    "X-GitHub-Api-Version": "2022-11-28",
  };
  // Token opcional: repo privado ou rate-limit. Nunca embutir no ZIP público.
  const token = process.env.WINCARE_GITHUB_TOKEN || process.env.GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

class GitHubHttpError extends Error {
  constructor(status, body) {
    super(`GitHub API ${status}: ${(body || "").slice(0, 200)}`);
    this.name = "GitHubHttpError";
    this.status = status;
    this.body = body || "";
  }
}

async function githubJson(apiPath) {
  const url = `https://api.github.com${apiPath}`;
  const headers = githubHeaders();

  if (typeof net.fetch === "function") {
    const res = await net.fetch(url, { headers });
    const body = await res.text().catch(() => "");
    if (!res.ok) throw new GitHubHttpError(res.status, body || res.statusText);
    return body ? JSON.parse(body) : null;
  }

  return new Promise((resolve, reject) => {
    https
      .get(url, { headers }, (res) => {
        let data = "";
        res.on("data", (c) => {
          data += c;
        });
        res.on("end", () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new GitHubHttpError(res.statusCode, data));
            return;
          }
          try {
            resolve(data ? JSON.parse(data) : null);
          } catch (err) {
            reject(err);
          }
        });
      })
      .on("error", reject);
  });
}

function pickAsset(release, name = ASSET_NAME) {
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  return assets.find((a) => a && a.name === name) || null;
}

/** Escolhe a tag SemVer mais nova (ex.: v1.0.5 > v1.0.4). */
function pickBestTag(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const named = list.filter((t) => t && t.name);
  if (!named.length) return null;
  return named.sort((a, b) => compareVersions(stripVersion(b.name), stripVersion(a.name)))[0];
}

function releaseToInfo(release, currentVersion) {
  const latestVersion = stripVersion(release.tag_name);
  const asset = pickAsset(release);
  const manifest = pickAsset(release, MANIFEST_ASSET);
  const asarGz = pickAsset(release, ASAR_ASSET);
  return {
    ok: true,
    currentVersion,
    latestVersion,
    updateAvailable: compareVersions(currentVersion, latestVersion) < 0,
    releaseName: release.name || `WinCare ${release.tag_name}`,
    releaseNotes: typeof release.body === "string" ? release.body.slice(0, 4000) : "",
    htmlUrl: release.html_url || `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
    downloadUrl: asset?.browser_download_url || null,
    assetName: asset?.name || null,
    assetSize: asset?.size || null,
    // Atualização pequena (só o app.asar), quando o release publica os dois arquivos.
    manifestUrl: manifest?.browser_download_url || null,
    deltaUrl: asarGz?.browser_download_url || null,
    deltaSize: asarGz?.size || null,
    canAutoUpdate: isReleaseBuild() && !!asset?.browser_download_url,
    packaged: isReleaseBuild(),
  };
}

/** Escolhe o release publicado mais novo (evita drafts; prefere estável). */
function pickBestRelease(list) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const published = list.filter((r) => r && !r.draft);
  if (!published.length) return null;
  const stable = published.filter((r) => !r.prerelease);
  const pool = stable.length ? stable : published;
  return pool.sort((a, b) =>
    compareVersions(stripVersion(b.tag_name), stripVersion(a.tag_name)),
  )[0];
}

function unavailableResult(currentVersion, reason, message) {
  return {
    ok: false,
    currentVersion,
    latestVersion: "",
    updateAvailable: false,
    canAutoUpdate: false,
    packaged: isReleaseBuild(),
    htmlUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
    reason,
    message,
  };
}

/**
 * Resolve o release mais novo: primeiro pelas tags do GitHub (SemVer),
 * depois /releases/latest e, se necessário, a lista de releases.
 */
async function fetchLatestRelease() {
  try {
    const tags = await githubJson(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/tags?per_page=20`);
    const bestTag = pickBestTag(tags);
    if (bestTag?.name) {
      try {
        const release = await githubJson(
          `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/tags/${encodeURIComponent(bestTag.name)}`,
        );
        logger.log("updater", "Release resolvido pela tag mais nova", { tag: bestTag.name });
        return release;
      } catch (error) {
        if (!(error instanceof GitHubHttpError) || error.status !== 404) throw error;
        logger.warn("updater", `Tag ${bestTag.name} sem GitHub Release; tentando /releases/latest`);
      }
    }
  } catch (error) {
    if (!(error instanceof GitHubHttpError) || ![401, 403, 404].includes(error.status)) {
      throw error;
    }
    logger.warn("updater", "Não foi possível listar tags; caindo para releases/latest");
  }

  try {
    return await githubJson(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`);
  } catch (error) {
    if (!(error instanceof GitHubHttpError) || error.status !== 404) throw error;
    // /latest ignora prereleases e some em repo privado sem token → tenta a lista.
    const list = await githubJson(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=15`);
    const best = pickBestRelease(list);
    if (!best) {
      throw new GitHubHttpError(
        404,
        t("Nenhum release publicado encontrado (repo privado, ainda sem release, ou só draft)."),
      );
    }
    return best;
  }
}

async function checkForUpdate() {
  const currentVersion = getAppVersion();
  try {
    const release = await fetchLatestRelease();
    return releaseToInfo(release, currentVersion);
  } catch (error) {
    const status = error instanceof GitHubHttpError ? error.status : 0;
    if (status === 404) {
      logger.warn(
        "updater",
        "Releases indisponíveis via API (404). Repo privado sem token, ou ainda sem release público.",
      );
      return unavailableResult(
        currentVersion,
        "not-found",
        t(
          "Não foi possível consultar releases. Se o repositório for privado, torne-o público ou defina WINCARE_GITHUB_TOKEN. Confira também se o release já foi publicado.",
        ),
      );
    }
    if (status === 401 || status === 403) {
      logger.warn("updater", `GitHub API ${status} (auth/rate-limit)`);
      return unavailableResult(
        currentVersion,
        "auth",
        t(
          "Sem permissão para ler releases do GitHub. Use um token com acesso de leitura ou deixe o repositório público.",
        ),
      );
    }
    throw error;
  }
}

function downloadFile(fileUrl, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const follow = (currentUrl, redirects) => {
      if (redirects > 8) {
        reject(new Error(t("Muitos redirecionamentos no download.")));
        return;
      }
      const client = currentUrl.startsWith("http://") ? http : https;
      const req = client.get(currentUrl, { headers: { "User-Agent": USER_AGENT } }, (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          follow(res.headers.location, redirects + 1);
          return;
        }
        if (!res.statusCode || res.statusCode >= 400) {
          reject(
            new Error(
              t("Falha no download (HTTP {statusCode}).", { statusCode: res.statusCode || "?" }),
            ),
          );
          res.resume();
          return;
        }

        const total = Number(res.headers["content-length"]) || 0;
        let received = 0;
        const file = fs.createWriteStream(destPath);
        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress && total > 0) {
            onProgress({
              phase: "download",
              percent: Math.min(99, Math.round((received / total) * 100)),
              received,
              total,
            });
          }
        });
        res.pipe(file);
        file.on("finish", () => {
          file.close(() => resolve({ received, total }));
        });
        file.on("error", (err) => {
          try {
            fs.unlinkSync(destPath);
          } catch {
            /* ignore */
          }
          reject(err);
        });
      });
      req.on("error", reject);
    };
    follow(fileUrl, 0);
  });
}

function expandZip(zipPath, destDir) {
  return new Promise((resolve, reject) => {
    const ps = [
      "$ErrorActionPreference = 'Stop'",
      `New-Item -ItemType Directory -Force -Path '${destDir.replace(/'/g, "''")}' | Out-Null`,
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`,
    ].join("; ");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
      { windowsHide: true },
      (err, _stdout, stderr) => {
        if (err) {
          reject(new Error(stderr?.toString()?.trim() || err.message));
          return;
        }
        resolve();
      },
    );
  });
}

async function findExtractedRoot(extractDir) {
  const exeDirect = path.join(extractDir, "WinCare.exe");
  if (fs.existsSync(exeDirect)) return extractDir;

  const entries = await fsp.readdir(extractDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const candidate = path.join(extractDir, entry.name);
    if (fs.existsSync(path.join(candidate, "WinCare.exe"))) return candidate;
  }
  throw new Error(t("WinCare.exe não encontrado no ZIP baixado."));
}

/**
 * Abre o WinCare.exe da versão nova (em `sourceDir`) para trocar os arquivos
 * desta instalação e fecha este app. Usado pelo botão Atualizar e pelo teste
 * de atualização do CI (scripts/test-update.cjs), que exercita este mesmo código.
 */
function launchApply(sourceDir) {
  const installDir = getInstallDir();
  const newExe = path.join(sourceDir, "WinCare.exe");
  const logFile = path.join(os.tmpdir(), `wincare-apply-update-${Date.now()}.log`);
  logger.log("updater", "Aplicando com o WinCare novo", { newExe, logFile, installDir });

  // Processo de janela (sem console). Ele espera este fechar antes de copiar.
  const child = spawn(newExe, buildApplyArgs({ installDir, pid: process.pid, logFile }), {
    cwd: sourceDir,
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  setTimeout(() => app.quit(), 400);
  // Se algo segurar o encerramento, o app novo forçaria; melhor sair daqui mesmo.
  setTimeout(() => app.exit(0), 8000);
  return { logFile, installDir };
}

/**
 * Atualização pequena: se a instalação bate com o manifesto do release (mesmo
 * Electron, mesmos arquivos), baixa só o app.asar comprimido e monta a versão
 * nova em `workDir/app`. Devolve a pasta, ou null para cair no ZIP completo.
 */
async function tryDeltaUpdate(info, workDir, onProgress) {
  if (!info.manifestUrl || !info.deltaUrl) return null;
  const manifestFile = path.join(workDir, MANIFEST_ASSET);
  await downloadFile(info.manifestUrl, manifestFile);
  const manifest = JSON.parse(await fsp.readFile(manifestFile, "utf8"));
  if (manifest.version !== info.latestVersion) {
    logger.warn("updater", "Manifesto de outra versão; usando o ZIP", manifest.version);
    return null;
  }
  const installDir = getInstallDir();
  onProgress?.({ phase: "check", percent: 0 });
  const local = await readLocalFiles(installDir, manifest);
  const plan = planDelta(manifest, local, process.versions.electron);
  if (!plan.ok) {
    logger.log("updater", "Atualização pequena não serve; usando o ZIP", plan);
    return null;
  }
  logger.log("updater", "Atualização pequena", { url: info.deltaUrl, size: info.deltaSize });
  const gzFile = path.join(workDir, ASAR_ASSET);
  await downloadFile(info.deltaUrl, gzFile, onProgress);
  onProgress?.({ phase: "extract", percent: 0 });
  const newAsar = path.join(workDir, "app.asar.new");
  await unpackAsar(gzFile, newAsar, plan.asar.sha256);
  return buildStaging(installDir, path.join(workDir, "app"), newAsar, manifest);
}

/**
 * Baixa o ZIP do latest release, extrai e agenda a substituição ao sair.
 * Só funciona no build portátil empacotado.
 */
async function downloadAndApplyUpdate(onProgress) {
  if (!isReleaseBuild()) {
    return {
      ok: false,
      reason: "auto-update-unavailable",
      message: t(
        "Atualização automática só está disponível no app instalado (ZIP). Em desenvolvimento, baixe o release manualmente.",
      ),
    };
  }

  onProgress?.({ phase: "check", percent: 0 });
  const info = await checkForUpdate();
  if (!info.updateAvailable) {
    return {
      ok: false,
      reason: "up-to-date",
      message: t("Você já está na versão mais recente."),
      info,
    };
  }
  if (!info.downloadUrl) {
    return {
      ok: false,
      reason: "missing-asset",
      message: t("Release encontrado, mas o arquivo {ASSET_NAME} não está disponível.", {
        ASSET_NAME,
      }),
      info,
    };
  }

  const workDir = path.join(os.tmpdir(), `wincare-update-${Date.now()}`);
  const zipPath = path.join(workDir, ASSET_NAME);
  const extractDir = path.join(workDir, "extract");
  await fsp.mkdir(workDir, { recursive: true });

  try {
    onProgress?.({ phase: "download", percent: 1 });
    let sourceDir = await tryDeltaUpdate(info, workDir, onProgress).catch((error) => {
      logger.warn(
        "updater",
        "Atualização pequena falhou; usando o ZIP",
        error instanceof Error ? error.message : error,
      );
      return null;
    });
    if (!sourceDir) {
      logger.log("updater", "Baixando release", {
        version: info.latestVersion,
        url: info.downloadUrl,
      });
      await downloadFile(info.downloadUrl, zipPath, onProgress);

      onProgress?.({ phase: "extract", percent: 0 });
      await expandZip(zipPath, extractDir);
      sourceDir = await findExtractedRoot(extractDir);
    }

    onProgress?.({ phase: "apply", percent: 100 });
    const { logFile } = launchApply(sourceDir);

    return {
      ok: true,
      reason: "applying",
      message: t("Atualizando para {latestVersion}. O WinCare vai fechar e reabrir.", {
        latestVersion: info.latestVersion,
      }),
      info,
      logFile,
    };
  } catch (error) {
    logger.error("updater", "Falha ao atualizar", error instanceof Error ? error.message : error);
    try {
      await fsp.rm(workDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return {
      ok: false,
      reason: "failed",
      message:
        error instanceof Error ? error.message : t("Falha ao baixar ou aplicar a atualização."),
    };
  }
}

async function openLatestReleasePage() {
  const { shell } = require("electron");
  const fallback = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;
  try {
    const info = await checkForUpdate();
    await shell.openExternal(info.htmlUrl || fallback);
    return { ok: true, info };
  } catch (error) {
    await shell.openExternal(fallback);
    return {
      ok: false,
      message: error instanceof Error ? error.message : t("Abriu a lista de releases."),
    };
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  ASSET_NAME,
  isReleaseBuild,
  getAppVersion,
  compareVersions,
  checkForUpdate,
  downloadAndApplyUpdate,
  launchApply,
  openLatestReleasePage,
};
