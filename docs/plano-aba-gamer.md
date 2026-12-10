# Plano: aba Gamer

Rascunho de funcionalidades para a nova aba **Gamer** do WinCare (Tauri, branch `development`). Objetivo: mostrar, enquanto o usuário joga, se o PC está entregando o desempenho que pode (FPS, temperatura, uso), guardar um resumo de cada sessão e ajudar a deixar o Windows pronto para jogar — sem atrapalhar o jogo.

## Princípios

1. **Não atrapalhar o jogo.** A medição custa no máximo ~1% de CPU. Nada de pop-up ou notificação no meio da partida: avisos ficam para o fim da sessão.
2. **Nada de injeção.** Não injetar código no jogo nem desenhar por cima com ganchos de DirectX: é o que anticheat (Vanguard, EAC, BattlEye) pune. FPS vem dos eventos do próprio Windows.
3. **Nada de driver de kernel.** Leitores como o WinRing0 estão na lista de drivers vulneráveis da Microsoft e o Defender bloqueia. Só fontes do Windows e dos drivers de vídeo.
4. **Tudo reversível.** Cada ajuste do "Modo Jogo" guarda o estado anterior e volta sozinho ao sair.
5. **Regras do projeto:** sem campo de texto livre; textos em `t()` (pt/en/es); estados de carregamento/erro/vazio do design system.

## O que já existe e será reaproveitado

| Já tem                                                | Onde                                      |
| ----------------------------------------------------- | ----------------------------------------- |
| Uso, temperatura e memória da GPU (NVIDIA e AMD)      | `gpu.rs` (`nvidia-smi`, ADL do driver)    |
| Uso de CPU/RAM, lista de processos, encerrar processo | `system.rs`, `processes.rs`               |
| Plano de energia (trocar e voltar)                    | `system::power_plan`                      |
| Otimizar memória                                      | `MemoryOptimizerCard`                     |
| Teste de rede (latência)                              | `network.rs`                              |
| Histórico, notificações, mini painel da bandeja       | `history.rs`, `background.rs`, `panel.rs` |

## Funcionalidades

### Fase 1 — o essencial

**1. Painel ao vivo do jogo**

- Detecta o jogo: processo da janela em primeiro plano que está apresentando quadros (tela cheia ou sem borda).
- Mostra: **FPS** (atual, médio, 1% low), **gráfico de tempo de quadro** (onde aparecem os "engasgos"), **GPU** (uso, temperatura, VRAM), **CPU** (uso total e do jogo), **RAM** do jogo.
- Diagnóstico em uma frase: "Limitado pela GPU" (GPU ~99%), "Limitado pela CPU" (GPU baixa e um núcleo no talo), "FPS travado no limite do monitor/V-Sync".

**2. Sessões de jogo**

- Cada partida vira um registro: jogo, início, duração, FPS médio e 1% low, temperatura máxima da GPU, engasgos.
- Lista por jogo com a evolução ("FPS médio caiu 18% desde a semana passada") e entrada no Histórico.
- Resumo ao terminar (notificação do Windows, só depois que o jogo fecha).

**3. Modo Jogo (um clique, reversível)**

- Plano de energia de alto desempenho (já existe).
- Pausa as rotinas e alertas do WinCare durante o jogo.
- Sugere fechar apps pesados em segundo plano (lista com confirmação, como na tela de processos).
- Otimizar memória antes de começar (já existe).
- Ao fechar o jogo (ou desligar o modo), tudo volta como estava.

**4. Checagem "PC pronto para jogar"**

Cada item com explicação curta e, quando seguro, botão **Corrigir** (reversível):

- Monitor rodando abaixo da taxa máxima (ex.: 60 Hz num monitor de 144 Hz) — muito comum.
- Modo de Jogo do Windows desligado.
- Agendamento de GPU acelerado por hardware (HAGS).
- Gravação em segundo plano do Xbox Game Bar ligada (custa FPS).
- Plano de energia economizando.
- Driver de vídeo muito antigo (data do driver).
- Pouco espaço livre no disco dos jogos.

### Fase 2 — depois

- **Mini painel de jogo**: o mini painel da bandeja com FPS/temperaturas, sempre visível em jogos **sem borda/janela** (em tela cheia exclusiva o Windows não deixa nada por cima sem injeção — e não vamos injetar).
- **Biblioteca**: reconhece jogos da Steam, Epic, Xbox/Microsoft Store e Battle.net (manifestos no disco) para mostrar nome e ícone certos.
- **Comparar antes/depois**: "ativei o Modo Jogo → +12 FPS médio neste jogo".
- **Ping de jogos**: latência para regiões de servidores (lista fixa, sem digitar).
- **Alertas pós-jogo**: GPU passou de 85 °C, VRAM cheia, muitos engasgos — com a provável causa.

## Como medir (decisões técnicas)

### FPS e tempo de quadro

- Fonte: eventos de apresentação de quadros do Windows (**ETW**: `Microsoft-Windows-DxgKrnl` e `Microsoft-Windows-DXGI`). É o que o PresentMon e a Game Bar usam; funciona com DirectX 9–12, Vulkan e OpenGL e não toca no jogo.
- **Permissão**: uma sessão ETW em tempo real exige **administrador** ou o usuário no grupo **"Usuários de log de desempenho"**. Opções:
  - (a) adicionar o usuário ao grupo **uma vez** (pede admin uma vez; vale depois de sair e entrar no Windows) — **recomendado**;
  - (b) abrir o WinCare como administrador sempre que quiser medir FPS.
- **Implementação**: duas opções:
  - (a) **leitor ETW próprio em Rust**, só ativando mais um recurso da biblioteca `windows` que o app já usa (`Win32_System_Diagnostics_Etw`) — sem biblioteca nova, exe continua um arquivo só — **recomendado**, começando por uma prova de conceito;
  - (b) embutir o **PresentMon** (Intel, licença MIT) e ler a saída — mais pronto, mas é um segundo exe para extrair, assinar e manter.

### Temperaturas

- **GPU**: confiável pelo driver (já temos NVIDIA e AMD). Falta Intel Arc (verificar na prova de conceito).
- **CPU**: hoje vem da "zona térmica" do Windows, que **não é a temperatura do processador** (por isso aparece 17 °C). Medir a temperatura real exige driver de kernel, que não vamos usar. Proposta:
  - usar a leitura do **LibreHardwareMonitor** ou do **HWiNFO** quando o usuário já tiver um deles aberto (os dois expõem os sensores para outros programas);
  - sem eles, mostrar "Temperatura da CPU indisponível" com o porquê, em vez de um número errado;
  - corrigir também o Monitoramento e o mini painel, que mostram o mesmo número errado hoje.

### Custo da medição

- Leitura de GPU a cada 1–2 s (já existe), ETW agregado em blocos de 1 s, nada de gravar cada quadro em disco.
- Meta medida no exe: menos de 1% de CPU e menos de 30 MB extras durante o jogo.

## Etapas sugeridas

1. **Prova de conceito do FPS** (Rust + ETW): mede FPS e tempo de quadro de um jogo real, mede o custo, confirma a regra do grupo "Usuários de log de desempenho".
2. **Aba Gamer (Fase 1, itens 1 e 2)**: rota `/gamer` na barra lateral, painel ao vivo e sessões.
3. **Checagem "PC pronto para jogar"** (item 4).
4. **Modo Jogo** (item 3).
5. **Temperatura da CPU honesta** (LibreHardwareMonitor/HWiNFO ou "indisponível"), também no Monitoramento e no mini painel.
6. Fase 2, em ordem de valor: mini painel de jogo, biblioteca, comparar antes/depois.

Cada etapa com testes (Rust, vitest, e2e no modo demonstração), traduções e verificação no exe Tauri — **parando na hora se o usuário estiver jogando e pedir**.

## Decisões tomadas

1. Permissão do FPS: grupo **"Usuários de log de desempenho"** (sem admin). Sem o grupo, a aba explica como entrar nele.
2. Motor do FPS: **leitor ETW próprio em Rust** (`fps.rs`), sem PresentMon.
3. Temperatura da CPU: lida do **LibreHardwareMonitor/OpenHardwareMonitor** (WMI) quando um deles está aberto; sem eles, "—" com a dica de abrir.
4. Fases 1 e 2 feitas juntas.

## O que foi feito (fases 1 e 2)

**Rust (`tauri-poc/src-tauri/src/`)**

- `fps.rs`: sessão ETW em tempo real ("WinCare-FPS") com os eventos `Present_Start` do DXGI (id 42) e do D3D9 (id 1). FPS pela média dos intervalos entre quadros (não pela contagem por segundo, que oscila com a entrega em blocos do ETW); 1% low = 1000 / p99 do tempo de quadro. Por processo, vale a janela (swapchain) que mais desenha.
- `gamer.rs`: monitor que roda a cada 1 s. Reconhece o jogo (pasta da biblioteca, tela cheia ou marcado pelo usuário; navegadores, players e launchers ficam de fora), guarda a partida em `gamer/sessions.json` (mín. 1 min e 100 quadros, até 300 partidas), avisa no fim da partida, detecta o gargalo (GPU ≥ 95%, CPU com GPU < 85% e um núcleo ≥ 90%, ou FPS no limite do monitor), conta engasgos (> 33,4 ms e > 2,5× a média) e faz o Modo Jogo (plano de alto desempenho + otimizar memória; o plano anterior volta ao desligar, ao fechar o jogo se ligou sozinho, ao sair do WinCare, ou no próximo início se o app foi derrubado). O ETW só roda com "Registrar as partidas sozinho", com o FPS sobre o jogo ligado ou com a aba aberta. A sessão ETW é fechada ao sair do app (ela sobreviveria ao processo). Custo medido no exe: abaixo de 1% de um núcleo com o ETW ligado (o leitor sozinho, 0%).
- `gamer_checks.rs`: "PC pronto para jogar" (taxa do monitor, Modo de Jogo do Windows, gravação da Game Bar, HAGS, plano de energia, idade do driver, espaço nos discos dos jogos) e as correções. A taxa do monitor volta sozinha em 15 s sem confirmação (e ao sair da tela).
- `games_library.rs`: Steam (`libraryfolders.vdf` + `appmanifest_*.acf`), Epic (manifestos `.item`), GOG (registro), Xbox (`X:\XboxGames`), e Battle.net, EA, Ubisoft e Riot pelo registro de desinstalação.
- Modo Jogo pausa os alertas (`background.rs`) e as rotinas agendadas (`scheduler.rs`).
- Ping: conexão TCP 443 até 6 regiões da AWS (melhor de 3), em paralelo.
- `src/bin/fps-probe.rs`: ferramenta de desenvolvimento que mostra o FPS de cada processo no terminal.

**Tela (`src/`)**

- Rota `/gamer` (barra lateral, grupo Sistema): painel ao vivo, Modo Jogo (com programas pesados para fechar, com confirmação), PC pronto para jogar, partidas (resumo por jogo, evolução e comparação com/sem Modo Jogo, avisos), jogos instalados, ping e opções.
- Rota `/overlay-jogo`: faixa de FPS numa janela transparente, sem foco e sem clique (só em jogos em janela ou sem borda).
- Modo demonstração no navegador (`src/lib/wincare/gamer.ts`).
- `scripts/i18n-check.cjs` passou a ler também os textos `t()`/`tf()` do Rust.

**Ficou de fora (para decidir)**

- Partidas no **Histórico** de manutenção: ficam só na aba Gamer, porque o Histórico conta manutenções (resumo semanal, filtros, exportação) e um tipo novo mudaria essas contas.
- Leitura do **HWiNFO** (memória compartilhada) e a correção da temperatura da CPU no Monitoramento e no mini painel.
- Ícone do jogo e Battle.net/EA/Ubisoft pelos arquivos próprios de cada launcher (hoje vêm do registro do Windows).
