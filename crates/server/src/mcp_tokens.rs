use serde::Serialize;
use sha2::{Digest, Sha256};
use ts_rs::TS;

use crate::auth::Principal;
use crate::db::now_ms;
use crate::error::ApiError;
use crate::state::AppState;
use crate::users;

const PREFIX: &str = "opmcp_";
const LIFETIME_MS: i64 = 30 * 24 * 60 * 60 * 1_000;

#[derive(Serialize, sqlx::FromRow, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct McpTokenView {
    pub id: String,
    pub name: String,
    #[ts(type = "number")]
    pub expires_at: i64,
}

#[derive(Serialize, TS)]
#[ts(export)]
pub struct IssuedMcpToken {
    pub credential: McpTokenView,
    pub token: String,
}

fn hash(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}

pub async fn issue(
    state: &AppState,
    principal: &Principal,
    name: &str,
) -> Result<IssuedMcpToken, ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 80 || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "enter an MCP token name of 1 to 80 characters",
        ));
    }
    let mut secret = [0; 32];
    getrandom::fill(&mut secret).map_err(ApiError::internal)?;
    let token = format!("{PREFIX}{}", hex::encode(secret));
    let now = now_ms();
    let credential = McpTokenView {
        id: uuid::Uuid::now_v7().to_string(),
        name: name.to_owned(),
        expires_at: now + LIFETIME_MS,
    };
    let mut tx = state.db.begin().await?;
    sqlx::query("DELETE FROM mcp_tokens WHERE user_id IS ? AND expires_at <= ?")
        .bind(principal.user_id())
        .bind(now)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO mcp_tokens (id, token_hash, user_id, name, expires_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&credential.id)
    .bind(hash(&token))
    .bind(principal.user_id())
    .bind(&credential.name)
    .bind(credential.expires_at)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(IssuedMcpToken { credential, token })
}

pub async fn list(state: &AppState, principal: &Principal) -> Result<Vec<McpTokenView>, ApiError> {
    Ok(sqlx::query_as(
        "SELECT id, name, expires_at FROM mcp_tokens WHERE user_id IS ? AND expires_at > ? ORDER BY id DESC",
    )
    .bind(principal.user_id())
    .bind(now_ms())
    .fetch_all(&state.db)
    .await?)
}

pub async fn revoke(state: &AppState, principal: &Principal, id: &str) -> Result<(), ApiError> {
    let result = sqlx::query("DELETE FROM mcp_tokens WHERE user_id IS ? AND id = ?")
        .bind(principal.user_id())
        .bind(id)
        .execute(&state.db)
        .await?;
    if result.rows_affected() == 0 {
        return Err(ApiError::not_found("no such MCP token"));
    }
    Ok(())
}

pub async fn revoke_for_user(
    db: impl sqlx::SqliteExecutor<'_>,
    user_id: &str,
) -> Result<(), ApiError> {
    sqlx::query("DELETE FROM mcp_tokens WHERE user_id = ?")
        .bind(user_id)
        .execute(db)
        .await?;
    Ok(())
}

pub async fn authenticate(state: &AppState, token: &str) -> Result<Option<Principal>, ApiError> {
    if !token.strip_prefix(PREFIX).is_some_and(|secret| {
        secret.len() == 64 && secret.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return Ok(None);
    }
    let owner: Option<Option<String>> = sqlx::query_scalar(
        "SELECT user_id FROM mcp_tokens WHERE token_hash = ? AND expires_at > ?",
    )
    .bind(hash(token))
    .bind(now_ms())
    .fetch_optional(&state.db)
    .await?;
    match (state.mode.is_server(), owner) {
        (false, Some(None)) => Ok(Some(Principal::Local)),
        (true, Some(Some(id))) => Ok(users::get(&state.db, &id)
            .await?
            .filter(|user| !user.disabled)
            .map(|record| Principal::User(record.user))),
        _ => Ok(None),
    }
}
