use std::fs::File;
use std::io::{ErrorKind, Read};
use std::path::Path;

use axum::Router;
use axum::extract::{Request, State};
use axum::http::{StatusCode, header, request::Parts};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use openprism_ai::patch::{Hunk, Patch};
use openprism_core::files;
use openprism_core::paths::{RelPath, resolve};
use rmcp::handler::server::common::Extension;
use rmcp::handler::server::tool::IntoCallToolResult;
use rmcp::handler::server::wrapper::Parameters;
use rmcp::model::{CallToolResponse, CallToolResult, ContentBlock};
use rmcp::transport::streamable_http_server::{
    StreamableHttpServerConfig, StreamableHttpService, session::local::LocalSessionManager,
};
use rmcp::{ErrorData, ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::Deserialize;
use serde_json::json;

use crate::auth::Principal;
use crate::error::ApiError;
use crate::members::{self, Action};
use crate::routes::compile;
use crate::state::AppState;
use crate::{chat, compiler, mcp_tokens, projects};

const MAX_TEXT_BYTES: usize = 256 * 1024;
const PAGE_SIZE: usize = 100;

pub fn routes(state: AppState) -> Router<AppState> {
    let config = StreamableHttpServerConfig::default()
        .with_legacy_session_mode(false)
        .with_json_response(true)
        .enforce_origin_validation()
        .with_max_request_body_bytes(512 * 1024);
    let tools = OpenPrism {
        state: state.clone(),
    };
    let service = StreamableHttpService::new(
        move || Ok(tools.clone()),
        LocalSessionManager::default().into(),
        config,
    );
    Router::new()
        .route_service("/api/mcp", service)
        .layer(middleware::from_fn_with_state(state, authenticate))
}

async fn authenticate(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> Result<Response, ApiError> {
    let bearer = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, _)| scheme.eq_ignore_ascii_case("Bearer"))
        .map(|(_, token)| token.trim());
    let principal = match bearer {
        Some(bearer) => mcp_tokens::authenticate(&state, bearer).await?,
        None => None,
    };
    let Some(principal) = principal else {
        return Ok((
            StatusCode::UNAUTHORIZED,
            [(header::WWW_AUTHENTICATE, "Bearer realm=\"Open Prism MCP\"")],
            "A valid Open Prism MCP token is required",
        )
            .into_response());
    };
    request.extensions_mut().insert(principal);
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

fn principal(parts: &Parts) -> Result<&Principal, ApiError> {
    parts
        .extensions
        .get()
        .ok_or_else(|| ApiError::unauthorized("missing MCP identity"))
}

impl IntoCallToolResult for ApiError {
    fn into_call_tool_result(self) -> Result<CallToolResponse, ErrorData> {
        CallToolResult::error(vec![ContentBlock::text(self.to_string())]).into_call_tool_result()
    }
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct Page {
    /// Start at this zero-based offset. Use nextOffset to request the next page.
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct FileList {
    project_id: String,
    /// Start at this zero-based offset. Use nextOffset to request the next page.
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ReadFile {
    project_id: String,
    /// Project-relative text file, e.g. chapters/introduction.tex.
    path: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
struct Edit {
    /// Exact, unique text to replace. Empty only when creating a file.
    old: String,
    /// Replacement text, or the whole content when creating a file.
    new: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct ProposeEdit {
    project_id: String,
    path: String,
    /// A brief description shown to the reviewer.
    summary: String,
    /// Up to 20 non-overlapping replacements. To create a file, provide one edit.
    edits: Vec<Edit>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct CompileProject {
    project_id: String,
    /// Project-relative LaTeX file to preview. Omit for the configured main document.
    file: Option<String>,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
struct CompileResult {
    project_id: String,
    /// Run ID from compile_project. Omit to see the latest finished run.
    run_id: Option<String>,
}

#[derive(Clone)]
struct OpenPrism {
    state: AppState,
}

#[tool_router]
impl OpenPrism {
    #[tool(
        description = "List your Open Prism projects, up to 100 at a time.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_projects(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(page): Parameters<Page>,
    ) -> Result<CallToolResult, ApiError> {
        let projects = projects::list(&self.state, principal(&parts)?.user_id()).await?;
        let next = next_offset(page.offset, projects.len());
        let projects: Vec<_> = projects
            .into_iter()
            .skip(page.offset)
            .take(PAGE_SIZE)
            .collect();
        Ok(CallToolResult::structured(
            json!({"projects": projects, "nextOffset": next}),
        ))
    }

    #[tool(
        description = "List files and directories in a project, up to 100 at a time.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn list_files(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(args): Parameters<FileList>,
    ) -> Result<CallToolResult, ApiError> {
        self.check_project(&parts, &args.project_id).await?;
        let root = self.state.paths.project_dir(&args.project_id);
        let entries = tokio::task::spawn_blocking(move || files::list_tree(&root)).await??;
        let next = next_offset(args.offset, entries.len());
        let entries: Vec<_> = entries
            .into_iter()
            .skip(args.offset)
            .take(PAGE_SIZE)
            .collect();
        Ok(CallToolResult::structured(
            json!({"entries": entries, "nextOffset": next}),
        ))
    }

    #[tool(
        description = "Read a UTF-8 project file of up to 256 KiB.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn read_file(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(args): Parameters<ReadFile>,
    ) -> Result<CallToolResult, ApiError> {
        self.check_project(&parts, &args.project_id).await?;
        let root = self.state.paths.project_dir(&args.project_id);
        let path = RelPath::parse(&args.path)?;
        let content = tokio::task::spawn_blocking(move || read_text(&root, &path))
            .await??
            .ok_or_else(|| ApiError::not_found("no such file"))?;
        Ok(CallToolResult::structured(
            json!({"path": args.path, "text": content}),
        ))
    }

    #[tool(
        description = "Submit a patch for the user to accept or reject in the Open Prism assistant. Returns the name of the review conversation.",
        annotations(
            read_only_hint = false,
            destructive_hint = false,
            open_world_hint = false
        )
    )]
    async fn propose_edit(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(args): Parameters<ProposeEdit>,
    ) -> Result<CallToolResult, ApiError> {
        let principal = self.check_project(&parts, &args.project_id).await?;
        if args.edits.is_empty()
            || args.edits.len() > 20
            || args.summary.trim().is_empty()
            || args.summary.chars().count() > 200
        {
            return Err(ApiError::bad_request(
                "provide 1 to 20 edits and a summary of 1 to 200 characters",
            ));
        }
        let root = self.state.paths.project_dir(&args.project_id);
        let path = RelPath::parse(&args.path)?;
        let patch = tokio::task::spawn_blocking(move || {
            let content = read_text(&root, &path)?;
            let edits = args
                .edits
                .into_iter()
                .map(|edit| Hunk {
                    old: edit.old,
                    new: edit.new,
                })
                .collect();
            Patch::propose(path.as_str(), content.as_deref(), &args.summary, edits)
                .map_err(ApiError::bad_request)
        })
        .await??;
        let thread = chat::create_external_proposal(
            &self.state,
            &args.project_id,
            principal.user_id(),
            &patch,
        )
        .await?;
        Ok(CallToolResult::structured(json!({
            "status": "awaitingApproval",
            "projectPath": format!("/project/{}", args.project_id),
            "threadId": thread.id,
            "threadTitle": thread.title,
            "patchId": patch.id,
        })))
    }

    #[tool(
        description = "Start a LaTeX compilation. This replaces any running compilation of the same project. Use get_compile_result to read the diagnostics.",
        annotations(
            read_only_hint = false,
            destructive_hint = true,
            open_world_hint = false
        )
    )]
    async fn compile_project(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(args): Parameters<CompileProject>,
    ) -> Result<CallToolResult, ApiError> {
        let principal = self.check_project(&parts, &args.project_id).await?;
        let started = compile::start_project(
            &self.state,
            &args.project_id,
            principal.user_id(),
            args.file.as_deref(),
        )
        .await?;
        Ok(CallToolResult::structured(json!(started)))
    }

    #[tool(
        description = "Get the status and LaTeX diagnostics of a finished run. If the result is null, the run is still pending or no longer available.",
        annotations(read_only_hint = true, open_world_hint = false)
    )]
    async fn get_compile_result(
        &self,
        Extension(parts): Extension<Parts>,
        Parameters(args): Parameters<CompileResult>,
    ) -> Result<CallToolResult, ApiError> {
        self.check_project(&parts, &args.project_id).await?;
        let result = match args.run_id {
            Some(run) => compiler::find_result(&self.state, &args.project_id, &run).await?,
            None => compiler::latest(&self.state, &args.project_id).await?,
        };
        Ok(CallToolResult::structured(json!({"result": result})))
    }

    async fn check_project<'a>(
        &self,
        parts: &'a Parts,
        id: &str,
    ) -> Result<&'a Principal, ApiError> {
        let principal = principal(parts)?;
        members::authorize(&self.state, principal, id, Action::Use).await?;
        projects::get(&self.state, id).await?;
        Ok(principal)
    }
}

#[tool_handler(
    name = "open-prism",
    instructions = "Browse Open Prism projects, compile LaTeX and send suggested edits for review in the Open Prism web app."
)]
impl ServerHandler for OpenPrism {}

fn next_offset(offset: usize, total: usize) -> Option<usize> {
    let next = offset.saturating_add(PAGE_SIZE);
    (next < total).then_some(next)
}

fn read_text(root: &Path, rel: &RelPath) -> Result<Option<String>, ApiError> {
    let path = resolve(root, rel)?;
    match path.metadata() {
        Ok(metadata) if metadata.is_file() => {}
        Ok(_) => return Err(ApiError::bad_request("select a text file")),
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(ApiError::internal(err)),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|file| {
            file.take((MAX_TEXT_BYTES + 1) as u64)
                .read_to_end(&mut bytes)
        })
        .map_err(ApiError::internal)?;
    if bytes.len() > MAX_TEXT_BYTES {
        return Err(ApiError::bad_request(
            "the file exceeds the 256 KiB MCP text limit",
        ));
    }
    if bytes.contains(&0) {
        return Err(ApiError::bad_request("the file is binary"));
    }
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| ApiError::bad_request("the file is not UTF-8 text"))
}
