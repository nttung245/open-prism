//! End-to-end tests of the project, file and compile API against a real data directory.

use std::io::Write;
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use http_body_util::BodyExt;
use openprism_core::engines::{EngineInfo, EngineKind, EngineRuntime};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::router;
use crate::auth::AccessToken;
use crate::state::AppState;

const TOKEN: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

pub(super) struct TestApp {
    router: Router,
    pub(super) state: AppState,
    _dir: tempfile::TempDir,
}

pub(super) struct Reply {
    pub(super) status: StatusCode,
    pub(super) headers: HeaderMap,
    pub(super) body: Bytes,
}

impl Reply {
    pub(super) fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap_or(Value::Null)
    }
}

impl TestApp {
    pub(super) async fn new(engines: Vec<EngineInfo>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(
            &dir.path().join("data"),
            AccessToken::new(TOKEN).unwrap(),
            engines,
        )
        .await
        .unwrap();
        Self {
            router: router(state.clone()),
            state,
            _dir: dir,
        }
    }

    pub(super) async fn send(&self, request: Request<Body>) -> Reply {
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let headers = response.headers().clone();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        Reply {
            status,
            headers,
            body,
        }
    }

    /// The response as it comes, for a body that does not end (server-sent events).
    pub(super) async fn response(&self, request: Request<Body>) -> axum::response::Response {
        self.router.clone().oneshot(request).await.unwrap()
    }

    pub(super) fn request(method: Method, uri: &str) -> axum::http::request::Builder {
        Request::builder()
            .method(method)
            .uri(uri)
            .header(header::AUTHORIZATION, format!("Bearer {TOKEN}"))
    }

    pub(super) async fn call(&self, method: Method, uri: &str, body: Option<Value>) -> Reply {
        let builder = Self::request(method, uri);
        let request = match body {
            Some(body) => builder
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string())),
            None => builder.body(Body::empty()),
        };
        self.send(request.unwrap()).await
    }

    pub(super) async fn create_project(&self, name: &str) -> String {
        let reply = self
            .call(Method::POST, "/api/projects", Some(json!({ "name": name })))
            .await;
        assert_eq!(reply.status, StatusCode::CREATED);
        reply.json()["id"].as_str().unwrap().to_owned()
    }
}

pub(super) fn multipart(parts: &[(&str, Option<&str>, &[u8])]) -> (String, Vec<u8>) {
    let boundary = "openprism-test-boundary";
    let mut body = Vec::new();
    for (name, file_name, data) in parts {
        write!(
            body,
            "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\""
        )
        .unwrap();
        if let Some(file_name) = file_name {
            write!(body, "; filename=\"{file_name}\"").unwrap();
        }
        body.extend_from_slice(b"\r\n\r\n");
        body.extend_from_slice(data);
        body.extend_from_slice(b"\r\n");
    }
    write!(body, "--{boundary}--\r\n").unwrap();
    (format!("multipart/form-data; boundary={boundary}"), body)
}

pub(super) fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, data) in entries {
        zip.start_file(*name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(data).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[tokio::test]
async fn word_import_validates_the_uploaded_format_before_creating_a_project() {
    let app = TestApp::new(Vec::new()).await;
    for (filename, message) in [
        ("paper.DOC", "not a readable Word 97–2003 (.doc)"),
        ("paper.DOCX", "not a readable Word (.docx)"),
        ("paper.txt", "Choose a Word (.doc or .docx)"),
    ] {
        let (content_type, body) = multipart(&[("file", Some(filename), b"not a Word file")]);
        let reply = app
            .send(
                TestApp::request(Method::POST, "/api/imports/word")
                    .header(header::CONTENT_TYPE, content_type)
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await;
        assert_eq!(reply.status, StatusCode::BAD_REQUEST);
        assert!(
            reply.json()["error"]["message"]
                .as_str()
                .unwrap()
                .contains(message)
        );
    }
    let projects = app.call(Method::GET, "/api/projects", None).await;
    assert_eq!(projects.json(), json!([]));
}

#[tokio::test]
async fn project_lifecycle() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("  My paper ").await;

    let list = app.call(Method::GET, "/api/projects", None).await.json();
    assert_eq!(list[0]["name"], "My paper");
    assert_eq!(list[0]["mainFile"], "main.tex");
    assert_eq!(list[0]["engine"], "auto");

    let uri = format!("/api/projects/{id}");
    let updated = app
        .call(
            Method::PATCH,
            &uri,
            Some(json!({ "name": "Renamed", "mainFile": "src/paper.tex", "engine": "xelatex" })),
        )
        .await;
    assert_eq!(updated.status, StatusCode::OK);
    assert_eq!(updated.json()["mainFile"], "src/paper.tex");
    assert_eq!(updated.json()["engine"], "xelatex");

    let bad = app
        .call(Method::PATCH, &uri, Some(json!({ "mainFile": "../x.tex" })))
        .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);
    let bad = app
        .call(Method::POST, "/api/projects", Some(json!({ "name": "  " })))
        .await;
    assert_eq!(bad.status, StatusCode::BAD_REQUEST);

    assert!(app.state.paths.project_dir(&id).join("main.tex").is_file());
}

#[tokio::test]
async fn a_deleted_project_comes_back_as_it_was() {
    let app = TestApp::new(Vec::new()).await;
    let other = app.create_project("Other").await;
    let id = app.create_project("Luận văn").await;
    let uri = format!("/api/projects/{id}");
    let put = TestApp::request(Method::PUT, &format!("{uri}/files/chapters/one.tex"))
        .body(Body::from("Chương một"))
        .unwrap();
    assert!(app.send(put).await.status.is_success());
    let before = app.call(Method::GET, &uri, None).await.json();
    let history = app
        .call(Method::GET, &format!("{uri}/history"), None)
        .await
        .json();
    let mut events = app.state.events.subscribe_app();

    assert_eq!(
        app.call(Method::DELETE, &uri, None).await.status,
        StatusCode::NO_CONTENT
    );
    assert!(matches!(
        events.try_recv().unwrap(),
        crate::events::AppEvent::ProjectsChanged { .. }
    ));
    // Gone from the list, and deleting it again finds nothing.
    let names = |reply: Reply| -> Vec<String> {
        reply
            .json()
            .as_array()
            .unwrap()
            .iter()
            .map(|project| project["name"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(
        names(app.call(Method::GET, "/api/projects", None).await),
        ["Other"]
    );
    assert_eq!(
        app.call(Method::DELETE, &uri, None).await.status,
        StatusCode::NOT_FOUND
    );
    let deleted = app.call(Method::GET, "/api/projects/deleted", None).await;
    assert_eq!(deleted.status, StatusCode::OK);
    let entry = &deleted.json()[0];
    assert_eq!(entry["id"], id.as_str());
    assert_eq!(entry["name"], "Luận văn");
    assert_eq!(
        entry["expiresAt"].as_i64().unwrap() - entry["deletedAt"].as_i64().unwrap(),
        30 * 24 * 60 * 60 * 1000
    );

    let restore = |id: &str| format!("/api/projects/deleted/{id}/restore");
    let restored = app.call(Method::POST, &restore(&id), None).await;
    assert_eq!(restored.status, StatusCode::OK);
    assert_eq!(restored.json(), before);
    assert_eq!(
        names(app.call(Method::GET, "/api/projects", None).await),
        ["Luận văn", "Other"]
    );
    let file = app
        .call(Method::GET, &format!("{uri}/files/chapters/one.tex"), None)
        .await;
    assert_eq!(file.body, "Chương một");
    assert_eq!(
        app.call(Method::GET, &format!("{uri}/history"), None)
            .await
            .json(),
        history
    );
    assert_eq!(
        app.call(Method::GET, "/api/projects/deleted", None)
            .await
            .json(),
        json!([])
    );
    // Only a deleted project can be restored or deleted for good.
    for id in [id.as_str(), other.as_str(), "nothing"] {
        assert_eq!(
            app.call(Method::POST, &restore(id), None).await.status,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            app.call(Method::DELETE, &format!("/api/projects/deleted/{id}"), None)
                .await
                .status,
            StatusCode::NOT_FOUND
        );
    }
    assert!(app.state.paths.project_dir(&other).is_dir());
}

#[tokio::test]
async fn deleted_projects_go_for_good_when_asked_or_when_their_time_is_over() {
    let app = TestApp::new(Vec::new()).await;
    let mut ids = Vec::new();
    for name in ["Kept", "Asked", "Old", "Recent"] {
        ids.push(app.create_project(name).await);
    }
    let [kept, asked, old, recent] = ids.try_into().unwrap();
    for id in [&asked, &old, &recent] {
        let uri = format!("/api/projects/{id}");
        assert_eq!(
            app.call(Method::DELETE, &uri, None).await.status,
            StatusCode::NO_CONTENT
        );
        assert!(app.state.paths.project_dir(id).join("main.tex").is_file());
    }
    let reply = app
        .call(
            Method::DELETE,
            &format!("/api/projects/deleted/{asked}"),
            None,
        )
        .await;
    assert_eq!(reply.status, StatusCode::NO_CONTENT);
    assert!(!app.state.paths.project_dir(&asked).exists());

    let now = crate::db::now_ms();
    let limit = now - crate::projects::KEEP_DELETED_MS;
    for (id, deleted_at) in [(&old, limit - 1), (&recent, limit + 60_000)] {
        sqlx::query("UPDATE projects SET deleted_at = ? WHERE id = ?")
            .bind(deleted_at)
            .bind(id)
            .execute(&app.state.db)
            .await
            .unwrap();
    }
    // The upkeep task looks as soon as it starts.
    let stop = tokio_util::sync::CancellationToken::new();
    stop.cancel();
    crate::projects::expire_deleted(app.state.clone(), stop).await;
    assert!(!app.state.paths.project_dir(&old).exists());
    assert!(app.state.paths.project_dir(&recent).is_dir());
    assert!(app.state.paths.project_dir(&kept).is_dir());
    let deleted = app
        .call(Method::GET, "/api/projects/deleted", None)
        .await
        .json();
    assert_eq!(deleted.as_array().unwrap().len(), 1);
    assert_eq!(deleted[0]["id"], recent.as_str());
}

#[tokio::test]
async fn unknown_and_malformed_project_ids_are_not_found() {
    let app = TestApp::new(Vec::new()).await;
    for uri in [
        "/api/projects/0190f1a2-0000-7000-8000-000000000000",
        "/api/projects/not-a-uuid/tree",
        "/api/projects/..%2F..%2Fetc/tree",
    ] {
        assert_eq!(
            app.call(Method::GET, uri, None).await.status,
            StatusCode::NOT_FOUND,
            "{uri}"
        );
    }
}

#[tokio::test]
async fn symbols_follow_the_main_file() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("Symbols").await;
    let uri = format!("/api/projects/{id}");
    for (path, text) in [
        ("main.tex", "\\input{one}\n\\section{Hai}\\label{sec:hai}\n"),
        ("one.tex", "\\newcommand{\\ten}[1]{#1}\n\\section{Một}\n"),
        ("refs.bib", "@book{le2026, title={Sách}, year=2026}"),
    ] {
        let write = TestApp::request(Method::PUT, &format!("{uri}/files/{path}"))
            .body(Body::from(text))
            .unwrap();
        assert!(app.send(write).await.status.is_success());
    }
    let symbols = format!("{uri}/symbols");
    let reply = app.call(Method::GET, &symbols, None).await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        reply.json(),
        json!({
            "outline": [
                { "title": "Một", "number": null, "level": 2, "file": "one.tex", "line": 2 },
                { "title": "Hai", "number": null, "level": 2, "file": "main.tex", "line": 2 },
            ],
            "labels": [{ "name": "sec:hai", "context": "Hai", "file": "main.tex" }],
            "citations": [{ "key": "le2026", "source": "2026", "title": "Sách" }],
            "macros": [{ "name": "ten", "arguments": 1 }],
            "environments": [],
        })
    );

    // What TeX wrote for the last PDF gives the numbers.
    let build = app.state.paths.build_dir(&id);
    std::fs::create_dir_all(&build).unwrap();
    std::fs::write(
        build.join("main.aux"),
        "\\@writefile{toc}{\\contentsline {section}{\\numberline {1}Một}{1}{section.1}}\n\
         \\@writefile{toc}{\\contentsline {section}{\\numberline {2}Hai}{1}{section.2}}\n",
    )
    .unwrap();
    let outline = app.call(Method::GET, &symbols, None).await.json()["outline"].clone();
    assert_eq!(outline[0]["number"], "1");
    assert_eq!(outline[1]["number"], "2");

    app.call(Method::PATCH, &uri, Some(json!({ "mainFile": "one.tex" })))
        .await;
    let outline = app.call(Method::GET, &symbols, None).await.json()["outline"].clone();
    assert_eq!(outline.as_array().unwrap().len(), 1);
    // Those numbers are of another main file.
    assert_eq!(outline[0]["number"], Value::Null);
}

#[tokio::test]
async fn search_covers_the_whole_project() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("Search").await;
    let uri = format!("/api/projects/{id}");
    for (path, text) in [
        ("main.tex", "\\input{ch/one}\nMô hình A, mô hình B\n"),
        ("ch/one.tex", "\n  Các mô hình lớn\n"),
    ] {
        let write = TestApp::request(Method::PUT, &format!("{uri}/files/{path}"))
            .body(Body::from(text))
            .unwrap();
        assert!(app.send(write).await.status.is_success());
    }
    let search = |query: &str| format!("{uri}/search?q={query}");
    let reply = app
        .call(Method::GET, &search("m%C3%B4%20h%C3%ACnh"), None)
        .await;
    assert_eq!(reply.status, StatusCode::OK);
    assert_eq!(
        reply.json(),
        json!({
            "files": [
                { "path": "ch/one.tex", "matches": [
                    { "line": 2, "column": 7, "length": 7,
                      "before": "Các ", "text": "mô hình", "after": " lớn" },
                ] },
                { "path": "main.tex", "matches": [
                    { "line": 2, "column": 1, "length": 7,
                      "before": "", "text": "Mô hình", "after": " A, mô hình B" },
                    { "line": 2, "column": 12, "length": 7,
                      "before": "Mô hình A, ", "text": "mô hình", "after": " B" },
                ] },
            ],
            "truncated": false,
        })
    );

    let options = "M%C3%B4&caseSensitive=true&wholeWord=true&regexp=true";
    let files = app.call(Method::GET, &search(options), None).await.json()["files"].clone();
    assert_eq!(files.as_array().unwrap().len(), 1);

    let broken = app.call(Method::GET, &search("(&regexp=true"), None).await;
    assert_eq!(broken.status, StatusCode::BAD_REQUEST);
    assert_eq!(broken.json()["error"]["code"], "invalid_pattern");
    assert_eq!(broken.json()["error"]["message"], "unclosed group");
}

#[tokio::test]
async fn files_are_versioned() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("Files").await;
    let uri = format!("/api/projects/{id}/files/main.tex");

    let read = app.call(Method::GET, &uri, None).await;
    assert_eq!(read.status, StatusCode::OK);
    assert_eq!(
        read.headers[header::CONTENT_TYPE],
        "text/plain; charset=utf-8"
    );
    assert!(String::from_utf8_lossy(&read.body).contains("\\documentclass{article}"));
    let etag = read.headers[header::ETAG].to_str().unwrap().to_owned();

    let write = |if_match: &str, body: &'static str| {
        TestApp::request(Method::PUT, &uri)
            .header(header::IF_MATCH, if_match)
            .body(Body::from(body))
            .unwrap()
    };
    let saved = app.send(write(&etag, "new content")).await;
    assert_eq!(saved.status, StatusCode::OK);
    let new_etag = saved.headers[header::ETAG].to_str().unwrap().to_owned();
    assert_ne!(new_etag, etag);
    assert_eq!(
        new_etag,
        format!("\"{}\"", saved.json()["version"].as_str().unwrap())
    );

    let stale = app.send(write(&etag, "lost update")).await;
    assert_eq!(stale.status, StatusCode::PRECONDITION_FAILED);
    assert_eq!(stale.json()["error"]["code"], "version_conflict");
    assert_eq!(stale.headers[header::ETAG], new_etag.as_str());
    assert_eq!(app.call(Method::GET, &uri, None).await.body, "new content");

    let create_only = TestApp::request(Method::PUT, &uri)
        .header(header::IF_NONE_MATCH, "*")
        .body(Body::from("x"))
        .unwrap();
    assert_eq!(app.send(create_only).await.status, StatusCode::CONFLICT);

    let nested = format!("/api/projects/{id}/files/chapters/intro.tex");
    let created = app
        .send(
            TestApp::request(Method::PUT, &nested)
                .body(Body::from("Intro"))
                .unwrap(),
        )
        .await;
    assert_eq!(created.status, StatusCode::OK);
    let tree = app
        .call(Method::GET, &format!("/api/projects/{id}/tree"), None)
        .await
        .json();
    let paths: Vec<&str> = tree["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["chapters", "chapters/intro.tex", "main.tex"]);
}

#[tokio::test]
async fn project_files_cannot_escape_the_project() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("Escape").await;
    let secret = app.state.paths.root.join("secret.txt");
    std::fs::write(&secret, "secret").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&secret, app.state.paths.project_dir(&id).join("link.txt")).unwrap();

    for path in [
        "..%2F..%2Fsecret.txt",
        "a/%2e%2e/%2e%2e/%2e%2e/secret.txt",
        "%2Fetc%2Fpasswd",
        "a%5C..%5C..%5Csecret.txt",
        "link.txt",
    ] {
        let uri = format!("/api/projects/{id}/files/{path}");
        let read = app.call(Method::GET, &uri, None).await;
        assert!(
            read.status == StatusCode::BAD_REQUEST || read.status == StatusCode::NOT_FOUND,
            "{path}: {}",
            read.status
        );
        assert!(!String::from_utf8_lossy(&read.body).contains("secret\""));
        let write = app
            .send(
                TestApp::request(Method::PUT, &uri)
                    .body(Body::from("pwned"))
                    .unwrap(),
            )
            .await;
        assert_ne!(write.status, StatusCode::OK, "{path}");
    }
    assert_eq!(std::fs::read_to_string(&secret).unwrap(), "secret");

    let rename = app
        .call(
            Method::POST,
            &format!("/api/projects/{id}/file-ops"),
            Some(json!({ "op": "rename", "from": "main.tex", "to": "../main.tex" })),
        )
        .await;
    assert_eq!(rename.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn file_operations_and_uploads() {
    let app = TestApp::new(Vec::new()).await;
    let id = app.create_project("Ops").await;
    let ops = format!("/api/projects/{id}/file-ops");
    for op in [
        json!({ "op": "mkdir", "path": "figures" }),
        json!({ "op": "createFile", "path": "figures/notes.tex" }),
        json!({ "op": "rename", "from": "figures/notes.tex", "to": "notes.tex" }),
    ] {
        let reply = app.call(Method::POST, &ops, Some(op.clone())).await;
        assert_eq!(
            reply.status,
            StatusCode::NO_CONTENT,
            "{op}: {:?}",
            reply.json()
        );
    }
    let duplicate = app
        .call(
            Method::POST,
            &ops,
            Some(json!({ "op": "createFile", "path": "notes.tex" })),
        )
        .await;
    assert_eq!(duplicate.status, StatusCode::CONFLICT);

    let (content_type, body) = multipart(&[
        ("file", Some("plot.png"), b"\x89PNG fake"),
        ("file", Some("C:\\Users\\me\\data.csv"), b"a,b"),
    ]);
    let upload = app
        .send(
            TestApp::request(
                Method::POST,
                &format!("/api/projects/{id}/upload?dir=figures"),
            )
            .header(header::CONTENT_TYPE, content_type)
            .body(Body::from(body))
            .unwrap(),
        )
        .await;
    assert_eq!(upload.status, StatusCode::OK, "{:?}", upload.json());
    assert_eq!(
        upload.json()["paths"],
        json!(["figures/plot.png", "figures/data.csv"])
    );

    let image = app
        .call(
            Method::GET,
            &format!("/api/projects/{id}/files/figures/plot.png"),
            None,
        )
        .await;
    assert_eq!(image.headers[header::CONTENT_TYPE], "image/png");
    assert!(
        image.headers[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .starts_with("sandbox")
    );

    let delete = app
        .call(
            Method::POST,
            &ops,
            Some(json!({ "op": "delete", "path": "figures" })),
        )
        .await;
    assert_eq!(delete.status, StatusCode::NO_CONTENT);
    assert!(!app.state.paths.project_dir(&id).join("figures").exists());
}

#[tokio::test]
async fn import_and_export_zip() {
    let app = TestApp::new(Vec::new()).await;
    let archive = zip_of(&[
        (
            "thesis/thesis.tex",
            b"\\documentclass{book}\n\\input{ch/one}",
        ),
        ("thesis/ch/one.tex", b"Chapter one"),
        ("thesis/../evil.tex", b"x"),
        ("__MACOSX/thesis/._thesis.tex", b"junk"),
    ]);
    let (content_type, body) = multipart(&[("file", Some("My Thesis.zip"), &archive)]);
    let reply = app
        .send(
            TestApp::request(Method::POST, "/api/projects/import")
                .header(header::CONTENT_TYPE, content_type)
                .body(Body::from(body))
                .unwrap(),
        )
        .await;
    assert_eq!(reply.status, StatusCode::CREATED, "{:?}", reply.json());
    let imported = reply.json();
    assert_eq!(imported["project"]["name"], "My Thesis");
    assert_eq!(imported["project"]["mainFile"], "thesis.tex");
    assert_eq!(imported["skipped"].as_array().unwrap().len(), 2);
    let id = imported["project"]["id"].as_str().unwrap();
    assert!(!app.state.paths.projects.join("evil.tex").exists());

    let export = app
        .call(Method::GET, &format!("/api/projects/{id}/export"), None)
        .await;
    assert_eq!(export.status, StatusCode::OK);
    assert!(
        export.headers[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .contains("My Thesis.zip")
    );
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(export.body.to_vec())).unwrap();
    let mut names: Vec<String> = (0..zip.len())
        .map(|i| zip.by_index(i).unwrap().name().unwrap().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, ["ch/", "ch/one.tex", "thesis.tex"]);

    let seven_z = app
        .call(
            Method::GET,
            &format!("/api/projects/{id}/export?format=7z"),
            None,
        )
        .await;
    assert_eq!(seven_z.status, StatusCode::OK);
    assert_eq!(
        seven_z.headers[header::CONTENT_TYPE],
        "application/x-7z-compressed"
    );
    assert!(
        seven_z.headers[header::CONTENT_DISPOSITION]
            .to_str()
            .unwrap()
            .contains("My Thesis.7z")
    );
    let mut reader = sevenz_rust2::ArchiveReader::new(
        std::io::Cursor::new(seven_z.body.to_vec()),
        sevenz_rust2::Password::empty(),
    )
    .unwrap();
    let mut entries = Vec::new();
    reader
        .for_each_entries(|entry, content| {
            let mut text = String::new();
            content.read_to_string(&mut text).unwrap();
            entries.push((entry.name().to_owned(), text));
            Ok(true)
        })
        .unwrap();
    entries.sort();
    assert_eq!(
        entries,
        [
            ("ch".to_owned(), String::new()),
            ("ch/one.tex".to_owned(), "Chapter one".to_owned()),
            (
                "thesis.tex".to_owned(),
                "\\documentclass{book}\n\\input{ch/one}".to_owned()
            ),
        ]
    );

    let rar = app
        .call(
            Method::GET,
            &format!("/api/projects/{id}/export?format=rar"),
            None,
        )
        .await;
    assert_eq!(rar.status, StatusCode::BAD_REQUEST);
    let message = rar.json()["error"]["message"].as_str().unwrap().to_owned();
    assert!(
        message.contains("zip") && message.contains("7z"),
        "{message}"
    );

    let (content_type, body) = multipart(&[("file", Some("x.zip"), b"not a zip")]);
    let reply = app
        .send(
            TestApp::request(Method::POST, "/api/projects/import")
                .header(header::CONTENT_TYPE, content_type)
                .body(Body::from(body))
                .unwrap(),
        )
        .await;
    assert_eq!(reply.status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        app.call(Method::GET, "/api/projects", None)
            .await
            .json()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

/// A fake `latexmk` that writes a PDF, SyncTeX data and a log into `-outdir`.
///
/// Written by a child process so this multi-threaded test binary never holds the script open
/// for writing while another test forks (that makes exec fail with "Text file busy").
#[cfg(unix)]
pub(super) fn fake_latexmk(dir: &std::path::Path) -> EngineInfo {
    fake_latexmk_running(
        dir,
        "sleep 0.2\nprintf '%%PDF-1.5 fake pdf' > \"$out/main.pdf\"\n\
         printf 'gz' > \"$out/main.synctex.gz\"\nprintf 'This is pdfTeX\\n' > \"$out/main.log\"\n",
    )
}

/// A fake `latexmk` running `body` with `$out` set to its `-outdir`.
#[cfg(unix)]
pub(super) fn fake_latexmk_running(dir: &std::path::Path, body: &str) -> EngineInfo {
    use std::process::{Command, Stdio};
    let path = dir.join("latexmk");
    let script = format!(
        "#!/bin/sh\nfor a in \"$@\"; do case \"$a\" in -outdir=*) out=\"${{a#-outdir=}}\";; esac; done\n{body}"
    );
    let mut child = Command::new("/bin/sh")
        .args(["-c", "cat > \"$1\" && chmod 755 \"$1\"", "sh"])
        .arg(&path)
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(script.as_bytes())
        .unwrap();
    assert!(child.wait().unwrap().success());
    EngineInfo {
        kind: EngineKind::Latexmk,
        runtime: EngineRuntime::Native {
            path: path.display().to_string(),
        },
        version: None,
    }
}

/// Reads SSE frames until one of type `compileFinished` arrives.
pub(super) async fn wait_for_finish(body: Body) -> Value {
    let mut body = body;
    let mut buffer = String::new();
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(10), body.frame())
            .await
            .expect("no compileFinished event in time")
            .unwrap()
            .unwrap();
        if let Ok(data) = frame.into_data() {
            buffer.push_str(&String::from_utf8_lossy(&data));
        }
        while let Some(end) = buffer.find("\n\n") {
            let event: String = buffer.drain(..end + 2).collect();
            if let Some(json) = event.lines().find_map(|line| line.strip_prefix("data: ")) {
                let value: Value = serde_json::from_str(json).unwrap();
                if value["type"] == "compileFinished" {
                    return value["result"].clone();
                }
            }
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn compile_runs_in_the_background_and_serves_outputs() {
    let bin = tempfile::tempdir().unwrap();
    let app = TestApp::new(vec![fake_latexmk(bin.path())]).await;
    let id = app.create_project("Compile").await;

    let events = app
        .router
        .clone()
        .oneshot(
            TestApp::request(Method::GET, &format!("/api/projects/{id}/events"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(events.headers()[header::CONTENT_TYPE], "text/event-stream");

    assert_eq!(
        app.call(
            Method::GET,
            &format!("/api/projects/{id}/compile/latest"),
            None
        )
        .await
        .json(),
        Value::Null
    );
    let started = app
        .call(Method::POST, &format!("/api/projects/{id}/compile"), None)
        .await;
    assert_eq!(started.status, StatusCode::ACCEPTED);
    let run_id = started.json()["runId"].as_str().unwrap().to_owned();

    let result = wait_for_finish(events.into_body()).await;
    assert_eq!(result["runId"], run_id.as_str());
    assert_eq!(result["status"], "success", "{result}");
    assert_eq!(result["program"], "pdflatex");
    assert_eq!(result["runtime"], "native");
    assert_eq!(result["hasPdf"], true);
    assert_eq!(result["hasSynctex"], true);

    let latest = app
        .call(
            Method::GET,
            &format!("/api/projects/{id}/compile/latest"),
            None,
        )
        .await
        .json();
    assert_eq!(latest["runId"], run_id.as_str());

    let pdf_uri = format!("/api/projects/{id}/runs/{run_id}/output.pdf");
    let pdf = app.call(Method::GET, &pdf_uri, None).await;
    assert_eq!(pdf.status, StatusCode::OK);
    assert_eq!(pdf.headers[header::CONTENT_TYPE], "application/pdf");
    assert!(
        pdf.headers[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("immutable")
    );
    assert_eq!(pdf.body, "%PDF-1.5 fake pdf");
    let range = app
        .send(
            TestApp::request(Method::GET, &pdf_uri)
                .header(header::RANGE, "bytes=0-3")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!(range.status, StatusCode::PARTIAL_CONTENT);
    assert_eq!(range.body, "%PDF");

    for bad in ["../../secret", "main.tex", "output.pdf%2F.."] {
        let uri = format!("/api/projects/{id}/runs/{run_id}/{bad}");
        assert_eq!(
            app.call(Method::GET, &uri, None).await.status,
            StatusCode::NOT_FOUND,
            "{bad}"
        );
    }
    let other_run =
        format!("/api/projects/{id}/runs/0190f1a2-0000-7000-8000-000000000000/output.pdf");
    assert_eq!(
        app.call(Method::GET, &other_run, None).await.status,
        StatusCode::NOT_FOUND
    );
}

/// A PDF of `pages` pages, each saying its number.
fn pdf_with_pages(pages: u32) -> Vec<u8> {
    use lopdf::{Document, Object, Stream, dictionary};
    let mut doc = Document::with_version("1.5");
    let tree = doc.new_object_id();
    let kids: Vec<Object> = (1..=pages)
        .map(|n| {
            let content = doc.add_object(Stream::new(
                dictionary! {},
                format!("BT 72 720 Td (page {n}) Tj ET").into_bytes(),
            ));
            Object::Reference(doc.add_object(dictionary! {
                "Type" => "Page",
                "Parent" => tree,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
                "Contents" => content,
            }))
        })
        .collect();
    doc.objects.insert(
        tree,
        Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => pages }),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => tree });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

#[cfg(unix)]
#[tokio::test]
async fn pages_of_a_run_can_be_downloaded() {
    let bin = tempfile::tempdir().unwrap();
    let app = TestApp::new(vec![fake_latexmk(bin.path())]).await;
    let id = app.create_project("Paper").await;
    let events = app
        .router
        .clone()
        .oneshot(
            TestApp::request(Method::GET, &format!("/api/projects/{id}/events"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let started = app
        .call(Method::POST, &format!("/api/projects/{id}/compile"), None)
        .await;
    let run_id = started.json()["runId"].as_str().unwrap().to_owned();
    wait_for_finish(events.into_body()).await;
    let pdf_path = app.state.paths.run_dir(&id, &run_id).join("output.pdf");
    let pages_uri = |spec: &str| format!("/api/projects/{id}/runs/{run_id}/pages?pages={spec}");

    // The fake engine's PDF cannot be read.
    let unreadable = app.call(Method::GET, &pages_uri("1"), None).await;
    assert_eq!(unreadable.status, StatusCode::UNPROCESSABLE_ENTITY);

    std::fs::write(&pdf_path, pdf_with_pages(4)).unwrap();
    let reply = app.call(Method::GET, &pages_uri("4,%202-3"), None).await;
    assert_eq!(reply.status, StatusCode::OK, "{:?}", reply.body);
    assert_eq!(reply.headers[header::CONTENT_TYPE], "application/pdf");
    assert!(
        reply.headers[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("immutable")
    );
    let disposition = reply.headers[header::CONTENT_DISPOSITION].to_str().unwrap();
    assert!(
        disposition.contains("Paper%20%28pages%202-4%29.pdf"),
        "{disposition}"
    );
    let extracted = lopdf::Document::load_mem(&reply.body).unwrap();
    assert_eq!(extracted.get_pages().len(), 3);

    for (spec, status) in [
        ("9", StatusCode::BAD_REQUEST),
        ("3-x", StatusCode::BAD_REQUEST),
        ("", StatusCode::BAD_REQUEST),
    ] {
        let reply = app.call(Method::GET, &pages_uri(spec), None).await;
        assert_eq!(reply.status, status, "{spec}");
        let message = reply.json()["error"]["message"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(message.contains("1–4"), "{spec}: {message}");
    }
    let no_parameter = format!("/api/projects/{id}/runs/{run_id}/pages");
    assert_eq!(
        app.call(Method::GET, &no_parameter, None).await.status,
        StatusCode::BAD_REQUEST
    );

    // The static route does not hide the run's own files.
    let whole = format!("/api/projects/{id}/runs/{run_id}/output.pdf");
    let whole = app.call(Method::GET, &whole, None).await;
    assert_eq!(whole.status, StatusCode::OK);
    assert_eq!(whole.body, pdf_with_pages(4));

    let other_run =
        format!("/api/projects/{id}/runs/0190f1a2-0000-7000-8000-000000000000/pages?pages=1");
    assert_eq!(
        app.call(Method::GET, &other_run, None).await.status,
        StatusCode::NOT_FOUND
    );

    // A sparse file: the size is checked before anything is read.
    let file = std::fs::File::options()
        .write(true)
        .open(&pdf_path)
        .unwrap();
    file.set_len(openprism_core::pdf_pages::MAX_PDF_BYTES + 1)
        .unwrap();
    assert_eq!(
        app.call(Method::GET, &pages_uri("1"), None).await.status,
        StatusCode::PAYLOAD_TOO_LARGE
    );

    std::fs::remove_file(&pdf_path).unwrap();
    assert_eq!(
        app.call(Method::GET, &pages_uri("1"), None).await.status,
        StatusCode::NOT_FOUND
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_new_compile_cancels_the_running_one() {
    let bin = tempfile::tempdir().unwrap();
    let app = TestApp::new(vec![fake_latexmk(bin.path())]).await;
    let id = app.create_project("Twice").await;
    let uri = format!("/api/projects/{id}/compile");
    let first = app.call(Method::POST, &uri, None).await.json()["runId"].clone();
    let second = app.call(Method::POST, &uri, None).await.json()["runId"].clone();

    let result_of = |run: Value| {
        let uri = format!("/api/projects/{id}/compile/{}", run.as_str().unwrap());
        let app = &app;
        async move {
            for _ in 0..100 {
                let reply = app.call(Method::GET, &uri, None).await;
                if reply.status == StatusCode::OK {
                    return reply.json();
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            panic!("{uri} never finished");
        }
    };
    assert_eq!(result_of(first).await["status"], "cancelled");
    assert_eq!(result_of(second).await["status"], "success");
}
