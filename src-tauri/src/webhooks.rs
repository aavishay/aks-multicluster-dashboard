//! Admission webhooks: the Mutating and ValidatingWebhookConfigurations, for
//! the Webhooks tab, its panel and its diagnosis.
//!
//! A webhook is a call the API server makes before it admits an object. One
//! the API server cannot reach — its Service is gone, has no ready endpoint,
//! or presents a certificate its caBundle does not verify — fails every
//! request it matches: rejected under failurePolicy Fail, admitted without
//! the check under Ignore. That is the "nothing can deploy" outage, and it
//! shows only in the events of whatever was being created.
//!
//! The two kinds are read as one: a validating webhook is a mutating one
//! without a reinvocationPolicy, so both are parsed as `MutatingWebhook`.
//! Nothing here carries a value worth redacting: a caBundle is a public CA
//! certificate, and only its count and expiry are kept.

use crate::k8s::{self, age_days, age_seconds, created_at};
use crate::kubeconfig::client_for_context;
use crate::models::{EventInfo, WebhookConfigInfo, WebhookInfo, WebhookMatchCondition};
use k8s_openapi::api::admissionregistration::v1::{MutatingWebhook, MutatingWebhookConfiguration, RuleWithOperations, ValidatingWebhookConfiguration};
use k8s_openapi::api::core::v1::{Event, Namespace, Pod};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::{LabelSelector, ObjectMeta};
use kube::api::{Api, ApiResource, DynamicObject, ListParams, LogParams};
use kube::ResourceExt;
use std::collections::BTreeMap;

pub(crate) const MUTATING: &str = "MutatingWebhookConfiguration";
pub(crate) const VALIDATING: &str = "ValidatingWebhookConfiguration";

/// The annotations cert-manager's cainjector reads to fill a caBundle.
const INJECT_FROM_CERTIFICATE: &str = "cert-manager.io/inject-ca-from";
const INJECT_FROM_SECRET: &str = "cert-manager.io/inject-ca-from-secret";

/// How far back into a webhook pod's log to look, how much of it to read,
/// and how many of its pods to read.
const POD_LOG_SECONDS: i64 = 900;
const POD_LOG_LINES: i64 = 2000;
const POD_LOGS_READ: usize = 2;

/// Every configuration of both kinds, each webhook parsed as a mutating one.
async fn list_configs(client: &kube::Client) -> Result<Vec<(String, ObjectMeta, Vec<MutatingWebhook>)>, String> {
    let (mutating_api, validating_api, all) = (Api::<MutatingWebhookConfiguration>::all(client.clone()), Api::<ValidatingWebhookConfiguration>::all(client.clone()), ListParams::default());
    let (mutating, validating) = tokio::join!(mutating_api.list(&all), validating_api.list(&all));
    let mutating = mutating.map_err(|e| format!("Failed to list MutatingWebhookConfigurations: {e}"))?;
    let validating = validating.map_err(|e| format!("Failed to list ValidatingWebhookConfigurations: {e}"))?;
    let mut out: Vec<(String, ObjectMeta, Vec<MutatingWebhook>)> = mutating.items.into_iter().map(|c| (MUTATING.to_string(), c.metadata, c.webhooks.unwrap_or_default())).collect();
    for c in validating.items {
        let webhooks = c.webhooks.unwrap_or_default().into_iter().filter_map(|w| serde_json::to_value(w).ok().and_then(|v| serde_json::from_value(v).ok())).collect();
        out.push((VALIDATING.to_string(), c.metadata, webhooks));
    }
    Ok(out)
}

/// `CREATE,UPDATE pods, deployments (groups core, apps)`.
fn rule_text(r: &RuleWithOperations) -> String {
    let join = |v: &Option<Vec<String>>| v.clone().unwrap_or_default().join(",");
    let groups: Vec<String> = r.api_groups.clone().unwrap_or_default().into_iter().map(|g| if g.is_empty() { "core".to_string() } else { g }).collect();
    let mut text = format!("{} {} (groups {})", join(&r.operations), r.resources.clone().unwrap_or_default().join(", "), groups.join(", "));
    if let Some(scope) = r.scope.as_deref().filter(|s| *s != "*") {
        text.push_str(&format!(", scope {scope}"));
    }
    text
}

/// Whether a webhook is called when a pod is created: a rule for CREATE on
/// core `v1` pods whose scope admits namespaced objects.
pub(crate) fn admits_pod_creation(w: &MutatingWebhook) -> bool {
    let has = |v: &Option<Vec<String>>, want: &[&str]| v.iter().flatten().any(|x| want.contains(&x.as_str()));
    w.rules.iter().flatten().any(|r| {
        has(&r.operations, &["*", "CREATE"])
            && has(&r.api_groups, &["*", ""])
            && has(&r.api_versions, &["*", "v1"])
            && has(&r.resources, &["*", "*/*", "pods"])
            // Pods are namespaced: a rule scoped to cluster-scoped objects never sees one.
            && r.scope.as_deref().is_none_or(|s| s != "Cluster")
    })
}

/// Whether a selector picks every object: absent, or `{}`.
pub(crate) fn picks_everything(s: Option<&LabelSelector>) -> bool {
    s.is_none_or(|s| s.match_labels.as_ref().is_none_or(|m| m.is_empty()) && s.match_expressions.as_ref().is_none_or(|e| e.is_empty()))
}

/// Whether a webhook has CEL matchConditions, which can exclude what its
/// selectors pick and which nothing here evaluates.
pub(crate) fn has_match_conditions(w: &MutatingWebhook) -> bool {
    w.match_conditions.as_ref().is_some_and(|c| !c.is_empty())
}

/// Whether the webhook's selectors pick an object with these labels in a
/// namespace with those. An absent selector picks everything.
pub(crate) fn selects(w: &MutatingWebhook, namespace_labels: &BTreeMap<String, String>, object_labels: Option<&BTreeMap<String, String>>) -> bool {
    let ns = w.namespace_selector.as_ref().is_none_or(|s| k8s::label_selector_matches(s, Some(namespace_labels)));
    let obj = w.object_selector.as_ref().is_none_or(|s| k8s::label_selector_matches(s, object_labels));
    ns && obj
}

/// The webhook's Service, as `(namespace, name, port)`.
fn service_of(w: &MutatingWebhook) -> Option<(String, String, i32)> {
    w.client_config.service.as_ref().map(|s| (s.namespace.clone(), s.name.clone(), s.port.unwrap_or(443)))
}

/// Ready endpoints behind a Service's port, or why there can be none: the
/// Service does not exist, or that is not one of its ports. `Ok(None)` when
/// nothing can be said (an ExternalName, or a read that failed).
pub(crate) fn ready_endpoints(backend: &k8s::IngressBackend, port: i32) -> Result<Option<usize>, String> {
    let service = match &backend.service {
        Ok(s) => s,
        Err(e) if e.ends_with(" does not exist") => return Err(e.clone()),
        Err(_) => return Ok(None),
    };
    let spec = service.spec.clone().unwrap_or_default();
    if spec.type_.as_deref() == Some("ExternalName") {
        return Ok(None);
    }
    let Some(found) = spec.ports.iter().flatten().find(|p| p.port == port && p.protocol.as_deref().unwrap_or("TCP") == "TCP") else {
        return Err(format!("Service '{}' has no port {port}", backend.name));
    };
    let Ok(slices) = &backend.slices else { return Ok(None) };
    let port_name = found.name.clone().unwrap_or_default();
    let ready = slices
        .iter()
        .filter(|s| s.ports.iter().flatten().any(|sp| sp.name.clone().unwrap_or_default() == port_name && sp.protocol.as_deref().unwrap_or("TCP") == "TCP"))
        .flat_map(|s| s.endpoints.iter().flatten())
        .filter(|e| e.conditions.as_ref().and_then(|c| c.ready).unwrap_or(true))
        .count();
    Ok(Some(ready))
}

/// The certificates in a caBundle, and when the last of them expires.
fn ca_bundle(w: &MutatingWebhook) -> (usize, Option<String>) {
    let Some(bundle) = w.client_config.ca_bundle.as_ref() else { return (0, None) };
    let certs = std::str::from_utf8(&bundle.0).map(crate::x509::parse_pem_bundle).unwrap_or_default();
    (certs.len(), certs.iter().filter_map(|c| c.not_after.clone()).max())
}

/// One webhook, judged against the Service behind it, if it has one.
pub(crate) fn webhook_info(w: &MutatingWebhook, backend: Option<&k8s::IngressBackend>, now: chrono::DateTime<chrono::Utc>) -> WebhookInfo {
    let service = service_of(w);
    let target = match (&service, &w.client_config.url) {
        (Some((ns, name, port)), _) => format!("{ns}/{name}:{port}{}", w.client_config.service.as_ref().and_then(|s| s.path.clone()).unwrap_or_default()),
        (None, Some(url)) => url.clone(),
        (None, None) => String::new(),
    };
    let (ca_certificates, ca_expires_at) = ca_bundle(w);
    let mut problem = None;
    let mut ready = None;
    if let (Some((ns, name, port)), Some(b)) = (&service, backend) {
        match ready_endpoints(b, *port) {
            Err(_) if b.service.is_err() => problem = Some(format!("Service {ns}/{name} does not exist")),
            Err(_) => problem = Some(format!("Service {ns}/{name} has no port {port}")),
            Ok(Some(0)) => {
                ready = Some(0);
                problem = Some(format!("Service {ns}/{name} has no ready endpoints"));
            }
            Ok(n) => ready = n,
        }
    }
    if problem.is_none() {
        let expired = ca_expires_at.as_deref().and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).is_some_and(|t| t < now);
        if expired {
            problem = Some(format!("its caBundle expired {}", ca_expires_at.as_deref().unwrap_or_default()));
        } else if service.is_some() && ca_certificates == 0 {
            problem = Some("its caBundle holds no certificate, so the API server cannot verify the webhook's".to_string());
        }
    }
    WebhookInfo {
        name: w.name.clone(),
        target,
        service_namespace: service.as_ref().map(|s| s.0.clone()).unwrap_or_default(),
        service_name: service.as_ref().map(|s| s.1.clone()).unwrap_or_default(),
        port: service.as_ref().map_or(0, |s| s.2),
        failure_policy: w.failure_policy.clone().unwrap_or_else(|| "Fail".to_string()),
        timeout_seconds: w.timeout_seconds.unwrap_or(10),
        side_effects: w.side_effects.clone(),
        match_policy: w.match_policy.clone().unwrap_or_else(|| "Equivalent".to_string()),
        reinvocation_policy: w.reinvocation_policy.clone().unwrap_or_default(),
        rules: w.rules.iter().flatten().map(rule_text).collect(),
        namespace_selector: w.namespace_selector.as_ref().map(k8s::label_selector_query).unwrap_or_default(),
        object_selector: w.object_selector.as_ref().map(k8s::label_selector_query).unwrap_or_default(),
        match_conditions: w.match_conditions.iter().flatten().map(|c| WebhookMatchCondition { name: c.name.clone(), expression: c.expression.clone() }).collect(),
        ca_certificates,
        ca_expires_at,
        ready_endpoints: ready,
        healthy: problem.is_none(),
        problem,
    }
}

pub(crate) fn config_info(kind: &str, meta: &ObjectMeta, webhooks: Vec<WebhookInfo>) -> WebhookConfigInfo {
    let failing: Vec<&WebhookInfo> = webhooks.iter().filter(|w| !w.healthy).collect();
    let problem = failing.first().map(|w| {
        let more = if failing.len() > 1 { format!(" (and {} more failing)", failing.len() - 1) } else { String::new() };
        format!("{}: {}{more}", w.name, w.problem.as_deref().unwrap_or_default())
    });
    let t = meta.creation_timestamp.clone();
    WebhookConfigInfo {
        kind: kind.to_string(),
        name: meta.name.clone().unwrap_or_default(),
        blocking: failing.iter().any(|w| w.failure_policy == "Fail"),
        healthy: failing.is_empty(),
        problem,
        webhooks,
        age_days: age_days(t.clone()),
        age_seconds: age_seconds(t.clone()),
        created_at: created_at(&t),
    }
}

/// The Services these webhooks call, each read once.
async fn read_backends(client: &kube::Client, configs: &[(String, ObjectMeta, Vec<MutatingWebhook>)]) -> BTreeMap<(String, String), k8s::IngressBackend> {
    let mut services: Vec<(String, String)> = configs.iter().flat_map(|(_, _, ws)| ws.iter().filter_map(service_of)).map(|(ns, name, _)| (ns, name)).collect();
    services.sort();
    services.dedup();
    let read = futures::future::join_all(services.iter().map(|(ns, name)| k8s::read_service_backend(client, ns, name))).await;
    services.into_iter().zip(read).collect()
}

/// Every configuration, each webhook judged against the Service it calls.
pub(crate) async fn read_webhooks(client: &kube::Client) -> Result<Vec<WebhookConfigInfo>, String> {
    let configs = list_configs(client).await?;
    let backends = read_backends(client, &configs).await;
    let now = chrono::Utc::now();
    let mut out: Vec<WebhookConfigInfo> = configs
        .iter()
        .map(|(kind, meta, ws)| {
            let infos = ws.iter().map(|w| webhook_info(w, service_of(w).and_then(|(ns, name, _)| backends.get(&(ns, name))), now)).collect();
            config_info(kind, meta, infos)
        })
        .collect();
    out.sort_by(|a, b| (&a.kind, &a.name).cmp(&(&b.kind, &b.name)));
    Ok(out)
}

pub async fn get_webhooks(context_name: &str) -> Result<Vec<WebhookConfigInfo>, String> {
    let client = client_for_context(context_name).await?;
    read_webhooks(&client).await
}

// ---- Diagnosis -------------------------------------------------------------

/// A Service a webhook calls, with the pods that could be behind it.
pub struct WebhookBackendRead {
    pub namespace: String,
    pub name: String,
    pub backend: k8s::IngressBackend,
    /// Every pod in the Service's namespace, for its selector to be matched
    /// against — or, when it matches none, for the near misses.
    pub pods: Result<Vec<Pod>, String>,
    /// The labels of the Service's namespace, which the webhook's own
    /// namespaceSelector is matched against.
    pub namespace_labels: Result<BTreeMap<String, String>, String>,
    /// The events of up to two of its pods that are not ready.
    pub unready_events: Vec<(String, Result<Vec<EventInfo>, String>)>,
    /// Error lines from the last 15 minutes of up to two of its pods.
    pub logs: Vec<(String, Result<Vec<String>, String>)>,
}

/// Where cert-manager's cainjector fills the caBundle from, and what that is.
pub struct CaInjection {
    /// `annotation: value`.
    pub source: String,
    /// The Certificate's status, for `inject-ca-from`.
    pub certificate: Option<Result<Option<serde_json::Value>, String>>,
    /// The Secret, for `inject-ca-from-secret`; `Ok(None)` when it does not exist.
    pub secret: Option<Result<Option<CaSecret>, String>>,
}

/// The Secret `inject-ca-from-secret` names, by what the cainjector reads
/// from it — never a value.
pub struct CaSecret {
    pub keys: Vec<String>,
    /// The certificates in its `ca.crt`, which is what is injected: not
    /// `tls.crt`, and it needs no `tls.key`.
    pub ca: Vec<crate::x509::CertificateInfo>,
    /// `cert-manager.io/allow-direct-injection: "true"`, without which the
    /// cainjector does not inject from it.
    pub allow_direct_injection: bool,
}

const ALLOW_DIRECT_INJECTION: &str = "cert-manager.io/allow-direct-injection";

pub(crate) fn ca_secret_of(s: &k8s_openapi::api::core::v1::Secret) -> CaSecret {
    CaSecret {
        keys: s.data.iter().flatten().map(|(k, _)| k.clone()).collect(),
        ca: s.data.as_ref().and_then(|d| d.get("ca.crt")).and_then(|v| std::str::from_utf8(&v.0).ok()).map(crate::x509::parse_pem_bundle).unwrap_or_default(),
        allow_direct_injection: s.metadata.annotations.as_ref().and_then(|a| a.get(ALLOW_DIRECT_INJECTION)).is_some_and(|v| v == "true"),
    }
}

/// Everything a webhook configuration's diagnosis reads. Only the
/// configuration is required; each of the rest fails on its own.
pub struct WebhookDiagnostics {
    pub config: WebhookConfigInfo,
    pub webhooks: Vec<MutatingWebhook>,
    pub backends: Vec<WebhookBackendRead>,
    pub kube_system_labels: Result<BTreeMap<String, String>, String>,
    pub ca_injection: Option<CaInjection>,
    /// Warning events anywhere whose message names one of its webhooks:
    /// what it rejected, and what the API server could not call it for.
    pub rejections: Result<Vec<EventInfo>, String>,
    /// Whole, with each caBundle summarised; cut to length only once
    /// redacted.
    pub manifest: String,
}

/// Whether an event's message is about one of these webhooks, as the API
/// server names them: `failed calling webhook "x"`, `admission webhook "x"
/// denied the request`.
pub(crate) fn names_webhook(message: &str, webhooks: &[String]) -> bool {
    webhooks.iter().any(|w| message.contains(&format!("webhook \"{w}\"")) || message.contains(&format!("webhook \\\"{w}\\\"")))
}

/// Whether a pod's log line says something went wrong.
fn is_error_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    ["error", "fail", "handshake", "x509", "tls:", "panic"].iter().any(|w| lower.contains(w))
}

/// The container a webhook's pod serves it from: the first that is not an
/// injected mesh proxy.
fn serving_container(p: &Pod) -> Option<String> {
    let containers = &p.spec.as_ref()?.containers;
    containers.iter().find(|c| !matches!(c.name.as_str(), "istio-proxy" | "linkerd-proxy" | "envoy-sidecar")).or(containers.first()).map(|c| c.name.clone())
}

async fn pod_events(client: &kube::Client, namespace: &str, name: &str) -> Result<Vec<EventInfo>, String> {
    let fields = format!("involvedObject.kind=Pod,involvedObject.name={name},involvedObject.namespace={namespace}");
    Api::<Event>::namespaced(client.clone(), namespace)
        .list(&ListParams::default().fields(&fields))
        .await
        .map(|l| {
            let mut items = l.items;
            items.sort_by(|a, b| k8s::event_last_seen(b).cmp(&k8s::event_last_seen(a)));
            items.into_iter().map(k8s::event_to_info).collect()
        })
        .map_err(|e| format!("Failed to list events for '{name}': {e}"))
}

async fn read_backend_detail(client: &kube::Client, namespace: &str, name: &str, backend: k8s::IngressBackend) -> WebhookBackendRead {
    let (pod_api, namespace_api, all) = (Api::<Pod>::namespaced(client.clone(), namespace), Api::<Namespace>::all(client.clone()), ListParams::default());
    let (pods, ns) = tokio::join!(pod_api.list(&all), namespace_api.get(namespace));
    let pods = pods.map(|l| l.items).map_err(|e| format!("Failed to list pods in '{namespace}': {e}"));
    let namespace_labels = ns.map(|n| n.metadata.labels.unwrap_or_default()).map_err(|e| k8s::get_error("Namespace", namespace, e));
    let selector: BTreeMap<String, String> = backend.service.as_ref().ok().and_then(|s| s.spec.as_ref()).and_then(|s| s.selector.clone()).unwrap_or_default();
    let selected: Vec<&Pod> = match &pods {
        Ok(list) if !selector.is_empty() => list.iter().filter(|p| k8s::selector_terms_met(&selector, p.metadata.labels.as_ref()) == selector.len()).collect(),
        _ => Vec::new(),
    };
    let ready = |p: &Pod| p.status.as_ref().and_then(|s| s.conditions.as_ref()).is_some_and(|c| c.iter().any(|c| c.type_ == "Ready" && c.status == "True"));
    let unready: Vec<&Pod> = selected.iter().copied().filter(|p| !ready(p)).take(2).collect();
    let events = futures::future::join_all(unready.iter().map(|p| async move { (p.name_any(), pod_events(client, namespace, &p.name_any()).await) })).await;
    let api: Api<Pod> = Api::namespaced(client.clone(), namespace);
    let mut logs = Vec::new();
    for p in selected.iter().filter(|p| p.status.as_ref().and_then(|s| s.phase.as_deref()) == Some("Running")).take(POD_LOGS_READ) {
        let params = LogParams { container: serving_container(p), since_seconds: Some(POD_LOG_SECONDS), tail_lines: Some(POD_LOG_LINES), ..Default::default() };
        let read = api
            .logs(&p.name_any(), &params)
            .await
            .map(|text| text.lines().filter(|l| is_error_line(l)).map(str::to_string).collect())
            .map_err(|e| format!("Failed to read the log of {namespace}/{}: {e}", p.name_any()));
        logs.push((p.name_any(), read));
    }
    WebhookBackendRead { namespace: namespace.to_string(), name: name.to_string(), backend, pods, namespace_labels, unready_events: events, logs }
}

async fn read_ca_injection(client: &kube::Client, annotations: &BTreeMap<String, String>) -> Option<CaInjection> {
    if let Some(from) = annotations.get(INJECT_FROM_CERTIFICATE) {
        let (ns, name) = from.split_once('/').unwrap_or(("", from));
        let certificate = match kube::discovery::group(client, "cert-manager.io").await {
            Ok(g) => match g.recommended_kind("Certificate") {
                Some((ar, _)) => Api::<DynamicObject>::namespaced_with(client.clone(), ns, &ar)
                    .get_opt(name)
                    .await
                    .map(|o| o.map(|o| o.data.get("status").cloned().unwrap_or_default()))
                    .map_err(|e| format!("Failed to read Certificate '{from}': {e}")),
                None => Err("cert-manager is installed without the Certificate kind".to_string()),
            },
            Err(kube::Error::Discovery(_)) => Err("cert-manager is not installed, so nothing fills the caBundle".to_string()),
            Err(e) => Err(format!("Failed to discover cert-manager: {e}")),
        };
        return Some(CaInjection { source: format!("{INJECT_FROM_CERTIFICATE}: {from}"), certificate: Some(certificate), secret: None });
    }
    let from = annotations.get(INJECT_FROM_SECRET)?;
    let (ns, name) = from.split_once('/').unwrap_or(("", from));
    let secret = Api::<k8s_openapi::api::core::v1::Secret>::namespaced(client.clone(), ns)
        .get_opt(name)
        .await
        .map(|s| s.as_ref().map(ca_secret_of))
        .map_err(|e| format!("Failed to read Secret '{from}': {e}"));
    Some(CaInjection { source: format!("{INJECT_FROM_SECRET}: {from}"), certificate: None, secret: Some(secret) })
}

/// The configuration as YAML, each caBundle replaced by what it holds: a
/// few kilobytes of base64 the diagnosis has already read.
fn manifest_without_ca(mut obj: DynamicObject) -> Result<String, String> {
    if let Some(a) = obj.metadata.annotations.as_mut() {
        a.remove(k8s::LAST_APPLIED_ANNOTATION);
    }
    if let Some(webhooks) = obj.data.get_mut("webhooks").and_then(|w| w.as_array_mut()) {
        for w in webhooks {
            if let Some(cc) = w.get_mut("clientConfig").and_then(|c| c.as_object_mut()) {
                if let Some(bundle) = cc.get("caBundle").and_then(|b| b.as_str()) {
                    let note = format!("[{} bytes of base64, summarised above]", bundle.len());
                    cc.insert("caBundle".to_string(), serde_json::Value::String(note));
                }
            }
        }
    }
    Ok(k8s::object_manifest(obj)?.yaml_without_managed_fields)
}

pub async fn get_webhook_diagnostics(context_name: &str, kind: &str, name: &str) -> Result<WebhookDiagnostics, String> {
    let ar = match kind {
        MUTATING => ApiResource::erase::<MutatingWebhookConfiguration>(&()),
        VALIDATING => ApiResource::erase::<ValidatingWebhookConfiguration>(&()),
        other => return Err(format!("{other} is not a webhook configuration kind")),
    };
    let client = client_for_context(context_name).await?;
    let obj = Api::<DynamicObject>::all_with(client.clone(), &ar).get(name).await.map_err(|e| k8s::get_error(kind, name, e))?;
    let webhooks: Vec<MutatingWebhook> = obj
        .data
        .get("webhooks")
        .cloned()
        .map(serde_json::from_value)
        .transpose()
        .map_err(|e| format!("Failed to read the webhooks of {kind} '{name}': {e}"))?
        .unwrap_or_default();
    let configs = vec![(kind.to_string(), obj.metadata.clone(), webhooks.clone())];
    let names: Vec<String> = webhooks.iter().map(|w| w.name.clone()).collect();
    let annotations = obj.metadata.annotations.clone().unwrap_or_default();

    let rejections_fut = async {
        Api::<Event>::all(client.clone())
            .list(&ListParams::default().fields("type=Warning"))
            .await
            .map(|l| {
                let mut items: Vec<Event> = l.items.into_iter().filter(|e| e.message.as_deref().is_some_and(|m| names_webhook(m, &names))).collect();
                items.sort_by(|a, b| k8s::event_last_seen(b).cmp(&k8s::event_last_seen(a)));
                items.into_iter().map(k8s::event_to_info).collect()
            })
            .map_err(|e| format!("Failed to list Warning events: {e}"))
    };
    let namespace_api = Api::<Namespace>::all(client.clone());
    let (backends, kube_system, ca_injection, rejections) = tokio::join!(
        read_backends(&client, &configs),
        namespace_api.get("kube-system"),
        read_ca_injection(&client, &annotations),
        rejections_fut,
    );
    let now = chrono::Utc::now();
    let infos = webhooks.iter().map(|w| webhook_info(w, service_of(w).and_then(|(ns, n, _)| backends.get(&(ns, n))), now)).collect();
    let config = config_info(kind, &obj.metadata, infos);
    let details = futures::future::join_all(backends.into_iter().map(|((ns, n), b)| {
        let client = client.clone();
        async move { read_backend_detail(&client, &ns, &n, b).await }
    }))
    .await;

    Ok(WebhookDiagnostics {
        manifest: manifest_without_ca(obj)?,
        config,
        webhooks,
        backends: details,
        kube_system_labels: kube_system.map(|n| n.metadata.labels.unwrap_or_default()).map_err(|e| k8s::get_error("Namespace", "kube-system", e)),
        ca_injection,
        rejections,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn webhook(extra: serde_json::Value) -> MutatingWebhook {
        let mut base = serde_json::json!({
            "name": "validate.example.io",
            "admissionReviewVersions": ["v1"],
            "sideEffects": "None",
            "clientConfig": { "service": { "namespace": "hooks", "name": "hook-svc", "path": "/validate" } },
            "rules": [{ "operations": ["CREATE", "UPDATE"], "apiGroups": [""], "apiVersions": ["v1"], "resources": ["pods"] }]
        });
        if let (Some(b), Some(e)) = (base.as_object_mut(), extra.as_object()) {
            for (k, v) in e {
                b.insert(k.clone(), v.clone());
            }
        }
        serde_json::from_value(base).unwrap()
    }

    fn backend(service: Option<serde_json::Value>, endpoints: &[bool]) -> k8s::IngressBackend {
        k8s::IngressBackend {
            name: "hook-svc".into(),
            service: match service {
                Some(s) => Ok(serde_json::from_value(s).unwrap()),
                None => Err("Service 'hook-svc' does not exist".into()),
            },
            slices: Ok(vec![serde_json::from_value(serde_json::json!({
                "metadata": { "name": "hook-svc-abc" },
                "addressType": "IPv4",
                "ports": [{ "name": "https", "port": 8443, "protocol": "TCP" }],
                "endpoints": endpoints.iter().map(|r| serde_json::json!({ "addresses": ["10.0.0.1"], "conditions": { "ready": r } })).collect::<Vec<_>>()
            }))
            .unwrap()]),
        }
    }

    fn service() -> serde_json::Value {
        serde_json::json!({ "metadata": { "name": "hook-svc", "namespace": "hooks" }, "spec": { "ports": [{ "name": "https", "port": 443, "targetPort": 8443 }], "selector": { "app": "hook" } } })
    }

    #[test]
    fn a_webhook_fails_when_its_service_cannot_answer() {
        let now = chrono::DateTime::parse_from_rfc3339("2026-12-06T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
        let w = webhook(serde_json::json!({}));
        // No caBundle: a Service-backed webhook the API server cannot verify.
        let info = webhook_info(&w, Some(&backend(Some(service()), &[true])), now);
        assert_eq!(info.target, "hooks/hook-svc:443/validate");
        assert_eq!(info.failure_policy, "Fail");
        assert_eq!(info.timeout_seconds, 10);
        assert_eq!(info.rules, vec!["CREATE,UPDATE pods (groups core)".to_string()]);
        assert_eq!(info.ready_endpoints, Some(1));
        assert_eq!(info.problem.as_deref(), Some("its caBundle holds no certificate, so the API server cannot verify the webhook's"));

        let gone = webhook_info(&w, Some(&backend(None, &[])), now);
        assert_eq!(gone.problem.as_deref(), Some("Service hooks/hook-svc does not exist"));
        let none_ready = webhook_info(&w, Some(&backend(Some(service()), &[false, false])), now);
        assert_eq!((none_ready.ready_endpoints, none_ready.problem.as_deref()), (Some(0), Some("Service hooks/hook-svc has no ready endpoints")));
        let other_port = webhook(serde_json::json!({ "clientConfig": { "service": { "namespace": "hooks", "name": "hook-svc", "port": 9443 } } }));
        assert_eq!(webhook_info(&other_port, Some(&backend(Some(service()), &[true])), now).problem.as_deref(), Some("Service hooks/hook-svc has no port 9443"));
        // A URL is not checked, and needs no caBundle: the API server's own roots may verify it.
        let url = webhook(serde_json::json!({ "clientConfig": { "url": "https://hooks.example.com/validate" }, "failurePolicy": "Ignore" }));
        let info = webhook_info(&url, None, now);
        assert!(info.healthy && info.ready_endpoints.is_none() && info.target == "https://hooks.example.com/validate");

        let config = config_info(VALIDATING, &ObjectMeta { name: Some("hooks".into()), ..Default::default() }, vec![none_ready.clone(), gone.clone(), info]);
        assert!(!config.healthy && config.blocking);
        assert_eq!(config.problem.as_deref(), Some("validate.example.io: Service hooks/hook-svc has no ready endpoints (and 1 more failing)"));
        let ignored = WebhookInfo { failure_policy: "Ignore".into(), ..none_ready };
        assert!(!config_info(VALIDATING, &ObjectMeta::default(), vec![ignored]).blocking);
    }

    #[test]
    fn a_webhook_that_admits_its_own_pods_is_found_by_its_selectors() {
        let w = webhook(serde_json::json!({}));
        assert!(admits_pod_creation(&w));
        let ns: BTreeMap<String, String> = [("kubernetes.io/metadata.name".to_string(), "hooks".to_string())].into();
        let pod: BTreeMap<String, String> = [("app".to_string(), "hook".to_string())].into();
        assert!(selects(&w, &ns, Some(&pod)));
        let excluding = webhook(serde_json::json!({ "namespaceSelector": { "matchExpressions": [{ "key": "kubernetes.io/metadata.name", "operator": "NotIn", "values": ["hooks", "kube-system"] }] } }));
        assert!(!selects(&excluding, &ns, Some(&pod)));
        let by_object = webhook(serde_json::json!({ "objectSelector": { "matchLabels": { "inject": "true" } } }));
        assert!(!selects(&by_object, &ns, Some(&pod)));
        let deployments = webhook(serde_json::json!({ "rules": [{ "operations": ["*"], "apiGroups": ["apps"], "apiVersions": ["v1"], "resources": ["deployments"] }] }));
        assert!(!admits_pod_creation(&deployments));
    }

    #[test]
    fn a_rule_admits_pod_creation_only_for_namespaced_core_v1_pods() {
        let rule = |r: serde_json::Value| webhook(serde_json::json!({ "rules": [r] }));
        // Pods are namespaced: a cluster-scoped rule never sees one.
        assert!(!admits_pod_creation(&rule(serde_json::json!({ "operations": ["CREATE"], "apiGroups": [""], "apiVersions": ["v1"], "resources": ["*"], "scope": "Cluster" }))));
        assert!(admits_pod_creation(&rule(serde_json::json!({ "operations": ["CREATE"], "apiGroups": [""], "apiVersions": ["v1"], "resources": ["*"], "scope": "Namespaced" }))));
        assert!(admits_pod_creation(&rule(serde_json::json!({ "operations": ["CREATE"], "apiGroups": ["*"], "apiVersions": ["*"], "resources": ["*/*"], "scope": "*" }))));
        // A version core pods are not served at.
        assert!(!admits_pod_creation(&rule(serde_json::json!({ "operations": ["CREATE"], "apiGroups": [""], "apiVersions": ["v1beta1"], "resources": ["pods"] }))));
        assert!(!admits_pod_creation(&rule(serde_json::json!({ "operations": ["UPDATE", "DELETE"], "apiGroups": [""], "apiVersions": ["v1"], "resources": ["pods"] }))));
    }

    #[test]
    fn an_empty_selector_picks_everything_and_match_conditions_keep_their_cel() {
        assert!(picks_everything(None));
        assert!(picks_everything(Some(&LabelSelector::default())));
        assert!(picks_everything(Some(&LabelSelector { match_labels: Some(BTreeMap::new()), match_expressions: Some(Vec::new()) })));
        assert!(!picks_everything(Some(&LabelSelector { match_labels: Some([("inject".to_string(), "true".to_string())].into()), match_expressions: None })));

        let now = chrono::DateTime::parse_from_rfc3339("2026-12-06T12:00:00Z").unwrap().with_timezone(&chrono::Utc);
        let w = webhook(serde_json::json!({ "matchConditions": [{ "name": "not-hooks", "expression": "request.namespace != 'hooks'" }] }));
        assert!(has_match_conditions(&w));
        assert!(!has_match_conditions(&webhook(serde_json::json!({}))));
        let info = webhook_info(&w, None, now);
        assert_eq!(info.match_conditions, vec![WebhookMatchCondition { name: "not-hooks".into(), expression: "request.namespace != 'hooks'".into() }]);
    }

    #[test]
    fn a_ca_secret_is_read_by_its_ca_crt_and_whether_it_allows_injection() {
        let pem = crate::x509::tests::CA;
        let secret = |data: serde_json::Value, annotations: serde_json::Value| -> k8s_openapi::api::core::v1::Secret {
            serde_json::from_value(serde_json::json!({ "metadata": { "name": "hook-ca", "annotations": annotations }, "data": data })).unwrap()
        };
        use base64::Engine;
        let b64 = |t: &str| base64::engine::general_purpose::STANDARD.encode(t);
        // A CA-only Secret: no tls.crt, no tls.key, and that is fine.
        let ok = ca_secret_of(&secret(serde_json::json!({ "ca.crt": b64(pem) }), serde_json::json!({ "cert-manager.io/allow-direct-injection": "true" })));
        assert_eq!((ok.keys.clone(), ok.ca.len(), ok.allow_direct_injection), (vec!["ca.crt".to_string()], 1, true));
        let tls_only = ca_secret_of(&secret(serde_json::json!({ "tls.crt": b64(pem), "tls.key": b64("k") }), serde_json::json!({})));
        assert!(tls_only.ca.is_empty() && !tls_only.allow_direct_injection);
    }

    /// Lists every webhook configuration and builds the diagnosis of each
    /// failing one and a few healthy ones, printing counts only:
    /// WEBHOOK_TEST_CONTEXT=<context> cargo test --lib
    /// webhooks::tests::webhook_diagnosis_against_a_live_cluster -- --ignored --exact --nocapture
    #[tokio::test]
    #[ignore = "needs a reachable cluster; set WEBHOOK_TEST_CONTEXT to run"]
    async fn webhook_diagnosis_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("WEBHOOK_TEST_CONTEXT") else { return };
        let all = get_webhooks(&ctx).await.expect("webhooks");
        let hooks: Vec<&WebhookInfo> = all.iter().flat_map(|c| &c.webhooks).collect();
        println!(
            "configs={} (mutating {}) webhooks={} services={} urls={} fail={} failing={} blocking configs={} known endpoints={}",
            all.len(),
            all.iter().filter(|c| c.kind == MUTATING).count(),
            hooks.len(),
            hooks.iter().filter(|w| !w.service_name.is_empty()).count(),
            hooks.iter().filter(|w| w.service_name.is_empty()).count(),
            hooks.iter().filter(|w| w.failure_policy == "Fail").count(),
            hooks.iter().filter(|w| !w.healthy).count(),
            all.iter().filter(|c| c.blocking).count(),
            hooks.iter().filter(|w| w.ready_endpoints.is_some()).count(),
        );
        let mut sample: Vec<&WebhookConfigInfo> = all.iter().filter(|c| !c.healthy).collect();
        let healthy = if std::env::var("WEBHOOK_TEST_ALL").is_ok() { usize::MAX } else { 4 };
        sample.extend(all.iter().filter(|c| c.healthy).take(healthy));
        let (mut built, mut unavailable, mut largest, mut own, mut kube_system, mut rejected, mut explained) = (0, 0, 0, 0, 0, 0, 0);
        for c in &sample {
            let p = crate::claude::build_webhook_diagnosis_payload(&ctx, &c.kind, &c.name).await.expect("payload");
            built += 1;
            unavailable += p.prompt.matches("unavailable").count();
            largest = largest.max(p.approx_tokens);
            own += p.prompt.matches("IT IS CALLED FOR ITS OWN PODS").count();
            kube_system += p.prompt.matches("called for pods in kube-system").count();
            rejected += !p.prompt.contains("(no Warning event in the cluster names its webhooks)") as usize;
            explained += (!c.healthy && p.prompt.contains("FAILING:")) as usize;
            let sections: Vec<(String, usize)> = p.prompt.split("\n## ").skip(1).map(|sec| (sec.lines().next().unwrap_or_default().chars().take(30).collect(), sec.lines().count() - 1)).collect();
            println!("  healthy={} webhooks={} tokens={} sections={sections:?}", c.healthy, c.webhooks.len(), p.approx_tokens);
        }
        println!("built={built} unavailable_sections={unavailable} largest_tokens={largest} self_admitting={own} kube_system={kube_system} with_rejections={rejected} failing_explained={explained}");
        assert!(built > 0, "no webhook configuration to diagnose");
        assert_eq!(unavailable, 0);
        assert_eq!(explained, sample.iter().filter(|c| !c.healthy).count());
    }

    #[test]
    fn events_are_matched_by_the_webhook_names_the_api_server_quotes() {
        let names = vec!["validate.example.io".to_string()];
        assert!(names_webhook(r#"Error creating: Internal error occurred: failed calling webhook "validate.example.io": failed to call webhook: Post "https://hook-svc.hooks.svc:443/validate?timeout=10s": no endpoints available for service "hook-svc""#, &names));
        assert!(names_webhook(r#"admission webhook "validate.example.io" denied the request: image not allowed"#, &names));
        assert!(!names_webhook(r#"admission webhook "validate.example.io.other" denied the request"#, &names));
    }
}
