//! Convert a Word document on the server and publish the resulting LaTeX project.

use std::path::Path;

use axum::extract::multipart::MultipartError;
use axum::extract::{DefaultBodyLimit, Multipart, State};
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

use crate::auth::CurrentUser;
use crate::converters::{CONVERSIONS, office_command, run_converter, validate_doc, validate_docx};
use crate::error::ApiError;
use crate::projects::{self, Project};
use crate::state::AppState;

const MIB: usize = 1024 * 1024;
const MAX_UPLOAD: usize = 25 * MIB;
const MAIN_FILE: &str = "main.tex";
const NORMALIZED_FILE: &str = "document.docx";
const CHOOSE_WORD_FILE: &str = "Choose a Word (.doc or .docx) file to import.";

pub fn routes() -> Router<AppState> {
    Router::new().route(
        "/imports/word",
        post(import_word).layer(DefaultBodyLimit::max(MAX_UPLOAD + MIB)),
    )
}

/// Multipart `file` (DOC or DOCX). The filename without its extension becomes the project name.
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
    let (file, file_name) = upload.ok_or_else(|| ApiError::bad_request(CHOOSE_WORD_FILE))?;
    let file_name = file_name.rsplit(['/', '\\']).next().unwrap_or_default();
    let (stem, ext) = file_name
        .rsplit_once('.')
        .filter(|(_, ext)| ext.eq_ignore_ascii_case("doc") || ext.eq_ignore_ascii_case("docx"))
        .ok_or_else(|| ApiError::bad_request(CHOOSE_WORD_FILE))?;
    let legacy = ext.eq_ignore_ascii_case("doc");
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
    let tmp = state.paths.tmp.clone();
    let projects_dir = state.paths.projects.clone();
    // Keep the conversion slot and temporary files until the converters exit, even on disconnect.
    let converted = tokio::spawn(async move {
        let _permit = permit;
        let normalized;
        let docx = if legacy {
            normalized = normalize_doc(file, &tmp).await?;
            normalized.path().join(NORMALIZED_FILE)
        } else {
            file.path().to_path_buf()
        };
        let input = docx.clone();
        tokio::task::spawn_blocking(move || {
            validate_docx(std::fs::File::open(input).map_err(ApiError::internal)?)
        })
        .await??;
        // Stage on the same filesystem as the project so its files can be moved into place.
        let converted = tempfile::tempdir_in(projects_dir).map_err(ApiError::internal)?;
        convert_docx(&docx, converted.path()).await?;
        Ok::<_, ApiError>(converted)
    })
    .await??;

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

async fn normalize_doc(
    file: tempfile::NamedTempFile,
    tmp: &Path,
) -> Result<tempfile::TempDir, ApiError> {
    validate_doc(file.path()).await?;

    let work = tempfile::tempdir_in(tmp).map_err(ApiError::internal)?;
    file.persist(work.path().join("document.doc"))
        .map_err(ApiError::internal)?;
    let mut office = office_command(work.path())?;
    office.args([
        "--infilter=MS Word 97",
        "--convert-to",
        "docx:Office Open XML Text",
        "document.doc",
    ]);
    let status = run_converter(
        &mut office,
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "libreoffice_missing",
            "Install LibreOffice Writer on the Open Prism server to import .doc files.",
        ),
        conversion_timeout(),
    )
    .await?;
    // LibreOffice can exit successfully even when it could not load a document.
    if !status.success()
        || !tokio::fs::try_exists(work.path().join(NORMALIZED_FILE))
            .await
            .map_err(ApiError::internal)?
    {
        tracing::warn!(%status, "LibreOffice Word conversion failed");
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "word_conversion_failed",
            "Could not convert this .doc file. Check that it opens in Word and has no password.",
        ));
    }
    Ok(work)
}

async fn convert_docx(input: &Path, output: &Path) -> Result<(), ApiError> {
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
        .arg(input);
    let status = run_converter(
        &mut pandoc,
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "pandoc_missing",
            "Install Pandoc 3 on the Open Prism server to import Word documents.",
        ),
        conversion_timeout(),
    )
    .await?;
    if !status.success() {
        tracing::warn!(%status, "Pandoc Word conversion failed");
        return Err(ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "word_conversion_failed",
            "Could not convert this Word file. Check that it opens in Word and try saving it as a new .docx.",
        ));
    }
    Ok(())
}

fn conversion_timeout() -> ApiError {
    ApiError::new(
        StatusCode::UNPROCESSABLE_ENTITY,
        "word_import_timeout",
        "Word conversion timed out. Try importing a smaller document.",
    )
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
