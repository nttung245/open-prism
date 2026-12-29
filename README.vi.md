<div align="center">

<img src="packaging/open-prism.svg" alt="Logo Open Prism" width="96" height="96">

# Open Prism

**Trình soạn LaTeX mã nguồn mở có trợ lý AI.<br>Dùng mô hình ngôn ngữ nào cũng được, mọi dữ liệu nằm trên máy của bạn.**

[![CI](https://github.com/nttung245/open-prism/actions/workflows/ci.yml/badge.svg)](https://github.com/nttung245/open-prism/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/nttung245/open-prism?sort=semver)](https://github.com/nttung245/open-prism/releases)
[![Docker image](https://img.shields.io/badge/docker-ghcr.io%2Fnttung245%2Fopen--prism-2496ED?logo=docker&logoColor=white)](https://github.com/nttung245/open-prism/pkgs/container/open-prism)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

[English](README.md) · **Tiếng Việt** · [简体中文](README.zh-CN.md)

[Bắt đầu nhanh](#bắt-đầu-nhanh) · [Kiến trúc hệ thống](#kiến-trúc-hệ-thống)

<img src="assets/readme/workspace.webp" alt="Open Prism: mã LaTeX, bản PDF đã biên dịch, và trợ lý AI đề xuất hai chỗ sửa dưới dạng diff để chấp nhận hay từ chối" width="100%">

</div>

## Vì sao có Open Prism

OpenAI Prism, môi trường viết LaTeX có AI của OpenAI, sẽ ngừng hoạt động vào **ngày 1/1/2027**.
Open Prism là bản thay thế mã nguồn mở mà bạn tự chạy:

- **Bạn tự chọn mô hình.** OpenAI, Anthropic, Gemini, DeepSeek, Mistral, OpenRouter, Groq, xAI
  và OpenCode Go, hoặc mô hình chạy ngay trên máy qua Ollama, vLLM, LM Studio và llama.cpp.
- **File vẫn là của bạn.** Mỗi project là một thư mục `.tex` bình thường trên ổ đĩa. Ứng dụng mặc
  định lắng nghe ở `127.0.0.1`. Bạn chọn nhà cung cấp mô hình và MCP client được truy cập dự án.
- **AI đề xuất, bạn quyết định.** Mọi chỉnh sửa hiện ra dưới dạng diff để bạn chấp nhận hay từ
  chối. Không có gì được ghi trước khi bạn quyết, và mọi thay đổi đều vào lịch sử phiên bản để
  có thể quay lại.
- **Mang theo project cũ.** Nhập file ZIP xuất từ Prism, Overleaf và arXiv, hoặc chuyển
  PDF và tài liệu Word thành project LaTeX có thể chỉnh sửa.

## Bắt đầu nhanh

Open Prism chạy ngay trên máy của bạn. Chọn một cách cài:

| Bạn dùng | Cách cài | Cần có |
|---|---|---|
| Linux (x64 hoặc arm64) | [gói dựng sẵn](#linux-gói-dựng-sẵn) | Docker, để chạy TeX Live |
| macOS, Windows hoặc Linux | [image Docker](#docker-macos-windows-linux) | Docker Desktop hoặc Docker |
| Máy có sẵn bộ công cụ lập trình | [build từ mã nguồn](#build-từ-mã-nguồn) | Rust, Node.js 22, pnpm, just, Docker |

### Linux: gói dựng sẵn

Tải `open-prism-<version>-linux-x64.tar.gz` (hoặc `-arm64`) ở trang
[Releases](https://github.com/nttung245/open-prism/releases), rồi chạy:

```sh
docker pull texlive/texlive:latest   # TeX Live, chỉ cần một lần: tải khoảng 2,6 GB
tar -xzf open-prism-<version>-linux-x64.tar.gz
cd open-prism-<version>-linux-x64
./open-prism                         # khởi động Open Prism và mở trang đăng nhập
```

### Docker: macOS, Windows, Linux

Lưu file [`compose.yaml`](compose.yaml) vào một thư mục, rồi chạy trong thư mục đó:

```sh
docker compose up -d              # lần đầu sẽ tải image, sau đó khởi động Open Prism
docker compose logs open-prism    # hiện link đăng nhập
```

Image chứa sẵn mọi thứ, kể cả TeX Live, cho cả amd64 và arm64 (chạy được trên Apple Silicon).

### Build từ mã nguồn

```sh
git clone https://github.com/nttung245/open-prism.git && cd open-prism
just tex-pull   # TeX Live dạng image Docker, chỉ cần một lần
just build      # build bản release của API và web app
just start      # chạy cả hai và in ra link đăng nhập
```

### Kết nối mô hình

1. Mở **Settings** bằng nút bánh răng ở danh sách project. Ở mục **Add a provider**, chọn loại
   provider, dán API key rồi bấm **Add provider**.
2. Bấm **Test connection** để xem danh sách mô hình của provider.
3. Ở mục **Models**, chọn một mô hình cho **Agent** (trợ lý) và, nếu muốn, một mô hình nhanh
   hơn cho **Fast** (thao tác nhanh, gợi ý khi gõ, ảnh thành LaTeX). Bấm **Save models**.
4. Tạo một project, biên dịch bằng `Ctrl+Enter`, và mở trợ lý bằng nút hình robot.

### Viết và di chuyển trong tài liệu

- **Gợi ý hoàn thành** hiện ra khi bạn gõ: lệnh và môi trường LaTeX, macro của project, label cho
  `\ref`, khóa trích dẫn cho `\cite`, đường dẫn tệp cho `\input` và `\includegraphics`. Nhấn Enter
  hoặc Tab để nhận, Esc để đóng, Ctrl+Space để tự mở. Danh sách chỉ có label và khóa trích dẫn đã
  có trong project.
- **Outline**, cạnh **Files**, liệt kê chương và mục theo đúng thứ tự trong tài liệu, kể cả ở các
  tệp được include, kèm số chương, mục như trong PDF gần nhất. Bấm vào một mục để tới đó; mục bạn
  đang viết được tô sáng.
- **Tìm trong toàn project** bằng Ctrl+Shift+F (Cmd+Shift+F trên Mac) hoặc nút kính lúp cạnh
  **Outline**. Tìm trong mọi tệp văn bản, kể cả tệp chưa mở; bấm vào kết quả để tới đó. Có thể
  phân biệt hoa thường, tìm nguyên từ hoặc dùng biểu thức chính quy. Ctrl+F tìm và thay thế
  trong tệp đang mở.
- **Mở lại đúng chỗ đang làm.** Project mở lại với các tab cũ, vị trí con trỏ và vị trí cuộn trong
  từng tệp, và đúng chỗ đang xem trong PDF. Trình duyệt ghi nhớ những điều này, nên trình duyệt
  hoặc máy khác sẽ bắt đầu từ tệp chính.
- **Khôi phục project đã xóa.** Project nằm trong **Recently deleted**, bên dưới danh sách project,
  thêm 30 ngày cùng với tệp, lịch sử và các cuộc trò chuyện. Hết 30 ngày thì bị xóa hẳn. Bạn cũng có
  thể xóa hẳn ngay tại đó để lấy lại dung lượng đĩa.

### Giao diện

Ở mục **Appearance** trong Settings, chọn giao diện sáng, tối hoặc theo hệ thống. Chọn màu nhấn
cho nút, liên kết và vùng chọn, cùng sắc nền (trung tính, theo màu nhấn, ấm hoặc lạnh) dùng được
cho cả hai chế độ. Lựa chọn được lưu riêng trên từng trình duyệt.

### Kết nối model bên ngoài qua MCP

Mở **Settings**, đến mục **MCP connections** và tạo token riêng cho client. Dùng URL `/api/mcp`
hiển thị ở đó với transport **Streamable HTTP** và header `Authorization: Bearer <token>`. Nếu
client chạy ở máy khác hoặc trên cloud, dùng địa chỉ HTTPS của Open Prism ở server mode. Token có
hạn 30 ngày và có thể thu hồi ngay trong mục này.

Model có thể liệt kê dự án theo quyền của tài khoản, đọc tệp văn bản, chạy biên dịch LaTeX, xem
chẩn đoán và gửi đề xuất sửa. Để duyệt đề xuất, mở trợ lý trong dự án rồi chọn hội thoại
`MCP · <tên tệp>`. [Ví dụ cấu hình Codex](README.md#connect-an-external-mcp-client).

### Nhập tài liệu Word

Trên trang danh sách project, chọn **Import** › **Word document** và mở tệp `.docx` hoặc
`.doc` (Word 97–2003) tối đa 25 MiB.
Open Prism tạo project với `main.tex` và các ảnh nhúng. Tiêu đề, danh sách, bảng và công thức
Word được chuyển sang LaTeX. Bố cục phức tạp có thể hiển thị khác bản gốc.

Tính năng chạy trên máy chủ Open Prism và không cần mô hình AI. Bản Docker có sẵn Pandoc
và LibreOffice Writer. Với gói Linux hoặc bản build từ mã nguồn, đưa `pandoc` (phiên bản 3) vào
`PATH` của máy chủ. Để nhập tệp `.doc`, cài thêm LibreOffice Writer (`libreoffice`).
[Hướng dẫn cài Pandoc 3](https://pandoc.org/installing.html).

### Chuyển đổi tệp

Trên trang danh sách project, chọn **Import** › **Convert files**, chọn kiểu chuyển đổi rồi tải
lên tối đa 25 MiB. Máy chủ Open Prism xử lý tệp và trả kết quả để tải xuống trực tiếp.

| Chuyển đổi | Kết quả | Lệnh trên máy chủ |
| --- | --- | --- |
| Word (`.doc`, `.docx`) → PDF | Một tệp PDF | `libreoffice` (Writer) |
| PDF → Word | Văn bản có thể chỉnh sửa trong tệp `.docx` | `pdftotext`, `pandoc` 3 |
| PDF → văn bản | Tệp `.txt` mã hóa UTF-8 | `pdftotext` |
| JPG / PNG → PDF | Gộp tối đa 20 ảnh, mỗi ảnh một trang theo thứ tự đã chọn | `img2pdf` |

PDF dạng bản quét cần chạy OCR trước khi trích xuất chữ. Bản Word lấy phần văn bản từ PDF.
Bản Docker có sẵn các lệnh trên. Nếu cài trực tiếp, thêm các lệnh cần dùng vào `PATH` của
máy chủ (`pdftotext` thuộc gói `poppler-utils`).

## Kiến trúc hệ thống

```mermaid
flowchart LR
    browser["Trình duyệt"] --> web["Web app Next.js<br/>Node 22 · 127.0.0.1:3737"]
    web -- "/api/* (truyền luồng)" --> api["open-prism-api<br/>Rust · Axum · 127.0.0.1:8787"]
    api --> files[("Project<br/>thư mục thường")]
    api --> db[("SQLite<br/>cài đặt, hội thoại, job")]
    api --> history[("Lịch sử phiên bản<br/>git")]
    api --> tex["TeX Live trong Docker<br/>không có mạng"]
    api --> llm["Nhà cung cấp mô hình<br/>bạn chọn"]
```

| Tầng | Công nghệ |
|---|---|
| Backend | Rust, Axum, Tokio, SQLite (sqlx), libgit2, [genai](https://github.com/jeremychone/rust-genai) cho các provider LLM, hayro và lopdf để dựng trang và đọc chữ trong PDF |
| Frontend | Next.js 16, React 19, TypeScript, CodeMirror 6, pdf.js, TanStack Query, Tailwind CSS 4 |
| TeX | Image TeX Live chính thức, latexmk và SyncTeX; Tectonic hoặc TeX Live cài trên máy cũng dùng được |
| Chất lượng | Unit test Rust và TypeScript, test end-to-end trên Chromium với một mô hình giả, clippy, Biome và cargo-deny chạy trong CI ở mọi pull request; bản phát hành có chứng nhận nguồn gốc kiểm chứng được |

- **Một cổng vào duy nhất.** API Rust chỉ lắng nghe ở `127.0.0.1`. Server Next.js phục vụ giao
  diện và chuyển tiếp `/api/*` sang API qua một route truyền luồng.
- **Job chạy nền.** Việc dài như nhập PDF chạy theo từng bước, trạng thái lưu trong cơ sở dữ
  liệu, nên một job bị ngắt do khởi động lại sẽ chạy tiếp từ chỗ dừng.
- **Dùng mô hình công bằng.** Các yêu cầu chạy nền đi qua một cổng chung, cho phép tối đa ba yêu
  cầu cùng lúc với mỗi provider và chờ khi bị giới hạn tần suất. Nhờ vậy chat và gợi ý không bao
  giờ phải xếp hàng sau một job.
