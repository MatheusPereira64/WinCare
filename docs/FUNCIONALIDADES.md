# Funcionalidades do WinCare

Inventário das telas e ferramentas do aplicativo. Para instalar e rodar o app, veja o [README](../README.md). A especificação original do produto está em [ESPECIFICACAO-ORIGINAL.md](./ESPECIFICACAO-ORIGINAL.md).

**WinCare** é a central de manutenção do Windows: diagnóstico, reparo, limpeza, redes e monitoramento numa interface só — sem abrir CMD ou PowerShell na mão.

|                   |                                                        |
| ----------------- | ------------------------------------------------------ |
| Plataforma        | Windows 10 / 11 (64 bits)                              |
| Modo nativo       | App desktop (Tauri + Rust) — comandos e métricas reais |
| Modo demonstração | Navegador (`npm run dev`) — saídas simuladas           |
| Idioma            | Português                                              |

---

## Como cada ferramenta funciona

Toda ação do catálogo (Reparo, Limpeza, Disco, Sistema, Internet) tem:

- Nome e descrição em português
- Nível de risco: **Seguro**, **Atenção** ou **Avançado**
- Botão Executar, barra de progresso e log em tempo real
- Resultado final e **Copiar log**
- Confirmação antes de ações críticas (pode desligar em Configurações)
- Elevação via UAC quando a ferramenta exige administrador
- Favoritar (estrela) — aparece em Ferramentas

---

## Telas

### 1. Início (`/`)

Visão geral do PC, atualizada a cada poucos segundos.

- Anel de **saúde geral (0–100%)**: começa em 100 e perde pontos só por problemas que duram (disco com defeito ou cheio, sem antivírus, inicialização pesada, Windows desatualizado, temporários, bateria gasta). Uso momentâneo de processador e memória não conta. Embaixo aparece **o que tirou pontos** e o que não deu para verificar
- **Verificar meu PC** — um botão só: mede a lentidão por cerca de 15 segundos (sem administrador) e lê de novo discos, inicialização, pastas e rotinas. Não altera nada. O resultado entra em **O que resolver**: até 3 problemas, do mais grave para o menos grave, cada um com a ação ao lado (“Ver todos” mostra o resto). Causas de lentidão que a medição encontra:
  - **Programas pesando:** processador e memória por programa, somando todos os processos dele ("Google Chrome está usando 6,1 GB de memória (34 processos)" → **Encerrar tarefa**, com confirmação, fecha o programa inteiro como no Gerenciador de Tarefas). Memória de programa só vira causa quando a memória do PC está apertada (≥ 85% usada, memória comprometida ≥ 90% ou o Windows paginando) ou quando um programa sozinho passa de 35% dela
  - **Memória quase cheia** → Otimizar memória; **disco ocupado** ≥ 70% do tempo, com quem mais lê e grava; **Windows Update**, **antivírus** e **indexação** trabalhando (explica que passa sozinho, sem "Encerrar"); processos do Windows pesados (sem "Encerrar")
  - **Temperatura** ≥ 85 °C de CPU ou GPU, **processador abaixo de 60% da velocidade** com trabalho a fazer (economia de energia, bateria, calor), **disco do sistema quase cheio** e **PC ligado há 7 dias ou mais**
  - A própria medição (o PowerShell e as consultas ao WMI) sai da conta. Sem causa encontrada, diz "Nada deixando o PC lento agora" com o que foi medido — nunca inventa problema
  - "Encerrar tarefa" só aceita um programa da última medição, confere o nome de cada processo na hora e nunca encerra processos do Windows
- CPU, memória, disco C: e tempo ligado (uptime)
- Última atualização do Windows
- Hostname, sistema e build
- **Recomendações:** motor único para o app todo — espaço por unidade, SMART, Defender, temperatura, memória, inicialização pesada ou com programas novos, Windows Update atrasado, temporários, CPU, queda de saúde, PC sem reiniciar e manutenção sem agendamento. Cada uma pode ser **adiada por 1 ou 7 dias** ou **ignorada** (com “Desfazer”); as escondidas ficam em “Adiadas e ignoradas”, no fim da lista, com “Restaurar”. Regras completas em [design-system.md](design-system.md#5-recomendações)

### Em todas as telas

- **Topo:** é a própria barra da janela (arrastar, minimizar, maximizar e fechar), com busca (Ctrl + K), botão para resolver um problema, notificações (os mesmos avisos de “O que resolver” e versão nova do WinCare) e a troca entre **WinCare Home** e **WinCare Admin Console**
- **Rodapé:** memória, processador e disco agora, com as leituras que o app já faz
- **WinCare Admin Console (`/console`):** menu próprio, todos os comandos com a linha exata de cada um, Sistema, Monitoramento, Logs, Reparo, Internet e Agendamento. As confirmações e os pontos de restauração continuam valendo

### 2. Ferramentas (`/ferramentas`)

Para quando algo específico não funciona. Leva a Reparo, Internet, Sistema, Monitoramento, Agendamento e Logs; dentro delas, o topo da janela tem o caminho de volta.

- **Diagnóstico por sintoma:** “PC lento”, “jogo travando”, “esquenta”, “sem espaço”, “demora para ligar”, “internet ruim”
- Ferramentas **favoritas**
- **Relatório de diagnóstico** em `.txt` (sistema, discos, pastas, inicialização com recomendações e histórico)

O que era da antiga tela Inteligência: a linha do tempo da saúde e as **capturas antes/depois** estão em Histórico; os **perfis de energia** (Equilibrado, Jogos, Trabalho e Bateria), em Sistema. As partidas ficam só na tela Jogos. A **Verificação completa** (SFC → DISM CheckHealth → DISM ScanHealth → DISM RestoreHealth → chkdsk somente leitura) está em Reparo.

### 3. Monitoramento (`/monitoramento`)

Painéis ao vivo (atualização ~2 s).

- Tiles de CPU, RAM, disco C: e saúde
- Gráfico radial CPU / RAM / disco
- Histórico de CPU e memória
- Uso das unidades (barra usado × livre)
- Top processos por memória (PID, CPU, MB), com atualização automática
- Temperatura de CPU/GPU quando o hardware expõe o sensor

### 4. Reparo (`/reparo`)

Ferramentas agrupadas pelo problema (“O Windows trava ou mostra erros”, “O Windows não atualiza”, “O disco pode estar com erro”). O comando de cada uma fica em **Detalhes técnicos**.

| Ferramenta                        | O que faz                                                                       | Risco    | Admin |
| --------------------------------- | ------------------------------------------------------------------------------- | -------- | ----- |
| Consertar arquivos do Windows     | `sfc /scannow` — repara arquivos protegidos do Windows (10–30 min)              | Seguro   | Sim   |
| Ver se o Windows está danificado  | `DISM /CheckHealth` — vê se o Windows já foi marcado como danificado            | Seguro   | Sim   |
| Procurar danos no Windows inteiro | `DISM /ScanHealth` — procura danos no Windows inteiro                           | Seguro   | Sim   |
| Reparar o Windows pela internet   | `DISM /RestoreHealth` — baixa arquivos íntegros do Windows Update               | Atenção  | Sim   |
| Procurar erros no disco           | `chkdsk C:` — analisa o sistema de arquivos sem alterar                         | Seguro   | Não   |
| Corrigir erros no disco           | `chkdsk C: /f` — agenda correção; em geral exige reinício                       | Avançado | Sim   |
| Destravar o Windows Update        | Para wuauserv/BITS, limpa SoftwareDistribution e catroot2, reinicia os serviços | Atenção  | Sim   |

### 5. Limpeza (`/limpeza`)

Uma lista só, por categoria e com tamanho: **arquivos temporários** (só com mais de 24 horas), navegadores e apps. Nada vem marcado; **Selecionar todos os caches e temporários** deixa cookies e histórico de fora. Um total e uma confirmação. Instaladores e downloads antigos ficam em listas próprias, porque vão para a Lixeira.

| Ferramenta              | O que faz                                               | Risco   | Admin      |
| ----------------------- | ------------------------------------------------------- | ------- | ---------- |
| Limpar Prefetch         | Apaga pré-carregamento; o Windows recria com o uso      | Atenção | Sim        |
| Limpar cache do Windows | Recria cache de ícones/miniaturas (reinicia o Explorer) | Atenção | Não        |
| Abrir Limpeza de Disco  | Abre o `cleanmgr` nativo                                | Seguro  | — (atalho) |

### 6. Disco (`/disco`)

Integridade das unidades e pastas que ocupam espaço.

- Cards por unidade: modelo, tipo (SSD/HDD), SMART, espaço livre/total, temperatura
- **Análise de espaço:** Temp do usuário, Temp do Windows, Downloads, Lixeira, cache do IE/Edge — tamanho e limpeza com confirmação (quando for seguro)
- **Inteligência de armazenamento:** varredura de arquivos grandes e duplicados (mesmo nome e tamanho) em Documentos, Downloads, Desktop e pastas de mídia; mostra crescimento das pastas entre varreduras
- Ferramentas:

| Ferramenta               | O que faz                                            | Risco  |
| ------------------------ | ---------------------------------------------------- | ------ |
| Status SMART dos discos  | Autodiagnóstico dos discos (modelo, status, tamanho) | Seguro |
| Espaço livre por unidade | Lista unidades com livre e total                     | Seguro |

### 7. Inicialização (`/inicializacao`)

Programas que abrem com o Windows.

- Lista HKCU Run, HKLM Run e pasta Inicializar
- RAM atual do processo (se estiver rodando) e quantidade de instâncias
- Impacto **Alto / Médio / Baixo** só quando medido (memória em uso agora); sem medição, **Costuma pesar**
- **Diagnóstico:** carga Leve / Moderada / Pesada, score, RAM total do boot, itens de impacto alto
- Recomendações **Desativar / Avaliar / Manter** (ex.: Discord e Steam vs Windows Security)
- Ativar/desativar item (HKLM exige administrador)
- Ação em lote: desativar os sugeridos (com confirmação)
- **Detecção de mudanças:** aviso quando um programa novo entra na inicialização

### 8. Sistema (`/sistema`)

Bateria, dispositivos com problema, atalhos das consoles do Windows e energia.

**Dispositivos e drivers:** os dispositivos que o Gerenciador de Dispositivos mostra com o triângulo amarelo (código de erro do Windows em `Win32_PnPEntity`, lido sem administrador). Cada um mostra nome, categoria em português, fabricante e o código, o **motivo** (ex.: código 28, "Os drivers do dispositivo não estão instalados") e **o que fazer** (driver novo pelas atualizações opcionais do Windows Update, desinstalar e reiniciar, reconectar, reiniciar, atualizar o BIOS). Os que não funcionam aparecem primeiro; desativados por escolha (código 22) aparecem como "Desativado", sem contar como defeito; aparelhos desconectados (código 45) ficam de fora. Só lê: os botões abrem o **Gerenciador de Dispositivos** e o **Windows Update**.

**Bateria** (só aparece em notebooks — o WinCare consulta `Win32_Battery` e, havendo bateria, lê `powercfg /batteryreport /xml` num arquivo temporário que é apagado em seguida):

- **Saúde** = carga total atual ÷ capacidade de projeto, com a faixa: Ótima (≥ 90%), Boa (≥ 80%), Desgastada (≥ 60%), Fraca (< 60%). O texto deixa claro que desgaste é normal com o tempo.
- Desgaste, ciclos de carga (quando o fabricante informa), capacidade atual e de projeto, autonomia estimada com carga completa.
- **Capacidade ao longo do tempo:** gráfico mês a mês (até 24 meses, recomeçando quando a bateria foi trocada), com dica ao passar o mouse e versão em tabela.
- **Relatório completo:** gera o relatório HTML do Windows na pasta de dados do app e abre no navegador.
- **Dicas de energia**, só quando se aplicam: bateria fraca (sugere conferir o relatório), desgaste acima de 10 pontos por ano, muitos ciclos, quase sempre na tomada (limite de carga do fabricante), plano de alto desempenho ligado na bateria e autonomia curta. Os botões das dicas só abrem páginas do Windows (`ms-settings:powersleep`, `ms-settings:batterysaver-usagedetails`) — nada muda sozinho.
- Bateria abaixo de 60% também vira recomendação ("Bateria muito desgastada") no Início.

| Ferramenta                  | O que faz                                     | Risco    |
| --------------------------- | --------------------------------------------- | -------- |
| Gerenciador de Dispositivos | `devmgmt.msc`                                 | Seguro   |
| Gerenciamento de Disco      | `diskmgmt.msc`                                | Atenção  |
| Serviços                    | `services.msc`                                | Atenção  |
| Editor de Registro          | `regedit`                                     | Avançado |
| Visualizador de Eventos     | `eventvwr`                                    | Seguro   |
| Gerenciador de Tarefas      | `taskmgr`                                     | Seguro   |
| Painel de Controle          | `control`                                     | Seguro   |
| Configurações               | App Configurações do Windows (`ms-settings:`) | Seguro   |
| Desligar em 1 minuto        | `shutdown /s /t 60`                           | Avançado |
| Desligar em 5 minutos       | `shutdown /s /t 300`                          | Avançado |
| Desligar em 15 minutos      | `shutdown /s /t 900`                          | Avançado |
| Desligar em 1 hora          | `shutdown /s /t 3600`                         | Avançado |
| Cancelar desligamento       | `shutdown /a`                                 | Seguro   |

### 9. Internet (`/redes`)

No topo, a velocidade medida e para que ela serve (filmes, jogos, chamadas e envio de arquivos), calculado só a partir do último teste. Em **Está com problema?**, a pessoa escolhe o que está acontecendo e vê os passos em ordem.

Ferramentas agrupadas pelo problema (“A internet está lenta ou cai”, “A internet parou de funcionar”, “O Wi‑Fi está ruim”). Os testes mais técnicos ficam em **Avançado**.

| Ferramenta                          | O que faz                                            | Risco    | Admin |
| ----------------------------------- | ---------------------------------------------------- | -------- | ----- |
| Testar a conexão com a internet     | 4 pacotes para 8.8.8.8                               | Seguro   | Não   |
| Testar a conexão por outro servidor | 4 pacotes para 1.1.1.1                               | Seguro   | Não   |
| Testar se os sites são encontrados  | `nslookup google.com`                                | Seguro   | Não   |
| Testar se outro site é encontrado   | `nslookup cloudflare.com`                            | Seguro   | Não   |
| Ver o caminho até um site           | Até 12 saltos até google.com                         | Seguro   | Não   |
| Ver os dados de rede deste PC       | `ipconfig /all`                                      | Seguro   | Não   |
| Esquecer endereços antigos de sites | `ipconfig /flushdns`                                 | Seguro   | Não   |
| Reconectar ao roteador              | `release` + `renew` (DHCP)                           | Atenção  | Não   |
| Restaurar as conexões dos programas | `netsh winsock reset` (pode pedir reinício)          | Atenção  | Sim   |
| Restaurar a rede do Windows         | `netsh int ip reset` (pode pedir reinício)           | Avançado | Sim   |
| Medir a velocidade da internet      | Download de 1 MB (Cloudflare) e estimativa em Mbps   | Seguro   | Não   |
| Ver redes Wi‑Fi salvas              | `netsh wlan show profiles`                           | Seguro   | Não   |
| Ver o sinal do Wi‑Fi                | Estado, sinal e canal (`netsh wlan show interfaces`) | Seguro   | Não   |

### 10. Histórico (`/historico`)

O “antes e depois”: quanto o WinCare já ajudou este PC.

- **Totais de 7, 30 ou 90 dias:** espaço liberado (com quantas limpezas; o tamanho dos programas removidos é estimativa e aparece como tal), programas removidos, reparos feitos (mais verificações e ações que falharam) e **saúde do PC** — a média de hoje comparada com o primeiro dia do período, com a curva diária
- Uma linha com o total desde o primeiro registro (“Desde 22 de ago. de 2026: 31,0 GB liberados em 32 manutenções”)
- **Gráfico semana a semana** (segunda a domingo): espaço liberado, número de manutenções ou saúde média; 4 semanas no período de 7 dias, 5 no de 30 e 13 no de 90. **Ver como tabela** mostra os mesmos números em uma tabela
- **Linha do tempo** agrupada por dia (Hoje, Ontem, data), com filtros (Limpezas, Programas, Reparos, Outros), selos **Agendada** e **Falhou**, espaço liberado, horário e duração
- **Exportar** o período em **CSV** (Excel em português: ponto e vírgula, vírgula decimal, acentos corretos) ou **JSON** (totais, eventos e saúde diária); **Apagar** o histórico com confirmação

O que entra no histórico (gravado pelo processo principal com o resultado real): limpeza de navegadores/apps, temporários, Prefetch, pastas do Disco e Lixeira; programas desinstalados e sobras removidas; SFC, DISM, CHKDSK, cache do Windows Update, cache de ícones e reparos de rede; rotinas agendadas; itens tirados da inicialização; otimização de memória; pontos de restauração. Consultas (ping, ipconfig /all…) e UAC recusado não entram. A saúde é registrada enquanto o app está aberto (no máximo uma leitura a cada 5 minutos, guardada como média do dia).

Fica em `%APPDATA%\WinCare\maintenance-history.json`, separado dos logs, com limite de 1.500 registros, 400 dias de saúde e 512 KB — os mais antigos saem primeiro. Na primeira vez, as rotinas agendadas que já tinham rodado entram no histórico.

### 11. Logs (`/logs`)

Histórico das execuções feitas no WinCare.

- Data, ferramenta, comando, status (sucesso / erro / em execução) e log
- Exportar TXT, exportar PDF (impressão), copiar log completo, limpar histórico

### 12. Configurações (`/configuracoes`)

Preferências neste computador (localStorage).

- **Idioma:** português (Brasil), inglês ou espanhol — primeiro painel da tela e primeiro passo da introdução. Cada opção aparece no próprio idioma. Ver [Idiomas](#idiomas)
- **Aparência:** tema claro / escuro e **tamanho da interface** (zoom de 80% a 200%, salvo neste computador; também por Ctrl +, Ctrl −, Ctrl 0 e Ctrl + roda do mouse)
- Confirmar comandos críticos
- Verificação automática ao abrir o app e a cada 2 horas (não ao entrar no Início)
- **Bandeja e alertas** (app desktop): manter na bandeja ao fechar a janela, abrir com o Windows minimizado na bandeja, avisar sobre problemas importantes (escolha quais), última leitura de cada verificação, **Verificar agora**, **Testar notificação** e silenciar por 24 horas — detalhes em [Bandeja e alertas](#bandeja-e-alertas-desktop)
- **Atualizações:** consultar tags/releases no GitHub, popup ao abrir se houver versão nova, download automático no ZIP instalado, abrir página de releases
- Atalhos de teclado
- Executar o WinCare como administrador
- Limpar histórico local
- Indicador de modo nativo vs demonstração

---

### Atualizações de programas (Programas, desktop)

Lista os programas com versão nova pelo `winget upgrade` e atualiza em modo silencioso. A consulta só acontece ao clicar em **Procurar**.

- **Leitura da tabela do winget pela largura na tela:** o `winget` alinha as colunas contando caracteres largos (chinês, japonês, coreano, emoji) como 2 colunas. O WinCare corta as colunas pela mesma conta, então um programa com nome em chinês não desloca o Id e a versão nem some da lista. Linha que o winget encurtou com "…" (nome ou id longo demais) ou que não dá para ler com segurança **não entra na lista** — atualizar um id cortado seria atualizar o programa errado. Elas aparecem em "N programas não puderam ser lidos", com o nome, para atualizar pelo próprio programa
- **Ignorar atualização:** "Ignorar" em cada programa pergunta **"Só a versão X"** (volta a aparecer quando sair uma versão mais nova) ou **"Todas as versões"** (some até você desfazer). Ignorados não entram em "Atualizar todos" nem são aceitos pela fila se a tela mandar o id. Ficam em "Ignoradas (n)" com **"Voltar a mostrar"**. Salvo em `%APPDATA%\WinCare\program-updates-ignored.json` (sobrevive a reiniciar o app)

- **Fila no processo principal:** "Atualizar" de um programa ou "Atualizar todos" põe na fila, que roda um por vez e **continua ao trocar de tela, com a janela fechada na bandeja** (a janela escondida não é liberada da memória enquanto a fila roda). A tela mostra "Atualizando Zoom (2 de 5)…", o que está na fila e o resultado de cada um
- **Cancelar os que faltam:** os que ainda esperam viram "cancelados"; o instalador em andamento **sempre termina** — parar no meio pode deixar o programa quebrado
- **Resumo no fim:** quantos foram atualizados, falharam e foram cancelados, com o motivo de cada falha (pelo código do winget: programa aberto, hash diferente, sem internet, precisa reiniciar…). Em Programas ele aparece no card (com "Tentar de novo" em cada falha); em outra tela, um aviso com "Ver"; com a janela fechada, notificação do Windows
- **Segurança:** a tela manda só ids; o processo principal aceita apenas ids da última lista do `winget` (o resto volta como recusado) e monta os argumentos sozinho. Enquanto a fila roda, "Procurar" não abre outro `winget`
- Cada programa atualizado (ou que falhou) entra no Histórico

## Recursos transversais

### Idiomas

- **Português (Brasil), inglês e espanhol.** Toda a interface, a bandeja, o menu do app, as notificações do Windows, o relatório de diagnóstico e as exportações seguem o idioma escolhido; datas e números também (`1.500` / `1,500`)
- **Primeira abertura:** o app usa o idioma do Windows (lido pelo app desktop); no modo demonstração, o do navegador. Português de qualquer país → português (Brasil); espanhol de qualquer país → espanhol; qualquer outro idioma → inglês
- **Trocar:** Configurações → Idioma ou o primeiro passo da introdução. Vale na hora (a tela é redesenhada, sem reiniciar) e fica salvo em `%APPDATA%\WinCare\locale.json` — a escolha vale mais que o idioma do Windows dali em diante
- **Como funciona:** o texto em português é a chave (`t("Atualizar todos")`, `tn(n, "{n} programa", "{n} programas")`); as traduções ficam em `locales/en.json` e `es.json`, usados pela interface e pelo app em Rust (embutidos no exe). Frase sem tradução aparece em português
- **`npm run i18n:check`** (também no `npm test`): falha se faltar tradução, se a tradução tiver variáveis diferentes da frase original, se houver comando/código dentro de `t()` ou texto em português fora de `t()`. `--export-missing` grava `i18n-missing.json` com o que falta; `--prune` apaga traduções sem uso
- **Ficam em português:** a saída simulada do console no modo demonstração (é a saída do Windows em português), nomes de pasta e de dispositivo do modo demonstração, registros do Histórico e dos Logs gravados antes da troca (o texto é guardado no idioma da hora) a descrição da tarefa no Agendador do Windows e o aviso de tempo esgotado do preload ("Tempo limite de N s atingido"), que roda antes de carregar as traduções

### Barra superior e lateral

- Navegação por grupos: Visão geral, Manutenção, Sistema, Registro
- Barra lateral adaptável à largura útil da janela (já considerando zoom e escala do Windows): expandida a partir de 1200 px; abaixo disso recolhe sozinha para ícones e, ao abrir, fica por cima do conteúdo; abaixo de 640 px vira gaveta. Recolher manualmente em janela larga fica salvo
- Telas se reorganizam pela largura real do conteúdo (container queries), de 1024×640 a monitores grandes, em 125%/150% de escala e com zoom
- Badge **Nativo** ou **Demonstração**
- Badge de privilégio (Admin / Usuário padrão) e botão **Executar como admin**
- Alternar tema
- Indicador de zoom quando diferente de 100% (clique volta ao padrão)
- Indicador de carregamento na abertura e na troca de telas (e nas listas de inicialização/disco)
- Menu nativo (só no desktop): limpar histórico, abrir logs, verificar atualizações, releases, DevTools (F12), aumentar / diminuir / redefinir zoom, sair
- A janela abre no tamanho que cabe no monitor (maximizada em telas pequenas, como 1920×1080 a 150%)

### Bandeja e alertas (desktop)

Avisa sobre problemas importantes mesmo com a janela fechada, sem incomodar.

- **Ícone na bandeja** sempre que o app está aberto. Clique abre a janela; o menu (botão direito) tem: alertas ativos (clique leva à página que resolve), **Checkup rápido**, **Liberar espaço**, **Histórico**, **Configurações**, ligar/desligar os avisos, **Silenciar por 24 horas** e **Sair do WinCare**. Com alerta ativo, o ícone ganha um ponto âmbar e a dica (passar o mouse) diz qual é
- **Manter na bandeja ao fechar** (desligado por padrão): o X esconde a janela. Na primeira vez, uma notificação explica onde o app ficou. Para sair: **Sair** na bandeja ou no menu WinCare
- **Abrir com o Windows, minimizado na bandeja** (desligado por padrão): entrada em _Aplicativos de inicialização_ que abre só o ícone, sem a janela (o renderer nem é criado até você abrir). Aberto assim, fechar a janela também volta para a bandeja. Se o Windows bloquear a entrada, a tela avisa e tem o atalho para reativar. Na página Inicialização o próprio WinCare aparece como “manter”
- **Avisos** (ligados por padrão, cada um pode ser desligado):

| Alerta                       | Avisa quando                                                                                                                                                          | Para de avisar quando                    | Verifica a cada                                              | Lembra de novo depois de                                                         |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| Disco com problema           | o Windows marca um disco (interno, externo ou USB) como **Atenção** ou **Risco de falha** — o mesmo status da tela Disco, lido sem administrador (`Get-PhysicalDisk`) | 3 leituras seguidas sem problema (~1h30) | 30 min                                                       | 1 dia — e **na hora** se piorar (Atenção → Risco de falha) ou outro disco entrar |
| Disco do sistema quase cheio | menos de 10 GB livres ou 95% usado                                                                                                                                    | 12 GB livres e abaixo de 93%             | 5 min (sem processo externo)                                 | 1 dia                                                                            |
| Temperatura alta             | CPU ou GPU ≥ 90 °C em duas leituras seguidas                                                                                                                          | abaixo de 80 °C                          | 3 min (aproveita a leitura do Dashboard com a janela aberta) | 2 horas                                                                          |
| Antivírus desligado          | proteção em tempo real do Defender desligada **e** nenhum outro antivírus ativo                                                                                       | proteção ligada ou outro antivírus ativo | 30 min                                                       | 1 dia                                                                            |
| Windows Update atrasado      | 45 dias ou mais sem instalar atualizações                                                                                                                             | atualização recente                      | 6 h                                                          | 7 dias                                                                           |

- **Sem ser chato:** um aviso por problema (problema que some e volta cedo não avisa de novo), no máximo uma notificação a cada 10 minutos (vários problemas viram uma só), nada nos primeiros 2 minutos do app (5 quando abre com o Windows), nada enquanto a janela do WinCare está em foco (o painel de recomendações já mostra) e nada com os avisos silenciados. O estado fica salvo: reiniciar o PC não repete o aviso. Os limites de disco e temperatura são mais altos que os das recomendações porque a notificação interrompe
- Clicar na notificação abre o WinCare na página que resolve (Disco, Limpeza, Monitoramento, Jogos ou Início)
- **Disco com problema** também vira recomendação no Início (uma por disco: crítica em Risco de falha), então com a janela em foco o aviso aparece ali. Os contadores SMART de "Ver detalhes" (temperatura, desgaste, erros) continuam só na tela Disco: pedem administrador e o monitor nunca pede
- Com a janela escondida ou minimizada, o app para as leituras da interface (Início, processos, jogos); em segundo plano só o monitor leve do processo principal roda
- **Tamanho do painel da bandeja:** dá para diminuir o painel arrastando a borda de cima (altura), a da esquerda (largura) ou o canto; pelo botão "Painel compacto" do rodapé (volta com "Tamanho padrão"); ou com as setas do teclado no canto (Shift anda mais, Home volta ao padrão). Vai de 300 × 320 até o tamanho padrão (392 × 720) e fica guardado. Baixo, o painel esconde os gráficos e a recomendação; estreito, os cartões ficam mais enxutos.
- **Memória na bandeja:** a janela fechada para a bandeja sai da memória depois de 10 minutos escondida, se nada estiver rodando (abrir de novo volta na mesma tela); o painel da bandeja só é carregado quando o mouse passa sobre o ícone e também sai depois de 10 minutos escondido.

### Atualizações (desktop)

1. Ao abrir o app (se “Verificar ao iniciar” estiver ligado), consulta as tags de release no GitHub
2. Se a versão remota for maior, mostra popup: _Seu aplicativo está na versão X. Deseja baixar a versão Y mais atual?_
3. **Baixar agora** baixa o `WinCare-Windows-x64.exe`, confere o arquivo, troca o exe e reabre o app; se a versão nova não abrir, volta sozinho para a anterior (somente no exe da release)
4. Em desenvolvimento, o popup abre a página de releases

### Cliques mortos (herdado do Electron)

No WinCare em Electron a janela travava ao abrir uma aba por dois motivos (as regras continuam):

1. `<input>` / `<select>` nativos e Dialog Radix (foco / overlay). Use botões/presets e `ConfirmModal`.

- Várias ferramentas (SFC, DISM, Prefetch, Winsock…) pedem administrador
- UAC por comando, ou o app inteiro elevado (botão **Executar como admin** ou botão direito no exe → Executar como administrador)
- Itens de inicialização do sistema (HKLM) só mudam com o app elevado

### Dados locais

- Histórico, favoritos e preferências no `localStorage`
- Histórico de manutenção (tela Histórico): `%APPDATA%\WinCare\maintenance-history.json`
- Bandeja e alertas (opções e estado de cada aviso): `%APPDATA%\WinCare\background.json`
- Log do processo principal: `%APPDATA%\WinCare\logs\wincare.log`

### Atalhos

| Atalho                      | Ação                                                                                                      |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| **Alt + 1 … 8**             | Abre as páginas na ordem da barra lateral (Início … Histórico)                                            |
| **Alt + 0**                 | Abre as Configurações                                                                                     |
| **?** ou **F1**             | Mostra a lista de atalhos (também no botão de teclado da barra superior e em Exibir → Atalhos de teclado) |
| **Ctrl + K**                | Abre a busca de telas, ferramentas e configurações                                                        |
| **Ctrl + B**                | Recolhe / expande a barra lateral (em janela estreita, abre por cima do conteúdo)                         |
| **Ctrl + +** / **Ctrl + −** | Aumenta / diminui o zoom da interface (app desktop; também Ctrl + roda do mouse)                          |
| **Ctrl + 0**                | Volta o zoom para 100%                                                                                    |
| **Alt + T**                 | Vai para as notificações                                                                                  |
| **Esc**                     | Fecha diálogos e a barra lateral aberta por cima                                                          |
| **Setas / Home / End**      | Trocam a opção em grupos de escolha (filtros, agendamento, zoom) e nas abas                               |
| **F12**                     | DevTools (app desktop)                                                                                    |

### Introdução e checkup rápido

- Na primeira vez que o WinCare abre, uma **introdução em 4 passos**: o que o app faz e o que nunca faz, as preferências principais (interruptores), a sugestão de agendar a limpeza semanal e o que é o modo administrador. Dá para pular e rever em **Configurações → Introdução**
- **Checkup rápido** (card de Recomendações e fim da introdução): relê sistema, discos, inicialização, pastas e agendamentos em poucos segundos, sem alterar nada, e atualiza as recomendações com um resumo

### Estados e padrões visuais

- Toda lista carregada mostra **carregando** (esqueleto + o que está sendo feito), **erro** com “Tentar novamente” ou **vazio** explicando o porquê — regras em [design-system.md](design-system.md#4-estados)
- Só a abertura do app tem carregamento de tela inteira; trocar de página é imediato

### Acessibilidade

- Tudo funciona só com o teclado: link “Pular para o conteúdo” no primeiro Tab, foco sempre visível (também nos temas de contraste do Windows), ordem de Tab seguindo a tela
- Ao trocar de página o foco vai para o título (o Narrador anuncia a página) e o título da janela muda
- Diálogos prendem o foco, deixam o resto do app inerte para o Narrador, fecham com Esc e devolvem o foco ao botão que os abriu; o mesmo vale para a barra lateral aberta por cima
- Grupos de escolha são `radiogroup` e as seções das Configurações são abas (`tablist`); barras de progresso têm nome e valor; gráficos têm resumo em texto; operações longas anunciam início e fim
- Contraste AA (4,5:1 em texto, 3:1 em contornos de controles e foco) nos temas escuro e claro

---

## Mapa rápido das rotas

| Rota             | Tela                                                     |
| ---------------- | -------------------------------------------------------- |
| `/`              | Início                                                   |
| `/console`       | WinCare Admin Console: todos os comandos                 |
| `/ferramentas`   | Ferramentas (leva às telas abaixo que não estão no menu) |
| `/monitoramento` | Monitoramento                                            |
| `/reparo`        | Reparo                                                   |
| `/limpeza`       | Limpeza                                                  |
| `/disco`         | Disco                                                    |
| `/inicializacao` | Inicialização                                            |
| `/sistema`       | Sistema                                                  |
| `/redes`         | Internet                                                 |
| `/historico`     | Histórico de manutenção (antes e depois)                 |
| `/logs`          | Logs                                                     |
| `/configuracoes` | Configurações                                            |
