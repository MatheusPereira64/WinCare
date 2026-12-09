# WinCare em Tauri (Rust)

Começou como prova de conceito (trocar o Electron pelo Tauri, Rust + WebView2
do Windows, vale a pena?) e agora **substitui o WinCare em Electron**, com o
mesmo nome: veja [O Tauri no lugar do Electron](#o-tauri-no-lugar-do-electron).

Esta pasta tem um WinCare em Tauri que usa **a mesma interface React** (o build
em `../dist`, de `vite.electron.config.ts`), sem mudar nada nela. O Rust injeta
um `window.wincare` (`src-tauri/src/bridge.js`) com estas funções reais:

| Função           | Como lê no Rust                                                                                                                                                                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `systemInfo`     | CPU, memória, C:, tempo ligado (`sysinfo`); Windows, Defender, última atualização, temperatura e GPU (WMI, `src/wmi_info.rs`)                                                                       |
| `disks`          | Unidades, espaço livre, SSD/HDD                                                                                                                                                                     |
| `topProcesses`   | Processos que mais usam CPU e memória                                                                                                                                                               |
| `processes`      | A mesma lista, no formato da tela Monitoramento                                                                                                                                                     |
| `cpuBreakdown`   | Processador, núcleos e uso por usuário / sistema / ocioso (`GetSystemTimes`)                                                                                                                        |
| `getAppVersion`  | Versão do app                                                                                                                                                                                       |
| Segundo plano    | Bandeja, alertas, notificações, "manter na bandeja", "abrir com o Windows" e idioma (`src/background.rs`, etapa 2)                                                                                  |
| Atualizador      | Versão nova no GitHub, download conferido, troca do exe e volta automática (`src/updater.rs`, etapa 3)                                                                                              |
| Telas da etapa 4 | Inicialização, Programas (desinstalar e sobras) e limpeza de navegadores/apps (`src/startup.rs`, `src/programs.rs`, `src/cleaner.rs`)                                                               |
| Telas da etapa 5 | Resto da Limpeza: ferramentas do catálogo, abrir ferramentas do Windows, arquivos esquecidos e otimizar memória (`src/tools.rs`, `src/forgotten.rs`)                                                |
| Tela da etapa 6  | Disco: mapa do disco, busca, duplicados, fotos parecidas, análises salvas, o que ocupa a unidade, saúde dos discos e pastas que ocupam espaço (`src/storage.rs`, `src/snapshots.rs`, `src/disk.rs`) |

Todas as outras funções do Electron existem na ponte, mas respondem "Ainda não
disponível na versão Tauri do WinCare". Assim a tela mostra o erro em vez de
cair nos dados de demonstração (ver "Etapa 1" abaixo).

`--hidden` abre só o ícone na bandeja, como no "Abrir com o Windows".

## Como rodar

Precisa de Rust (`rustup`) e do Visual Studio Build Tools (C++). O WebView2 já
vem no Windows 11.

```powershell
npm run wincare:build
cd tauri-poc/src-tauri
cargo build --release
.\target\release\wincare.exe
```

Medição (cada app sozinho no perfil limpo, com "Manter na bandeja ao fechar"
ligado; `WINCARE_DATA_DIR` troca a pasta de dados do Tauri):

```powershell
node tauri-poc/measure-compare.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe --label tauri
node tauri-poc/measure-compare.cjs --exe electron-release/WinCare-win32-x64/WinCare.exe --label electron --electron
```

## Resultados (4/12/2026, Ryzen 5 5600, 32 GB, Windows 11)

Memória privada (a coluna "Memória" do Gerenciador de Tarefas), somando o app e
todos os processos filhos. Dados brutos em `results/`.

| Medida                                | Electron 1.3.0                  | Tauri                         | Diferença       |
| ------------------------------------- | ------------------------------- | ----------------------------- | --------------- |
| Download                              | ZIP de 155 MB (pasta de 376 MB) | 1 arquivo de 11 MB            | ~15× menor      |
| Abertura até a janela aparecer        | 4,5 s                           | 0,6 s                         | ~7× mais rápido |
| Janela aberta (só o app)              | 167 MB                          | 136 MB (11 + 126 do WebView2) | ~20% menos      |
| Janela aberta (com as leituras)       | 358 MB, 37 processos*           | 138 MB, 7 processos           | ~2,6× menos     |
| Bandeja, primeiros 10 min             | 157 MB                          | 12 MB                         | ~13× menos      |
| Bandeja, janela já liberada**         | 117 MB                          | 12 MB                         | ~10× menos      |
| Processos abertos por hora na bandeja | 24–36 (PowerShell)              | 0                             | —               |
| Bandeja com os 8 alertas (etapa 2)    | 117–157 MB                      | 12 MB, 1 processo             | ~10× menos      |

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
fechou normalmente, assim como a rodada da etapa 2
(`results/tauri-etapa2.json`: 6 min na bandeja com os alertas ligados, média e
pico de 12 MB, nenhum processo aberto). Com os alertas o exe passou de 10 para
11 MB.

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
chamada pelo Rust; o que muda é o código em volta. O atualizador já foi refeito
(etapa 3); falta o empacotamento (exe no release) e os testes de ponta a ponta
das telas (hoje usam o modo Electron do Playwright).

Estimativa grosseira: **3 a 6 semanas** de trabalho focado para chegar à paridade,
mais um período com as duas versões em paralelo.

### Recomendação

1. **Não migrar tudo agora.** O app está estável e a vantagem com a janela
   aberta é pequena.
2. **Se a bandeja e o tamanho forem prioridade**, migrar por etapas: primeiro o
   Tauri com a bandeja, métricas, alertas e atualizador (onde está o ganho), e as
   outras telas chamando os scripts PowerShell que já existem.
3. **Próximas etapas sugeridas:** ~~alertas em segundo plano e notificações~~
   (etapa 2, feita); ~~o atualizador~~ (etapa 3, feita); ~~Inicialização,
   Programas e limpeza de navegadores~~ (etapa 4, feita); ~~o resto da
   Limpeza~~ (etapa 5, feita); ~~Disco~~ (etapa 6, feita); depois Reparo.

## Etapa 2 da migração: bandeja, alertas e notificações

`src/alerts.rs` é a tradução direta de `electron/alerts.cjs` (mesmos limites,
histerese, lembretes, "no máximo um aviso a cada 10 min", carência ao ligar e
textos) e `src/background.rs` faz o papel de `electron/background.cjs`:

- **Os 8 alertas, sem abrir processos.** O Electron abre PowerShell para quase
  todos; aqui cada um lê direto do Windows:

  | Alerta                  | Electron                          | Tauri                                      |
  | ----------------------- | --------------------------------- | ------------------------------------------ |
  | Disco do sistema cheio  | `statfs`                          | `GetDiskFreeSpaceExW`                      |
  | Disco crescendo rápido  | `statfs`                          | `GetLogicalDrives` + `GetDiskFreeSpaceExW` |
  | Saúde dos discos        | PowerShell `Get-PhysicalDisk`     | WMI `MSFT_PhysicalDisk` / `MSFT_Partition` |
  | Temperatura             | PowerShell (+ nvidia-smi)         | WMI (ou a leitura da tela, se aberta)      |
  | Antivírus desligado     | PowerShell `Get-MpComputerStatus` | WMI Defender + `SecurityCenter2`           |
  | Windows Update atrasado | PowerShell `Get-HotFix`           | WMI `Win32_QuickFixEngineering`            |
  | Programa novo instalado | PowerShell lendo o registro       | Registro direto (`winreg`)                 |
  | Windows Update pesando  | PowerShell `Get-Process`          | WMI `Win32_Process` (tempo de CPU)         |

  Tudo roda numa thread com uma conexão WMI só; "Verificar agora" leva ~7 s
  (as 8 leituras).

- **Notificações do Windows** com nome e ícone próprios (mesmo registro em
  `HKCU\Software\Classes\AppUserModelId` que o Electron usa, sem
  administrador); o clique abre o app na página do alerta.
- **Menu da bandeja igual ao do Electron:** alertas ativos, Checkup rápido,
  Liberar espaço, Histórico, Configurações, "Avisar sobre problemas",
  "Silenciar por 24 horas" e Sair; ponto âmbar no ícone quando há alerta.
- **Configurações → Bandeja e alertas funciona:** liga/desliga cada alerta,
  "Verificar agora", "Testar notificação", "Silenciar", últimas leituras e
  "Abrir com o Windows" (entrada `WinCare` no registro, a mesma do Electron).
- **Fechar a janela:** sai do app, ou fica na bandeja com "Manter na bandeja ao
  fechar" ligado (ou quando abriu com o Windows), como no Electron. Na primeira
  vez avisa "O WinCare continua na bandeja".
- **Idioma no processo principal** (`src/i18n.rs`): os mesmos catálogos
  `electron/locales/*.json`, embutidos no exe; na primeira vez vem do Windows e
  fica salvo em `locale.json`. Bandeja e notificações mudam junto com a tela.

Conferido no app: as 8 leituras aparecem em Configurações, o evento
`backgroundChanged` chega na tela, e com um programa marcado como novo
apareceram as duas notificações (a dica da bandeja ao fechar e "Programa novo
instalado: 7-Zip…" depois da carência de 2 min), registradas na central de
notificações do Windows.

Ainda diferente do Electron: sem temperatura da GPU no alerta de temperatura
(no Electron vem do nvidia-smi / ADL da AMD) e sem resumo semanal (precisa do
histórico de manutenção). O aviso de versão nova veio na etapa 3.
O clique na notificação e no menu da bandeja foi testado só pelo código que
abre a janela, não com um clique de verdade.

## Etapa 3 da migração: atualizador

`src/updater.rs` faz o papel de `electron/updater.cjs` + `update-apply.cjs`,
com a mesma tela (Configurações → Atualizações e o aviso "Nova versão"):

1. **Procura versão nova** nos releases do GitHub (o mais novo, estável antes de
   pré-lançamento), por HTTPS do próprio Windows (schannel), em ~0,8 s.
2. **Baixa o exe** `WinCare-Windows-x64.exe` do release, com o progresso
   na tela, e **confere tamanho e SHA-256** com o que o GitHub publica para o
   arquivo (o Electron só confere o hash na atualização pequena). Arquivo que
   não confere é apagado e nada é trocado.
3. **Abre o exe novo** com `--apply-update` e fecha o app. O exe novo espera o
   antigo fechar, guarda o atual como `<exe>.old` (renomeia, sem copiar), se
   copia no lugar e abre a versão nova.
4. **Volta sozinho:** se a janela da versão nova não carregar em 60 s, fecha ela,
   devolve o `<exe>.old` e abre a versão anterior com o aviso "Atualização
   desfeita", como o Electron.
5. **Com o app aberto (inclusive na bandeja)** procura versão nova depois de
   30 min e a cada 6 h, e avisa uma vez por versão (notificação do Windows ou
   aviso dentro do app), como o Electron.

Mais simples que no Electron: um exe só no lugar de ZIP + PowerShell
(`Expand-Archive`) + cópia de centenas de arquivos, e sem "atualização pequena"
(o exe inteiro tem ~11 MB, menos que a atualização pequena do Electron).

**Teste de ponta a ponta** (`test-update.cjs`, sem GitHub: um servidor local faz
o papel da lista de releases por `WINCARE_UPDATE_FEED`, aceito só em
`127.0.0.1`):

```powershell
node tauri-poc/test-update.cjs --old <exe 1.3.0> --new <exe 1.3.1>
```

| Cenário    | O que acontece                                                                     | Resultado |
| ---------- | ---------------------------------------------------------------------------------- | --------- |
| atualiza   | 1.3.0 → 1.3.1: exe trocado, versão nova abre, `.old` apagado                       | passou    |
| volta      | versão nova "não abre" (`WINCARE_UPDATE_SIMULATE_BROKEN`): volta para 1.3.0 em 8 s | passou    |
| adulterado | SHA-256 publicado não confere: nada é trocado, o app segue aberto                  | passou    |

Medido com o atualizador incluído (`results/tauri-etapa3.json`): exe de 11,3 MB,
janela em 0,4 s, 140 MB com a janela aberta e 12,9 MB na bandeja (eram 12 MB;
nenhum processo aberto).

**Para valer de verdade falta publicar o exe no release:** os releases do
GitHub hoje só têm os arquivos do Electron, então o Tauri encontra a v1.3.0 mas
responde "arquivo não disponível" (`canAutoUpdate: false`). Seria um passo a
mais no workflow de release (`cargo build --release` e anexar o exe), que não
foi mudado nesta prova de conceito.

## Etapa 4 da migração: Inicialização, Programas e limpeza de navegadores

Três telas que no Electron abrem PowerShell, `reg.exe` ou `tasklist` a cada uso
agora leem direto do Windows, com as mesmas regras e o mesmo formato de dados:

| Tela / função                      | Electron                                        | Tauri                                                       |
| ---------------------------------- | ----------------------------------------------- | ----------------------------------------------------------- |
| Inicialização: lista               | `reg query` ×5, PowerShell (processos, atalhos) | Registro direto, lista de processos, `IShellLink`           |
| Inicialização: ligar/desligar      | `reg add` / `reg delete`                        | Registro direto (mesma chave `DisabledStartup` do Electron) |
| Ícones (Inicialização e Programas) | `app.getFileIcon` do Chromium                   | `SHGetFileInfo` → PNG (`src/winshell.rs`)                   |
| Programas: lista e último uso      | 2 scripts PowerShell (Uninstall, UserAssist)    | Registro direto                                             |
| Programas: desinstalar             | PowerShell `Start-Process -Wait [-Verb RunAs]`  | `ShellExecuteEx` + espera (nunca em modo silencioso)        |
| Sobras: pasta do usuário           | Lixeira                                         | Lixeira (`SHFileOperation`)                                 |
| Sobras: pasta/chave de sistema     | PowerShell elevado com o script em arquivo      | O próprio exe como administrador (`--elevated-leftovers`)   |
| Limpeza de navegadores e apps      | `tasklist` + Node                               | Lista de processos + Rust                                   |

- **Mesmas proteções:** a tela manda só IDs da última varredura (nunca
  caminhos); pastas do Windows, Arquivos de Programas, perfil do usuário e
  chaves da Microsoft nunca são apagadas; pasta de outro programa instalado não
  conta como sobra; chave do registro só é apagada depois do backup `.reg`;
  cookies e histórico só com o navegador fechado; senhas, favoritos e extensões
  nunca entram.
- **Administrador mais seguro que no Electron:** o processo elevado recebe a
  lista num arquivo e o SHA-256 dela na linha de comando; se o arquivo for
  trocado no meio do caminho, ele não apaga nada. E confere de novo as
  pastas/chaves protegidas.
- Exe de 11,5 MB (era 11,3 MB).

**Teste de ponta a ponta** (`test-etapa4.cjs`): tudo o que é alterado é criado
pelo teste e apagado no fim (um item de teste na inicialização, um programa
falso com desinstalador `.cmd`, um perfil falso do Chrome).

```powershell
node tauri-poc/test-etapa4.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                   | O que confere                                                                           | Resultado |
| ------------------------- | --------------------------------------------------------------------------------------- | --------- |
| Lista de inicialização    | 23 itens (+1 de teste) com processo, memória e ícone, em ~1 s                           | passou    |
| Desligar e religar        | sai de `Run`, vai para `DisabledStartup` e volta; caminho com `..` e HKLM recusados     | passou    |
| Lista de programas        | 136 programas, 98 com ícone, 22 com último uso, em 0,6–2,6 s                            | passou    |
| Desinstalar e sobras      | "ainda instalado" antes; depois pasta → Lixeira, chave apagada com backup `.reg`        | passou    |
| Limpeza (perfil falso)    | cache, cookies e histórico apagados; senhas e favoritos ficam; IDs inventados ignorados | passou    |
| Sobras como administrador | lista com SHA-256 errado é recusada; com o certo, a pasta some                          | passou    |

Também conferido na tela: Inicialização, Programas e "Navegadores e
aplicativos" (4,3 GB encontrados em 8 apps, varredura em 0,3–2,2 s) mostram os
dados reais.

Ainda diferente do Electron: essas ações não entram no Histórico (o histórico
de manutenção não foi migrado); o pedido de administrador de verdade (UAC) para
sobras de sistema e programas instalados para todos os usuários não foi
testado com um clique, só o modo elevado chamado direto. (O resto da tela
Limpeza veio na etapa 5.)

## Etapa 5 da migração: o resto da tela Limpeza

Com isso a tela Limpeza inteira roda em Rust, sem nenhum "não disponível":

| Parte da tela                    | Electron                                           | Tauri                                                           |
| -------------------------------- | -------------------------------------------------- | --------------------------------------------------------------- |
| Limpar temporários               | PowerShell (linha de comando vinda da tela)        | Rust (`%TEMP%` e `%WINDIR%\Temp`, arquivo em uso fica)          |
| Limpar Prefetch (administrador)  | PowerShell elevado                                 | O próprio exe como administrador (`--elevated-tool=prefetch`)   |
| Limpar cache do Windows (ícones) | PowerShell: fecha o Explorer, apaga `*.db`, reabre | O mesmo, em Rust                                                |
| Abrir Limpeza de Disco e outras  | `cmd.exe start …`                                  | `ShellExecuteEx`, só ferramentas do Windows da lista            |
| Arquivos esquecidos              | Node (Downloads e Área de Trabalho)                | Rust, mesmas regras (instalador > 14 dias, downloads antigos)   |
| Otimizar memória                 | PowerShell compilando C# na hora                   | `EmptyWorkingSet` direto (+ lista de espera como administrador) |

- **A tela não manda mais comando para rodar.** No Electron, o catálogo
  (`src/lib/wincare/tools.ts`) envia a linha de comando inteira e o processo
  principal a roda no `cmd.exe`. Aqui a linha só identifica a ferramenta: ela é
  comparada com o texto exato do `tools.ts` (embutido no exe na compilação, e
  um teste falha se as duas pontas se desencontrarem) e a ferramenta roda em
  Rust. Linha fora do catálogo responde "não disponível". "Abrir" só aceita as
  ferramentas do Windows do catálogo, `ms-settings:` e `windowsdefender://`.
- **Administrador por id fixo:** o modo elevado recebe só o nome da ferramenta
  (`temp`, `prefetch`, `icon-cache`), nada de linha de comando.
- Deve valer também para outras telas: os botões que abrem Configurações do
  Windows, Windows Update, Segurança do Windows e Gerenciador de Dispositivos
  (Sistema, Programas, Configurações) usam o mesmo caminho. Testado só a regra
  de quais endereços abrem, não o clique em cada botão.
- Exe de 11,6 MB (era 11,5 MB).

**Teste de ponta a ponta** (`test-etapa5.cjs`; só mexe num arquivo de teste
criado em Downloads e em pastas de teste):

```powershell
node tauri-poc/test-etapa5.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                        | O que confere                                                                          | Resultado |
| ------------------------------ | -------------------------------------------------------------------------------------- | --------- |
| Comando fora do catálogo       | `run("del /s /q …")` é recusado sem rodar nada                                         | passou    |
| Prefetch sem administrador     | responde "permissão negada" em vez de "limpo" (o Windows nem deixa listar)             | passou    |
| Otimizar memória               | 342 processos esvaziados, ~2,6 GB a menos em uso logo depois                           | passou    |
| Arquivos esquecidos            | instalador de teste com 60 dias aparece e vai para a Lixeira; ids inventados recusados | passou    |
| Ferramentas como administrador | temporários e Prefetch (pastas de teste) apagados; ferramenta fora da lista recusada   | passou    |

Também conferido na tela: Otimizar memória, Navegadores e aplicativos,
Arquivos esquecidos (34 instaladores, 3,2 GB) e os cartões das ferramentas.

Não testado de verdade: "Limpar cache do Windows" (reinicia o Explorer do
usuário) e o pedido de administrador (UAC) com um clique; o modo elevado foi
chamado direto. Como na etapa 4, nada disso entra no Histórico ainda.

## Etapa 6 da migração: tela Disco

A tela Disco inteira roda em Rust, sem PowerShell e sem worker do Node:

| Parte da tela                      | Electron                                   | Tauri                                                       |
| ---------------------------------- | ------------------------------------------ | ----------------------------------------------------------- |
| Analisar unidade ou pasta (mapa)   | Node num worker, uma pasta por vez         | Rust, 8 pastas lidas ao mesmo tempo                         |
| Busca, Lixeira, "mostrar na pasta" | Node                                       | Rust, mesmos ids ("s…-d…", "s…-f…") e mesmas regras         |
| Dono do arquivo                    | PowerShell (`Get-Acl`)                     | API do Windows (`GetNamedSecurityInfo`)                     |
| Duplicados                         | Node (SHA-1 do começo/fim, depois inteiro) | Rust, mesmo método (SHA-256)                                |
| Fotos parecidas                    | Miniatura do Chromium + dHash              | Miniatura do próprio Windows + o mesmo dHash, 4 threads     |
| Análises salvas e comparação       | JSON em `disk-snapshots`                   | O mesmo formato de arquivo                                  |
| O que ocupa a unidade              | Node num worker                            | Rust, várias threads                                        |
| Saúde dos discos                   | PowerShell (`Get-PhysicalDisk`)            | WMI direto; "Ver detalhes" abre este exe como administrador |
| Pastas que ocupam espaço / limpar  | PowerShell                                 | Rust; só temporários, cache de internet e Lixeira           |

- A pasta de "Analisar pasta" vem da janela "Selecionar pasta" do Windows,
  aberta pelo processo do app. A tela continua mandando só ids e escolhas de
  lista.
- **Corrigido junto:** a letra das unidades chega do WMI como texto e o código
  da etapa 2 esperava número. Por isso o alerta de saúde do disco na bandeja
  saía sem "C:", "D:". Agora as letras aparecem, e os cartões de cada unidade
  mostram o modelo do disco e o status SMART do Windows, como no Electron (antes
  mostravam o nome do volume e "SMART sem informação").
- Exe de 12,5 MB (era 12,2 MB).

**Tempos** neste PC (unidade C: com 2,2 milhões de arquivos, 398 mil pastas e
805 GB), com o cache do disco já quente:

| Medida                           | 1 thread (1ª versão) | Versão final |
| -------------------------------- | -------------------- | ------------ |
| Analisar a unidade C: inteira    | 61 s                 | 30–36 s      |
| O que ocupa a unidade (9 pastas) | 9,9 s                | 3–13 s       |
| Pastas que ocupam espaço         | 14,6 s               | 6,4–6,8 s    |
| Saúde dos discos (sem detalhes)  | –                    | 0,06–0,4 s   |

A primeira análise com o cache frio levou 211 s (uma thread). A do Electron não
foi medida nesta etapa.

**Teste de ponta a ponta** (`test-etapa6.cjs`). Só apaga o que ele mesmo cria:
uma pasta de teste em Downloads, que a variável `WINCARE_TEST_PICK_FOLDER`
entrega no lugar da janela "Selecionar pasta". Essa variável só vale para quem
abre o exe; a tela não tem como usá-la.

```powershell
node tauri-poc/test-etapa6.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                  | O que confere                                                                                    | Resultado |
| ------------------------ | ------------------------------------------------------------------------------------------------ | --------- |
| Analisar pasta           | 7 arquivos, árvore com subpastas, caminho de volta ("breadcrumb")                                | passou    |
| Busca e dono             | 3 imagens achadas; dono de cada arquivo no formato `PC\usuário`                                  | passou    |
| Duplicados               | só as duas cópias idênticas; o arquivo do mesmo tamanho e conteúdo diferente fica de fora        | passou    |
| Fotos parecidas          | a foto e a cópia editada juntas; a foto diferente fica de fora; miniatura em PNG                 | passou    |
| Análises salvas          | salvar, listar, comparar com a atual, apagar; id com `..\` recusado                              | passou    |
| Lixeira                  | a cópia vai para a Lixeira e o mapa desconta 2 MB; ids inventados, de pasta e caminhos recusados | passou    |
| Saúde dos discos         | 3 discos com tipo, barramento, status e letras                                                   | passou    |
| Pastas que ocupam espaço | 7 itens medidos; "Downloads" não pode ser limpo pela tela                                        | passou    |
| O que ocupa a unidade    | 9 categorias e "Outros" calculado                                                                | passou    |
| Unidade inteira          | cancelar funciona; a análise completa termina; unidade inválida recusada                         | passou    |

Também conferido na tela: a tela Disco abre sem nenhum "não disponível" e sem
erro no console, com as categorias da unidade, saúde e modelo de cada disco.

Não testado de verdade: "Ver detalhes" da saúde (pede administrador pelo UAC),
o botão "Liberar" da Lixeira e limpar os temporários pela tela (apagariam
arquivos reais), a janela "Selecionar pasta" com clique e o mapa (treemap)
clicado na tela. Exportar tabela (Excel/PDF) continua para depois. Como nas
etapas 4 e 5, nada disso entra no Histórico ainda.

## Etapa 7 da migração: tela Reparo

A tela Reparo roda em Rust (`src/repair.rs`), sem `cmd.exe`, sem arquivo
`.cmd` e sem PowerShell:

| Parte da tela                            | Electron                                                  | Tauri                                                                      |
| ---------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------------------------- |
| SFC, DISM (3 modos), CHKDSK (2 modos)    | `cmd.exe /c <linha que veio da tela>`                     | O programa do System32 com argumentos fixos; a tela só identifica qual é   |
| Limpar cache do Windows Update           | `net stop` + `rd /s /q` + `net start` numa linha de `cmd` | `net.exe` para os serviços e Rust apaga as duas pastas                     |
| Como administrador                       | `.cmd` temporário aberto pelo PowerShell (`-Verb RunAs`)  | Este exe abre a si mesmo pelo UAC só para a ferramenta (`--elevated-tool`) |
| Saída ao vivo                            | Lê os arquivos de saída do `.cmd` a cada passo            | Sem administrador: lê a saída do programa; com: lê o log que o exe grava   |
| Ponto de restauração                     | PowerShell (`Checkpoint-Computer`)                        | API do Windows (`SRSetRestorePoint`) e WMI para conferir                   |
| Reabrir como administrador               | `.cmd` + `.vbs` temporários                               | Abre este exe pelo UAC e fecha o atual                                     |
| Status SMART e espaço livre (tela Disco) | PowerShell (`Get-CimInstance`)                            | WMI e API do Windows                                                       |
| Otimizar unidades (tela Disco)           | `cmd.exe /c defrag …`                                     | `defrag.exe` com argumentos fixos                                          |

- **Saída ao vivo:** cada linha vai para a tela num evento (`runData`) com o id
  do pedido, como o `wincare:data` do Electron. Linhas de andamento que se
  reescrevem no mesmo lugar ("Verificação 45% concluída") viram no máximo uma
  linha a cada 3 s. Limite de 300 linhas, como no Electron.
- **Acentos:** o SFC escreve em UTF-16, o DISM e o defrag na página OEM (850) e
  o CHKDSK na ANSI (1252). O Electron lia tudo como Latin-1, então o DISM saía
  com acentos trocados. Agora cada programa é lido na sua página.
- **Tempo limite:** 30 minutos para os reparos, como no Electron.
- **Ponto de restauração:** mesmas regras do Electron. O Windows só deixa criar
  um a cada 24 h e ignora os outros sem erro, então o app compara o ponto mais
  recente antes e depois e aceita um de menos de 24 h ("recent"). A descrição
  passa pelo mesmo filtro (letras, números e pontuação simples, 48 letras).
- **Cache do Windows Update:** também para o `cryptsvc`, que segura a pasta
  `catroot2`. No Electron o `rd` dessa pasta podia falhar com ele ligado.
- **CHKDSK com correção:** o C: está em uso, então o CHKDSK pergunta se agenda
  para a próxima reinicialização. O app responde "S" (ou "Y", "O", "J",
  conforme o idioma do Windows).
- Exe de 12,6 MB (era 12,5 MB).

**Teste de ponta a ponta** (`test-etapa7.cjs`). Não roda nenhum reparo que
mude o Windows e não pede administrador:

```powershell
node tauri-poc/test-etapa7.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário           | O que confere                                                              | Resultado |
| ----------------- | -------------------------------------------------------------------------- | --------- |
| Tela Reparo       | as ferramentas aparecem, sem "não disponível"                              | passou    |
| CHKDSK pelo botão | roda e a saída aparece na tela (sem administrador: "Acesso negado…")       | passou    |
| Saída ao vivo     | 4 linhas pelo evento antes da resposta final; o resultado é a última linha | passou    |
| Acentos           | "você não tem privilégios" certo (antes saía "vocÛ nÒo")                   | passou    |
| Tela Disco        | status SMART dos 3 discos e espaço livre das 4 unidades                    | passou    |
| Fora do catálogo  | `sfc /scannow & del …` e `chkdsk C: /r` recusados, nada roda               | passou    |
| Ponte             | `createRestorePoint` e `restartAsAdmin` existem                            | passou    |

Os testes do Rust (51) também cobrem: UTF-16 cortado no meio de um caractere,
UTF-8 cortado, as duas páginas de código, linhas de andamento, ler o log do
processo administrador enquanto ele escreve (inclusive a última linha sem
quebra) e datas do WMI.

Não testado de verdade: tudo que pede administrador (SFC, DISM, CHKDSK com
correção, cache do Windows Update, ponto de restauração e "Reabrir como
administrador"), porque o UAC precisa de um clique na tela. Como nas etapas
anteriores, nada disso entra no Histórico ainda.

## Etapa 8 da migração: Histórico e Agendamento

Histórico, Agendamento e resumo semanal rodam em Rust (`src/history.rs` e
`src/scheduler.rs`):

| Parte                    | Electron                                      | Tauri                                                        |
| ------------------------ | --------------------------------------------- | ------------------------------------------------------------ |
| Histórico de manutenção  | `maintenance-history.json` (Node)             | O mesmo arquivo e formato, com os mesmos limites             |
| Saúde por dia            | Média a cada 5 min, gravada a cada 10 min     | Igual; também grava ao fechar o app                          |
| Ações que entram         | Reconhecidas pela linha de comando executada  | Pelo id da ferramenta do catálogo                            |
| Agendar, listar, remover | PowerShell (`Get-ScheduledTask`) e `schtasks` | API do Agendador de Tarefas (COM), com o mesmo XML da tarefa |
| Rotina sem janela        | Electron com `--wincare-job=<rotina>`         | Este exe com `--wincare-job=<rotina>`, sem abrir janela      |
| Verificação completa     | `cmd.exe` para SFC, DISM e CHKDSK             | Os mesmos programas com argumentos fixos (`repair.rs`)       |
| Resumo semanal           | Na segunda a partir das 9 h, pela bandeja     | Igual, pelo monitor da bandeja (confere a cada 30 min)       |

- **O que entra no Histórico:** reparos e verificações (SFC, DISM, CHKDSK, cache
  do Windows Update, otimizar unidades), temporários, Prefetch, cache de
  ícones, memória, navegadores e apps, desinstalar, sobras, inicialização,
  pastas da tela Disco, arquivos para a Lixeira, ponto de restauração e as
  rotinas agendadas. Consultas (status SMART, espaço livre) não entram. UAC
  recusado também não: nada foi feito.
- A tela recebe o aviso `historyChanged` e atualiza sozinha.
- **Nomes das tarefas:** `WinCare-Limpeza` e `WinCare-Verificacao`, os mesmos
  do Electron (`WinCare-Dev-…` no exe de teste).
- A verificação completa roda com privilégio máximo: agendar ou remover abre
  este exe como administrador só para isso (`--elevated-tool=schedule-…`). A
  configuração chega como valores já validados, nunca texto livre.
- A rotina agendada grava no mesmo `maintenance-history.json` do app e em
  `schedule-history.json` (as 40 últimas), e avisa por notificação.
- **Corrigido junto:** a saída ao vivo da etapa 7 tinha uma quebra de linha
  literal no meio do código; agora é `\n` (o resultado era o mesmo).
- Exe de 12,8 MB (era 12,6 MB).

**Teste de ponta a ponta** (`test-etapa8.cjs`). Usa uma pasta de dados própria
(`WINCARE_DATA_DIR`) e apaga só o que ele mesmo cria. Agenda a limpeza de
verdade e a remove no fim. As rotinas rodam em modo de teste
(`WINCARE_JOB_DRY_RUN=1`: só contam, não apagam nem reparam).

```powershell
node tauri-poc/test-etapa8.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                | O que confere                                                                       | Resultado |
| ---------------------- | ----------------------------------------------------------------------------------- | --------- |
| Rotinas antigas        | `schedule-history.json` entra no histórico na primeira leitura                      | passou    |
| Saúde                  | a média de hoje é gravada ao abrir o app                                            | passou    |
| Tela Histórico         | mostra os eventos, sem "não disponível"                                             | passou    |
| Ação registrada        | CHKDSK entra com o resultado real; a tela recebe `historyChanged`; status SMART não | passou    |
| Apagar                 | o histórico fica vazio                                                              | passou    |
| Agendar a limpeza      | tarefa no Agendador: quarta às 03:15, exe certo; configuração guardada              | passou    |
| Rotina desconhecida    | agendar, rodar e remover recusados                                                  | passou    |
| Remover                | a tarefa sai do Agendador                                                           | passou    |
| Limpeza sem janela     | grava a execução, com o passo dos instaladores esquecidos                           | passou    |
| Verificação sem janela | modo de teste: 5 passos, nenhum comando; nada entra no histórico                    | passou    |

Os testes do Rust (60) também cobrem: validação dos eventos e da saúde, limite
de 512 KB, rotinas antigas, quais ferramentas entram, resumo semanal e quando
mandar, configuração só da lista, XML da tarefa, próximo horário (inclusive
virada de ano) e datas do Agendador.

Não testado de verdade: agendar a verificação completa (pede administrador),
"Rodar agora" (rodaria a limpeza de verdade), a notificação da rotina e a do
resumo semanal (só na segunda de manhã). Exportar o histórico (CSV/JSON) fica
para a etapa 12.

## Etapa 9 da migração: atualizar programas (winget)

A lista de atualizações e a fila da tela Programas rodam em Rust
(`src/winget.rs`):

| Parte             | Electron                                         | Tauri                                                |
| ----------------- | ------------------------------------------------ | ---------------------------------------------------- |
| Listar            | `winget upgrade` por `execFile`, sem shell       | O mesmo comando, sem shell e sem janela              |
| Ler a tabela      | Colunas pela posição, com a largura na tela      | Igual (chinês e emojis ocupam 2 colunas, acentos 0)  |
| Fila              | No processo principal, um programa por vez       | Numa thread, um por vez; continua ao trocar de tela  |
| Ignorados         | `program-updates-ignored.json`                   | O mesmo arquivo e formato (só esta versão, ou todas) |
| Mensagens de erro | Tabela de códigos do winget (programa aberto…)   | A mesma tabela e os mesmos textos                    |
| Fim do lote       | Resumo na tela ou notificação, se fora da frente | Igual, e cada programa entra no Histórico            |

- **Só ids da última lista:** a tela manda só o id. Um id que não veio do
  winget (ou que parece argumento, como `--force`) volta em `rejected`. Os
  argumentos do `winget upgrade --id <id> --exact --silent …` são fixos.
- Com a fila rodando, "Procurar" devolve a última lista em vez de rodar outro
  winget ao mesmo tempo.
- Cancelar tira os que ainda esperam; o instalador em andamento sempre termina
  (parar no meio pode deixar o programa quebrado).
- Só para teste: `WINCARE_TEST_WINGET` troca o winget por outro programa. Quem
  define é quem abre o exe; a tela não tem como mudar.
- Exe de 12,8 MB (12.838.400 bytes, era 12.756.480).

**Teste de ponta a ponta** (`test-etapa9.cjs`). Não atualiza nenhum programa de
verdade: o winget real só lista; a fila usa um winget falso (um `.cmd` que sai
com os códigos de "atualizado", "programa aberto" e "reinicie o PC"). Usa uma
pasta de dados própria e apaga só o que ele mesmo cria.

```powershell
node tauri-poc/test-etapa9.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                 | O que confere                                                          | Resultado |
| ----------------------- | ---------------------------------------------------------------------- | --------- |
| Lista do winget real    | 42 programas com versão nova, ids válidos, em 2,5 s                    | passou    |
| Ignorar e voltar        | some da lista, vai para o arquivo; volta ao restaurar                  | passou    |
| Tela Programas          | mostra as atualizações, sem "não disponível"                           | passou    |
| Ids fora da lista       | `--force`, `x & calc` e um id inventado recusados; ignorar também      | passou    |
| Fila com winget falso   | um por vez, sem repetir; avisos `programUpdateQueue` para a tela       | passou    |
| Resultado de cada um    | atualizado; "O programa está aberto…"; atualizado pedindo reiniciar    | passou    |
| Resumo e Histórico      | "2 atualizados, 1 falhou"; 3 eventos no Histórico                      | passou    |
| Atualizado sai da lista | pedir de novo o mesmo programa é recusado                              | passou    |
| Fila andando            | a lista não roda outro winget; cancelar não para o que está instalando | passou    |

Os testes do Rust (63) também cobrem: leitura da tabela (spinner, chinês,
acento combinado, id cortado com "…", rodapé), ids, códigos do winget, resumo
do lote e o evento do Histórico. O teste da etapa 7 passou de novo (11/11).

Não testado de verdade: atualizar um programa com o winget real (instalaria de
verdade) e a notificação do fim do lote com a janela fora da frente.

## Etapa 10 da migração: telas Sistema e Redes

As duas telas rodam em Rust (`src/system.rs` e `src/network.rs`), sem
PowerShell:

| Parte                      | Electron                                                      | Tauri                                                      |
| -------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------- |
| Proteção                   | PowerShell (`Get-MpComputerStatus` e outros)                  | WMI (Defender, firewall, Central de Segurança) e registro  |
| Dispositivos com problema  | PowerShell (`Win32_PnPEntity`)                                | WMI; mesmos 38 códigos e textos (gerados do `devices.cjs`) |
| Extensões dos navegadores  | Lê os perfis do Chrome, Edge, Brave, Vivaldi, Opera e Firefox | Igual                                                      |
| Bateria                    | `powercfg /batteryreport /xml`                                | Igual; o XML é lido em Rust                                |
| Adaptador e velocidade     | PowerShell (`Get-NetAdapter`) e `netstat -e`                  | API do Windows (`GetIfTable2`), a cada leitura             |
| Teste de velocidade        | Cloudflare: 25 MB para baixo, 8 MB para cima                  | Igual                                                      |
| Ping, DNS, ipconfig, netsh | `cmd.exe` com a linha do catálogo                             | O programa com argumentos fixos, saída ao vivo             |
| Desligar em X minutos      | `cmd.exe` (`shutdown /s /t …`)                                | `shutdown.exe` com argumentos fixos                        |

- Os atalhos (Serviços, Regedit, Gerenciador de Dispositivos…) já abriam desde
  a etapa 5.
- Limpar DNS, renovar IP, reset do Winsock e do TCP/IP entram no Histórico,
  como no Electron. Consultas (ping, DNS, ipconfig) não entram.
- "Velocidade da conexão" do catálogo baixa 1 MB da Cloudflare, sem
  PowerShell.
- **Achado:** neste Windows (build 26300), `ipconfig /flushdns` pede
  administrador. O catálogo não marca essa ferramenta como de administrador,
  então ela falha igual no Electron. O Histórico guarda a falha.
- Bluetooth fica para a etapa 12 (só o mini painel da bandeja usa).
- Exe de 13,0 MB (12.985.344 bytes, era 12.838.400).

**Teste de ponta a ponta** (`test-etapa10.cjs`). Só lê o estado do PC e roda
as consultas. Não renova o IP, não reseta o Winsock/TCP-IP e não agenda
desligamento. O teste de velocidade baixa 25 MB e envia 8 MB (como o botão da
tela), sem gravar nada.

```powershell
node tauri-poc/test-etapa10.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                   | O que confere                                                              | Resultado |
| ------------------------- | -------------------------------------------------------------------------- | --------- |
| Firewall e Defender       | iguais ao PowerShell (3 perfis ligados, proteção em tempo real)            | passou    |
| UAC e SmartScreen         | lidos do registro                                                          | passou    |
| Dispositivos com problema | mesma contagem do `Win32_PnPEntity` (0 neste PC), com motivo e o que fazer | passou    |
| Extensões                 | 16 extensões; as mesmas, com os mesmos níveis, do código do Electron       | passou    |
| Bateria                   | PC sem bateria, como o `Win32_Battery`                                     | passou    |
| Adaptador                 | nome, IP e velocidade do link iguais ao `Get-NetAdapter`                   | passou    |
| Velocidade agora          | a primeira leitura não tem taxa; a segunda tem                             | passou    |
| Teste de velocidade       | cerca de 80 Mbps para baixo, 30 Mbps para cima, 112 ms                     | passou    |
| Ping, DNS, ipconfig       | saída ao vivo, linha por linha, com acentos certos                         | passou    |
| Velocidade do catálogo    | "Download: 13,9 Mbps em 0,6s"                                              | passou    |
| Cancelar desligamento     | sem desligamento agendado, mostra o erro do Windows (1116)                 | passou    |
| Histórico                 | limpar DNS entra com o resultado real; ping não entra                      | passou    |
| Linha fora do catálogo    | `ping … & calc` não roda                                                   | passou    |
| Telas Sistema e Redes     | carregam, sem "não disponível"; Redes mostra o adaptador                   | passou    |

Os testes do Rust (69) também cobrem: relatório da bateria (capacidade por
mês desde a troca, autonomia, tempo na tomada), planos de energia,
dispositivos (desconectados, código 45, sem nome), níveis das extensões, SSID
do Wi‑Fi, velocidade do link e o catálogo com programa fixo.

Não testado de verdade: notebook com bateria (este PC não tem), Wi‑Fi (este PC
usa cabo), renovar IP, reset do Winsock/TCP-IP (pedem administrador e
reiniciar) e desligar em X minutos.

## Etapa 11 da migração: Inteligência ("PC lento") e encerrar processos

Tudo em Rust (`src/slow.rs`, `src/processes.rs` e os perfis de energia em
`src/system.rs`), sem PowerShell:

| Parte                        | Electron                                                | Tauri                                                           |
| ---------------------------- | ------------------------------------------------------- | --------------------------------------------------------------- |
| "Por que meu PC está lento?" | PowerShell: processos e contadores, 5 amostras de 2,5 s | sysinfo (processos) e WMI (disco, memória, velocidade), igual   |
| Causas e textos              | `slow-check.cjs`                                        | Mesmas regras, pontos e textos; os 4 testes do Electron em Rust |
| Nome do programa             | Descrição do arquivo (PowerShell)                       | Descrição do arquivo (API de versão do Windows)                 |
| Encerrar tarefa (causa)      | `process.kill` em cada PID da medição                   | `TerminateProcess`, conferindo o nome de cada PID antes         |
| Encerrar processo (lista)    | Só PIDs da última lista; protege os do Windows          | Igual (mesma lista de 33 protegidos)                            |
| "Tem janela"                 | `MainWindowTitle` do PowerShell                         | `EnumWindows` (janela visível, sem dona e com título)           |
| Perfis (Jogos, Bateria…)     | `powercfg /setactive`                                   | Igual; a tela manda só o id do perfil                           |

- O WinCare e a janela dele (WebView2) não entram na medição; o WmiPrvSE das
  consultas sai do total do processador, como no Electron.
- Uma medição por vez: um segundo pedido espera a que está rodando.
- "Alto desempenho" que não existe no PC: cria a cópia com o mesmo GUID
  (`-duplicatescheme guid guid`) e ativa.
- A temperatura do processador vem da última leitura do monitor (até 2 min).
  A da placa de vídeo fica para a etapa 12.
- Exe de 13,1 MB (13.102.592 bytes, era 12.985.344).

**Teste de ponta a ponta** (`test-etapa11.cjs`). Não fecha nenhum programa
seu: abre duas cópias do Node com nome próprio que só ocupam o processador e
encerra essas. O perfil de energia só é "trocado" para o que já está ativo.

```powershell
node tauri-poc/test-etapa11.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                            | O que confere                                               | Resultado |
| ---------------------------------- | ----------------------------------------------------------- | --------- |
| Planos de energia                  | os mesmos 3 do `powercfg /list`, com o ativo                | passou    |
| Ativar o perfil ativo              | Equilibrado continua ativo                                  | passou    |
| Perfil desconhecido                | recusado, nada muda                                         | passou    |
| Lista de processos                 | o de teste aparece, pode encerrar, sem janela; 6 com janela | passou    |
| Protegidos                         | svchost, explorer, dwm, csrss e o WinCare não podem         | passou    |
| PID fora da lista                  | recusado ("Atualize e tente de novo")                       | passou    |
| Encerrar processo                  | o de teste fecha                                            | passou    |
| Medição do PC lento                | 17 s; processador, memória e disco (C:) medidos             | passou    |
| Programa pesado                    | "Node.js JavaScript Runtime está usando 25% do processador" | passou    |
| O próprio WinCare                  | não vira causa (nem WebView2, nem WmiPrvSE)                 | passou    |
| Encerrar só o medido               | svchost e um nome qualquer recusados                        | passou    |
| Encerrar tarefa da causa           | o de teste fecha; de novo, pede para medir outra vez        | passou    |
| Telas Inteligência e Monitoramento | carregam, sem "não disponível"                              | passou    |

Os testes do Rust (74) cobrem também: PC lento (8 causas na ordem do
Electron, "Google Chrome está usando 6,1 GB de memória", "Disco C: ocupado 90%
do tempo"), PC tranquilo sem causa, PID reaproveitado, disco "100%" sem dado,
processador quente e lento, disco quase cheio e os nomes protegidos.

**Achado:** nas três rodadas o disco C: apareceu ocupado 96–100% do tempo, e a
causa "disco" entrou na lista. Não investiguei o que ocupa o disco; a regra é a
mesma do Electron.

Não testado de verdade: trocar de perfil de energia (o teste não muda o plano
ativo) e encerrar um programa que roda como administrador.

## Etapa 12 da migração: detalhes

O resto das funções da ponte, em Rust:

| Parte                                           | Electron                                               | Tauri                                                              |
| ----------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| Exportar tabela                                 | CSV, Excel, PDF, HTML e texto; "Salvar como"           | Igual; o PDF é impresso por um WebView2 escondido                  |
| Salvar texto (relatório, histórico em CSV/JSON) | "Salvar como" e grava                                  | Igual                                                              |
| Atalhos (Menu Iniciar, Área de Trabalho)        | `shell.writeShortcutLink`                              | API do Windows (IShellLink), com o AppUserModelID do app           |
| Tempo de inicialização                          | PowerShell (`Get-WinEvent`)                            | API do log de eventos; mesmas regras de boot, login e programas    |
| Bluetooth (mini painel)                         | PowerShell (`Get-PnpDevice`)                           | API de dispositivos do Windows (SetupAPI), mesmas regras           |
| Temperatura da placa de vídeo                   | `nvidia-smi` ou ADL da AMD por um script do PowerShell | `nvidia-smi` ou a ADL chamada direto                               |
| Mini painel da bandeja                          | Janela sem moldura com a rota `#/painel`               | Igual: clique abre, duplo clique abre o app, some ao perder o foco |
| Zoom e Alt+número                               | Processo principal (teclas antes da página)            | A ponte, com as mesmas regras de teclas                            |
| Limpar histórico local                          | Apaga o armazenamento da página                        | Igual                                                              |

- **Atalhos:** "WinCare.lnk", o mesmo do Electron ("WinCare (Dev).lnk" no exe
  de teste). O app não cria atalho sozinho ao abrir; só quando o usuário liga
  em Configurações (os que já existem passam a abrir este exe). Só apaga atalho com o
  identificador do próprio app.
- **Memória da placa de vídeo:** o total vem do registro do driver. O Electron
  não mostrava o total em placas AMD; aqui mostra (12 GB neste PC).
- A temperatura da placa de vídeo também entra nos alertas e no "PC lento",
  como no Electron.
- O Excel é um ZIP sem compressão: o Office abre igual e não precisa de mais
  uma biblioteca. O conteúdo (XML) é o mesmo do Electron.
- O mini painel sai da memória depois de 10 min escondido, como no Electron.
- Ficam sem função, porque a interface não usa: `getLogPath`, `storageIntel` e
  `onShowShortcuts` (vem do menu do Electron; F1 e "?" já abrem a ajuda).
- Exe de 13,3 MB (13.257.728 bytes, era 13.102.592).

**Teste de ponta a ponta** (`test-etapa12.cjs`). Compara com o código do
próprio Electron (`exporter.cjs`, `boot-times.cjs`) e com o PowerShell.
Arquivos e atalhos vão para pastas temporárias do teste, apagadas no fim. O
painel abre sozinho (`WINCARE_TEST_OPEN_PANEL`), sem clicar na bandeja.

```powershell
node tauri-poc/test-etapa12.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                      | O que confere                                                     | Resultado |
| ---------------------------- | ----------------------------------------------------------------- | --------- |
| Exportar CSV                 | igual ao do Electron, byte a byte                                 | passou    |
| Exportar Excel               | as 6 partes com o mesmo XML do Electron                           | passou    |
| Exportar texto, HTML e PDF   | título, data, células escapadas; PDF de 34 KB                     | passou    |
| Salvar texto                 | grava o conteúdo pedido                                           | passou    |
| Atalhos                      | criados apontando para o exe; removidos; o de outro programa fica | passou    |
| Tempo de inicialização       | 20 boots iguais aos do Electron com os mesmos eventos             | passou    |
| Bluetooth                    | PC sem Bluetooth, como o `Get-PnpDevice`                          | passou    |
| Placa de vídeo               | 36 °C (Electron: 36 °C); 1,8 de 12 GB em uso                      | passou    |
| Ctrl +, −, 0 e roda do mouse | viram comandos de zoom; Ctrl+Alt (AltGr) não                      | passou    |
| Zoom da janela               | 100% → 125% e volta                                               | passou    |
| Alt+2                        | abre o Monitoramento                                              | passou    |
| Limpar histórico local       | apaga o armazenamento da página                                   | passou    |
| Mini painel                  | 392 px; com o detalhe aberto, 798 px; Esc esconde                 | passou    |
| Abrir o app pelo painel      | o app abre na tela pedida (Disco)                                 | passou    |

Os testes do Rust (82) cobrem também: pareamento dos boots e a comparação
antes/depois, aparelhos Bluetooth repetidos, saída do `nvidia-smi`, CRC e ZIP
do Excel, nomes de arquivo e criar/ler/apagar atalho.

**Achado:** o teste "Limpar histórico local" apaga de verdade o armazenamento
da página, que fica no perfil do WebView2 do app (o mesmo fora do teste).
Agora o teste guarda tudo antes e devolve depois.

Não testado de verdade: clicar no ícone da bandeja (o teste abre o painel por
variável de ambiente), Bluetooth com aparelhos, placa NVIDIA, e a janela "Salvar
como" (o teste usa uma pasta fixa).

## Empacotamento: o release só com o Tauri

O workflow de release (`.github/workflows/release.yml`) gera só o WinCare em
Tauri (o Electron não é mais empacotado):

1. `npm run wincare:build` compila a interface em `dist/`; o exe leva essa
   pasta dentro dele.
2. `cargo build --release --locked` em `tauri-poc/src-tauri`, com cache do
   Cargo (`actions/cache`).
3. `node scripts/package-tauri.cjs` gera, assinados com os secrets de antes
   (se existirem):
   - `tauri-release/WinCare-Windows-x64.exe`: o app, o arquivo que o
     atualizador do WinCare baixa;
   - `tauri-release/WinCare-Windows-x64.zip`: o mesmo exe como `WinCare.exe`
     dentro de um ZIP, o arquivo que o atualizador do WinCare em Electron
     baixa. Assim quem ainda usa o Electron passa para o Tauri pelo botão
     Atualizar.
4. Os dois vão como artefato e, nas tags `v*`, como arquivos do release.

**Versão:** o atualizador compara a versão do exe com a tag. Se o
`Cargo.toml` ficasse para trás, o app ofereceria a mesma atualização para
sempre. Por isso o script falha quando o `Cargo.toml` não está na versão do
`package.json` ou, no release, na da tag. Ao lançar uma versão, suba as duas.

```powershell
npm run wincare:build
cd tauri-poc/src-tauri; cargo build --release --locked; cd ../..
node scripts/package-tauri.cjs
```

Conferido aqui: o script para com "a tag pede 1.3.1 e o Cargo.toml está em
1.3.0" e, com a versão certa, gera o exe de 12,6 MB. Esse exe, aberto fora de
`target
elease`, abre a tela inicial, informa a versão 1.3.0 e acha o
release mais novo no GitHub (ainda sem o exe do Tauri, então sem atualização
automática até o próximo release). Testes do Node:
`electron/tests/package-tauri.test.cjs` (versões, o nome do exe igual ao do
`updater.rs` e o do ZIP igual ao do atualizador do Electron).

O workflow só roda no GitHub: o primeiro release com tag é que confirma o
passo do Rust no runner. A tag precisa ser feita de uma branch com a pasta
`tauri-poc` (hoje `poc/tauri` e `development`; ainda não a `main`).

## Testes do Rust no CI

Novo workflow `.github/workflows/tauri.yml`, no Windows, a cada push na
`poc/tauri`, `main` ou `development` (e nos PRs para `main` e `development`)
que mexa no Tauri, nos scripts do pacote ou no `package.json`:

1. Compila a interface (`npm run wincare:build`), que vai dentro do exe.
2. `cargo fmt --check`.
3. `cargo clippy --release --locked --all-targets -- -D warnings`: qualquer
   aviso, inclusive nos testes, reprova.
4. `cargo test --release --locked` (os 82 testes).
5. `cargo build --release --locked` e `node scripts/package-tauri.cjs`, que
   confere a versão do `Cargo.toml` e o nome do arquivo.

O clippy nos testes achou dois avisos, já corrigidos: um `assert_eq!(…, true)`
em `alerts.rs` e o módulo de testes no meio de `winshell.rs` (foi para o fim).

Conferido aqui com os mesmos comandos: formatação ok, clippy sem avisos, 82
testes passando, exe gerado e pacote ok. No GitHub ele só roda depois do push.

## Cópia única e arquivo de log

As duas coisas que o processo principal do Electron fazia sozinho e faltavam:

- **Cópia única** (`src/single.rs`): abrir o WinCare de novo (atalho, exe)
  mostra a janela da cópia que já está aberta, como o
  `requestSingleInstanceLock` do Electron. Antes, cada abertura criava outro
  ícone na bandeja e outro monitor (alertas em dobro). Usa uma trava e um aviso
  do Windows com nome, por pasta de dados (a trava do Electron também é por
  pasta). As rotinas do Agendador, o atualizador e as ferramentas de
  administrador não passam por ela, como no Electron.
- **Log** (`src/log.rs`): `<dados>\logs\wincare.log`, no formato do Electron
  (`[data] [NÍVEL] [parte] mensagem`). Registra a abertura, falhas do
  atualizador (verificação, download, atualização desfeita), ao salvar as
  preferências, ao exportar, ao pedir administrador, pânicos do Rust e os
  erros e avisos da interface (`console.error`/`console.warn`, erros e
  promessas rejeitadas). Diferente do Electron, o arquivo não cresce sem fim
  (passando de 1 MB vira `wincare.old.log`) e a interface manda no máximo 30
  linhas por minuto, de até 500 letras.

**Achado:** o teste de idioma do Rust troca o idioma do app para inglês, e os
outros testes rodam em paralelo: às vezes o "PC lento" lia o texto em inglês e
falhava (1 em cada 6 rodadas). Nos testes, agora cada teste tem o seu idioma;
12 rodadas seguidas sem falha.

**Teste** (`test-instancia.cjs`):

```powershell
node tauri-poc/test-instancia.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                         | O que confere                                         | Resultado |
| ------------------------------- | ----------------------------------------------------- | --------- |
| Abre só na bandeja (`--hidden`) | 1 processo, sem janela                                | passou    |
| Abrir de novo                   | continua 1 processo (o mesmo) e a janela dele aparece | passou    |
| Outra pasta de dados            | abre outra cópia                                      | passou    |
| Log da abertura                 | "[…] [INFO] [app] WinCare 1.3.0 aberto"               | passou    |
| Erros da interface              | erro e aviso no log, em uma linha cada                | passou    |
| Limite                          | 43 mensagens em seguida, 30 no log                    | passou    |

Testes do Rust: 85 (mais 3: linha do log, nomes da trava, segunda cópia avisa
a primeira).

## Tamanho do mini painel

Pedido depois da migração, no Electron e no Tauri (a interface é a mesma):
o usuário pode diminuir o mini painel da bandeja.

- **Arrastar:** a borda de cima muda a altura, a da esquerda a largura e o
  canto as duas. O painel fica preso ao canto da tela, perto do relógio.
- **Botão "Painel compacto"** no rodapé (320 × 460); depois ele vira
  "Tamanho padrão".
- **Teclado:** no canto, as setas mudam o tamanho (Shift anda mais) e Home
  volta ao padrão. Duplo clique numa borda também volta.
- Vai de 300 × 320 até o padrão (392 × 720, ou menos numa tela baixa). Fica
  guardado em `panel.json`, na pasta de dados, e vale ao reabrir.
- **Responsivo:** abaixo de 560 px de altura somem os gráficos e a
  recomendação (cabem mais cartões); abaixo de 350 px de largura os cartões
  ficam mais enxutos (sem a seta, que o cartão inteiro já abre o detalhe). Com
  o detalhe aberto, os dois cartões usam a largura escolhida.
- A tela só manda números; o processo principal limita ao mínimo e ao padrão,
  e qualquer outra coisa volta ao padrão.

**Teste** (`test-painel-tamanho.cjs`), mais `electron/tests/tray-panel.test.cjs`
(limites, posição da janela, `panel.json`) e 1 teste do Rust (limites):

```powershell
node tauri-poc/test-painel-tamanho.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

| Cenário                      | O que confere                                               | Resultado |
| ---------------------------- | ----------------------------------------------------------- | --------- |
| Tamanho padrão               | 392 × 720, com os gráficos                                  | passou    |
| Botão compacto               | 320 × 460, gráficos escondidos, botão vira "Tamanho padrão" | passou    |
| Volta ao padrão              | 392 × 720                                                   | passou    |
| Arrastar a borda de cima     | 150 px para baixo: 720 → 570                                | passou    |
| Arrastar a borda da esquerda | 50 px para a direita: 392 → 342                             | passou    |
| Setas do teclado             | ↑ aumenta 24 px a altura; → diminui 24 px a largura         | passou    |
| Limites                      | segurando as setas: mínimo 300 × 320, máximo 392 × 720      | passou    |
| Com o detalhe aberto         | 340 escolhido: janela de 694 (340 × 2 + 14)                 | passou    |
| Pedido inválido              | largura "x": volta ao padrão                                | passou    |
| Guardado ao reabrir          | `panel.json` 340 × 500 e o painel reabre assim              | passou    |

**Achado:** segurando a seta, cada toque partia do tamanho que a janela ainda
não tinha aplicado e o painel parava antes do mínimo; agora conta a partir do
último pedido.

Não testado de verdade no Electron com a janela (só os testes do Node): o
código da janela é o mesmo `setBounds` do detalhe, que já existia.

## O Tauri no lugar do Electron

O app Tauri agora é **o WinCare**, com os mesmos nomes do Electron
(`src-tauri/src/identity.rs`), para quem atualiza continuar com tudo:

| O quê                | Nome                                                      |
| -------------------- | --------------------------------------------------------- |
| Janela, bandeja, exe | WinCare (`WinCare-Windows-x64.exe` no release)            |
| Pasta de dados       | `%APPDATA%\WinCare` (os mesmos arquivos JSON do Electron) |
| Abrir com o Windows  | `WinCare` em `HKCU\...\CurrentVersion\Run`                |
| Rotinas agendadas    | `WinCare-Limpeza` e `WinCare-Verificacao`                 |
| Atalho               | `WinCare.lnk`                                             |
| AppUserModelID       | `com.wincare.desktop`                                     |

**Atualizar do Electron:** o atualizador do Electron baixa o
`WinCare-Windows-x64.zip`, extrai e abre o `WinCare.exe` de dentro com
`--apply-update --install-dir=<pasta do app>` (`electron/update-apply.cjs`).
O exe do Tauri entende esse pedido (`updater.rs`): espera o Electron fechar,
guarda o `WinCare.exe` antigo, entra no lugar dele e abre. Só depois que a
janela nova carrega é que apaga os arquivos do Electron (lista fixa:
`resources`, `locales`, DLLs e `.pak` do Electron; nada que o usuário tenha
posto na pasta). Se a versão nova não abrir, o Electron volta e avisa, como
numa atualização comum.

**Ao abrir (exe instalado):** "Abrir com o Windows", as rotinas e os atalhos
que já existem passam a abrir este exe, se apontavam para outro (Electron em
outra pasta). Não liga nada que estava desligado. A rotina de verificação
completa (privilégio máximo) só é trocada com o app aberto como administrador;
sem isso fica no log. Quem usou a versão de teste do Tauri tem os nomes
antigos (`WinCare-Tauri`, `WinCare-Tauri-Limpeza`, "WinCare (Tauri).lnk") e os
dados de `%APPDATA%\com.wincare.tauri-poc` levados para os nomes novos.

**Configurações da tela:** tema, zoom, introdução já vista, idioma e testes de
velocidade ficavam no armazenamento da página do Electron (um banco LevelDB do
Chromium, que o WebView2 não lê). `src-tauri/src/electron_data.rs` lê esse
banco (inclusive os blocos comprimidos em Snappy, sem biblioteca nova) e copia
para a página uma vez, sem passar por cima do que o Tauri já guardou.

**Testes nunca mexem no WinCare de verdade:** o exe de `target\` e o exe aberto
por um teste (`WINCARE_DATA_DIR`) usam nomes "-Dev" (`WinCare-Dev`,
`WinCare-Dev-Limpeza`, "WinCare (Dev).lnk", `com.wincare.desktop.dev`) e não
assumem nada ao abrir. Os scripts de teste fecham só o exe de teste, pelo
caminho do arquivo (`kill-exe.cjs`), nunca um `WinCare.exe` instalado.

```powershell
node tauri-poc/test-migracao.cjs --exe tauri-poc/src-tauri/target/release/wincare.exe
```

O teste imita a pasta do Electron, abre o exe do Tauri com os argumentos que
o Electron passa e confere: troca concluída, `WinCare.exe` igual ao do Tauri,
arquivos do Electron apagados, arquivo do usuário mantido, a janela nova
aberta e, se o PC tem dados do Electron, as configurações da tela importadas
(9/9). Depois, com os nomes "-Dev", uma entrada de "Abrir com o Windows" e uma
rotina apontando para outro exe passam a apontar para este. Os testes do Rust
cobrem a leitura do LevelDB, os argumentos do Electron e a lista de arquivos
apagados.

**O código do Electron** (`electron/`) continua no repositório, mas não é mais
empacotado. Pode ser removido depois que todos tiverem atualizado.

## O que ficou de fora

Instalador (o exe roda sem instalar; atalhos só pelas Configurações).
