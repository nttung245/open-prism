<div align="center">

<img src="packaging/open-prism.svg" alt="Open Prism logo" width="96" height="96">

# Open Prism

**The open-source LaTeX editor with an AI assistant.<br>Bring any LLM, and keep your work on your own machine.**

[![CI](https://github.com/nttung245/open-prism/actions/workflows/ci.yml/badge.svg)](https://github.com/nttung245/open-prism/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nttung245/open-prism?sort=semver)](https://github.com/nttung245/open-prism/releases)
[![Docker image](https://img.shields.io/badge/docker-ghcr.io%2Fnttung245%2Fopen--prism-2496ED?logo=docker&logoColor=white)](https://github.com/nttung245/open-prism/pkgs/container/open-prism)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**English** · [Tiếng Việt](README.vi.md) · [简体中文](README.zh-CN.md)

[Quickstart](#quickstart) · [Architecture](#architecture)

<img src="assets/readme/workspace.webp" alt="Open Prism: the LaTeX source, the compiled PDF, and the AI assistant proposing two fixes as a diff to accept or reject" width="100%">

</div>

## Why Open Prism

OpenAI Prism, the AI writing environment for LaTeX, shuts down on **January 1, 2027**. Open Prism
is an open-source alternative that you run yourself:

- **Your choice of model.** OpenAI, Anthropic, Gemini, DeepSeek, Mistral, OpenRouter, Groq, xAI
  and OpenCode Go, or local models through Ollama, vLLM, LM Studio and llama.cpp.
- **Your files stay yours.** Projects are plain folders of `.tex` files on your disk. The app
  listens on `127.0.0.1` by default. You choose which model providers and MCP clients can
  access your work.
- **The AI proposes, you decide.** Every edit arrives as a diff that you accept or reject.
  Nothing is written before you decide, and every change lands in a version history that you
  can roll back.
- **Bring your projects with you.** Import ZIP exports from Prism, Overleaf and arXiv, or turn
  a PDF or Word document into an editable LaTeX project.

## Quickstart

Open Prism runs on your own computer. Pick one way to install it:

| You have | Use | What you need |
|---|---|---|
| Linux (x64 or arm64) | [the prebuilt package](#linux-prebuilt-package) | Docker, for TeX Live |
| macOS, Windows or Linux | [the Docker image](#docker-macos-windows-linux) | Docker Desktop or Docker |
| Any machine with a toolchain | [a build from source](#build-from-source) | Rust, Node.js 22, pnpm, just, Docker |

### Linux: prebuilt package

Download `open-prism-<version>-linux-x64.tar.gz` (or `-arm64`) from
[Releases](https://github.com/nttung245/open-prism/releases), then:

```sh
docker pull texlive/texlive:latest   # TeX Live, once: a 2.6 GB download
tar -xzf open-prism-<version>-linux-x64.tar.gz
cd open-prism-<version>-linux-x64
./open-prism                         # starts Open Prism and opens the sign-in page
```

### Docker: macOS, Windows, Linux

Save [`compose.yaml`](compose.yaml) in a folder, then in that folder:

```sh
docker compose up -d              # downloads the image the first time, then starts Open Prism
docker compose logs open-prism    # shows the sign-in link
```

The image holds everything, TeX Live included, for amd64 and arm64 (Apple Silicon too).

### Build from source

```sh
git clone https://github.com/nttung245/open-prism.git && cd open-prism
just tex-pull   # TeX Live as a Docker image, once
just build      # release build of the API and the web app
just start      # runs both and prints a sign-in link
```

### Connect a model

1. Open **Settings** with the gear on the project list. Under **Add a provider**, pick the type,
   paste your API key and click **Add provider**.
2. Click **Test connection**: it lists the provider's models.
3. Under **Models**, choose a model for **Agent** (the assistant) and, if you like, a quicker
   one for **Fast** (quick actions, suggestions, Image to LaTeX). Click **Save models**.
4. Create a project, compile it with `Ctrl+Enter`, and open the assistant with the robot
   button.

### Write and navigate

- **Completion** opens while you type: LaTeX commands and environments, your project's own macros,
  the labels for `\ref`, the citation keys for `\cite`, and file paths for `\input` and
  `\includegraphics`. Enter or Tab accepts, Esc closes, and Ctrl+Space opens it by hand. It offers
  only labels and keys that your project already has.
- **Outline**, next to **Files**, lists the chapters and sections in the order of the document,
  across included files, with their numbers from the last PDF. Click one to go to it; the heading
  you are working under is highlighted.
- **Search the project** with Ctrl+Shift+F (Cmd+Shift+F on a Mac) or the magnifier next to
  **Outline**. It finds text in every text file, open or not; click a result to go to it. It can
  match case, whole words or a regular expression. Ctrl+F finds and replaces in the open file.
- **Pick up where you left off.** A project opens again with the same tabs, the cursor and scroll
  position in each file, and the same place in the PDF. Your browser remembers this, so another
  browser or computer starts at the main file.
- **Restore a deleted project.** For 30 days it waits under **Recently deleted**, below the project
  list, with its files, history and conversations. After that it is deleted for good. You can also
  delete it for good there at once, which frees its disk space.

### Appearance

Under **Appearance** in Settings, choose a light or dark theme, or follow the system. Pick an
accent color for buttons, links and selections, and a background tint (neutral, accent, warm or
cool) that works in both themes. The choice is saved in each browser.

### Connect an external MCP client

1. Open **Settings** and, under **MCP connections**, create a token for the client. Copy it when
   it appears. Tokens expire after 30 days and can be revoked from the same section. Changing or
   resetting an account password also revokes its MCP tokens.
2. Set the client's transport to **Streamable HTTP**. Use the server URL shown there and send
   the token as `Authorization: Bearer <token>`. For a client running on another machine or in the
   cloud, use the reachable HTTPS address of your server-mode instance, such as
   `https://prism.example.org/api/mcp`.
3. Ask the client to list your projects and read a file. It can also start a LaTeX compilation,
   retrieve diagnostics, and submit a proposed edit. For an edit, open the project’s assistant and
   select the returned `MCP · <file>` conversation to apply or reject the changes.

For example, add this to your [Codex MCP configuration](https://developers.openai.com/codex/mcp/)
and set `OPENPRISM_MCP_TOKEN` in the environment that starts Codex.

```toml
[mcp_servers.open-prism]
url = "http://127.0.0.1:3737/api/mcp"
bearer_token_env_var = "OPENPRISM_MCP_TOKEN"
```

The endpoint uses personal bearer tokens and works with clients that support custom bearer
credentials. A token can reach the projects its owner can access in server mode, or all projects
in a single-user installation. MCP tools are `list_projects`, `list_files`, `read_file`,
`propose_edit`, `compile_project`, and `get_compile_result`.

### Import Word documents

On the projects page, choose **Import** › **Word document** and select a `.docx` or Word 97–2003
`.doc` file up to 25 MiB. Open Prism creates a project with `main.tex` and the embedded images.
Headings, lists, tables, and Word equations are converted to LaTeX. Complex layouts can look
different after conversion.

Word import runs on the Open Prism server without an AI provider. The Docker image includes Pandoc
and LibreOffice Writer. For a native package or a source build, make `pandoc` (version 3) available
on the server's `PATH`. Legacy `.doc` import also needs `libreoffice` (LibreOffice Writer).
[Install Pandoc 3](https://pandoc.org/installing.html).

### Convert files

On the projects page, choose **Import** › **Convert files**, pick a conversion and upload up to
25 MiB. Open Prism processes the files on its server and downloads the result directly.

| Conversion | Result | Server commands |
| --- | --- | --- |
| Word (`.doc`, `.docx`) → PDF | One PDF | `libreoffice` (Writer) |
| PDF → Word | Editable text in a `.docx` file | `pdftotext`, `pandoc` 3 |
| PDF → text | UTF-8 `.txt` file | `pdftotext` |
| JPG / PNG → PDF | Up to 20 images in one PDF, in the page order you set | `img2pdf` |

PDF text extraction uses the document's text layer. Run OCR on scans first. Word exports
from PDF contain text only, so the original images and page layout are omitted.
The Docker image includes these commands. For a native installation, put the commands for
the conversions you use on the server's `PATH` (`pdftotext` is in `poppler-utils`).

## Architecture

```mermaid
flowchart LR
    browser["Browser"] --> web["Next.js web app<br/>Node 22 · 127.0.0.1:3737"]
    web -- "/api/* (streamed)" --> api["open-prism-api<br/>Rust · Axum · 127.0.0.1:8787"]
    api --> files[("Projects<br/>plain folders")]
    api --> db[("SQLite<br/>settings, chats, jobs")]
    api --> history[("Version history<br/>git")]
    api --> tex["TeX Live in Docker<br/>no network access"]
    api --> llm["The LLM provider<br/>you chose"]
```

| Layer | Built with |
|---|---|
| Backend | Rust, Axum, Tokio, SQLite (sqlx), libgit2, [genai](https://github.com/jeremychone/rust-genai) for LLM providers, hayro and lopdf for PDF pages and text |
| Frontend | Next.js 16, React 19, TypeScript, CodeMirror 6, pdf.js, TanStack Query, Tailwind CSS 4 |
| TeX | The official TeX Live image, latexmk and SyncTeX; Tectonic or a native TeX Live also work |
| Quality | Rust and TypeScript unit tests, end-to-end tests in Chromium against a fake model, clippy, Biome and cargo-deny in CI on every pull request; release builds with verifiable build provenance |

- **One entry point.** The Rust API only listens on `127.0.0.1`. The Next.js server serves
  the pages and forwards `/api/*` to it through a streaming route.
- **Background jobs.** Long work, such as a PDF import, runs in steps whose state is kept in
  the database, so a job interrupted by a restart resumes where it stopped.
- **Fair use of the model.** Background requests share a gate that allows three at a time
  per provider and waits out rate limits, so chat and suggestions never queue behind a job.
