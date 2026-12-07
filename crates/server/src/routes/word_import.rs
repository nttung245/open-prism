//! Convert a Word document on the server and publish the resulting LaTeX project.

use std::io::{self, BufReader, Read};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use axum::extract::multipart::MultipartError;
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::auth::CurrentUser;
use crate::error::ApiError;
use crate::projects::{self, Project};
use crate::state::AppState;

const MIB: usize = 1024 * 1024;
const MAX_UPLOAD: usize = 25 * MIB;
const MAX_EXPANDED: u64 = 100 * MIB as u64;
const MAX_PARTS: usize = 2_048;
const MAIN_FILE: &str = "main.tex";
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(30);
static CONVERSIONS: Semaphore = Semaphore::const_new(2);

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/imports/word",
        post(import_word).layer(DefaultBodyLimit::max(MAX_UPLOAD + MIB)),
    )
}

/// Multipart `file` (DOCX). The filename without its extension becomes the project name.
async fn import_word(
    State(state): State<AppState>,
    CurrentUser(principal): CurrentUser,
    mut multipart: Multipart,
) -> Result<(StatusCode, Json<Project>), ApiError> {
    let mut upload = None;
    while let Some(mut field) = multipart.next_field().await.map_err(upload_error)? {
        if field.name() != Some("file") {
            continue;
        }
        let file_name = field.file_name().unwrap_or_default().to_owned();
        let file = tempfile::NamedTempFile::new_in(&state.paths.tmp).map_err(ApiError::internal)?;
        let mut writer = tokio::fs::File::from_std(file.reopen().map_err(ApiError::internal)?);
        let mut size = 0;
        while let Some(chunk) = field.chunk().await.map_err(upload_error)? {
            size += chunk.len();
            if size <= MAX_UPLOAD {
                writer.write_all(&chunk).await.map_err(ApiError::internal)?;
            }
        }
        writer.flush().await.map_err(ApiError::internal)?;
        if size > MAX_UPLOAD {
            return Err(upload_too_large());
        }
        upload = Some((file, file_name));
    }
    let (file, file_name) =
        upload.ok_or_else(|| ApiError::bad_request("Choose a Word (.docx) file to import."))?;
    let file_name = file_name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, _) = file_name
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("docx"))
        .ok_or_else(|| {
            ApiError::bad_request(
                "Choose a Word (.docx) file. Save older .doc files as .docx first.",
            )
        })?;
    let name = if stem.trim().is_empty() {
        "Imported Word document".to_owned()
    } else {
        projects::validate_name(stem)?
    };

    let permit = CONVERSIONS.try_acquire().map_err(|_| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "word_import_busy",
            "Word imports are busy. Try again in a moment.",
        )
    })?;
    let (file, permit) = tokio::task::spawn_blocking(move || {
        let input = file.reopen().map_err(ApiError::internal)?;
        validate_docx(input)?;
        Ok::<_, ApiError>((file, permit))
    })
    .await??;

    // Stage on the same filesystem as the project so its files can be moved into place.
    let converted = tempfile::tempdir_in(&state.paths.projects).map_err(ApiError::internal)?;
    convert(file.path(), converted.path()).await?;
    drop(permit);
    drop(file);

    // Finish publishing even if the client disconnects during project creation.
    let owner = principal.user_id().map(str::to_owned);
    let project = tokio::spawn(async move {
        projects::create_from_dir(
            &state,
            owner.as_deref(),
            &name,
            "Imported from Word",
            move |dir| {
                let from = converted.path();
                std::fs::rename(from.join(MAIN_FILE), dir.join(MAIN_FILE))
                    .map_err(ApiError::internal)?;
                let figures = from.join("figures");
                if figures.try_exists().map_err(ApiError::internal)? {
                    std::fs::rename(figures, dir.join("figures")).map_err(ApiError::internal)?;
                }
                Ok(Some(MAIN_FILE.to_owned()))
            },
        )
        .await
    })
    .await??;
    Ok((StatusCode::CREATED, Json(project)))
}

fn validate_docx(input: std::fs::File) -> Result<(), ApiError> {
    let invalid = || ApiError::bad_request("This file is not a readable Word (.docx) document.");
    let too_large = || {
        ApiError::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
            "This Word document expands beyond the import limit (100 MiB or 2,048 parts).",
        )
    };
    let mut archive = zip::ZipArchive::new(BufReader::new(input)).map_err(|_| invalid())?;
    if archive.len() > MAX_PARTS {
        return Err(too_large());
    }
    if archive.by_name("[Content_Types].xml").is_err() || archive.by_name("_rels/.rels").is_err() {
        return Err(invalid());
    }
    // Verify the actual decompressed size before giving the archive to the converter.
    let mut remaining = MAX_EXPANDED;
    for index in 0..archive.len() {
        let entry = archive.by_index(index).map_err(|_| invalid())?;
        if entry.size() > remaining {
            return Err(too_large());
        }
        let size =
            io::copy(&mut entry.take(remaining + 1), &mut io::sink()).map_err(|_| invalid())?;
        remaining = remaining.checked_sub(size).ok_or_else(too_large)?;
    }
    Ok(())
}

async fn convert(input: &Path, output: &Path) -> Result<(), ApiError> {
    let mut pandoc = Command::new("pandoc");
    pandoc
        .current_dir(output)
        .args([
            "--sandbox",
            "--data-dir=.",
            "--from=docx",
            "--to=latex",
            "--standalone",
            "--extract-media=figures",
            "--output",
            MAIN_FILE,
        ])
        .arg(input)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut process = pandoc.spawn().map_err(|err| {
        if err.kind() == io::ErrorKind::NotFound {
            ApiError::new(
                StatusCode::SERVICE_UNAVAILABLE,
                "pandoc_missing",
                "Install Pandoc 3 on the Open Prism server to import Word documents.",
            )
        } else {
            ApiError::internal(err)
        }
    })?;
    let status = match tokio::time::timeout(CONVERSION_TIMEOUT, process.wait()).await {
        Ok(result) => result.map_err(ApiError::internal)?,
        Err(_) => {
            let _ = process.kill().await;
            return Err(ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "word_import_timeout",
                "Word conversion timed out. Try importing a smaller document.",
            ));
        }
    };
    if !status.success() {
        tracing::warn!(%status, "Pandoc Word conversion failed");
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "word_conversion_failed",
            "Could not convert this .docx file. Check that it opens in Word and try saving it as a new .docx.",
        ));
    }
    Ok(())
}

fn upload_too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "too_large",
        "Import a Word file of 25 MiB or less.",
    )
}

fn upload_error(err: MultipartError) -> ApiError {
    if err.status() == StatusCode::PAYLOAD_TOO_LARGE {
        return upload_too_large();
    }
    ApiError::bad_request(err.body_text())
}
