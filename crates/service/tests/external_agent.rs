//! Public workspace conversations; legacy proposal behavior remains covered at core seams.
use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use scenesparrow_application::external_agent::*;
use scenesparrow_service::markdown_projects::router_with_agent;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
    time::Duration,
};
use tower::ServiceExt;
const TOKEN: &str = "fixture-token";
const ORIGIN: &str = "https://scene.example";
struct Fixture {
    root: PathBuf,
    calls: AtomicUsize,
    inputs: Mutex<Vec<Value>>,
    hold: AtomicBool,
    uncertain: AtomicBool,
}
impl WritingAgent for Fixture {
    fn check(&self, _: &str, _: &str) -> Result<()> {
        Ok(())
    }
    fn run(
        &self,
        _: AgentInput,
        _: Arc<AtomicBool>,
        _: &mut dyn FnMut(AgentDelta) -> Result<()>,
    ) -> Result<AgentOutput> {
        panic!("Public chat must never use the legacy snapshot runtime")
    }
    fn run_workspace(
        &self,
        input: WorkspaceAgentInput,
        cancelled: Arc<AtomicBool>,
        emit: &mut dyn FnMut(AgentDelta) -> Result<()>,
    ) -> Result<AgentOutput> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        let history:Vec<_>=input.history.iter().map(|m|json!({"role":match m.role {WorkspaceRole::User=>"user",WorkspaceRole::Assistant=>"assistant"},"text":m.text})).collect();
        self.inputs.lock().unwrap().push(json!({"instruction":input.instruction,"history":history,"write":input.write_grant,"engine":input.engine_id,"model":input.model_id}));
        emit(AgentDelta::Text("Reading project files 中文".into()))?;
        while self.hold.load(Ordering::Acquire) && !cancelled.load(Ordering::Acquire) {
            std::thread::sleep(Duration::from_millis(5));
        }
        if self.uncertain.load(Ordering::Acquire) {
            return Err("AGENT_WORKSPACE_STOP_UNCONFIRMED");
        }
        if cancelled.load(Ordering::Acquire) {
            return Err("AGENT_CANCELLED");
        }
        if input.instruction == "unavailable" {
            return Err("AGENT_WORKSPACE_UNAVAILABLE");
        }
        if input.write_grant {
            std::fs::write(
                self.root.join(&input.project_id).join("manuscript.md"),
                "Native file tools saved this manuscript.",
            )
            .unwrap();
        }
        Ok(AgentOutput {
            reply: if input.write_grant {
                "Saved manuscript.md"
            } else {
                "Plan: edit manuscript.md after confirmation"
            }
            .into(),
            replacement: None,
            changes: None,
        })
    }
}
async fn raw(
    app: &Router,
    path: &str,
    body: Option<Value>,
    auth: bool,
    origin: &str,
) -> axum::response::Response {
    let mut req = Request::builder()
        .uri(path)
        .method(if body.is_some() { "POST" } else { "GET" })
        .header("origin", origin)
        .header("content-type", "application/json");
    if auth {
        req = req.header("authorization", format!("Bearer {TOKEN}"));
    }
    app.clone()
        .oneshot(
            req.body(Body::from(body.map_or(String::new(), |v| v.to_string())))
                .unwrap(),
        )
        .await
        .unwrap()
}
async fn call(app: &Router, path: &str, body: Option<Value>) -> (u16, Value) {
    let response = raw(app, path, body, true, ORIGIN).await;
    let status = response.status().as_u16();
    let bytes = to_bytes(response.into_body(), 16 * 1024 * 1024)
        .await
        .unwrap();
    (status, serde_json::from_slice(&bytes).unwrap())
}
async fn setup() -> (tempfile::TempDir, Router, Arc<Fixture>, Value, String) {
    let root = tempfile::tempdir().unwrap();
    let fixture = Arc::new(Fixture {
        root: root.path().into(),
        calls: AtomicUsize::new(0),
        inputs: Mutex::new(vec![]),
        hold: AtomicBool::new(false),
        uncertain: AtomicBool::new(false),
    });
    let app = router_with_agent(root.path(), TOKEN, ORIGIN, fixture.clone()).unwrap();
    let (_, project) = call(
        &app,
        "/v1/markdown-projects",
        Some(json!({"text":"Secret source document 中文"})),
    )
    .await;
    let path = format!(
        "/v1/markdown-projects/{}/agent/sessions",
        project["projectId"].as_str().unwrap()
    );
    let (status, session) = call(
        &app,
        &path,
        Some(json!({"requestId":"create","engineId":"fixture","modelId":"model-a"})),
    )
    .await;
    assert_eq!(status, 200, "{session}");
    let session = format!("{path}/{}", session["id"].as_str().unwrap());
    (root, app, fixture, project, session)
}
fn request(project: &Value, key: &str, instruction: &str) -> Value {
    json!({"requestId":key,"instruction":instruction,"engineId":"fixture","modelId":"model-a","workspace":{"manuscriptRevision":project["revision"],"outlineRevision":null}})
}
async fn settled(app: &Router, session: &str) -> Value {
    for _ in 0..300 {
        let (_, view) = call(app, session, None).await;
        let turn = view["turns"].as_array().unwrap().last().unwrap();
        if turn["status"] != "running" {
            return turn.clone();
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    panic!("Workspace fixture did not settle")
}
async fn send(app: &Router, session: &str, body: Value) -> Value {
    let (status, turn) = call(app, &format!("{session}/turns"), Some(body)).await;
    assert_eq!(status, 200, "{turn}");
    settled(app, session).await
}
async fn plan(app: &Router, session: &str, project: &Value) -> Value {
    send(
        app,
        session,
        request(project, "plan", "Propose a manuscript edit"),
    )
    .await
}
fn confirmation(project: &Value, turn: &Value) -> Value {
    let mut body = request(project, "confirmation", "I confirm the plan");
    body["workspace"]["confirmationTurnId"] = turn["id"].clone();
    body
}
#[tokio::test]
async fn dfa_ac04_ac06_plain_chat_native_write_no_proposals_and_no_automatic_replay() {
    let (root, app, fixture, project, session) = setup().await;
    let body = request(&project, "plan", "Propose a manuscript edit");
    let turn = send(&app, &session, body.clone()).await;
    assert!(turn["proposal"].is_null());
    assert_eq!(
        std::fs::read_to_string(
            root.path()
                .join(project["projectId"].as_str().unwrap())
                .join("manuscript.md")
        )
        .unwrap(),
        "Secret source document 中文"
    );
    let (_, same) = call(&app, &format!("{session}/turns"), Some(body)).await;
    assert_eq!(same["id"], turn["id"]);
    assert_eq!(fixture.calls.load(Ordering::Acquire), 1);
    let body = confirmation(&project, &turn);
    let done = send(&app, &session, body.clone()).await;
    assert_eq!(done["status"], "completed");
    assert!(done["proposal"].is_null());
    let path = format!(
        "/v1/markdown-projects/{}",
        project["projectId"].as_str().unwrap()
    );
    let (_, saved) = call(&app, &path, None).await;
    assert_eq!(saved["text"], "Native file tools saved this manuscript.");
    let (_, same) = call(&app, &format!("{session}/turns"), Some(body)).await;
    assert_eq!(same["id"], done["id"]);
    assert_eq!(fixture.calls.load(Ordering::Acquire), 2);
    let inputs = fixture.inputs.lock().unwrap();
    assert_eq!(inputs[0]["history"], json!([]));
    assert_eq!(inputs[0]["write"], false);
    assert_eq!(inputs[1]["write"], true);
    assert_eq!(inputs[1]["history"].as_array().unwrap().len(), 2);
    assert!(
        !serde_json::to_string(&*inputs)
            .unwrap()
            .contains("Secret source")
    );
}
#[tokio::test]
async fn dfa_public_boundary_rejects_legacy_snapshots_apply_unauthenticated_and_wrong_origin() {
    let (_root, app, fixture, project, session) = setup().await;
    let body = json!({"requestId":"legacy","instruction":"edit","attachment":{"kind":"manuscript","revision":project["revision"],"sourceDigest":project["revision"],"selection":null,"buffer":"Injected source"}});
    assert_eq!(
        call(&app, &format!("{session}/turns"), Some(body)).await.1["code"],
        "AGENT_REQUEST_INVALID"
    );
    let body = request(&project, "turn", "Question");
    assert_eq!(
        raw(
            &app,
            &format!("{session}/turns"),
            Some(body.clone()),
            false,
            ORIGIN
        )
        .await
        .status(),
        401
    );
    assert_eq!(
        raw(
            &app,
            &format!("{session}/turns"),
            Some(body),
            true,
            "https://evil.example"
        )
        .await
        .status(),
        403
    );
    let turn = plan(&app, &session, &project).await;
    let path = format!("{session}/turns/{}/apply", turn["id"].as_str().unwrap());
    assert_eq!(
        raw(&app, &path, Some(json!({"proposalId":"old"})), true, ORIGIN)
            .await
            .status(),
        404
    );
    assert_eq!(fixture.calls.load(Ordering::Acquire), 1);
}
#[tokio::test]
async fn dfa_confirmation_requires_latest_same_agent_readonly_reply_and_both_unchanged_revisions() {
    let (_root, app, fixture, project, session) = setup().await;
    let first = plan(&app, &session, &project).await;
    let mut invalid = confirmation(&project, &first);
    invalid["instruction"] = json!("Yes, can you explain?");
    assert_eq!(
        call(&app, &format!("{session}/turns"), Some(invalid))
            .await
            .1["code"],
        "AGENT_CONFIRMATION_INVALID"
    );
    let later = send(
        &app,
        &session,
        request(&project, "later", "Question about our plan"),
    )
    .await;
    assert_eq!(
        call(
            &app,
            &format!("{session}/turns"),
            Some(confirmation(&project, &first))
        )
        .await
        .1["code"],
        "AGENT_CONFIRMATION_INVALID"
    );
    let project_path = format!(
        "/v1/markdown-projects/{}",
        project["projectId"].as_str().unwrap()
    );
    let (_, outline) = call(
        &app,
        &format!("{project_path}/documents/outline"),
        Some(json!({"revision":null,"text":"New outline"})),
    )
    .await;
    let mut changed = confirmation(&project, &later);
    changed["workspace"]["outlineRevision"] = outline["revision"].clone();
    assert_eq!(
        call(&app, &format!("{session}/turns"), Some(changed))
            .await
            .1["code"],
        "AGENT_CONFIRMATION_INVALID"
    );
    let done = send(&app, &session, confirmation(&project, &later)).await;
    assert_eq!(done["errorCode"], "MARKDOWN_CONFLICT");
    assert_eq!(fixture.calls.load(Ordering::Acquire), 2);
}
#[tokio::test]
async fn dfa_ac02_cancel_waits_for_native_exit_and_blocks_same_project_saves() {
    let (_root, app, fixture, project, session) = setup().await;
    let first = plan(&app, &session, &project).await;
    fixture.hold.store(true, Ordering::Release);
    let (_, turn) = call(
        &app,
        &format!("{session}/turns"),
        Some(confirmation(&project, &first)),
    )
    .await;
    for _ in 0..100 {
        if fixture.calls.load(Ordering::Acquire) == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let project_path = format!(
        "/v1/markdown-projects/{}",
        project["projectId"].as_str().unwrap()
    );
    let (_, error) = call(
        &app,
        &project_path,
        Some(json!({"revision":project["revision"],"text":"Browser save"})),
    )
    .await;
    assert_eq!(error["code"], "AGENT_WORKSPACE_WRITE_ACTIVE");
    let cancel = format!("{session}/turns/{}/cancel", turn["id"].as_str().unwrap());
    let (status, _) = call(&app, &cancel, Some(json!({}))).await;
    assert_eq!(status, 200);
    let done = settled(&app, &session).await;
    assert_eq!(done["status"], "cancelled");
    let (status, saved) = call(
        &app,
        &project_path,
        Some(json!({"revision":project["revision"],"text":"Browser save after stop"})),
    )
    .await;
    assert_eq!(status, 200, "{saved}");
}
#[tokio::test]
async fn dfa_uncertain_stop_survives_backend_restart_with_exact_owner_release_and_expiry() {
    let (root, app, fixture, project, session) = setup().await;
    let first = plan(&app, &session, &project).await;
    fixture.uncertain.store(true, Ordering::Release);
    let done = send(&app, &session, confirmation(&project, &first)).await;
    assert_eq!(done["errorCode"], "AGENT_WORKSPACE_STOP_UNCONFIRMED");
    drop(app);
    let reopened = router_with_agent(root.path(), TOKEN, ORIGIN, fixture).unwrap();
    let project_path = format!(
        "/v1/markdown-projects/{}",
        project["projectId"].as_str().unwrap()
    );
    let body = json!({"revision":project["revision"],"text":"After restart"});
    assert_eq!(
        call(&reopened, &project_path, Some(body.clone())).await.1["code"],
        "AGENT_WORKSPACE_WRITE_ACTIVE"
    );
    let lease = root
        .path()
        .join(project["projectId"].as_str().unwrap())
        .join("conversations/.workspace-writer.json");
    let value: Value = serde_json::from_slice(&std::fs::read(&lease).unwrap()).unwrap();
    assert_eq!(value["owner"], done["id"]);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    assert!(value["deadline_ms"].as_u64().unwrap() > now + 125_000);
    std::fs::write(
        &lease,
        serde_json::to_vec(&json!({"owner":done["id"],"deadline_ms":0})).unwrap(),
    )
    .unwrap();
    assert_eq!(call(&reopened, &project_path, Some(body)).await.0, 200);
    assert!(!lease.exists());
}
#[tokio::test]
async fn dfa_ac07_bounded_current_agent_chat_retains_models_and_reopens_history_without_redispatch()
{
    let (root, app, fixture, project, session) = setup().await;
    for n in 0..12 {
        let mut body = request(&project, &format!("turn-{n}"), &format!("Discussion {n}"));
        body["modelId"] = json!(if n % 2 == 0 { "model-a" } else { "model-b" });
        assert_eq!(send(&app, &session, body).await["status"], "completed");
    }
    assert_eq!(
        fixture.inputs.lock().unwrap().last().unwrap()["history"]
            .as_array()
            .unwrap()
            .len(),
        16
    );
    let mut other = request(&project, "other-agent", "New Agent");
    other["engineId"] = json!("different");
    assert_eq!(
        call(&app, &format!("{session}/turns"), Some(other)).await.1["code"],
        "AGENT_CONTEXT_STALE"
    );
    let calls = fixture.calls.load(Ordering::Acquire);
    drop(app);
    let reopened = router_with_agent(root.path(), TOKEN, ORIGIN, fixture.clone()).unwrap();
    let (_, history) = call(&reopened, &session, None).await;
    assert_eq!(history["turns"].as_array().unwrap().len(), 12);
    assert_eq!(fixture.calls.load(Ordering::Acquire), calls);
}

#[tokio::test]
async fn dfa_unsupported_workspace_runtime_reports_unavailable_without_legacy_fallback() {
    let (_root, app, fixture, project, session) = setup().await;
    let done = send(
        &app,
        &session,
        request(&project, "unsupported", "unavailable"),
    )
    .await;
    assert_eq!(done["errorCode"], "AGENT_WORKSPACE_UNAVAILABLE");
    assert!(done["proposal"].is_null());
    assert_eq!(fixture.calls.load(Ordering::Acquire), 1);
    let path = format!(
        "/v1/markdown-projects/{}",
        project["projectId"].as_str().unwrap()
    );
    assert_eq!(call(&app, &path, None).await.1["text"], project["text"]);
}

#[test]
fn dfa_cancel_before_dispatch_never_starts_native_work_or_strands_a_running_turn() {
    use scenesparrow_infrastructure::markdown_projects::MarkdownProjects;
    let root = tempfile::tempdir().unwrap();
    let store = Arc::new(MarkdownProjects::open(root.path()).unwrap());
    let project = store.create("Before native work".into()).unwrap();
    let fixture = Arc::new(Fixture {
        root: root.path().into(),
        calls: AtomicUsize::new(0),
        inputs: Mutex::new(vec![]),
        hold: AtomicBool::new(false),
        uncertain: AtomicBool::new(false),
    });
    let sessions = AgentSessions::new(store.clone(), fixture.clone());
    let owner = sessions
        .create(
            &project.project_id,
            serde_json::from_value(
                json!({"requestId":"manual-create","engineId":"fixture","modelId":"model-a"}),
            )
            .unwrap(),
        )
        .unwrap();
    let value = serde_json::to_value(&project).unwrap();
    let (turn, dispatch) = sessions
        .start_workspace(
            &project.project_id,
            &owner.id,
            serde_json::from_value(request(&value, "early", "Question")).unwrap(),
        )
        .unwrap();
    sessions
        .cancel(&project.project_id, &owner.id, &turn.id)
        .unwrap();
    sessions.run(dispatch.unwrap());
    assert_eq!(
        sessions.read(&project.project_id, &owner.id).unwrap().turns[0].status,
        scenesparrow_service::contracts::AgentTurnStatus::Cancelled
    );
    assert_eq!(fixture.calls.load(Ordering::Acquire), 0);
    store
        .save(
            &project.project_id,
            &project.revision,
            "Browser can still save".into(),
        )
        .unwrap();
}
