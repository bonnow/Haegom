# Code signing policy · 코드 서명 정책

> **Status: applying.** Haegom has applied (or is about to apply) to the SignPath Foundation open-source program. Until the application is accepted, the Windows installer is **not signed** and Windows shows a SmartScreen warning on first run.
>
> **상태: 신청 중이에요.** 승인되기 전까지 윈도우 설치 파일은 서명되지 않은 채로 나가고, 처음 열 때 경고가 떠요.

Once accepted: free code signing provided by [SignPath.io](https://signpath.io), certificate by [SignPath Foundation](https://signpath.org). The signature will name **SignPath Foundation** as the publisher.

## What is signed

- `Haegom-Setup-<version>.exe` (and its copy `Haegom-Setup.exe`) — the Windows installer and its uninstaller.
- Nothing else. The installer carries unmodified upstream programs (the Node.js runtime, PostgreSQL, Ollama). They keep their own publishers' signatures and are not re-signed by this project.

## How a release is built

1. A maintainer pushes a version tag (`v*`) to [`bonnow/Haegom`](https://github.com/bonnow/Haegom).
2. GitHub Actions ([`.github/workflows/installers.yml`](../.github/workflows/installers.yml)) builds the installer on a GitHub-hosted runner, from that tagged commit only. The workflow and the build scripts (`desktop/build/`) are part of this repository.
3. The installer is sent for signing. **Every signing request is approved by hand** by an approver listed below.
4. The signed installer is attached to the GitHub release for that tag.

No installer built on a personal computer is ever signed.

## Team roles

| Role | Who | What it means |
|---|---|---|
| Author (committer) | [Bon (@bonnow)](https://github.com/bonnow) | May change the source without further review. |
| Reviewer | [Bon (@bonnow)](https://github.com/bonnow) | Reviews every change that comes from someone who is not a committer, before it is merged. |
| Approver | [Bon (@bonnow)](https://github.com/bonnow) | Approves each signing request. |

All team members use multi-factor authentication for GitHub and for SignPath.

## Privacy

Haegom runs on the office's own computer and has no telemetry. What it sends over the network, and when, is listed in the [privacy policy](privacy.md).

## Reporting a problem

If you believe a signed Haegom installer is harmful or was not built from this repository, open an issue at <https://github.com/bonnow/Haegom/issues>, or report it to SignPath Foundation at <https://signpath.org>.
