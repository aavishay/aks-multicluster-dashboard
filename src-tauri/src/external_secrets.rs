//! External Secrets Operator: `ExternalSecret` objects — which store each
//! Secret is synced from, into which Secret, and whether that sync works.
//!
//! An ExternalSecret carries references, not values: a store, a remote key
//! and a property. So unlike `secrets.rs` there is nothing to redact, and its
//! YAML and its mappings are shown as they are. The diagnosis below reads the
//! Secrets around it — its target, its store's credentials — by key name
//! only, dropping their values as it reads them, and its payload is redacted
//! like every other, since a template can hold literal text.

use crate::k8s::{age_days, age_seconds, created_at, event_to_info, json_str, list_events_sorted, object_manifest};
use crate::kubeconfig::client_for_context;
use crate::models::{
    EventInfo, ExternalSecretDetail, ExternalSecretInfo, ExternalSecretMapping, ExternalSecretOverview, ExternalSecretsResult, PodConditionInfo,
    SecretStoreInfo, SecretStoresResult,
};
use kube::api::{Api, ApiResource, DynamicObject, GroupVersionKind, ListParams};
use kube::Client;
use serde_json::Value;

pub(crate) const GROUP: &str = "external-secrets.io";

/// ESO promoted `ExternalSecret` to `v1` in 0.17 and still serves `v1beta1`
/// beside it, while older installs serve only `v1beta1`. Tried newest-first,
/// falling back on 404, so an older cluster is not reported as having no ESO.
pub(crate) const VERSIONS: &[&str] = &["v1", "v1beta1"];

fn resource(version: &str) -> ApiResource {
    ApiResource::from_gvk_with_plural(&GroupVersionKind::gvk(GROUP, version, "ExternalSecret"), "externalsecrets")
}

/// The `Ready` condition: whether it is True, and its reason and message.
///
/// Its own reader rather than `k8s::json_condition`, which drops the message —
/// and for ESO the message is the point: it is the provider's own account of
/// why a sync failed ("could not get secret data from provider: …").
fn ready_condition(status: Option<&Value>) -> (bool, String, String) {
    let found = status
        .and_then(|s| s.get("conditions"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.iter().find(|c| json_str(Some(c), "type") == "Ready"));
    match found {
        Some(c) => (
            json_str(Some(c), "status") == "True",
            json_str(Some(c), "reason").to_string(),
            json_str(Some(c), "message").to_string(),
        ),
        None => (false, String::new(), String::new()),
    }
}

fn to_info(obj: &DynamicObject) -> ExternalSecretInfo {
    let spec = obj.data.get("spec");
    let status = obj.data.get("status");
    let store = spec.and_then(|s| s.get("secretStoreRef"));
    let target = spec.and_then(|s| s.get("target"));
    let name = obj.metadata.name.clone().unwrap_or_default();
    let count = |field: &str| spec.and_then(|s| s.get(field)).and_then(Value::as_array).map_or(0, Vec::len);
    let (ready, reason, message) = ready_condition(status);

    ExternalSecretInfo {
        namespace: obj.metadata.namespace.clone().unwrap_or_default(),
        store_kind: match json_str(store, "kind") {
            "" => "SecretStore".to_string(), // ESO's documented default
            k => k.to_string(),
        },
        store_name: json_str(store, "name").to_string(),
        target_name: match json_str(target, "name") {
            "" => name.clone(), // defaults to the ExternalSecret's own name
            n => n.to_string(),
        },
        target_type: match json_str(target.and_then(|t| t.get("template")), "type") {
            "" => "Opaque".to_string(),
            t => t.to_string(),
        },
        refresh_interval: json_str(spec, "refreshInterval").to_string(),
        data_count: count("data"),
        data_from_count: count("dataFrom"),
        ready,
        reason,
        message,
        last_refresh: Some(json_str(status, "refreshTime")).filter(|t| !t.is_empty()).map(str::to_string),
        age_days: age_days(obj.metadata.creation_timestamp.clone()),
        age_seconds: age_seconds(obj.metadata.creation_timestamp.clone()),
        created_at: created_at(&obj.metadata.creation_timestamp),
        name,
    }
}

/// Every ExternalSecret, at the newest version served; `None` when ESO is
/// not installed.
async fn list_external_secrets(client: &Client) -> Result<Option<Vec<ExternalSecretInfo>>, String> {
    for version in VERSIONS {
        let api: Api<DynamicObject> = Api::all_with(client.clone(), &resource(version));
        match api.list(&ListParams::default()).await {
            Ok(list) => return Ok(Some(list.items.iter().map(to_info).collect())),
            Err(kube::Error::Api(resp)) if resp.code == 404 => continue,
            Err(e) => return Err(format!("Failed to list ExternalSecrets: {e}")),
        }
    }
    Ok(None)
}

/// The ExternalSecrets in `namespace` whose target is the Secret `secret`,
/// by name. Empty when ESO is not installed.
pub(crate) async fn external_secrets_targeting(client: &Client, namespace: &str, secret: &str) -> Result<Vec<String>, String> {
    for version in VERSIONS {
        let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &resource(version));
        match api.list(&ListParams::default()).await {
            Ok(list) => return Ok(targeting(&list.items, secret)),
            Err(kube::Error::Api(resp)) if resp.code == 404 => continue,
            Err(e) => return Err(format!("Failed to list ExternalSecrets in {namespace}: {e}")),
        }
    }
    Ok(Vec::new())
}

fn targeting(items: &[DynamicObject], secret: &str) -> Vec<String> {
    items.iter().map(to_info).filter(|i| i.target_name == secret).map(|i| i.name).collect()
}

/// The ExternalSecrets that write a Secret, sorted: those that own it
/// (creationPolicy Owner, ESO's default), and those of `targeting` — the ones
/// that name it as their target, which also covers Merge and Orphan, where
/// ESO writes the Secret without owning it. ESO puts its store's values back
/// over any other change at the next refresh.
pub(crate) fn external_secrets_writing(secret: &k8s_openapi::api::core::v1::Secret, targeting: &[String]) -> Vec<String> {
    let owners = secret
        .metadata
        .owner_references
        .iter()
        .flatten()
        .filter(|o| o.kind == "ExternalSecret" && o.api_version.split('/').next() == Some(GROUP))
        .map(|o| o.name.clone());
    let mut names: Vec<String> = owners.chain(targeting.iter().cloned()).collect();
    names.sort();
    names.dedup();
    names
}

pub async fn get_external_secrets(context_name: &str) -> Result<ExternalSecretsResult, String> {
    let client = client_for_context(context_name).await?;
    Ok(match list_external_secrets(&client).await? {
        Some(external_secrets) => ExternalSecretsResult { installed: true, error: None, external_secrets },
        None => ExternalSecretsResult { installed: false, error: None, external_secrets: Vec::new() },
    })
}

/// A store's provider, read generically: ESO has some thirty providers, each
/// with its own fields, so this names the common ones and falls back to the
/// provider's name alone.
pub(crate) fn store_info(obj: &DynamicObject, kind: &str) -> SecretStoreInfo {
    let spec = obj.data.get("spec");
    let status = obj.data.get("status");
    let (provider, conf) = spec
        .and_then(|s| s.get("provider"))
        .and_then(Value::as_object)
        .and_then(|p| p.iter().next())
        .map(|(k, v)| (k.clone(), Some(v)))
        .unwrap_or_default();
    let first = |keys: &[&str]| keys.iter().map(|k| json_str(conf, k)).find(|v| !v.is_empty()).unwrap_or_default().to_string();
    let auth_obj = conf.and_then(|c| c.get("auth"));
    // Azure names its method; the others are known by which auth block is set.
    let auth = match json_str(conf, "authType") {
        "" => auth_obj.and_then(Value::as_object).and_then(|a| a.keys().next().cloned()).unwrap_or_default(),
        t => t.to_string(),
    };
    // Azure names the identity beside its method; the others put a service
    // account under the chosen auth method — `auth.kubernetes` for Vault,
    // `auth.jwt` for AWS, `auth.workloadIdentity` for GCP.
    fn sa_ref(v: Option<&Value>) -> &str {
        json_str(v.and_then(|v| v.get("serviceAccountRef")), "name")
    }
    let method = auth_obj.and_then(Value::as_object).and_then(|a| a.values().next());
    let identity = [json_str(conf, "identityId"), sa_ref(conf), sa_ref(method)]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_default()
        .to_string();
    let (ready, reason, message) = ready_condition(status);
    SecretStoreInfo {
        kind: kind.to_string(),
        namespace: obj.metadata.namespace.clone().unwrap_or_default(),
        name: obj.metadata.name.clone().unwrap_or_default(),
        provider,
        target: first(&["vaultUrl", "server", "region", "projectID", "remoteNamespace", "url"]),
        auth,
        identity,
        ready,
        reason,
        message,
        capabilities: json_str(status, "capabilities").to_string(),
        age_days: age_days(obj.metadata.creation_timestamp.clone()),
        age_seconds: age_seconds(obj.metadata.creation_timestamp.clone()),
        created_at: created_at(&obj.metadata.creation_timestamp),
    }
}

/// Every SecretStore and ClusterSecretStore, newest API version first.
///
/// The two are listed separately and either may fail alone: a reader allowed
/// namespaced stores but not cluster-wide ones still gets the first, with the
/// second's failure reported rather than the whole tab failing.
pub async fn get_secret_stores(context_name: &str) -> Result<SecretStoresResult, String> {
    let client = client_for_context(context_name).await?;
    let list = |kind: &'static str, plural: &'static str| {
        let client = client.clone();
        async move {
            for version in VERSIONS {
                let ar = ApiResource::from_gvk_with_plural(&GroupVersionKind::gvk(GROUP, version, kind), plural);
                let api: Api<DynamicObject> = Api::all_with(client.clone(), &ar);
                match api.list(&ListParams::default()).await {
                    Ok(list) => return Ok(Some(list.items.iter().map(|o| store_info(o, kind)).collect::<Vec<_>>())),
                    Err(kube::Error::Api(resp)) if resp.code == 404 => continue,
                    Err(e) => return Err(format!("Failed to list {kind}s: {e}")),
                }
            }
            Ok(None)
        }
    };
    let (namespaced, cluster) = tokio::join!(list("SecretStore", "secretstores"), list("ClusterSecretStore", "clustersecretstores"));
    let mut stores = Vec::new();
    let mut errors = Vec::new();
    let mut installed = false;
    for result in [namespaced, cluster] {
        match result {
            Ok(Some(s)) => {
                installed = true;
                stores.extend(s);
            }
            Ok(None) => {}
            Err(e) => errors.push(e),
        }
    }
    // Both failing is the tab failing, not a partial answer.
    if !installed && !errors.is_empty() {
        return Err(errors.join("; "));
    }
    Ok(SecretStoresResult { installed, error: (!errors.is_empty()).then(|| errors.join("; ")), stores })
}

async fn get_one(client: &Client, namespace: &str, name: &str) -> Result<DynamicObject, String> {
    let mut tried = Vec::new();
    for version in VERSIONS {
        let api: Api<DynamicObject> = Api::namespaced_with(client.clone(), namespace, &resource(version));
        match api.get(name).await {
            Ok(obj) => return Ok(obj),
            Err(kube::Error::Api(resp)) if resp.code == 404 => tried.push(*version),
            Err(e) => return Err(format!("Failed to get ExternalSecret '{name}': {e}")),
        }
    }
    Err(format!("ExternalSecret '{name}' not found (tried {})", tried.join(", ")))
}

fn mappings(spec: Option<&Value>) -> Vec<ExternalSecretMapping> {
    spec.and_then(|s| s.get("data"))
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .map(|e| {
                    let remote = e.get("remoteRef");
                    ExternalSecretMapping {
                        secret_key: json_str(Some(e), "secretKey").to_string(),
                        remote_key: json_str(remote, "key").to_string(),
                        property: json_str(remote, "property").to_string(),
                        version: json_str(remote, "version").to_string(),
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

/// One `spec.dataFrom` entry as a line a reader can take in at a glance.
/// Each can yield any number of keys, so there is no key list to show — only
/// what it pulls.
pub(crate) fn describe_data_from(entry: &Value) -> String {
    if let Some(extract) = entry.get("extract") {
        let key = json_str(Some(extract), "key");
        return match json_str(Some(extract), "property") {
            "" => format!("Extract every property of {key}"),
            p => format!("Extract every property of {key}, property {p}"),
        };
    }
    if let Some(find) = entry.get("find") {
        let mut parts = Vec::new();
        if let Some(re) = find.pointer("/name/regexp").and_then(Value::as_str) {
            parts.push(format!("named /{re}/"));
        }
        if let Some(tags) = find.get("tags").and_then(Value::as_object).filter(|t| !t.is_empty()) {
            let tags: Vec<String> = tags.iter().map(|(k, v)| format!("{k}={}", v.as_str().unwrap_or_default())).collect();
            parts.push(format!("tagged {}", tags.join(", ")));
        }
        if let Some(path) = find.get("path").and_then(Value::as_str) {
            parts.push(format!("under {path}"));
        }
        return if parts.is_empty() { "Find every secret in the store".to_string() } else { format!("Find secrets {}", parts.join(", ")) };
    }
    if let Some(generator) = entry.pointer("/sourceRef/generatorRef") {
        return format!("Generated by {} {}", json_str(Some(generator), "kind"), json_str(Some(generator), "name"));
    }
    "An entry this panel does not recognise — see the YAML".to_string()
}

pub async fn get_external_secret_detail(context_name: &str, namespace: &str, name: &str) -> Result<ExternalSecretDetail, String> {
    let client = client_for_context(context_name).await?;
    let obj = get_one(&client, namespace, name).await?;
    let spec = obj.data.get("spec");
    let mappings = mappings(spec);
    let data_from = spec
        .and_then(|s| s.get("dataFrom"))
        .and_then(Value::as_array)
        .map(|entries| entries.iter().map(describe_data_from).collect())
        .unwrap_or_default();
    let overview = overview_of(&obj);
    Ok(ExternalSecretDetail { mappings, data_from, manifest: object_manifest(obj)?, overview })
}

/// A field as written, or ESO's documented default when it is not.
fn or_default(v: Option<&Value>, key: &str, default: &str) -> String {
    match json_str(v, key) {
        "" => default.to_string(),
        s => s.to_string(),
    }
}

pub(crate) fn overview_of(obj: &DynamicObject) -> ExternalSecretOverview {
    let spec = obj.data.get("spec");
    let status = obj.data.get("status");
    let target = spec.and_then(|s| s.get("target"));
    let template = target.and_then(|t| t.get("template")).filter(|t| !t.is_null());
    ExternalSecretOverview {
        info: to_info(obj),
        creation_policy: or_default(target, "creationPolicy", "Owner"),
        deletion_policy: or_default(target, "deletionPolicy", "Retain"),
        refresh_policy: or_default(spec, "refreshPolicy", "Periodic"),
        target_immutable: target.and_then(|t| t.get("immutable")).and_then(Value::as_bool).unwrap_or(false),
        template: template.is_some(),
        template_engine: if template.is_some() { or_default(template, "engineVersion", "v2") } else { String::new() },
        template_merge_policy: if template.is_some() { or_default(template, "mergePolicy", "Replace") } else { String::new() },
        template_keys: template
            .and_then(|t| t.get("data"))
            .and_then(Value::as_object)
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default(),
        synced_secret: json_str(status.and_then(|s| s.get("binding")), "name").to_string(),
        conditions: status
            .and_then(|s| s.get("conditions"))
            .and_then(Value::as_array)
            .map(|cs| {
                cs.iter()
                    .map(|c| PodConditionInfo {
                        condition_type: json_str(Some(c), "type").to_string(),
                        status: json_str(Some(c), "status").to_string(),
                        reason: json_str(Some(c), "reason").to_string(),
                        message: json_str(Some(c), "message").to_string(),
                        last_transition: Some(json_str(Some(c), "lastTransitionTime").to_string()).filter(|t| !t.is_empty()),
                    })
                    .collect()
            })
            .unwrap_or_default(),
    }
}

/// ESO reports a failing sync as a Warning event on the ExternalSecret as well
/// as in its condition — and the event history shows whether it has been
/// failing for a minute or a week, which the condition alone cannot.
pub async fn get_external_secret_events(context_name: &str, namespace: &str, name: &str) -> Result<Vec<EventInfo>, String> {
    let client = client_for_context(context_name).await?;
    let items = list_events_sorted(&client).await?;
    Ok(items
        .into_iter()
        .filter(|e| {
            e.involved_object.kind.as_deref() == Some("ExternalSecret")
                && e.involved_object.name.as_deref() == Some(name)
                && e.metadata.namespace.as_deref() == Some(namespace)
        })
        .map(event_to_info)
        .collect())
}

/// What an ExternalSecret diagnosis reads.
pub struct ExternalSecretDiagnostics {
    /// The ExternalSecret as read, last-applied removed.
    pub object: DynamicObject,
    pub manifest: String,
    pub events: Result<Vec<EventInfo>, String>,
    /// The store it names, `None` when it does not exist; `store_name` is
    /// empty when it names none, its data coming from generators alone.
    pub store_kind: String,
    pub store_name: String,
    pub store: Result<Option<DynamicObject>, String>,
    /// The Secrets and ServiceAccounts the store signs in with.
    pub credentials: Vec<StoreCredential>,
    /// The Secret it writes to, `None` when it does not exist.
    pub target: Result<Option<TargetSecret>, String>,
    /// ESO's controller Deployments.
    pub controller: Result<Vec<k8s_openapi::api::apps::v1::Deployment>, String>,
    /// The controller's log lines about this ExternalSecret, oldest first.
    pub controller_logs: Result<Vec<String>, String>,
}

/// A Secret key or a ServiceAccount a store signs in with, and what was
/// found: the Secret's key names, or the ServiceAccount's annotation names —
/// never a value. `None` when it does not exist.
pub struct StoreCredential {
    pub kind: &'static str,
    /// Empty for a ClusterSecretStore's reference that names none: ESO then
    /// reads it in each ExternalSecret's own namespace, so it is not read here.
    pub namespace: String,
    pub name: String,
    /// The Secret key the store reads.
    pub key: Option<String>,
    pub found: Result<Option<Vec<String>>, String>,
}

/// The target Secret, read without its values.
pub struct TargetSecret {
    pub secret_type: String,
    pub keys: Vec<String>,
    /// Its controller: kind, name and UID.
    pub owner: Option<(String, String, String)>,
    /// It carries ESO's reconcile labels or annotations.
    pub managed: bool,
}

/// How far back into ESO's controller log to look: an hour, by time, since a
/// failing sync is retried on a backoff that can space errors far apart.
const ESO_LOG_SECONDS: i64 = 3600;
/// The most of its log to read for that hour.
const ESO_LOG_BYTES: i64 = 8 * 1024 * 1024;

/// Whether a line of ESO's controller log is about this ExternalSecret. The
/// controller logs JSON, keying each line by the object it reconciles.
pub(crate) fn eso_log_line_is_about(line: &str, namespace: &str, name: &str) -> bool {
    let Ok(fields) = serde_json::from_str::<Value>(line.trim()) else { return false };
    let es = fields.get("ExternalSecret");
    let keyed = json_str(es, "name") == name && json_str(es, "namespace") == namespace;
    let named = json_str(Some(&fields), "controllerKind") == "ExternalSecret"
        && json_str(Some(&fields), "name") == name
        && json_str(Some(&fields), "namespace") == namespace;
    keyed || named
}

/// Whether a line of ESO's controller log is about this store: keyed by its
/// kind, as the store controllers key theirs, or naming it as the object
/// reconciled. A ClusterSecretStore has no namespace.
pub(crate) fn eso_log_line_is_about_store(line: &str, kind: &str, namespace: &str, name: &str) -> bool {
    let Ok(fields) = serde_json::from_str::<Value>(line.trim()) else { return false };
    let store = fields.get(kind);
    let keyed = json_str(store, "name") == name && json_str(store, "namespace") == namespace;
    let named = json_str(Some(&fields), "controllerKind") == kind && json_str(Some(&fields), "name") == name && json_str(Some(&fields), "namespace") == namespace;
    keyed || named
}

/// The Secret keys and ServiceAccounts a store's provider block names: any
/// `{name, key}` — ESO's selector for a Secret key, whatever field holds it
/// (`clientSecret`, `bearerToken`, `tokenSecretRef`) — unless it says it is a
/// ConfigMap's, and any `serviceAccountRef`. Read generically, as ESO's
/// providers each name theirs differently. A reference without a namespace is
/// the ExternalSecret's.
pub(crate) fn store_credential_refs(provider: Option<&Value>, default_namespace: &str) -> Vec<(&'static str, String, String, Option<String>)> {
    fn walk(v: &Value, ns: &str, out: &mut Vec<(&'static str, String, String, Option<String>)>) {
        let Some(obj) = v.as_object() else { return };
        let name = obj.get("name").and_then(Value::as_str);
        let namespace = obj.get("namespace").and_then(Value::as_str).unwrap_or(ns).to_string();
        let config_map = obj.get("type").and_then(Value::as_str) == Some("ConfigMap");
        if let (false, Some(n), Some(k)) = (config_map, name, obj.get("key").and_then(Value::as_str)) {
            out.push(("Secret", namespace, n.to_string(), Some(k.to_string())));
            return;
        }
        for (k, child) in obj {
            if k == "serviceAccountRef" {
                if let Some(n) = child.get("name").and_then(Value::as_str) {
                    let sa_ns = child.get("namespace").and_then(Value::as_str).unwrap_or(ns).to_string();
                    out.push(("ServiceAccount", sa_ns, n.to_string(), None));
                }
                continue;
            }
            walk(child, ns, out);
        }
    }
    let mut out = Vec::new();
    if let Some(p) = provider {
        walk(p, default_namespace, &mut out);
    }
    out.sort();
    out.dedup();
    out
}

/// A store by kind and name, newest API version first; `None` when it does
/// not exist at any.
pub(crate) async fn get_store(client: &Client, kind: &str, namespace: &str, name: &str) -> Result<Option<DynamicObject>, String> {
    let plural = if kind == "ClusterSecretStore" { "clustersecretstores" } else { "secretstores" };
    for version in VERSIONS {
        let ar = ApiResource::from_gvk_with_plural(&GroupVersionKind::gvk(GROUP, version, kind), plural);
        let api: Api<DynamicObject> =
            if kind == "ClusterSecretStore" { Api::all_with(client.clone(), &ar) } else { Api::namespaced_with(client.clone(), namespace, &ar) };
        match api.get_opt(name).await {
            Ok(Some(obj)) => return Ok(Some(obj)),
            Ok(None) => continue,
            // A version this cluster does not serve answers 404 to the
            // collection as well; the next version is tried.
            Err(kube::Error::Api(resp)) if resp.code == 404 => continue,
            Err(e) => return Err(format!("Failed to get {kind} '{name}': {e}")),
        }
    }
    Ok(None)
}

/// A `{{ … }}` expression that is a plain reference, safe to show: a field
/// path or a name, piped through functions that take no argument
/// (`{{ .password | b64dec }}`). Anything else may carry a literal —
/// `{{ "hunter2" }}`, `{{ printf "%s" "token" }}` — and is not shown.
fn simple_reference(expr: &str) -> bool {
    static SIMPLE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    SIMPLE
        .get_or_init(|| regex::Regex::new(r"^\{\{-?\s*[.A-Za-z_][A-Za-z0-9_.]*(\s*\|\s*[A-Za-z_][A-Za-z0-9_]*)*\s*-?\}\}$").unwrap())
        .is_match(expr)
}

/// A template value with its literal text masked and its `{{ … }}`
/// references kept: a template can hold credentials verbatim, which no
/// pattern can tell from ordinary text. Kept only when every expression in
/// it is a plain reference; otherwise the whole value is masked.
pub(crate) fn mask_template_text(text: &str) -> String {
    let mut refs = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        let Some(len) = rest[start..].find("}}") else { break };
        refs.push(&rest[start..start + len + 2]);
        rest = &rest[start + len + 2..];
    }
    if refs.is_empty() || !refs.iter().all(|r| simple_reference(r)) {
        "[MASKED: literal]".to_string()
    } else {
        format!("[MASKED: literal around {}]", refs.join(" "))
    }
}

/// An ExternalSecret with its template's literal values masked:
/// `target.template.data` and `stringData` values, and `templateFrom`
/// literals. Key names stay.
pub(crate) fn mask_template_literals(obj: &mut DynamicObject) {
    let Some(template) = obj.data.pointer_mut("/spec/target/template") else { return };
    for field in ["data", "stringData"] {
        if let Some(map) = template.get_mut(field).and_then(Value::as_object_mut) {
            for v in map.values_mut() {
                if let Some(text) = v.as_str() {
                    *v = Value::String(mask_template_text(text));
                }
            }
        }
    }
    for from in template.get_mut("templateFrom").and_then(Value::as_array_mut).into_iter().flatten() {
        if let Some(text) = from.get("literal").and_then(Value::as_str).map(mask_template_text) {
            from["literal"] = Value::String(text);
        }
    }
}

/// A store with the values it can hold verbatim masked: the fake provider's
/// `data` values (`value`, and each `valueMap` entry), and the webhook
/// provider's header values and body, keeping any `{{ … }}` references.
/// Names and keys stay.
pub(crate) fn mask_store_literals(obj: &mut DynamicObject) {
    if let Some(data) = obj.data.pointer_mut("/spec/provider/fake/data").and_then(Value::as_array_mut) {
        for entry in data {
            if entry.get("value").is_some_and(Value::is_string) {
                entry["value"] = Value::String("[MASKED: literal]".to_string());
            }
            if let Some(map) = entry.get_mut("valueMap").and_then(Value::as_object_mut) {
                for v in map.values_mut() {
                    *v = Value::String("[MASKED: literal]".to_string());
                }
            }
        }
    }
    if let Some(webhook) = obj.data.pointer_mut("/spec/provider/webhook") {
        if let Some(headers) = webhook.get_mut("headers").and_then(Value::as_object_mut) {
            for v in headers.values_mut() {
                if let Some(text) = v.as_str() {
                    *v = Value::String(mask_template_text(text));
                }
            }
        }
        if let Some(text) = webhook.get("body").and_then(Value::as_str).map(mask_template_text) {
            webhook["body"] = Value::String(text);
        }
    }
}

/// ESO's controller Deployments, by its Helm chart's label: its webhook and
/// certificate controller carry names of their own.
async fn eso_controllers(client: &Client) -> Result<Vec<k8s_openapi::api::apps::v1::Deployment>, String> {
    Api::<k8s_openapi::api::apps::v1::Deployment>::all(client.clone())
        .list(&ListParams::default().labels("app.kubernetes.io/name=external-secrets"))
        .await
        .map(|l| l.items)
        .map_err(|e| format!("Failed to list ESO's Deployments: {e}"))
}

/// Every ESO controller's log lines from the last hour that `is_about`
/// keeps: with more than one installed (scoped to namespaces, or by
/// controller class) the first need not be the one that reconciles it.
async fn read_eso_logs(client: &Client, controller: &Result<Vec<k8s_openapi::api::apps::v1::Deployment>, String>, is_about: impl Fn(&str) -> bool) -> Result<Vec<String>, String> {
    use k8s_openapi::api::core::v1::Pod;
    use kube::api::LogParams;
    use kube::ResourceExt;
    let deployments = controller.as_ref().map_err(|e| e.clone())?;
    if deployments.is_empty() {
        return Err("ESO's controller was not found by its Helm chart's label".to_string());
    }
    let mut lines = Vec::new();
    for d in deployments {
        let ns = d.namespace().unwrap_or_default();
        let Some(selector) = d
            .spec
            .selector
            .match_labels
            .as_ref()
            .map(|m| m.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(","))
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let pods: Api<Pod> = Api::namespaced(client.clone(), &ns);
        let controller_pods = pods.list(&ListParams::default().labels(&selector)).await.map_err(|e| format!("Failed to list ESO's controller pods: {e}"))?.items;
        for p in &controller_pods {
            let params = LogParams { container: eso_container(d), since_seconds: Some(ESO_LOG_SECONDS), limit_bytes: Some(ESO_LOG_BYTES), ..Default::default() };
            match pods.logs(&p.name_any(), &params).await {
                Ok(text) => lines.extend(text.lines().filter(|l| is_about(l)).map(str::to_string)),
                Err(e) => return Err(format!("Failed to read ESO's controller log: {e}")),
            }
        }
    }
    Ok(lines)
}

/// The Secrets and ServiceAccounts a store signs in with, read for their key
/// or annotation names only, never their values. A reference without a
/// namespace is not read.
async fn read_store_credentials(client: &Client, refs: Vec<(&'static str, String, String, Option<String>)>) -> Vec<StoreCredential> {
    use k8s_openapi::api::core::v1::{Secret, ServiceAccount};
    futures::future::join_all(refs.into_iter().map(|(kind, ns, n, key)| {
        let client = client.clone();
        async move {
            let found = if ns.is_empty() {
                Ok(None)
            } else if kind == "Secret" {
                Api::<Secret>::namespaced(client, &ns)
                    .get_opt(&n)
                    .await
                    .map(|got| got.map(|s| s.data.iter().flatten().map(|(k, _)| k.clone()).collect()))
                    .map_err(|e| format!("Failed to get Secret '{n}': {e}"))
            } else {
                Api::<ServiceAccount>::namespaced(client, &ns)
                    .get_opt(&n)
                    .await
                    .map(|got| got.map(|sa| sa.metadata.annotations.iter().flatten().map(|(k, _)| k.clone()).collect()))
                    .map_err(|e| format!("Failed to get ServiceAccount '{n}': {e}"))
            };
            StoreCredential { kind, namespace: ns, name: n, key, found }
        }
    }))
    .await
}

/// The container of ESO's controller in its pod: the one running its image,
/// else the first. Named in the log request, since a pod with an injected
/// sidecar refuses one that does not say.
fn eso_container(d: &k8s_openapi::api::apps::v1::Deployment) -> Option<String> {
    let containers = &d.spec.template.spec.as_ref()?.containers;
    containers
        .iter()
        .find(|c| c.image.as_deref().is_some_and(|i| i.contains("external-secrets")))
        .or_else(|| containers.first())
        .map(|c| c.name.clone())
}

pub async fn get_external_secret_diagnostics(context_name: &str, namespace: &str, name: &str) -> Result<ExternalSecretDiagnostics, String> {
    use k8s_openapi::api::core::v1::{Event, Secret};

    let client = client_for_context(context_name).await?;
    let mut object = get_one(&client, namespace, name).await?;
    if let Some(a) = object.metadata.annotations.as_mut() {
        a.remove(crate::k8s::LAST_APPLIED_ANNOTATION);
    }
    mask_template_literals(&mut object);
    let manifest = object_manifest(object.clone())?.yaml_without_managed_fields;
    let info = to_info(&object);
    let uid = object.metadata.uid.clone();

    let events_fut = async {
        let by_uid = uid.as_deref().map(|u| format!(",involvedObject.uid={u}")).unwrap_or_default();
        let params =
            ListParams::default().fields(&format!("involvedObject.kind=ExternalSecret,involvedObject.name={name},involvedObject.namespace={namespace}{by_uid}"));
        Api::<Event>::namespaced(client.clone(), namespace)
            .list(&params)
            .await
            .map(|l| {
                let mut items = l.items;
                items.sort_by(|a, b| crate::k8s::event_last_seen(b).cmp(&crate::k8s::event_last_seen(a)));
                items.into_iter().map(event_to_info).collect()
            })
            .map_err(|e| format!("Failed to list events for ExternalSecret '{name}': {e}"))
    };
    // A generator-only ExternalSecret names no store.
    let store_fut = async {
        if info.store_name.is_empty() {
            Ok(None)
        } else {
            get_store(&client, &info.store_kind, namespace, &info.store_name).await
        }
    };
    // Keys, type and owner only: the values are read here and dropped.
    let target_fut = async {
        Api::<Secret>::namespaced(client.clone(), namespace)
            .get_opt(&info.target_name)
            .await
            .map(|got| {
                got.map(|s| TargetSecret {
                    secret_type: s.type_.clone().unwrap_or_else(|| "Opaque".to_string()),
                    keys: s.data.iter().flatten().map(|(k, _)| k.clone()).collect(),
                    owner: s.metadata.owner_references.iter().flatten().find(|o| o.controller == Some(true)).map(|o| (o.kind.clone(), o.name.clone(), o.uid.clone())),
                    managed: s
                        .metadata
                        .labels
                        .iter()
                        .flatten()
                        .map(|(k, _)| k)
                        .chain(s.metadata.annotations.iter().flatten().map(|(k, _)| k))
                        .any(|k| k.starts_with("reconcile.external-secrets.io/")),
                })
            })
            .map_err(|e| format!("Failed to get Secret '{}': {e}", info.target_name))
    };
    let (events, store, target, controller) = tokio::join!(events_fut, store_fut, target_fut, eso_controllers(&client));

    let credential_refs = match &store {
        Ok(Some(s)) => store_credential_refs(s.data.pointer("/spec/provider"), namespace),
        _ => Vec::new(),
    };
    let (credentials, controller_logs) = tokio::join!(
        read_store_credentials(&client, credential_refs),
        read_eso_logs(&client, &controller, |l| eso_log_line_is_about(l, namespace, name)),
    );

    Ok(ExternalSecretDiagnostics {
        object,
        manifest,
        events,
        store_kind: info.store_kind,
        store_name: info.store_name,
        store,
        credentials,
        target,
        controller,
        controller_logs,
    })
}

/// What a SecretStore or ClusterSecretStore diagnosis reads. Only the store
/// is required.
pub struct SecretStoreDiagnostics {
    /// The store as read, last-applied removed and literals masked.
    pub store: DynamicObject,
    pub manifest: String,
    pub events: Result<Vec<EventInfo>, String>,
    /// The Secrets and ServiceAccounts it signs in with.
    pub credentials: Vec<StoreCredential>,
    /// The ExternalSecrets that name it, failing first.
    pub consumers: Result<Vec<ExternalSecretInfo>, String>,
    pub controller: Result<Vec<k8s_openapi::api::apps::v1::Deployment>, String>,
    /// The controller's log lines about the store, oldest first.
    pub controller_logs: Result<Vec<String>, String>,
}

pub async fn get_secret_store_diagnostics(context_name: &str, kind: &str, namespace: &str, name: &str) -> Result<SecretStoreDiagnostics, String> {
    use k8s_openapi::api::core::v1::Event;
    if !matches!(kind, "SecretStore" | "ClusterSecretStore") {
        return Err(format!("{kind} is not a secret store kind"));
    }
    let cluster = kind == "ClusterSecretStore";
    let namespace = if cluster { "" } else { namespace };
    let client = client_for_context(context_name).await?;
    let mut store = get_store(&client, kind, namespace, name).await?.ok_or_else(|| format!("{kind} '{name}' not found"))?;
    if let Some(a) = store.metadata.annotations.as_mut() {
        a.remove(crate::k8s::LAST_APPLIED_ANNOTATION);
    }
    mask_store_literals(&mut store);
    let manifest = object_manifest(store.clone())?.yaml_without_managed_fields;

    // A cluster-scoped object's events land in whichever namespace its
    // reporter chose, usually default, so they are looked for everywhere.
    // By UID too: a store deleted and recreated under the same name (to fix
    // how it signs in, say) leaves its predecessor's events behind.
    let uid = store.metadata.uid.clone();
    let events_fut = async {
        let in_ns = if cluster { String::new() } else { format!(",involvedObject.namespace={namespace}") };
        let by_uid = uid.as_deref().map(|u| format!(",involvedObject.uid={u}")).unwrap_or_default();
        let params = ListParams::default().fields(&format!("involvedObject.kind={kind},involvedObject.name={name}{in_ns}{by_uid}"));
        let api: Api<Event> = if cluster { Api::all(client.clone()) } else { Api::namespaced(client.clone(), namespace) };
        api.list(&params)
            .await
            .map(|l| {
                let mut items = l.items;
                items.sort_by(|a, b| crate::k8s::event_last_seen(b).cmp(&crate::k8s::event_last_seen(a)));
                items.into_iter().map(event_to_info).collect()
            })
            .map_err(|e| format!("Failed to list events for {kind} '{name}': {e}"))
    };
    let consumers_fut = async {
        list_external_secrets(&client).await.map(|all| {
            let mut using: Vec<ExternalSecretInfo> =
                all.unwrap_or_default().into_iter().filter(|es| es.store_kind == kind && es.store_name == name && (cluster || es.namespace == namespace)).collect();
            // Failing first, then by namespace and name.
            using.sort_by(|a, b| a.ready.cmp(&b.ready).then_with(|| (&a.namespace, &a.name).cmp(&(&b.namespace, &b.name))));
            using
        })
    };
    let refs = store_credential_refs(store.data.pointer("/spec/provider"), namespace);
    let (events, consumers, controller, credentials) = tokio::join!(events_fut, consumers_fut, eso_controllers(&client), read_store_credentials(&client, refs));
    let controller_logs = read_eso_logs(&client, &controller, |l| eso_log_line_is_about_store(l, kind, namespace, name)).await;

    Ok(SecretStoreDiagnostics { store, manifest, events, credentials, consumers, controller, controller_logs })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(v: Value) -> DynamicObject {
        serde_json::from_value(v).unwrap()
    }

    fn synced() -> DynamicObject {
        obj(json!({
            "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
            "metadata": { "name": "amlv-service-secret", "namespace": "amlv-service" },
            "spec": {
                "refreshInterval": "1h",
                "secretStoreRef": { "kind": "ClusterSecretStore", "name": "azure-kv" },
                "target": { "name": "amlv-env", "template": { "type": "kubernetes.io/dockerconfigjson" } },
                "data": [
                    { "secretKey": "DB_PASSWORD", "remoteRef": { "key": "amlv-db", "property": "password" } },
                    { "secretKey": "API_TOKEN", "remoteRef": { "key": "amlv-api-token", "version": "3" } }
                ],
                "dataFrom": [ { "extract": { "key": "amlv-shared" } } ]
            },
            "status": {
                "refreshTime": "2026-09-28T10:00:00Z",
                "conditions": [ { "type": "Ready", "status": "True", "reason": "SecretSynced", "message": "Secret was synced" } ]
            }
        }))
    }

    #[test]
    fn a_synced_external_secret_reads_its_store_target_and_counts() {
        let i = to_info(&synced());
        assert!(i.ready);
        assert_eq!((i.store_kind.as_str(), i.store_name.as_str()), ("ClusterSecretStore", "azure-kv"));
        assert_eq!((i.target_name.as_str(), i.target_type.as_str()), ("amlv-env", "kubernetes.io/dockerconfigjson"));
        assert_eq!((i.data_count, i.data_from_count), (2, 1));
        assert_eq!(i.last_refresh.as_deref(), Some("2026-09-28T10:00:00Z"));
    }

    #[test]
    fn a_failing_sync_keeps_the_providers_message() {
        let mut o = synced();
        o.data["status"]["conditions"] = json!([{
            "type": "Ready", "status": "False", "reason": "SecretSyncedError",
            "message": "could not get secret data from provider: Secret amlv-db not found"
        }]);
        let i = to_info(&o);
        assert!(!i.ready);
        assert_eq!(i.reason, "SecretSyncedError");
        assert!(i.message.contains("amlv-db not found"), "the message is the useful part");
    }

    #[test]
    fn defaults_follow_eso_when_fields_are_omitted() {
        let i = to_info(&obj(json!({
            "apiVersion": "external-secrets.io/v1beta1", "kind": "ExternalSecret",
            "metadata": { "name": "bare", "namespace": "ns" },
            "spec": { "secretStoreRef": { "name": "vault" } }
        })));
        assert_eq!(i.store_kind, "SecretStore");
        assert_eq!(i.target_name, "bare", "target defaults to the ExternalSecret's own name");
        assert_eq!(i.target_type, "Opaque");
        // No status yet: not ready, and no reason to claim — not an error.
        assert!(!i.ready);
        assert_eq!((i.reason.as_str(), i.message.as_str(), i.last_refresh.clone()), ("", "", None));
    }

    #[test]
    fn an_external_secret_targets_the_secret_it_names_or_its_own_name() {
        let bare = obj(json!({
            "apiVersion": "external-secrets.io/v1beta1", "kind": "ExternalSecret",
            "metadata": { "name": "bare", "namespace": "amlv-service" },
            "spec": { "secretStoreRef": { "name": "vault" } }
        }));
        let items = [synced(), bare];
        assert_eq!(targeting(&items, "amlv-env"), vec!["amlv-service-secret"]);
        assert_eq!(targeting(&items, "bare"), vec!["bare"], "target.name defaults to its own name");
        assert!(targeting(&items, "amlv-service-secret").is_empty(), "its own name, when it names another target, is not one");
    }

    #[test]
    fn mappings_carry_remote_key_property_and_version() {
        let m = mappings(synced().data.get("spec"));
        assert_eq!(
            m,
            vec![
                ExternalSecretMapping { secret_key: "DB_PASSWORD".into(), remote_key: "amlv-db".into(), property: "password".into(), version: "".into() },
                ExternalSecretMapping { secret_key: "API_TOKEN".into(), remote_key: "amlv-api-token".into(), property: "".into(), version: "3".into() },
            ]
        );
    }

    #[test]
    fn each_kind_of_data_from_entry_reads_as_a_sentence() {
        assert_eq!(describe_data_from(&json!({ "extract": { "key": "shared" } })), "Extract every property of shared");
        assert_eq!(
            describe_data_from(&json!({ "find": { "name": { "regexp": "^amlv-" }, "tags": { "env": "prod" } } })),
            "Find secrets named /^amlv-/, tagged env=prod"
        );
        assert_eq!(
            describe_data_from(&json!({ "sourceRef": { "generatorRef": { "kind": "Password", "name": "db-pass" } } })),
            "Generated by Password db-pass"
        );
        assert_eq!(describe_data_from(&json!({ "somethingNew": {} })), "An entry this panel does not recognise — see the YAML");
    }

    #[test]
    fn the_overview_applies_esos_defaults() {
        let o = overview_of(&synced());
        assert_eq!((o.creation_policy.as_str(), o.deletion_policy.as_str(), o.refresh_policy.as_str()), ("Owner", "Retain", "Periodic"));
        // A template with only a type still counts, with ESO's defaults filled in.
        assert!(o.template);
        assert_eq!((o.template_engine.as_str(), o.template_merge_policy.as_str()), ("v2", "Replace"));
        assert!(o.template_keys.is_empty());
        assert_eq!(o.info.store_name, "azure-kv");
        assert_eq!(o.conditions[0].reason, "SecretSynced");
    }

    #[test]
    fn the_overview_reads_policies_template_keys_and_binding() {
        let o = overview_of(&obj(json!({
            "apiVersion": "external-secrets.io/v1", "kind": "ExternalSecret",
            "metadata": { "name": "db", "namespace": "prod" },
            "spec": {
                "refreshPolicy": "OnChange",
                "secretStoreRef": { "name": "kv" },
                "target": { "creationPolicy": "Merge", "deletionPolicy": "Delete", "immutable": true,
                            "template": { "engineVersion": "v2", "mergePolicy": "Merge", "data": { "url": "postgres://{{ .user }}@db", "user": "{{ .user }}" } } }
            },
            "status": { "binding": { "name": "db" }, "conditions": [{ "type": "Ready", "status": "False", "reason": "SecretSyncedError", "message": "could not get secret data from provider", "lastTransitionTime": "2026-10-08T08:00:00Z" }] }
        })));
        assert_eq!((o.creation_policy.as_str(), o.deletion_policy.as_str(), o.refresh_policy.as_str()), ("Merge", "Delete", "OnChange"));
        assert!(o.target_immutable);
        assert_eq!(o.template_merge_policy, "Merge");
        assert_eq!(o.template_keys, vec!["url", "user"]);
        assert_eq!(o.synced_secret, "db");
        assert!(!o.info.ready);
        assert_eq!(o.conditions[0].last_transition.as_deref(), Some("2026-10-08T08:00:00Z"));
    }

    /// Fetches every ExternalSecret's detail through the real command path.
    /// Prints counts only.
    #[tokio::test]
    #[ignore = "needs a reachable cluster; set EXTERNAL_SECRET_OVERVIEW_TEST_CONTEXT to run"]
    async fn external_secret_overviews_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("EXTERNAL_SECRET_OVERVIEW_TEST_CONTEXT") else { return };
        let list = get_external_secrets(&ctx).await.expect("list");
        let (mut not_ready, mut templated, mut non_default_policy, mut unbound) = (0, 0, 0, 0);
        for e in &list.external_secrets {
            let o = get_external_secret_detail(&ctx, &e.namespace, &e.name).await.expect("detail").overview;
            // The detail's facts agree with the row's.
            assert_eq!((o.info.ready, o.info.store_name.as_str(), o.info.target_name.as_str()), (e.ready, e.store_name.as_str(), e.target_name.as_str()));
            not_ready += usize::from(!o.info.ready);
            templated += usize::from(o.template);
            non_default_policy += usize::from(o.creation_policy != "Owner" || o.deletion_policy != "Retain" || o.refresh_policy != "Periodic");
            unbound += usize::from(o.synced_secret.is_empty());
        }
        println!(
            "external_secrets={} not_ready={not_ready} templated={templated} non_default_policy={non_default_policy} unbound={unbound}",
            list.external_secrets.len()
        );
    }

    /// Builds the diagnosis payload of every store, printing counts only:
    /// SECRET_STORE_DIAG_TEST_CONTEXT=<context> cargo test --lib
    /// external_secrets::tests::secret_store_diagnosis_against_a_live_cluster -- --ignored --exact --nocapture
    #[tokio::test]
    #[ignore = "needs a reachable cluster; set SECRET_STORE_DIAG_TEST_CONTEXT to run"]
    async fn secret_store_diagnosis_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("SECRET_STORE_DIAG_TEST_CONTEXT") else { return };
        let stores = get_secret_stores(&ctx).await.expect("list");
        let externals = get_external_secrets(&ctx).await.expect("list").external_secrets;
        println!("installed={} stores={} (not ready {}) external_secrets={}", stores.installed, stores.stores.len(), stores.stores.iter().filter(|s| !s.ready).count(), externals.len());
        let mut methods: std::collections::BTreeMap<(String, String, bool), usize> = std::collections::BTreeMap::new();
        for s in &stores.stores {
            *methods.entry((s.provider.clone(), s.auth.clone(), !s.identity.is_empty())).or_default() += 1;
        }
        println!("by (provider, auth method, names an identity): {methods:?}");
        let sample = std::env::var("SECRET_STORE_DIAG_SAMPLE").ok().and_then(|n| n.parse().ok()).unwrap_or(usize::MAX);
        for s in stores.stores.iter().rev().take(sample) {
            let d = get_secret_store_diagnostics(&ctx, &s.kind, &s.namespace, &s.name).await.expect("diagnostics");
            let p = crate::claude::build_secret_store_diagnosis_payload(&ctx, &s.kind, &s.namespace, &s.name).await.expect("payload");
            let consumers = d.consumers.as_ref().expect("consumers");
            println!(
                "{}: ready={} credentials={} (read {}) consumers={} (failing {}) controllers={:?} log lines={:?} events={:?} tokens={} unavailable={}",
                s.kind,
                s.ready,
                d.credentials.len(),
                d.credentials.iter().filter(|c| matches!(c.found, Ok(Some(_)))).count(),
                consumers.len(),
                consumers.iter().filter(|e| !e.ready).count(),
                d.controller.as_ref().map(Vec::len),
                d.controller_logs.as_ref().map(Vec::len),
                d.events.as_ref().map(Vec::len),
                p.approx_tokens,
                p.prompt.matches("unavailable").count(),
            );
            // Every ExternalSecret that names a store is counted under it.
            let expected = externals.iter().filter(|e| e.store_kind == s.kind && e.store_name == s.name && (s.kind == "ClusterSecretStore" || e.namespace == s.namespace)).count();
            assert_eq!(consumers.len(), expected);
        }
    }

    #[test]
    fn an_azure_key_vault_store_names_its_vault_and_identity() {
        let s = store_info(
            &obj(json!({
                "apiVersion": "external-secrets.io/v1", "kind": "SecretStore",
                "metadata": { "name": "kv", "namespace": "prod" },
                "spec": { "provider": { "azurekv": { "authType": "ManagedIdentity", "identityId": "abc", "vaultUrl": "https://kv.vault.azure.net", "tenantId": "t" } } },
                "status": { "capabilities": "ReadWrite", "conditions": [{ "type": "Ready", "status": "True", "reason": "Valid", "message": "store validated" }] }
            })),
            "SecretStore",
        );
        assert_eq!((s.provider.as_str(), s.target.as_str()), ("azurekv", "https://kv.vault.azure.net"));
        assert_eq!((s.auth.as_str(), s.identity.as_str()), ("ManagedIdentity", "abc"));
        assert!(s.ready);
        assert_eq!(s.capabilities, "ReadWrite");
    }

    #[test]
    fn another_provider_is_known_by_its_auth_block() {
        let s = store_info(
            &obj(json!({
                "apiVersion": "external-secrets.io/v1", "kind": "ClusterSecretStore",
                "metadata": { "name": "vault" },
                "spec": { "provider": { "vault": { "server": "https://vault:8200", "auth": { "kubernetes": { "role": "eso", "serviceAccountRef": { "name": "eso-vault" } } } } } },
                "status": { "conditions": [{ "type": "Ready", "status": "False", "reason": "InvalidProviderConfig", "message": "permission denied" }] }
            })),
            "ClusterSecretStore",
        );
        assert_eq!((s.namespace.as_str(), s.provider.as_str(), s.target.as_str(), s.auth.as_str()), ("", "vault", "https://vault:8200", "kubernetes"));
        // Nested under the chosen auth method, not beside it.
        assert_eq!(s.identity, "eso-vault");
        assert!(!s.ready);
        assert_eq!(s.message, "permission denied");
    }
}
