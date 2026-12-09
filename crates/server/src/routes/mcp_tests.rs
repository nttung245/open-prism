use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use serde_json::{Value, json};

use super::accounts_tests::{Reply, SITE, TOKEN, call, post, server};
use crate::auth::{AccessToken, SESSION_COOKIE};
use crate::db::now_ms;
use crate::members::{self, ProjectRole};
use crate::projects::{self, CreateProjectRequest, Project, ProjectTemplate};
use crate::state::AppState;
use crate::users::{self, UserRole};

fn mcp_request(token: Option<&str>) -> axum::http::request::Builder {
    let mut request = Request::post("/api/mcp")
        .header(header::HOST, "127.0.0.1:8787")
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header("mcp-protocol-version", "2025-11-25");
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    request
}

async fn rpc(app: &Router, token: &str, method: &str, params: Value) -> Reply {
    let message = json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params});
    call(
        app,
        mcp_request(Some(token))
            .body(message.to_string().into())
            .unwrap(),
    )
    .await
}

async fn tool(app: &Router, token: &str, name: &str, arguments: Value) -> Value {
    let reply = rpc(
        app,
        token,
        "tools/call",
        json!({"name": name, "arguments": arguments}),
    )
    .await;
    assert_eq!(reply.status, StatusCode::OK);
    let result = &reply.json["result"];
    assert!(result.is_object(), "{}", reply.json);
    result.clone()
}

async fn issue(app: &Router, cookie: &str) -> (String, String) {
    let issued = call(
        app,
        post(
            "/api/mcp-tokens",
            Some(cookie),
            json!({"name": "Test client"}),
        ),
    )
    .await;
    assert_eq!(issued.status, StatusCode::CREATED);
    assert_eq!(issued.headers[header::CACHE_CONTROL], "no-store");
    (
        issued.json["credential"]["id"].as_str().unwrap().to_owned(),
        issued.json["token"].as_str().unwrap().to_owned(),
    )
}

async fn project(state: &AppState, owner: Option<&str>, name: &str) -> Project {
    projects::create(
        state,
        owner,
        CreateProjectRequest {
            name: name.into(),
            template: ProjectTemplate::Article,
        },
    )
    .await
    .unwrap()
}

#[tokio::test]
async fn scoped_tokens_follow_live_membership_and_reject_other_credentials() {
    let (app, state) = server().await;
    let first = users::create(&state.db, "first", "First", UserRole::User, now_ms())
        .await
        .unwrap();
    let second = users::create(&state.db, "second", "Second", UserRole::User, now_ms())
        .await
        .unwrap();
    let cookie_for = |token: String| format!("{SESSION_COOKIE}={token}");
    let first_cookie = cookie_for(
        crate::sessions::create(&state.db, &first.id, None, now_ms())
            .await
            .unwrap(),
    );
    let second_cookie = cookie_for(
        crate::sessions::create(&state.db, &second.id, None, now_ms())
            .await
            .unwrap(),
    );

    let init = json!({"protocolVersion":"2025-11-25", "capabilities":{}, "clientInfo":{"name":"test","version":"1"}});
    assert_eq!(
        rpc(&app, TOKEN, "initialize", init.clone()).await.status,
        StatusCode::UNAUTHORIZED
    );
    let cookie_only = mcp_request(None)
        .header(header::COOKIE, &first_cookie)
        .body(Body::empty())
        .unwrap();
    let denied = call(&app, cookie_only).await;
    assert_eq!(denied.status, StatusCode::UNAUTHORIZED);
    assert!(
        denied.headers[header::WWW_AUTHENTICATE]
            .to_str()
            .unwrap()
            .starts_with("Bearer")
    );

    let (id, token) = issue(&app, &first_cookie).await;
    let wrong_origin = mcp_request(Some(&token))
        .header(header::ORIGIN, "https://elsewhere.example")
        .body(Body::empty())
        .unwrap();
    assert_eq!(call(&app, wrong_origin).await.status, StatusCode::FORBIDDEN);
    let initialized = rpc(&app, &token, "initialize", init).await;
    assert_eq!(initialized.status, StatusCode::OK);
    assert_eq!(
        initialized.json["result"]["serverInfo"]["name"],
        "open-prism"
    );
    assert_eq!(initialized.json["result"]["protocolVersion"], "2025-11-25");
    assert!(!initialized.headers.contains_key("mcp-session-id"));
    let list = rpc(&app, &token, "tools/list", json!({})).await;
    assert_eq!(list.json["result"]["tools"].as_array().unwrap().len(), 6);

    let project = project(&state, Some(&second.id), "Shared later").await;
    let listed = tool(&app, &token, "list_projects", json!({})).await;
    assert_eq!(listed["structuredContent"]["projects"], json!([]));
    let args = json!({"projectId": project.id, "path": "main.tex"});
    assert_eq!(
        tool(&app, &token, "read_file", args.clone()).await["isError"],
        true
    );
    members::add(
        &state.db,
        &project.id,
        &first.id,
        ProjectRole::Member,
        now_ms(),
    )
    .await
    .unwrap();
    assert_eq!(
        tool(&app, &token, "read_file", args.clone()).await["isError"],
        false
    );
    sqlx::query("DELETE FROM project_members WHERE project_id = ? AND user_id = ?")
        .bind(&project.id)
        .bind(&first.id)
        .execute(&state.db)
        .await
        .unwrap();
    assert_eq!(tool(&app, &token, "read_file", args).await["isError"], true);

    let ordinary_api = Request::get("/api/projects")
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        call(&app, ordinary_api).await.status,
        StatusCode::UNAUTHORIZED
    );
    let tokens = Request::get("/api/mcp-tokens")
        .header(header::COOKIE, &first_cookie)
        .body(Body::empty())
        .unwrap();
    assert!(call(&app, tokens).await.json[0].get("token").is_none());
    let revoke = |cookie: &str| {
        Request::delete(format!("/api/mcp-tokens/{id}"))
            .header(header::ORIGIN, SITE)
            .header(header::COOKIE, cookie)
            .body(Body::empty())
            .unwrap()
    };
    assert_eq!(
        call(&app, revoke(&second_cookie)).await.status,
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        call(&app, revoke(&first_cookie)).await.status,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        rpc(&app, &token, "tools/list", json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );

    let (id, token) = issue(&app, &first_cookie).await;
    sqlx::query("UPDATE mcp_tokens SET expires_at = 0 WHERE id = ?")
        .bind(id)
        .execute(&state.db)
        .await
        .unwrap();
    assert_eq!(
        rpc(&app, &token, "tools/list", json!({})).await.status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn external_proposals_await_browser_review_and_compile_returns_diagnostics() {
    let data = tempfile::tempdir().unwrap();
    let machine_token = AccessToken::new(TOKEN).unwrap();
    #[cfg(unix)]
    let engines = {
        let bin = data.path().join("bin");
        std::fs::create_dir(&bin).unwrap();
        vec![super::api_tests::fake_latexmk(&bin)]
    };
    #[cfg(not(unix))]
    let engines = Vec::new();
    let state = AppState::open(data.path(), machine_token.clone(), engines)
        .await
        .unwrap();
    let app = super::router(state.clone());
    let cookie = format!("{SESSION_COOKIE}={}", machine_token.session_value());
    let (_, token) = issue(&app, &cookie).await;
    let project = project(&state, None, "Draft").await;
    let file = state.paths.project_dir(&project.id).join("main.tex");
    let original = tokio::fs::read_to_string(&file).await.unwrap();

    let listed = tool(&app, &token, "list_files", json!({"projectId": project.id})).await;
    assert_eq!(
        listed["structuredContent"]["entries"][0]["path"],
        "main.tex"
    );
    let escape = tool(
        &app,
        &token,
        "read_file",
        json!({"projectId": project.id, "path": "../outside.tex"}),
    )
    .await;
    assert_eq!(escape["isError"], true);
    let proposed = tool(
        &app,
        &token,
        "propose_edit",
        json!({
            "projectId": project.id, "path": "main.tex", "summary": "Change class",
            "edits": [{"old":"\\documentclass", "new":"% \\documentclass"}],
        }),
    )
    .await;
    let pending = &proposed["structuredContent"];
    assert_eq!(pending["status"], "awaitingApproval");
    assert_eq!(tokio::fs::read_to_string(&file).await.unwrap(), original);
    let thread_id = pending["threadId"].as_str().unwrap();
    let body = json!({"decisions":[{"patchId":pending["patchId"], "accepted":[false]}]});
    let path = format!("/api/ai/threads/{thread_id}/decisions");
    let token_decision = Request::post(&path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.to_string().into())
        .unwrap();
    assert_eq!(
        call(&app, token_decision).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(&app, post(&path, Some(&cookie), body)).await.status,
        StatusCode::OK
    );
    let reviewed = crate::chat::view(&state, thread_id).await.unwrap();
    assert!(!reviewed.thread.awaiting_decision);
    assert_eq!(
        reviewed.patches[0].status,
        openprism_ai::patch::PatchStatus::Rejected
    );

    let started = tool(
        &app,
        &token,
        "compile_project",
        json!({"projectId": project.id}),
    )
    .await;
    let run_id = started["structuredContent"]["runId"].as_str().unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            let result = tool(
                &app,
                &token,
                "get_compile_result",
                json!({"projectId": project.id, "runId": run_id}),
            )
            .await;
            let result = &result["structuredContent"]["result"];
            if !result.is_null() {
                assert_eq!(result["runId"], run_id);
                assert!(result["diagnostics"].is_array());
                #[cfg(unix)]
                {
                    assert_eq!(result["status"], "success");
                    assert_eq!(result["hasPdf"], true);
                }
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(25)).await;
        }
    })
    .await
    .unwrap();
}
