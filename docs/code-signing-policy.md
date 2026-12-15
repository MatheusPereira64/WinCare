# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org)

> Status: WinCare is applying to the SignPath Foundation. Until it is approved, WinCare releases are **not signed** yet.

## What is signed

Only the Windows executables built by this repository's GitHub Actions workflow
([`.github/workflows/release.yml`](../.github/workflows/release.yml)) from the
tagged source code are signed:

- `WinCare-Windows-x64.exe` (the app; no installer, no extraction needed)
- the `WinCare.exe` inside `WinCare-Windows-x64.zip`

Binaries built on a developer's computer are never signed. Every release is built
from a `v*` tag in this repository, and each signing request is approved by hand
before the release is published.

## Team roles

WinCare is maintained by a single person.

| Role                     | Members                                                 |
| ------------------------ | ------------------------------------------------------- |
| Committers and reviewers | [MatheusPereira64](https://github.com/MatheusPereira64) |
| Approvers                | [MatheusPereira64](https://github.com/MatheusPereira64) |

Changes from anyone outside this list arrive as pull requests and are reviewed by a
committer before they are merged. All team members use multi-factor authentication
on GitHub and SignPath.

## Privacy policy

WinCare runs on your computer and has no account, no telemetry, no analytics and no
advertising. Your history, settings and logs stay on your computer, in
`%APPDATA%\WinCare`.

This program will not transfer any information to other networked systems unless
specifically requested by the user or the person installing or operating it. The
only network requests WinCare makes are these:

| When                                                                                                        | Server                                                         | What is sent                                                                           | How to turn it off                                                 |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Update check: when WinCare opens and every 6 hours while it runs (on by default), and when you click update | `api.github.com` and `github.com` (this repository's releases) | A normal web request; no personal data                                                 | In **Configurações**, turn off **Verificar atualizações ao abrir** |
| Speed test, only when you click it                                                                          | `speed.cloudflare.com`                                         | Test data to measure download and upload speed                                         | Don't run the test                                                 |
| Only when you click **Procurar driver novo** in **Gamer → PC pronto para jogar**                            | `drivers.amd.com` or `www.nvidia.com`                          | The model and driver version of your graphics card, to find the latest driver          | Don't click that button                                            |
| When you open **Programas**, to list program updates                                                        | Microsoft's Windows Package Manager (winget) catalog           | winget downloads its package catalog; the list of your programs stays on your computer | Don't open **Programas**                                           |

The privacy policies of those services apply to those requests:
[GitHub](https://docs.github.com/site-policy/privacy-policies/github-general-privacy-statement),
[Cloudflare](https://www.cloudflare.com/privacypolicy/),
[AMD](https://www.amd.com/en/legal/privacy.html),
[NVIDIA](https://www.nvidia.com/en-us/about-nvidia/privacy-policy/) and
[Microsoft](https://privacy.microsoft.com/privacystatement).

## Changes to your system

WinCare is a maintenance tool, so some of its tools change Windows settings or
delete files. Each of them is shown with what it does before it runs, asks for
confirmation, and, where Windows allows it, can be undone:

- Files are moved to the Recycle Bin, not deleted, unless the tool says otherwise.
- Registry entries are backed up to `%APPDATA%\WinCare\registry-backups\` before
  they are removed.
- A system restore point can be created before repairs.
- Commands that need administrator rights ask through the normal Windows UAC prompt.

## Removing WinCare

WinCare has no installer. To remove it completely:

1. In **Configurações**, turn off **Abrir com o Windows** and delete any routines in
   **Agendamento** (this removes the `WinCare` value in
   `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` and the `WinCare-Limpeza` and
   `WinCare-Verificacao` scheduled tasks).
2. Close WinCare and delete `WinCare-Windows-x64.exe`.
3. Delete the shortcuts `WinCare.lnk` in the Start menu and on the desktop, if you
   created them, and unpin it from the taskbar.
4. Delete the folder `%APPDATA%\WinCare` (history, settings and logs) and the key
   `HKCU\Software\Classes\AppUserModelId\com.wincare.desktop`.
