use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::routing::get;
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use serde::Deserialize;

use crate::auth::{Principal, identify};
use crate::error::ApiError;
use crate::mcp_tokens::{self, IssuedMcpToken, McpTokenView};
use crate::state::AppState;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/mcp-tokens", get(list).post(issue))
        .route("/mcp-tokens/{id}", axum::routing::delete(revoke))
}

// Only a signed-in browser can manage credentials. Ignore Authorization so the
// machine token cannot be used as an account or to issue single-user tokens in server mode.
async fn browser_principal(state: &AppState, jar: &CookieJar) -> Result<Principal, ApiError> {
    identify(state, jar, &HeaderMap::new())
        .await
        .ok_or_else(|| ApiError::unauthorized("sign in to manage MCP tokens"))
}

#[derive(Deserialize)]
struct IssueRequest {
    name: String,
}

async fn issue(
    State(state): State<AppState>,
    jar: CookieJar,
    Json(body): Json<IssueRequest>,
) -> Result<
    (
        StatusCode,
        [(header::HeaderName, &'static str); 1],
        Json<IssuedMcpToken>,
    ),
    ApiError,
> {
    let principal = browser_principal(&state, &jar).await?;
    let issued = mcp_tokens::issue(&state, &principal, &body.name).await?;
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(issued),
    ))
}

async fn list(
    State(state): State<AppState>,
    jar: CookieJar,
) -> Result<Json<Vec<McpTokenView>>, ApiError> {
    let principal = browser_principal(&state, &jar).await?;
    Ok(Json(mcp_tokens::list(&state, &principal).await?))
}

async fn revoke(
    State(state): State<AppState>,
    jar: CookieJar,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let principal = browser_principal(&state, &jar).await?;
    mcp_tokens::revoke(&state, &principal, &id).await?;
    Ok(StatusCode::NO_CONTENT)
}
