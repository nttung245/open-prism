//! Project metadata (SQLite) together with the project directories on disk.

use std::path::Path;
use std::time::Duration;

use openprism_core::compile::ProjectEngine;
use openprism_core::history::SnapshotKind;
use openprism_core::paths::RelPath;
use serde::{Deserialize, Serialize};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;
use uuid::Uuid;

use crate::db::now_ms;
use crate::error::ApiError;
use crate::events::AppEvent;
use crate::history;
use crate::members;
use crate::state::AppState;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct Project {
    pub id: String,
    pub name: String,
    /// File passed to the TeX engine, relative to the project root.
    pub main_file: String,
    pub engine: ProjectEngine,
    /// Unix time in milliseconds.
    pub created_at: i64,
    pub updated_at: i64,
}

/// A deleted project. Its owner can restore it until `expires_at`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct DeletedProject {
    pub id: String,
    pub name: String,
    /// Unix time in milliseconds.
    pub deleted_at: i64,
    /// From then on it is deleted for good.
    pub expires_at: i64,
}

#[derive(Debug, Clone, Copy, Default, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(export)]
pub enum ProjectTemplate {
    /// A short article with a title and one section.
    #[default]
    Article,
    /// An empty `main.tex`.
    Blank,
}

#[derive(Debug, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct CreateProjectRequest {
    pub name: String,
    #[serde(default)]
    pub template: ProjectTemplate,
}

#[derive(Debug, Default, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct UpdateProjectRequest {
    #[ts(optional)]
    pub name: Option<String>,
    #[ts(optional)]
    pub main_file: Option<String>,
    #[ts(optional)]
    pub engine: Option<ProjectEngine>,
}

const MAX_NAME_LEN: usize = 200;
const DEFAULT_MAIN_FILE: &str = "main.tex";
/// How long a deleted project can be restored.
pub const KEEP_DELETED_MS: i64 = 30 * 24 * 60 * 60 * 1000;
/// How often projects past that time are looked for.
const EXPIRY_INTERVAL: Duration = Duration::from_secs(60 * 60);

pub fn validate_name(name: &str) -> Result<String, ApiError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ApiError::bad_request("the project name is empty"));
    }
    if name.chars().count() > MAX_NAME_LEN || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(format!(
            "the project name must be at most {MAX_NAME_LEN} printable characters"
        )));
    }
    Ok(name.to_owned())
}

/// Project ids are UUIDs; anything else never reaches the file system.
pub fn validate_id(id: &str) -> Result<(), ApiError> {
    Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| ApiError::not_found("no such project"))
}

fn from_row(row: &SqliteRow) -> Result<Project, sqlx::Error> {
    let engine: String = row.try_get("engine")?;
    Ok(Project {
        id: row.try_get("id")?,
        name: row.try_get("name")?,
        main_file: row.try_get("main_file")?,
        engine: ProjectEngine::parse(&engine).unwrap_or_default(),
        created_at: row.try_get("created_at")?,
        updated_at: row.try_get("updated_at")?,
    })
}

/// Every project, or with `user_id` (server mode) only those the user is a member of. Deleted
/// ones are in [`list_deleted`].
pub async fn list(state: &AppState, user_id: Option<&str>) -> Result<Vec<Project>, ApiError> {
    let rows = match user_id {
        None => {
            sqlx::query("SELECT * FROM projects WHERE deleted_at IS NULL ORDER BY updated_at DESC")
                .fetch_all(&state.db)
                .await?
        }
        Some(user_id) => {
            sqlx::query(
                "SELECT p.* FROM projects p JOIN project_members m ON m.project_id = p.id
                 WHERE m.user_id = ? AND p.deleted_at IS NULL ORDER BY p.updated_at DESC",
            )
            .bind(user_id)
            .fetch_all(&state.db)
            .await?
        }
    };
    Ok(rows.iter().map(from_row).collect::<Result<_, _>>()?)
}

/// A project that is not deleted.
pub async fn get(state: &AppState, id: &str) -> Result<Project, ApiError> {
    validate_id(id)?;
    let row = sqlx::query("SELECT * FROM projects WHERE id = ? AND deleted_at IS NULL")
        .bind(id)
        .fetch_optional(&state.db)
        .await?
        .ok_or_else(|| ApiError::not_found("no such project"))?;
    Ok(from_row(&row)?)
}

/// Inserts the metadata of a project whose directory is already populated; `owner` (server
/// mode) becomes its owner in the same transaction.
async fn insert(
    state: &AppState,
    id: &str,
    name: &str,
    main_file: &str,
    owner: Option<&str>,
) -> Result<Project, ApiError> {
    let now = now_ms();
    let mut tx = state.db.begin().await?;
    sqlx::query(
        "INSERT INTO projects (id, name, main_file, engine, created_at, updated_at)
         VALUES (?, ?, ?, 'auto', ?, ?)",
    )
    .bind(id)
    .bind(name)
    .bind(main_file)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    if let Some(owner) = owner {
        crate::members::add(&mut *tx, id, owner, crate::members::ProjectRole::Owner, now).await?;
    }
    tx.commit().await?;
    Ok(Project {
        id: id.to_owned(),
        name: name.to_owned(),
        main_file: main_file.to_owned(),
        engine: ProjectEngine::default(),
        created_at: now,
        updated_at: now,
    })
}

pub async fn create(
    state: &AppState,
    owner: Option<&str>,
    request: CreateProjectRequest,
) -> Result<Project, ApiError> {
    let name = validate_name(&request.name)?;
    let id = Uuid::now_v7().to_string();
    let dir = state.paths.project_dir(&id);
    tokio::fs::create_dir(&dir)
        .await
        .map_err(ApiError::internal)?;
    let source = match request.template {
        ProjectTemplate::Article => article_template(&name),
        ProjectTemplate::Blank => String::new(),
    };
    if let Err(err) = tokio::fs::write(dir.join(DEFAULT_MAIN_FILE), source).await {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        return Err(ApiError::internal(err));
    }
    let project = insert(state, &id, &name, DEFAULT_MAIN_FILE, owner).await?;
    history::take_quietly(state, &id, SnapshotKind::Created, "Project created", owner).await;
    Ok(project)
}

/// Creates a project from files `extract` puts in its new directory. `extract` returns the
/// detected main file. `summary` describes the first version in the history.
pub async fn create_from_dir<F>(
    state: &AppState,
    owner: Option<&str>,
    name: &str,
    summary: &str,
    extract: F,
) -> Result<Project, ApiError>
where
    F: FnOnce(&Path) -> Result<Option<String>, ApiError> + Send + 'static,
{
    let name = validate_name(name)?;
    let id = Uuid::now_v7().to_string();
    let dir = state.paths.project_dir(&id);
    tokio::fs::create_dir(&dir)
        .await
        .map_err(ApiError::internal)?;
    let target = dir.clone();
    let extracted = tokio::task::spawn_blocking(move || extract(&target))
        .await
        .map_err(ApiError::from)
        .and_then(|result| result);
    let imported = match extracted {
        Ok(main_file) => {
            let main_file = main_file.unwrap_or_else(|| DEFAULT_MAIN_FILE.to_owned());
            insert(state, &id, &name, &main_file, owner).await
        }
        Err(err) => Err(err),
    };
    match imported {
        Ok(project) => {
            history::take_quietly(state, &id, SnapshotKind::Created, summary, owner).await;
            Ok(project)
        }
        Err(err) => {
            let _ = tokio::fs::remove_dir_all(&dir).await;
            Err(err)
        }
    }
}

pub async fn update(
    state: &AppState,
    id: &str,
    request: UpdateProjectRequest,
) -> Result<Project, ApiError> {
    get(state, id).await?;
    let name = request.name.as_deref().map(validate_name).transpose()?;
    let main_file = request
        .main_file
        .as_deref()
        .map(RelPath::parse)
        .transpose()?;
    let engine = request.engine.map(|engine| engine.as_str());
    // Read omitted fields from the row at write time so simultaneous patches compose.
    sqlx::query(
        "UPDATE projects SET name = COALESCE(?, name), main_file = COALESCE(?, main_file), \
         engine = COALESCE(?, engine), updated_at = ? WHERE id = ?",
    )
    .bind(name)
    .bind(main_file.as_ref().map(RelPath::as_str))
    .bind(engine)
    .bind(now_ms())
    .bind(id)
    .execute(&state.db)
    .await?;
    get(state, id).await
}

/// Marks the project as recently used (it sorts first in the list).
pub async fn touch(state: &AppState, id: &str) -> Result<(), ApiError> {
    sqlx::query("UPDATE projects SET updated_at = ? WHERE id = ?")
        .bind(now_ms())
        .bind(id)
        .execute(&state.db)
        .await?;
    Ok(())
}

/// Deletes a project so that it can be restored: to everything but [`list_deleted`],
/// [`restore`] and [`purge`] it no longer exists, while its data stays where it is.
pub async fn delete(state: &AppState, id: &str) -> Result<(), ApiError> {
    validate_id(id)?;
    let deleted =
        sqlx::query("UPDATE projects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL")
            .bind(now_ms())
            .bind(id)
            .execute(&state.db)
            .await?;
    if deleted.rows_affected() == 0 {
        return Err(ApiError::not_found("no such project"));
    }
    state.compiler.cancel(id);
    announce(state, members::people_of(&state.db, id).await?);
    Ok(())
}

/// The deleted projects, or with `user_id` (server mode) only those the user owns; the last
/// deleted first.
pub async fn list_deleted(
    state: &AppState,
    user_id: Option<&str>,
) -> Result<Vec<DeletedProject>, ApiError> {
    let rows = sqlx::query(
        "SELECT id, name, deleted_at FROM projects
         WHERE deleted_at IS NOT NULL
           AND (?1 IS NULL OR id IN
                (SELECT project_id FROM project_members WHERE user_id = ?1 AND role = 'owner'))
         ORDER BY deleted_at DESC",
    )
    .bind(user_id)
    .fetch_all(&state.db)
    .await?;
    Ok(rows
        .iter()
        .map(|row| {
            let deleted_at: i64 = row.try_get("deleted_at")?;
            Ok(DeletedProject {
                id: row.try_get("id")?,
                name: row.try_get("name")?,
                deleted_at,
                expires_at: deleted_at + KEEP_DELETED_MS,
            })
        })
        .collect::<Result<_, sqlx::Error>>()?)
}

fn not_deleted() -> ApiError {
    ApiError::not_found("no such deleted project")
}

/// Brings a deleted project back as it was, with its people.
pub async fn restore(state: &AppState, id: &str) -> Result<Project, ApiError> {
    let restored = sqlx::query(
        "UPDATE projects SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL",
    )
    .bind(id)
    .execute(&state.db)
    .await?;
    if restored.rows_affected() == 0 {
        return Err(not_deleted());
    }
    announce(state, members::people_of(&state.db, id).await?);
    get(state, id).await
}

/// Deletes a deleted project for good, with all its data.
pub async fn purge(state: &AppState, id: &str) -> Result<(), ApiError> {
    let people = members::people_of(&state.db, id).await?;
    // One statement, so a project being restored at the same time keeps its data.
    let purged = sqlx::query("DELETE FROM projects WHERE id = ? AND deleted_at IS NOT NULL")
        .bind(id)
        .execute(&state.db)
        .await?;
    if purged.rows_affected() == 0 {
        return Err(not_deleted());
    }
    remove_data(state, id).await;
    announce(state, people);
    Ok(())
}

/// Deletes for good the projects deleted at `before` or earlier; returns how many.
pub async fn purge_deleted_before(state: &AppState, before: i64) -> Result<usize, sqlx::Error> {
    let ids: Vec<String> =
        sqlx::query_scalar("DELETE FROM projects WHERE deleted_at <= ? RETURNING id")
            .bind(before)
            .fetch_all(&state.db)
            .await?;
    for id in &ids {
        remove_data(state, id).await;
    }
    Ok(ids.len())
}

/// Deletes for good, until `shutdown`, the projects whose time to be restored is over.
pub async fn expire_deleted(state: AppState, shutdown: CancellationToken) {
    loop {
        match purge_deleted_before(&state, now_ms() - KEEP_DELETED_MS).await {
            Ok(0) => {}
            Ok(count) => tracing::info!(count, "projects deleted 30 days ago are gone for good"),
            Err(err) => tracing::warn!(%err, "cannot delete old projects for good"),
        }
        tokio::select! {
            () = shutdown.cancelled() => return,
            () = tokio::time::sleep(EXPIRY_INTERVAL) => {}
        }
    }
}

/// Tells the open project lists of `users` (in single-user mode, every one) to reload.
fn announce(state: &AppState, users: Vec<String>) {
    state
        .events
        .publish_app(AppEvent::ProjectsChanged { users });
}

async fn remove_data(state: &AppState, id: &str) {
    for dir in [
        state.paths.project_dir(id),
        state.paths.build_dir(id),
        state.paths.runs_dir(id),
        state.paths.history_dir(id),
        state.paths.attachments_dir(id),
    ] {
        match tokio::fs::remove_dir_all(&dir).await {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => tracing::warn!(dir = %dir.display(), %err, "cannot remove project data"),
        }
    }
}

fn article_template(name: &str) -> String {
    format!(
        "\\documentclass{{article}}\n\
         \\usepackage{{amsmath}}\n\
         \\usepackage{{graphicx}}\n\
         \\usepackage{{hyperref}}\n\
         \n\
         \\title{{{}}}\n\
         \\author{{}}\n\
         \\date{{\\today}}\n\
         \n\
         \\begin{{document}}\n\
         \\maketitle\n\
         \n\
         \\section{{Introduction}}\n\
         \n\
         Start writing here.\n\
         \n\
         \\end{{document}}\n",
        escape_latex(name)
    )
}

/// Escapes characters that are special in LaTeX text.
fn escape_latex(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\textbackslash{}"),
            '{' | '}' | '#' | '$' | '%' | '&' | '_' => {
                out.push('\\');
                out.push(c);
            }
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_special_characters() {
        assert_eq!(
            escape_latex(r"50% of R&D_x {a} \b ~^"),
            r"50\% of R\&D\_x \{a\} \textbackslash{}b \textasciitilde{}\textasciicircum{}"
        );
    }

    #[test]
    fn validates_names_and_ids() {
        assert_eq!(validate_name("  Paper ").unwrap(), "Paper");
        assert!(validate_name("   ").is_err());
        assert!(validate_name("a\nb").is_err());
        assert!(validate_id("../../etc").is_err());
        assert!(validate_id(&Uuid::now_v7().to_string()).is_ok());
    }
}
