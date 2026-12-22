//! File-in, file-out conversions that run locally on the Open Prism server.

use std::io;
use std::path::Path;

use axum::Router;
use axum::body::Body;
use axum::extract::multipart::MultipartError;
use axum::extract::{DefaultBodyLimit, Multipart, Path as RoutePath, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use futures_util::StreamExt;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio_util::io::ReaderStream;

use super::projects::content_disposition;
use crate::auth::CurrentUser;
use crate::converters::{CONVERSIONS, office_command, run_converter, validate_doc, validate_docx};
use crate::error::ApiError;
use crate::state::AppState;

const MIB: usize = 1024 * 1024;
const MAX_UPLOAD: usize = 25 * MIB;
const MAX_IMAGES: usize = 20;
const MAX_TEXT: usize = 10 * MIB;
const MAX_OUTPUT: u64 = 50 * MIB as u64;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Conversion {
    WordToPdf,
    PdfToWord,
    ImagesToPdf,
    PdfToText,
}

impl Conversion {
    fn input_extension(self, extension: &str) -> Result<&'static str, ApiError> {
        match (self, extension) {
            (Self::WordToPdf, "doc") => Ok("doc"),
            (Self::WordToPdf, "docx") => Ok("docx"),
            (Self::PdfToWord | Self::PdfToText, "pdf") => Ok("pdf"),
            (Self::ImagesToPdf, "jpeg" | "jpg") => Ok("jpg"),
            (Self::ImagesToPdf, "png") => Ok("png"),
            (Self::WordToPdf, _) => {
                Err(ApiError::bad_request("Choose a Word (.doc or .docx) file."))
            }
            (Self::PdfToWord | Self::PdfToText, _) => {
                Err(ApiError::bad_request("Choose a PDF (.pdf) file."))
            }
            (Self::ImagesToPdf, _) => Err(ApiError::bad_request("Choose JPG or PNG images.")),
        }
    }

    fn output_type(self) -> (&'static str, &'static str) {
        match self {
            Self::WordToPdf | Self::ImagesToPdf => ("pdf", "application/pdf"),
            Self::PdfToWord => (
                "docx",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            Self::PdfToText => ("txt", "text/plain; charset=utf-8"),
        }
    }
}

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/conversions/{format}",
        post(convert).layer(DefaultBodyLimit::max(MAX_UPLOAD + MIB)),
    )
}

/// Accept repeated multipart `file` fields in page order for image conversions.
async fn convert(
    State(state): State<AppState>,
    _: CurrentUser,
    RoutePath(format): RoutePath<String>,
    mut multipart: Multipart,
) -> Result<Response, ApiError> {
    let conversion = match format.as_str() {
        "word-to-pdf" => Conversion::WordToPdf,
        "pdf-to-word" => Conversion::PdfToWord,
        "images-to-pdf" => Conversion::ImagesToPdf,
        "pdf-to-text" => Conversion::PdfToText,
        _ => return Err(ApiError::not_found("This conversion is not supported.")),
    };
    let work = tempfile::tempdir_in(&state.paths.tmp).map_err(ApiError::internal)?;
    let mut inputs = Vec::new();
    let mut first_stem = String::new();
    let mut total = 0;
    while let Some(mut field) = multipart.next_field().await.map_err(upload_error)? {
        if field.name() != Some("file") {
            continue;
        }
        if conversion == Conversion::ImagesToPdf && inputs.len() == MAX_IMAGES {
            return Err(ApiError::bad_request("Choose up to 20 JPG or PNG images."));
        }
        if conversion != Conversion::ImagesToPdf && !inputs.is_empty() {
            return Err(ApiError::bad_request(
                "Choose one file for this conversion.",
            ));
        }
        let file_name = field
            .file_name()
            .and_then(|name| name.rsplit(['/', '\\']).next())
            .unwrap_or_default();
        let (stem, extension) = file_name.rsplit_once('.').unwrap_or_default();
        let extension = conversion.input_extension(&extension.to_ascii_lowercase())?;
        if inputs.is_empty() {
            first_stem = stem
                .chars()
                .filter(|ch| !ch.is_control())
                .take(120)
                .collect();
        }

        // Only generated names are passed to the converters.
        let name = format!("input-{}.{extension}", inputs.len());
        let mut file = File::create(work.path().join(&name))
            .await
            .map_err(ApiError::internal)?;
        let before = total;
        while let Some(chunk) = field.chunk().await.map_err(upload_error)? {
            total += chunk.len();
            if total > MAX_UPLOAD {
                return Err(upload_too_large());
            }
            file.write_all(&chunk).await.map_err(ApiError::internal)?;
        }
        if total == before {
            return Err(ApiError::bad_request("The uploaded file is empty."));
        }
        file.flush().await.map_err(ApiError::internal)?;
        inputs.push(name);
    }

    let Some(first) = inputs.first().cloned() else {
        return Err(ApiError::bad_request("Choose a file to convert."));
    };
    let stem = match first_stem.trim() {
        _ if inputs.len() > 1 => "images",
        "" => "converted",
        name => name,
    };
    let (extension, mime_type) = conversion.output_type();
    let download = content_disposition(&format!("{stem}.{extension}"));
    let permit = CONVERSIONS.try_acquire().map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "conversion_busy",
            "File conversions are busy. Try again in a moment.",
        )
    })?;

    // Finish the subprocess and clean up before releasing the slot on client disconnect.
    let (work, output) = tokio::spawn(async move {
        let _permit = permit;
        let output = match conversion {
            Conversion::WordToPdf => word_to_pdf(work.path(), &first).await?,
            Conversion::ImagesToPdf => images_to_pdf(work.path(), &inputs).await?,
            Conversion::PdfToWord | Conversion::PdfToText => {
                extract_pdf_text(work.path(), &first, conversion).await?
            }
        };
        Ok::<_, ApiError>((work, output))
    })
    .await??;

    let file = match File::open(work.path().join(output)).await {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return Err(conversion_failed("The converter could not produce a file."));
        }
        Err(error) => return Err(ApiError::internal(error)),
    };
    let size = file.metadata().await.map_err(ApiError::internal)?.len();
    if size == 0 {
        return Err(conversion_failed("The converter produced an empty file."));
    }
    if size > MAX_OUTPUT {
        return Err(conversion_failed("The result is larger than 50 MiB."));
    }
    // Keep the temporary directory alive until the download completes or is dropped.
    let stream = ReaderStream::new(file).map(move |chunk| {
        let _work = &work;
        chunk
    });
    Ok((
        [
            (header::CONTENT_TYPE, mime_type.to_owned()),
            (header::CONTENT_DISPOSITION, download),
            (header::CONTENT_LENGTH, size.to_string()),
            (header::CACHE_CONTROL, "no-store".into()),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff".into()),
        ],
        Body::from_stream(stream),
    )
        .into_response())
}

async fn word_to_pdf(work: &Path, input: &str) -> Result<&'static str, ApiError> {
    let path = work.join(input);
    let filter = if input.ends_with(".doc") {
        validate_doc(&path).await?;
        "--infilter=MS Word 97"
    } else {
        tokio::task::spawn_blocking(move || {
            validate_docx(std::fs::File::open(path).map_err(ApiError::internal)?)
        })
        .await??;
        "--infilter=Office Open XML Text"
    };
    let mut office = office_command(work)?;
    office.args([filter, "--convert-to", "pdf:writer_pdf_Export", input]);
    const OUTPUT: &str = "input-0.pdf";
    run(
        &mut office,
        "LibreOffice Writer (libreoffice)",
        "Could not convert this Word file. Check that it opens in Word and has no password.",
    )
    .await?;
    if !tokio::fs::try_exists(work.join(OUTPUT))
        .await
        .map_err(ApiError::internal)?
    {
        return Err(conversion_failed(
            "Could not convert this Word file. Check that it opens in Word and has no password.",
        ));
    }
    Ok(OUTPUT)
}

async fn images_to_pdf(work: &Path, inputs: &[String]) -> Result<&'static str, ApiError> {
    for input in inputs {
        let mut file = File::open(work.join(input))
            .await
            .map_err(ApiError::internal)?;
        let mut signature = [0; 8];
        let expected = if input.ends_with(".png") {
            b"\x89PNG\r\n\x1a\n".as_slice()
        } else {
            b"\xff\xd8\xff".as_slice()
        };
        let size = match file.read_exact(&mut signature).await {
            Ok(size) => size,
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => 0,
            Err(error) => return Err(ApiError::internal(error)),
        };
        if size == 0 || !signature.starts_with(expected) {
            return Err(ApiError::bad_request(
                "One of the files is not a readable JPG or PNG image.",
            ));
        }
    }
    const OUTPUT: &str = "images.pdf";
    let mut img2pdf = Command::new("img2pdf");
    img2pdf
        .current_dir(work)
        .args([
            "--rotation",
            "ifvalid",
            "--first-frame-only",
            "--output",
            OUTPUT,
        ])
        .args(inputs);
    run(
        &mut img2pdf,
        "img2pdf",
        "Could not convert one of the images. Try opening and saving it again.",
    )
    .await?;
    Ok(OUTPUT)
}

async fn extract_pdf_text(
    work: &Path,
    input: &str,
    conversion: Conversion,
) -> Result<&'static str, ApiError> {
    const EXTRACTED: &str = "extracted.txt";
    let mut poppler = Command::new("pdftotext");
    poppler
        .current_dir(work)
        .args(["-enc", "UTF-8", "-eol", "unix", input, EXTRACTED]);
    run(
        &mut poppler,
        "Poppler (pdftotext)",
        "Could not read this PDF. Check that it opens and has no password.",
    )
    .await?;
    let file = File::open(work.join(EXTRACTED))
        .await
        .map_err(ApiError::internal)?;
    let mut text = String::new();
    file.take(MAX_TEXT as u64 + 1)
        .read_to_string(&mut text)
        .await
        .map_err(ApiError::internal)?;
    if text.len() > MAX_TEXT {
        return Err(conversion_failed(
            "The extracted text is larger than 10 MiB.",
        ));
    }
    if text
        .trim_matches(|ch: char| ch.is_whitespace() || ch.is_control())
        .is_empty()
    {
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "no_pdf_text",
            "No selectable text was found. Run OCR on scanned pages and try again.",
        ));
    }
    if conversion == Conversion::PdfToText {
        const OUTPUT: &str = "result.txt";
        tokio::fs::write(work.join(OUTPUT), text.replace('\x0c', "\n"))
            .await
            .map_err(ApiError::internal)?;
        return Ok(OUTPUT);
    }

    const OUTPUT: &str = "result.docx";
    tokio::fs::write(work.join("text.html"), text_as_html(&text))
        .await
        .map_err(ApiError::internal)?;
    // Only our escaped HTML is passed to Pandoc. The DOCX writer reads its reference template
    // from the installation, which is unavailable in sandbox mode on some builds.
    let mut pandoc = Command::new("pandoc");
    pandoc.current_dir(work).args([
        "--data-dir=.",
        "--from=html",
        "--to=docx",
        "--output",
        OUTPUT,
        "text.html",
    ]);
    run(
        &mut pandoc,
        "Pandoc 3 (pandoc)",
        "Could not build a Word document from the PDF text.",
    )
    .await?;
    Ok(OUTPUT)
}

fn text_as_html(text: &str) -> String {
    let mut html = String::from("<!doctype html><meta charset=\"utf-8\">\n");
    // Blank lines and page boundaries end paragraphs. Merge wrapped lines within each one.
    for paragraph in text.split('\x0c').flat_map(|page| page.split("\n\n")) {
        let mut lines = paragraph
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty())
            .peekable();
        if lines.peek().is_none() {
            continue;
        }
        html.push_str("<p>");
        for (index, line) in lines.enumerate() {
            if index != 0 {
                html.push(' ');
            }
            for ch in line.chars() {
                match ch {
                    '&' => html.push_str("&amp;"),
                    '<' => html.push_str("&lt;"),
                    '>' => html.push_str("&gt;"),
                    ch if !ch.is_control() && ch != '\u{fffe}' && ch != '\u{ffff}' => html.push(ch),
                    _ => {}
                }
            }
        }
        html.push_str("</p>\n");
    }
    html
}

async fn run(command: &mut Command, dependency: &str, failure: &str) -> Result<(), ApiError> {
    let status = run_converter(
        command,
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "converter_missing",
            format!("Install {dependency} on the Open Prism server for this conversion."),
        ),
        ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "conversion_timeout",
            "File conversion timed out. Try a smaller file.",
        ),
    )
    .await?;
    if !status.success() {
        tracing::warn!(%status, %dependency, "file conversion failed");
        return Err(conversion_failed(failure));
    }
    Ok(())
}

fn conversion_failed(message: &str) -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "conversion_failed",
        message,
    )
}

fn upload_too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        "Choose files with a combined size of 25 MiB or less.",
    )
}

fn upload_error(error: MultipartError) -> ApiError {
    if error.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return upload_too_large();
    }
    ApiError::bad_request(error.body_text())
}

#[cfg(test)]
mod tests {
    use axum::http::Method;

    use super::*;
    use crate::routes::api_tests::{TestApp, multipart};

    #[test]
    fn pdf_text_stays_literal_in_the_intermediate_html() {
        let html = text_as_html("Tiếng Việt\n& <tag>\n\nNext paragraph\x0cNext page\x0c");
        assert!(html.ends_with(
            "<p>Tiếng Việt &amp; &lt;tag&gt;</p>\n<p>Next paragraph</p>\n<p>Next page</p>\n"
        ));
    }

    #[tokio::test]
    async fn conversions_reject_invalid_uploads_before_starting_tools() {
        let app = TestApp::new(Vec::new()).await;
        for (format, files) in [
            (
                "pdf-to-word",
                vec![("file", Some("input.docx"), b"bad".as_slice())],
            ),
            (
                "pdf-to-text",
                vec![("file", Some("input.pdf"), b"".as_slice())],
            ),
            (
                "images-to-pdf",
                vec![("file", Some("input.png"), b"not a PNG".as_slice())],
            ),
            (
                "pdf-to-word",
                vec![("file", Some("input.pdf"), b"%PDF-1.7".as_slice()); 2],
            ),
            (
                "images-to-pdf",
                vec![("file", Some("input.JPG"), b"bad".as_slice()); MAX_IMAGES + 1],
            ),
        ] {
            let (content_type, body) = multipart(&files);
            let reply = app
                .send(
                    TestApp::request(Method::POST, &format!("/api/conversions/{format}"))
                        .header(header::CONTENT_TYPE, content_type)
                        .body(Body::from(body))
                        .unwrap(),
                )
                .await;
            assert_eq!(reply.status, StatusCode::BAD_REQUEST, "{format}");
        }
        let mut remaining = tokio::fs::read_dir(&app.state.paths.tmp).await.unwrap();
        assert!(remaining.next_entry().await.unwrap().is_none());
    }
}
