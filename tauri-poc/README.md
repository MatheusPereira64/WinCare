# Prova de conceito: WinCare em Tauri (Rust)

Pergunta: trocar o Electron pelo Tauri (Rust + WebView2 do Windows) vale a pena
para o WinCare?

Esta pasta tem um WinCare em Tauri que usa **a mesma interface React** (o build
em `../dist`, de `vite.electron.config.ts`), sem mudar nada nela. O Rust injeta
um `window.wincare` (`src-tauri/src/bridge.js`) com quatro funções reais:

| Função          | Como lê no Rust                                              |
| --------------- | ------------------------------------------------------------ |
| `systemInfo`    | CPU, memória, C:, tempo ligado, nome do PC (crate `sysinfo`) |
| `disks`         | Unidades, espaço livre, SSD/HDD                              |
| `topProcesses`  | Processos que mais usam CPU e memória                        |
| `getAppVersion` | Versão do app                                                |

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
| Janela aberta (com as leituras)       | 358 MB, 37 processos*           | 136 MB, 7 processos           | —               |
| Bandeja, primeiros 10 min             | 157 MB                          | 11 MB                         | ~14× menos      |
| Bandeja, janela já liberada**         | 117 MB                          | 11 MB                         | ~10× menos      |
| Processos abertos por hora na bandeja | 24–36 (PowerShell)              | 0                             | —               |

\* O Electron lê Defender, Windows Update, temperatura e GPU abrindo PowerShell
(174 MB no momento medido). O Tauri desta prova não lê essas quatro coisas,
então essa linha **não é uma comparação justa**: com WMI em Rust elas custariam
pouco, mas não foi medido.

\** `WINCARE_RELEASE_HIDDEN_MS=30000`: o Electron destrói a janela escondida
após 30 s, como o Tauri faz ao fechar.

A abertura e a primeira medição dos dois rodaram ao mesmo tempo. Os números
de memória são de uma única rodada por app.

### Interface

As telas ficaram iguais às do Electron (WebView2 também é Chromium): Dashboard,
Monitoramento, Disco e Limpeza, sem erros no console.

**Problema encontrado:** funções que ainda não existem em Rust não aparecem
como "indisponível". Telas como Limpeza e o detalhamento do Disco caem nos
**dados de demonstração** do navegador, mesmo com a barra lateral dizendo
"Executa comandos reais do Windows". Numa migração aos poucos, a ponte teria de
marcar o que falta para a interface esconder ou avisar.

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
3. **Antes de decidir**, medir também o custo das leituras de Defender, Windows
   Update e temperatura via WMI em Rust, para fechar a linha "janela aberta com
   as leituras".

## O que ficou de fora

Limpeza, desinstalador, agendamento, atualizador, instalador, idioma salvo no
processo principal (a ponte só lê o `localStorage`), encerrar processos e
leitura de Defender, Windows Update, temperatura e GPU.
