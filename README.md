# WinCare

Central de manutenção do Windows com interface moderna. O WinCare reúne diagnóstico, reparo, limpeza e monitoramento em um único app — sem precisar abrir CMD ou PowerShell manualmente.

[![Baixar última versão](https://img.shields.io/github/v/release/MatheusPereira64/WinCare?label=Baixar&color=2ea44f)](https://github.com/MatheusPereira64/WinCare/releases/latest)
[![Licença](https://img.shields.io/github/license/MatheusPereira64/WinCare)](LICENSE)

[Code signing policy](docs/code-signing-policy.md) · [Privacidade](docs/code-signing-policy.md#privacy-policy)

![Tela inicial do WinCare](docs/screenshots/dashboard.png)

## Prévias das telas

> Imagens geradas no modo demonstração, com dados simulados.

| Jogos                                                                                                                               | Partidas                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| ![Jogo aberto com FPS ao vivo, uso e temperatura da placa de vídeo e o que está limitando o desempenho](docs/screenshots/gamer.png) | ![FPS médio de cada jogo e as últimas partidas, com o que limitou o desempenho](docs/screenshots/gamer-partidas.png) |

| Painel da bandeja                                                                                                                                                                | Explorador de armazenamento                                                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| ![Painel ao lado do relógio com saúde do PC, disco, memória, CPU, rede e Bluetooth, e o detalhe do processador com os maiores consumidores](docs/screenshots/painel-bandeja.png) | ![Mapa do disco em blocos: quanto maior o bloco, mais espaço a pasta ocupa](docs/screenshots/explorador-disco.png) |

| Duplicados por conteúdo                                                                                     | Internet                                                                                            |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| ![Grupos de arquivos com conteúdo idêntico, sempre com uma cópia que fica](docs/screenshots/duplicados.png) | ![Teste de velocidade, download e upload ao vivo e ajuda pelo problema](docs/screenshots/redes.png) |

| Limpeza                                                                                            | Programas                                                                                                           |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| ![Quanto dá para liberar e o tamanho de cada item, sem nada marcado](docs/screenshots/limpeza.png) | ![Espaço ocupado pelos programas, os que você não abre faz tempo e as atualizações](docs/screenshots/programas.png) |

| Remoção de resíduos                                                                                                      | Ponto de restauração                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| ![Lista de pastas e chaves de registro deixadas por um programa desinstalado](docs/screenshots/desinstalar-residuos.png) | ![Confirmação de ação avançada com opção de criar ponto de restauração](docs/screenshots/confirmacao-ponto-restauracao.png) |

| Agendamento                                                                                                  | Reparo                                                                               |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| ![Agendamento de limpeza e verificação completa pelo Agendador de Tarefas](docs/screenshots/agendamento.png) | ![Reparo que começa pelo problema que está acontecendo](docs/screenshots/reparo.png) |

| Monitoramento                                                                                                                                  | Disco                                                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ![Comparativo do processador (usuário, sistema e livre), temperatura, tempo ligado e maiores consumidores](docs/screenshots/monitoramento.png) | ![Espaço livre, o que ocupa o disco e onde ganhar espaço](docs/screenshots/disco.png) |

| Sistema                                                                                               | Histórico                                                                                                                     |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| ![Proteção do Windows, aparelhos com problema e extensões de navegador](docs/screenshots/sistema.png) | ![Histórico de manutenção com espaço liberado, programas removidos e saúde ao longo do tempo](docs/screenshots/historico.png) |

| Bandeja e alertas                                                                                          | Primeira execução                                                                                              |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| ![Opções de bandeja, abrir com o Windows e alertas em segundo plano](docs/screenshots/bandeja-alertas.png) | ![Introdução da primeira execução com o que o WinCare faz e nunca faz](docs/screenshots/primeira-execucao.png) |

| Aparência personalizável                                                                                              | Outro tema e layout                                                                             |
| --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| ![Temas prontos, modo claro/escuro/Windows, cor de destaque, fundo e layouts prontos](docs/screenshots/aparencia.png) | ![Início com o tema Floresta e o layout Compacto](docs/screenshots/dashboard-tema-floresta.png) |

| Configurações                                                                                           | Tema claro                                                    |
| ------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| ![Idioma, segurança e avisos, com as outras opções no menu ao lado](docs/screenshots/configuracoes.png) | ![Início no tema claro](docs/screenshots/dashboard-claro.png) |

As imagens usam dados simulados (modo demonstração). A matriz responsiva (1024×640, 1366×768 e 1920×1080, incluindo os diálogos) fica em [`docs/screenshots/responsivo/`](docs/screenshots/responsivo/).

---

## Baixar o aplicativo (usuários)

Não precisa instalar Node.js nem clonar o projeto.

1. Abra a página de **[Releases](https://github.com/MatheusPereira64/WinCare/releases/latest)**
2. Baixe o arquivo **`WinCare-Windows-x64.exe`** (é o app inteiro: não precisa instalar nem extrair)
3. Abra o arquivo — na primeira vez, uma introdução de 5 passos explica o que o app faz (e o que nunca faz), ajusta as preferências e sugere agendar a limpeza semanal

### Dicas rápidas

| Situação                                         | O que fazer                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| SmartScreen: “Windows protegeu seu PC”           | **Mais informações** → **Executar assim mesmo** (o app ainda não tem assinatura digital) |
| Ferramentas que pedem administrador (SFC, DISM…) | Botão direito no exe do WinCare → **Executar como administrador**                        |
| Atualizar                                        | O WinCare avisa quando há versão nova e se atualiza sozinho                              |

**Requisito:** Windows 10 ou 11 (64 bits).

---

## Publicar uma nova versão (desenvolvedores)

Quando o código estiver pronto na branch principal:

```powershell
git tag v1.0.0
git push origin v1.0.0
```

O GitHub Actions gera o exe (e um ZIP com ele) automaticamente e publica em **Releases**.

Para testar o pacote localmente:

```powershell
npm run wincare:package
```

Saída: `tauri-release/WinCare-Windows-x64.exe` e `tauri-release/WinCare-Windows-x64.zip`.

---

### Depois de publicar: avisar a Microsoft

Enquanto o WinCare não tem assinatura, o Defender pode marcar uma versão nova como suspeita por engano. A cada release:

1. Abra [Enviar um arquivo para análise](https://www.microsoft.com/wdsi/filesubmission) e entre como **Software developer**
2. Envie o `WinCare-Windows-x64.exe` baixado da release e marque que a detecção está errada (_Incorrectly detected_)
3. Quando a análise terminar, a correção chega aos computadores pelas definições do Defender

### Página oficial

Fica em [`docs/index.html`](docs/index.html). Para publicar: **Settings → Pages → Deploy from a branch → `main` / `docs`**. O endereço passa a ser `https://matheuspereira64.github.io/WinCare/`.

---

## Desenvolvimento (modo nativo / demonstração)

> Especificação completa do produto (documento original): [docs/ESPECIFICACAO-ORIGINAL.md](docs/ESPECIFICACAO-ORIGINAL.md)

### Requisitos

- **Windows 10 ou 11**
- **Node.js 22+** e npm
- **Rust** (stable, via [rustup](https://rustup.rs)) para compilar o app desktop
- **WebView2** (já vem no Windows 11 e nas versões atuais do Windows 10)
- Conexão com internet (para alguns comandos, como DISM RestoreHealth)

### Dois modos

| Modo                     | Como abrir            | Comportamento                                             |
| ------------------------ | --------------------- | --------------------------------------------------------- |
| **Demonstração**         | `npm run dev`         | Abre no navegador. Métricas e comandos são **simulados**. |
| **Nativo (recomendado)** | `npm run wincare:dev` | App desktop. Executa comandos **reais** no Windows.       |

### Instalação

```powershell
git clone https://github.com/MatheusPereira64/WinCare.git
cd WinCare
npm install
npm run wincare:dev
```

O `npm run wincare:dev` compila a interface (`dist/`), compila o app em Rust (`src-tauri/`) e abre o WinCare. A primeira vez demora alguns minutos (o Rust baixa e compila as dependências); depois só recompila o que mudou.

### Rodar em desenvolvimento

| Para…                                                  | Comando                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| Abrir o app desktop                                    | `npm run wincare:dev`                                                                            |
| Abrir sem o mini painel sumir ao perder o foco         | `npm run wincare:dev:debug`                                                                      |
| Inspecionar a interface (Chrome em `chrome://inspect`) | `$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=9223"; npm run wincare:dev` |
| Abrir como administrador (SFC, DISM…)                  | Abra o terminal como administrador e rode `npm run wincare:dev`                                  |
| Abrir de novo sem recompilar                           | `.\src-tauri\target\release\wincare.exe`                                                         |
| Só a interface, no navegador (demonstração)            | `npm run dev`                                                                                    |
| Testes do Rust                                         | `cargo test --manifest-path src-tauri/Cargo.toml`                                                |
| Tudo que o CI confere na interface                     | `npm run quality` e `npm test`                                                                   |

Se o WinCare instalado estiver aberto, feche-o antes (**Fechar o WinCare** no mini painel): só uma cópia roda por vez, e a nova apenas traz a antiga para a frente.

### Scripts npm

| Comando                      | Descrição                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `npm run wincare:dev`        | Compila e abre o WinCare (desktop)                                                                                 |
| `npm run wincare:dev:debug`  | Igual ao dev, mas o mini painel não some ao perder o foco (para inspecionar)                                       |
| `npm run wincare:build`      | Compila só a interface em `dist/`                                                                                  |
| `npm run wincare:package`    | Gera `WinCare-Windows-x64.exe` e o ZIP para distribuição (em `tauri-release/`)                                     |
| `npm run wincare:clear-data` | Limpa histórico salvo localmente                                                                                   |
| `npm test`                   | Testes rápidos: scripts (node --test) + lógica e componentes (Vitest)                                              |
| `npm run test:e2e`           | Fluxos principais no Chromium (Playwright, modo demonstração)                                                      |
| `npm run test:visual`        | Compara as telas com a linha de base (Playwright no Docker)                                                        |
| `npm run dev`                | Preview web (modo demonstração)                                                                                    |
| `npm run build`              | Build web para produção                                                                                            |
| `npm run quality`            | Lint, checagem de tipos (`tsc`) e código sem uso (knip)                                                            |
| `npm run test:all`           | `npm test`, e2e e testes visuais                                                                                   |
| `npm run lint`               | Verifica o código com ESLint                                                                                       |
| `npm run audit:app`          | Roda o `npm audit` e separa o que vai no app (bundle da interface) do que é só ferramenta de desenvolvimento       |
| `npm run i18n:check`         | Confere as traduções (inglês e espanhol): nada faltando, mesmas variáveis, nenhum texto em português fora de `t()` |

---

## Funcionalidades do app

### Início

**Verificar meu PC**: um botão mede o que está deixando o computador lento (cerca de 20 segundos), confere discos, inicialização e atualizações e mostra **o que resolver**, do mais grave para o menos grave, com a ação ao lado. A **saúde geral (0–100%)** começa em 100 e perde pontos só por problemas que duram; a tela diz quais, quanto cada um pesou e como resolver.

O menu tem oito telas. **Ferramentas** reúne Reparo, Internet, Sistema, Monitoramento, Agendamento e Logs, para quando algo específico não funciona.

### Reparo

Agrupado pelo problema, com o comando em **Detalhes técnicos**:

- **O Windows trava ou mostra erros:** ver se está danificado, consertar arquivos (`sfc /scannow`) e reparar pela internet (`DISM`)
- **O Windows não atualiza:** destravar o Windows Update
- **O disco pode estar com erro:** procurar (`chkdsk`) e corrigir, com confirmação
- **Ponto de restauração** manual e automático antes de DISM RestoreHealth, `chkdsk /f` e resets de rede. Se falhar, a ação não roda sem a sua confirmação

### Limpeza

**Navegadores e aplicativos com prévia:** Chrome, Edge, Firefox, Brave, Opera, Opera GX e Vivaldi (por perfil), além de Discord, Slack, Spotify, Teams, VS Code e Steam. Você vê o tamanho e os arquivos antes de apagar. Nada vem marcado: você escolhe, ou usa **Selecionar todos**, que deixa cookies e histórico de fora. Eles são escolhidos um a um e ficam bloqueados com o app aberto. Senhas, favoritos e extensões nunca são tocados.

Também limpa arquivos temporários, Prefetch e cache de ícones, com atalho para a Limpeza de Disco nativa (`cleanmgr`).

### Programas

Lista os programas instalados com filtros e ordenação, abre o **desinstalador do próprio programa** e depois procura **resíduos** (pastas e chaves de registro com o nome do programa). Nada é removido sem revisão:

- Nada vem marcado: você escolhe o que sai, ou usa **Selecionar todos**
- A busca só roda quando o programa saiu da lista de instalados
- Pastas do sistema, do usuário e usadas por outros programas ficam de fora
- Pastas do usuário vão para a Lixeira; chaves de registro ganham um backup `.reg` antes de sair
- Pastas em `Program Files` e `ProgramData` são removidas permanentemente, com aviso na lista

**Atualizações de programas** pelo `winget`: um a um ou **Atualizar todos**. A fila roda no processo principal e continua se você sair da tela ou fechar a janela; **Cancelar os que faltam** tira os que ainda esperam (o instalador em andamento sempre termina). No fim, um resumo: "5 atualizados, 1 falhou — Zoom: o programa está aberto. Feche-o e tente de novo." Com a janela fechada, o resumo chega por notificação.

### Agendamento

Limpeza e verificação completa em horário fixo pelo **Agendador de Tarefas do Windows**, com o WinCare fechado. A limpeza agendada só remove temporários com mais de 24 horas e caches de apps fechados; a verificação cria um ponto de restauração antes e não roda sem ele. O resultado aparece em uma notificação e na tela de Agendamento.

### Disco

Status SMART, espaço por unidade e informações dos volumes.

### Sistema

**Bateria** (só em notebooks): saúde em %, desgaste, ciclos de carga, capacidade e autonomia estimada, gráfico da capacidade mês a mês e dicas de energia, lidos do `powercfg /batteryreport`. "Relatório completo" abre o relatório HTML do Windows.

**Dispositivos e drivers:** lista os dispositivos com erro no Gerenciador de Dispositivos, com o motivo em português e o que fazer, e botões para o Gerenciador de Dispositivos e o Windows Update.

Atalhos para Gerenciador de Dispositivos, Discos, Serviços, Registro, Eventos, Tarefas, Painel de Controle e Configurações do Windows.

### Monitoramento

Gráficos de CPU e memória em tempo real (modo nativo usa dados reais).

### Histórico

O “antes e depois” da manutenção: espaço liberado, programas removidos, reparos feitos e a saúde do PC em **7, 30 ou 90 dias**, gráfico **semana a semana**, **linha do tempo** de tudo o que o WinCare fez (inclusive rotinas agendadas) e **exportação em CSV ou JSON**. Gravado pelo processo principal com o resultado real de cada ação, separado dos logs e com tamanho limitado.

### Logs

Histórico das execuções com opção de copiar logs.

### Bandeja e alertas

Ícone na bandeja com atalhos (checkup rápido, liberar espaço, histórico, configurações, silenciar, sair), opção de **manter na bandeja ao fechar** e de **abrir com o Windows minimizado na bandeja**. Um monitor leve no processo principal avisa com notificação do Windows sobre **disco que o Windows marcou como Atenção ou Risco de falha** (sem pedir administrador), **disco do sistema quase cheio**, **temperatura alta**, **Defender desligado** (sem outro antivírus) e **Windows Update atrasado** — uma vez por problema, nunca com a janela em foco e no máximo um aviso a cada 10 minutos. Detalhes e limites em [FUNCIONALIDADES.md](docs/FUNCIONALIDADES.md#bandeja-e-alertas-desktop).

### Configurações

**Idioma** (português, inglês ou espanhol — na primeira vez segue o idioma do Windows), tema claro/escuro, confirmação de comandos críticos, ponto de restauração automático, avisos ao abrir, **bandeja e alertas**, **Executar como administrador** e limpeza de dados locais.

---

## Cada ferramenta inclui

- Nome e descrição em português
- Nível de risco: **Seguro**, **Atenção** ou **Avançado**
- Barra de progresso e log em tempo real, que continuam ao trocar de página
- Resultado final e botão **Copiar log**
- Confirmação antes de ações críticas (configurável)

---

## Privilégios de administrador

Várias ferramentas (SFC, DISM, limpeza do Windows Update etc.) exigem elevação.

Cada comando que precisa de administrador pede o UAC sozinho. Para o app inteiro elevado:

1. Botão **Executar como admin** dentro do app (barra superior)
2. Ou clique com o botão direito no exe (o da Release, ou `src-tauri\target\release\wincare.exe` no desenvolvimento) → **Executar como administrador**

---

## Assinatura de código

Veja a [Code signing policy](docs/code-signing-policy.md): o que é assinado, quem aprova cada assinatura, o que o WinCare acessa na internet e como removê-lo. O projeto pediu assinatura gratuita à [SignPath Foundation](https://signpath.org).

O pacote já está preparado para assinatura, mas **as releases continuam sem assinatura até existir um certificado**, e por isso o SmartScreen ainda avisa. Com um certificado de assinatura de código (OV/EV, ou um serviço como Azure Artifact Signing ou SignPath):

1. Converta o `.pfx` para base64 e crie os secrets `WINCARE_SIGN_PFX_BASE64` e `WINCARE_SIGN_PASSWORD` no GitHub
2. Crie a próxima tag: o workflow de Release assina o `WinCare.exe` antes de publicar

Localmente, `npm run wincare:package` usa as mesmas variáveis (ou `WINCARE_SIGN_PFX` com o caminho do arquivo) e exige o `signtool` do Windows SDK. Sem certificado, o passo é pulado com um aviso; com `WINCARE_SIGN_REQUIRED=1`, o build falha em vez de pular.

---

## Dados e logs locais

- Histórico e preferências ficam em `localStorage` do app
- Logs do processo principal: `%APPDATA%\WinCare\logs\wincare.log`
- Backups do registro feitos ao remover resíduos: `%APPDATA%\WinCare\registry-backups\`
- Rotinas agendadas: `%APPDATA%\WinCare\schedules.json` e `schedule-history.json`
- Histórico de manutenção: `%APPDATA%\WinCare\maintenance-history.json` (até 1.500 registros e 512 KB; apague em **Histórico → Apagar**)
- Idioma escolhido: `%APPDATA%\WinCare\locale.json`; atualizações de programas ignoradas: `%APPDATA%\WinCare\program-updates-ignored.json`
- Bandeja e alertas: `%APPDATA%\WinCare\background.json`; “Abrir com o Windows” fica em `HKCU\…\Run` (valor `WinCare`) e o nome/ícone das notificações em `HKCU\Software\Classes\AppUserModelId\com.wincare.desktop`
- Menu **WinCare → Abrir arquivo de log** (tecla **Alt** no app desktop)
- Limpar histórico: **Configurações → Dados locais** ou `npm run wincare:clear-data`

---

## Solução de problemas

| Problema                                    | O que fazer                                                                                              |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Ferramenta presa em "Executando..."         | `npm run wincare:clear-data` e reinicie o app                                                            |
| Comandos não rodam de verdade               | Use `wincare:dev`, não `npm run dev` (navegador)                                                         |
| Duas janelas / app não abre                 | Só uma instância é permitida; foque a janela existente                                                   |
| SmartScreen ao abrir o .exe da Release      | **Mais informações** → **Executar assim mesmo**                                                          |
| Ponto de restauração falha                  | Ative a proteção em **Reparo → Proteção do Sistema**. O Windows também limita a um ponto a cada 24 horas |
| Rotina agendada não roda após mover a pasta | Abra **Agendamento** e clique em **Salvar** para apontar para o novo local                               |

---

## Estrutura do projeto (resumo)

```
WinCare/
├── src/                 # Interface React (rotas, componentes, lógica)
├── src-tauri/           # App desktop em Rust (Tauri): janela, bandeja, comandos do Windows
├── desktop/             # Página de entrada da interface no app desktop
├── locales/             # Traduções (en, es), usadas pela interface e pelo Rust
├── tests/               # Testes dos scripts (tests/node) e do app de verdade (tests/tauri)
├── scripts/             # Empacote, traduções, limpeza de dados, servidor dos testes
├── e2e/                 # Playwright: fluxos (e2e/flows) e regressão visual (e2e/visual)
├── .github/workflows/   # Testes no CI e release automática no GitHub
├── docs/                # Documentação (especificação original)
└── dist/                # Build da interface (gerado)
```

Detalhes técnicos do app desktop: [src-tauri/README.md](src-tauri/README.md). Testes: [docs/testes.md](docs/testes.md).

---

## Licença

O WinCare é distribuído sob a [licença MIT](LICENSE): pode ser usado, modificado e distribuído livremente, desde que o aviso de copyright e a licença acompanhem as cópias. O software é fornecido "no estado em que se encontra", sem garantias.
