# Prova de conceito: WinCare em Tauri (Rust)

Pergunta: trocar o Electron pelo Tauri (Rust + WebView2 do Windows) vale a pena
para o WinCare?

Esta pasta tem um WinCare em Tauri que usa **a mesma interface React** (o build
em `../dist`, de `vite.electron.config.ts`), sem mudar nada nela. O Rust injeta
um `window.wincare` (`src-tauri/src/bridge.js`) com estas funções reais:

| Função          | Como lê no Rust                                                                                                               |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `systemInfo`    | CPU, memória, C:, tempo ligado (`sysinfo`); Windows, Defender, última atualização, temperatura e GPU (WMI, `src/wmi_info.rs`) |
| `disks`         | Unidades, espaço livre, SSD/HDD                                                                                               |
| `topProcesses`  | Processos que mais usam CPU e memória                                                                                         |
| `processes`     | A mesma lista, no formato da tela Monitoramento                                                                               |
| `cpuBreakdown`  | Processador, núcleos e uso por usuário / sistema / ocioso (`GetSystemTimes`)                                                  |
| `getAppVersion` | Versão do app                                                                                                                 |

Todas as outras funções do Electron existem na ponte, mas respondem "Ainda não
disponível na versão Tauri do WinCare". Assim a tela mostra o erro em vez de
cair nos dados de demonstração (ver "Etapa 1" abaixo).

Também tem ícone na bandeja (Abrir / Sair), fechar a janela vai para a bandeja,
`--hidden` abre só o ícone e uma leitura de CPU/memória a cada 60 s.

## Como rodar

Precisa de Rust (`rustup`) e do Visual Studio Build Tools (C++). O WebView2 já
vem no Windows 11.

```powershell
npm run wincare:build
cd tauri-poc/src-tauri
cargo build --release
.\target\release\wincare-tauri-poc.exe
```

Medição (cada app sozinho no perfil limpo, 6 min na bandeja):

```powershell
node tauri-poc/measure-compare.cjs --exe tauri-poc/src-tauri/target/release/wincare-tauri-poc.exe --label tauri
node tauri-poc/measure-compare.cjs --exe electron-release/WinCare-win32-x64/WinCare.exe --label electron --electron
```

## Resultados (4/12/2026, Ryzen 5 5600, 32 GB, Windows 11)

Memória privada (a coluna "Memória" do Gerenciador de Tarefas), somando o app e
todos os processos filhos. Dados brutos em `results/`.

| Medida                                | Electron 1.3.0                  | Tauri                         | Diferença       |
| ------------------------------------- | ------------------------------- | ----------------------------- | --------------- |
| Download                              | ZIP de 155 MB (pasta de 376 MB) | 1 arquivo de 10 MB            | ~15× menor      |
| Abertura até a janela aparecer        | 4,5 s                           | 0,6 s                         | ~7× mais rápido |
| Janela aberta (só o app)              | 167 MB                          | 136 MB (11 + 126 do WebView2) | ~20% menos      |
| Janela aberta (com as leituras)       | 358 MB, 37 processos*           | 138 MB, 7 processos           | ~2,6× menos     |
| Bandeja, primeiros 10 min             | 157 MB                          | 12 MB                         | ~13× menos      |
| Bandeja, janela já liberada**         | 117 MB                          | 12 MB                         | ~10× menos      |
| Processos abertos por hora na bandeja | 24–36 (PowerShell)              | 0                             | —               |

\* O Electron lê Defender, Windows Update, temperatura e GPU abrindo PowerShell
(174 MB no momento medido). Desde a etapa 1 o Tauri lê as mesmas quatro coisas
pelo WMI, sem abrir processos: cada `systemInfo` leva ~4 ms e a memória da
janela subiu de 136 para 138 MB. Ainda faltam no Tauri a temperatura e a memória
total da GPU (nvidia-smi / ADL da AMD no Electron).

\** `WINCARE_RELEASE_HIDDEN_MS=30000`: o Electron destrói a janela escondida
após 30 s, como o Tauri faz ao fechar.

A primeira medição dos dois rodou ao mesmo tempo. Os números de memória são de
uma ou duas rodadas por app (`results/`). Numa rodada do Tauri o WebView2 não
fechou ao fechar a janela (135 MB na bandeja); a causa não foi confirmada e a
rodada seguinte, que confere se o fechamento foi aceito (`closeAccepted`),
fechou normalmente.

### Interface

As telas ficaram iguais às do Electron (WebView2 também é Chromium): Dashboard,
Monitoramento, Disco e Limpeza, sem erros no console.

**Problema encontrado (resolvido na etapa 1):** funções que ainda não existiam
em Rust faziam telas como Limpeza e o detalhamento do Disco cair nos **dados de
demonstração** do navegador, mesmo com a barra lateral dizendo "Executa comandos
reais do Windows".

## Etapa 1 da migração: Dashboard e Monitoramento reais

- **Nada de dados falsos:** a ponte é um `Proxy`. Função ainda não migrada
  responde "Ainda não disponível na versão Tauri do WinCare" (em português,
  inglês ou espanhol, pelo idioma salvo); eventos (`onX`) nunca disparam. Três
  chamadas que a interface faz sem tratar erro (`setBackgroundSettings`,
  `shortcuts`, `takeTrayCommand`) têm respostas neutras. Conferido nas 13 telas:
  nenhuma mostra dados de demonstração e o console fica sem erros.
- **Leituras completas do Dashboard pelo WMI** (`src/wmi_info.rs`): nome e build
  do Windows, proteção em tempo real do Defender, data da última atualização,
  temperatura (mesmo contador do Electron), GPU (nome, uso e memória em uso). O
  WMI roda numa thread própria: o lento a cada 5 min, temperatura e GPU a cada
  3 s só enquanto a janela pede. Na bandeja essas leituras param.
- **Monitoramento:** `processes` e `cpuBreakdown` (processador, núcleos e uso por
  usuário / sistema / ocioso via `GetSystemTimes`).

Ainda diferente do Electron: `hasWindow` dos processos é sempre falso (a tela
marca todos como "Sistema"), a GPU não tem temperatura nem memória total, e o
selo "Usuário padrão" aparece porque `isElevated` sempre responde não.

## Conclusão

**O ganho existe e é grande onde mais importa para um app de manutenção:**
download 15× menor, abertura bem mais rápida e a bandeja de ~120–160 MB para
~11 MB, sem abrir PowerShell. Com a janela aberta o ganho é pequeno, porque o
WebView2 também é um Chromium.

**O custo é a reescrita do processo principal:** 37 módulos, ~14.300 linhas de
JavaScript, ~74 comandos de IPC e ~100 chamadas a PowerShell/programas. Boa parte
dos scripts PowerShell (SFC, DISM, winget, agendador) continuaria igual,
chamada pelo Rust; o que muda é o código em volta. Também seria preciso refazer o
atualizador (rollback e atualização pequena), o empacotamento e os testes de
ponta a ponta e de atualização (hoje usam o modo Electron do Playwright).

Estimativa grosseira: **3 a 6 semanas** de trabalho focado para chegar à paridade,
mais um período com as duas versões em paralelo.

### Recomendação

1. **Não migrar tudo agora.** O app está estável e a vantagem com a janela
   aberta é pequena.
2. **Se a bandeja e o tamanho forem prioridade**, migrar por etapas: primeiro o
   Tauri com a bandeja, métricas, alertas e atualizador (onde está o ganho), e as
   outras telas chamando os scripts PowerShell que já existem.
3. **Próximas etapas sugeridas:** alertas em segundo plano e notificações (o
   que mais roda na bandeja); depois o atualizador; depois as telas que hoje
   chamam PowerShell (Limpeza, Programas, Inicialização), reaproveitando os
   mesmos scripts.

## O que ficou de fora

Limpeza, desinstalador, agendamento, alertas e notificações, atualizador,
instalador, idioma salvo no processo principal (a ponte só lê o `localStorage`),
encerrar processos, elevação para administrador e temperatura/memória total da
GPU.
