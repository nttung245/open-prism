//! Shared process and input validation for file conversion and Word import.

use std::io::{self, BufReader, Read};
use std::path::Path;
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use axum::http::StatusCode;
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::Semaphore;
use url::Url;

use crate::error::ApiError;

const MAX_EXPANDED: u64 = 100 * 1024 * 1024;
const MAX_PARTS: usize = 2_048;
const CONVERSION_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) static CONVERSIONS: Semaphore = Semaphore::const_new(2);

pub(crate) fn office_command(work: &Path) -> Result<Command, ApiError> {
    // Do not attach to an existing user's instance or a concurrent conversion.
    let profile = Url::from_directory_path(work.join("profile"))
        .map_err(|()| ApiError::internal("invalid LibreOffice profile path"))?;
    let mut office = Command::new("libreoffice");
    office
        .current_dir(work)
        .arg(format!("-env:UserInstallation={profile}"))
        .arg("--headless");
    Ok(office)
}

pub(crate) async fn validate_doc(path: &Path) -> Result<(), ApiError> {
    // Word 97–2003 documents use the OLE compound file format. Reject renamed files before
    // allowing LibreOffice to open them.
    const OLE_SIGNATURE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
    let mut input = tokio::fs::File::open(path)
        .await
        .map_err(ApiError::internal)?;
    let mut signature = [0; OLE_SIGNATURE.len()];
    let signature_size = match input.read_exact(&mut signature).await {
        Ok(size) => size,
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => 0,
        Err(error) => return Err(ApiError::internal(error)),
    };
    if signature_size != OLE_SIGNATURE.len() || signature != OLE_SIGNATURE {
        return Err(ApiError::bad_request(
            "This file is not a readable Word 97–2003 (.doc) document.",
        ));
    }
    Ok(())
}

pub(crate) fn validate_docx(input: std::fs::File) -> Result<(), ApiError> {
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

pub(crate) async fn run_converter(
    command: &mut Command,
    missing: ApiError,
    timeout: ApiError,
) -> Result<ExitStatus, ApiError> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    // The LibreOffice launcher can start a separate conversion process on Unix.
    #[cfg(unix)]
    command.process_group(0);
    let mut process = command.spawn().map_err(|err| {
        if err.kind() == io::ErrorKind::NotFound {
            missing
        } else {
            ApiError::internal(err)
        }
    })?;
    match tokio::time::timeout(CONVERSION_TIMEOUT, process.wait()).await {
        Ok(result) => result.map_err(ApiError::internal),
        Err(_) => {
            #[cfg(unix)]
            if let Some(pid) = process.id().and_then(|pid| i32::try_from(pid).ok()) {
                use nix::sys::signal::{Signal, killpg};
                use nix::unistd::Pid;
                let _ = killpg(Pid::from_raw(pid), Signal::SIGKILL);
            }
            let _ = process.kill().await;
            Err(timeout)
        }
    }
}
