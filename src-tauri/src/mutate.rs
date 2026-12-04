//! Cluster-changing operations, and the switch that gates them.
//!
//! Everything else this app does is a read. These are the exceptions, kept in
//! one module so the whole surface that can alter a cluster is a single file
//! you can hold in your head — and so the guard below has exactly one place to
//! live.

use crate::kubeconfig::client_for_context;
use crate::models::DrainReport;
use chrono::Utc;
use k8s_openapi::api::apps::v1::{DaemonSet, Deployment, StatefulSet};
use k8s_openapi::api::core::v1::{Node, Pod, Secret};
use kube::api::{Api, DeleteParams, DynamicObject, EvictParams, GroupVersionKind, Patch, PatchParams, PostParams};
use kube::discovery::{ApiCapabilities, Scope};
use kube::Client;
use std::sync::atomic::{AtomicBool, Ordering};

/// Whether cluster-changing operations are permitted.
///
/// Off at every launch, and deliberately not persisted. A mode that lets this
/// app alter a production cluster should be something you switch on for the
/// task in front of you, not something a session three days ago left armed.
static WRITE_ENABLED: AtomicBool = AtomicBool::new(false);

pub fn set_write_enabled(enabled: bool) {
    WRITE_ENABLED.store(enabled, Ordering::SeqCst);
}

pub fn write_enabled() -> bool {
    WRITE_ENABLED.load(Ordering::SeqCst)
}

/// The gate every operation in this module passes through first.
///
/// Enforced here rather than only by disabling buttons: hiding a control stops
/// the accidental click, but this is what makes "read-only" mean the process
/// will not change a cluster regardless of what calls in — a stale frontend, a
/// queued request from before the switch flipped, a future caller that forgets.
pub(crate) fn require_write() -> Result<(), String> {
    if write_enabled() {
        Ok(())
    } else {
        Err("Read-only mode — turn on write mode to make changes.".to_string())
    }
}

/// Kinds that own a pod template, and can therefore be restarted in place.
fn is_restartable(kind: &str) -> bool {
    matches!(kind, "Deployment" | "StatefulSet" | "DaemonSet")
}

pub async fn delete_pod(context_name: &str, namespace: &str, name: &str) -> Result<String, String> {
    require_write()?;
    let client = client_for_context(context_name).await?;
    let api: Api<Pod> = Api::namespaced(client, namespace);
    api.delete(name, &DeleteParams::default())
        .await
        .map_err(|e| format!("Failed to delete pod '{name}': {e}"))?;
    // Deletion is a request, not an outcome: the pod enters Terminating and
    // leaves when its grace period expires, so don't claim it is gone.
    Ok(format!("Deleting pod {namespace}/{name}"))
}

/// A rollout restart, by the same mechanism `kubectl rollout restart` uses:
/// stamping the pod template with a timestamp annotation, which changes the
/// template hash and makes the controller replace pods through its normal
/// rollout strategy. There is no restart verb in the API.
pub async fn restart_workload(context_name: &str, kind: &str, namespace: &str, name: &str) -> Result<String, String> {
    require_write()?;
    if !is_restartable(kind) {
        return Err(format!("{kind} has no pod template to restart."));
    }
    let client = client_for_context(context_name).await?;
    let patch = serde_json::json!({
        "spec": { "template": { "metadata": { "annotations": {
            "kubectl.kubernetes.io/restartedAt": Utc::now().to_rfc3339()
        }}}}
    });
    let merge = Patch::Merge(&patch);

    match kind {
        "Deployment" => {
            let api: Api<Deployment> = Api::namespaced(client, namespace);
            api.patch(name, &PatchParams::default(), &merge).await.map(|_| ()).map_err(|e| e.to_string())
        }
        "StatefulSet" => {
            let api: Api<StatefulSet> = Api::namespaced(client, namespace);
            api.patch(name, &PatchParams::default(), &merge).await.map(|_| ()).map_err(|e| e.to_string())
        }
        _ => {
            let api: Api<DaemonSet> = Api::namespaced(client, namespace);
            api.patch(name, &PatchParams::default(), &merge).await.map(|_| ()).map_err(|e| e.to_string())
        }
    }
    .map_err(|e| format!("Failed to restart {kind} '{name}': {e}"))?;
    Ok(format!("Restarting {kind} {namespace}/{name}"))
}

/// Kinds with a `/scale` subresource. A DaemonSet runs one pod per eligible
/// node, so its replica count isn't ours to set.
fn is_scalable(kind: &str) -> bool {
    matches!(kind, "Deployment" | "StatefulSet")
}

pub async fn scale_workload(
    context_name: &str,
    kind: &str,
    namespace: &str,
    name: &str,
    replicas: i32,
) -> Result<String, String> {
    require_write()?;
    if !is_scalable(kind) {
        return Err(format!("{kind} cannot be scaled — its replica count is decided by the nodes it runs on."));
    }
    if replicas < 0 {
        return Err("Replica count cannot be negative.".to_string());
    }
    let client = client_for_context(context_name).await?;
    let patch = Patch::Merge(serde_json::json!({ "spec": { "replicas": replicas } }));
    let pp = PatchParams::default();

    match kind {
        "Deployment" => {
            let api: Api<Deployment> = Api::namespaced(client, namespace);
            api.patch_scale(name, &pp, &patch).await.map(|_| ()).map_err(|e| e.to_string())
        }
        _ => {
            let api: Api<StatefulSet> = Api::namespaced(client, namespace);
            api.patch_scale(name, &pp, &patch).await.map(|_| ()).map_err(|e| e.to_string())
        }
    }
    .map_err(|e| format!("Failed to scale {kind} '{name}': {e}"))?;
    Ok(format!("Scaled {kind} {namespace}/{name} to {replicas}"))
}

/// Cordon (`schedulable = false`) or uncordon. Cordoning only stops *new* pods
/// landing on the node; what is already running stays put until a drain.
pub async fn set_node_schedulable(context_name: &str, name: &str, schedulable: bool) -> Result<String, String> {
    require_write()?;
    let client = client_for_context(context_name).await?;
    cordon(&client, name, !schedulable).await?;
    Ok(if schedulable {
        format!("Uncordoned node {name}")
    } else {
        format!("Cordoned node {name} — running pods are untouched")
    })
}

async fn cordon(client: &Client, name: &str, unschedulable: bool) -> Result<(), String> {
    let api: Api<Node> = Api::all(client.clone());
    let patch = Patch::Merge(serde_json::json!({ "spec": { "unschedulable": unschedulable } }));
    api.patch(name, &PatchParams::default(), &patch)
        .await
        .map_err(|e| format!("Failed to {} node '{name}': {e}", if unschedulable { "cordon" } else { "uncordon" }))?;
    Ok(())
}

/// Why a pod on a draining node was left alone.
fn drain_skip_reason(pod: &Pod) -> Option<&'static str> {
    let meta = &pod.metadata;

    if meta.annotations.as_ref().is_some_and(|a| a.contains_key("kubernetes.io/config.mirror")) {
        return Some("mirror pod — managed by the kubelet, not the API server");
    }

    let owners = meta.owner_references.as_deref().unwrap_or_default();
    if owners.iter().any(|o| o.kind == "DaemonSet") {
        return Some("DaemonSet pod — would be recreated on this node immediately");
    }
    // kubectl refuses these without --force, and for good reason: nothing owns
    // them, so evicting one destroys it for good rather than moving it.
    if owners.is_empty() {
        return Some("not managed by a controller — evicting it would not recreate it elsewhere");
    }

    let phase = pod.status.as_ref().and_then(|s| s.phase.as_deref());
    if matches!(phase, Some("Succeeded") | Some("Failed")) {
        return Some("already terminated");
    }
    None
}

/// Cordon a node, then ask the API server to evict everything eligible on it.
///
/// Deliberately narrower than `kubectl drain` in one respect: it issues the
/// evictions and reports what the API server said, rather than blocking until
/// every pod has actually gone. A drain can take many minutes — long enough
/// that a UI waiting on it looks hung — and the eviction call is where the
/// interesting answer lives anyway, since that is what a PodDisruptionBudget
/// refuses. Watch the Pods tab to see them leave.
pub async fn drain_node(context_name: &str, name: &str) -> Result<DrainReport, String> {
    require_write()?;
    let client = client_for_context(context_name).await?;

    cordon(&client, name, true).await?;

    let api: Api<Pod> = Api::all(client.clone());
    let pods = api
        .list(&kube::api::ListParams::default().fields(&format!("spec.nodeName={name}")))
        .await
        .map_err(|e| format!("Failed to list pods on node '{name}': {e}"))?;

    let mut evicting = Vec::new();
    let mut skipped = Vec::new();
    let mut failed = Vec::new();

    for pod in pods.items {
        let pod_name = pod.metadata.name.clone().unwrap_or_default();
        let ns = pod.metadata.namespace.clone().unwrap_or_default();
        let label = format!("{ns}/{pod_name}");

        if let Some(reason) = drain_skip_reason(&pod) {
            skipped.push(format!("{label} — {reason}"));
            continue;
        }

        let ns_api: Api<Pod> = Api::namespaced(client.clone(), &ns);
        match ns_api.evict(&pod_name, &EvictParams::default()).await {
            Ok(_) => evicting.push(label),
            // A PodDisruptionBudget refusing an eviction arrives as 429, and is
            // the single most useful thing a drain can tell you — surface the
            // server's own wording rather than flattening it to "failed".
            Err(e) => failed.push(format!("{label} — {e}")),
        }
    }

    Ok(DrainReport { node: name.to_string(), cordoned: true, evicting, skipped, failed })
}

// ---------------------------------------------------------------------------
// Editing a resource
// ---------------------------------------------------------------------------

/// Fields the server owns. Sending them back is either ignored or rejected,
/// and `creationTimestamp: null` — what serde emits for an absent one — is a
/// real rejection rather than a no-op.
///
/// `resourceVersion` is deliberately *not* here: keeping it is what makes this
/// an optimistic-concurrency check. If the object changed between the panel
/// reading it and the reader saving, the server answers 409 rather than
/// quietly discarding whatever the other writer did.
fn strip_server_owned(obj: &mut DynamicObject) {
    obj.metadata.managed_fields = None;
    obj.metadata.uid = None;
    obj.metadata.creation_timestamp = None;
    obj.metadata.generation = None;
    obj.metadata.deletion_timestamp = None;
    if let Some(map) = obj.data.as_object_mut() {
        // A subresource: a replace ignores it, and a CRD without a status
        // subresource would take it verbatim, which is not what an editor
        // means by "save my spec".
        map.remove("status");
    }
}

/// Saves an edited manifest.
///
/// A replace (`PUT`) rather than a server-side apply, which is the choice
/// worth explaining. Apply carries field ownership: this app would become a
/// new field manager, and every field Helm or ArgoCD already owns would come
/// back as a conflict — on the very objects most worth editing. Replace has no
/// ownership semantics. It saves exactly what was typed, which is what an
/// editor means, and leaves the question of whether GitOps will revert it
/// where it belongs: with the reader, who can see the tracking annotations
/// right there in the YAML.
///
/// The identity arguments are the panel's, not the manifest's. Editing the
/// `name` or `kind` in the text would otherwise retarget the write at a
/// different object entirely — creating one, or overwriting an unrelated one —
/// from a dialog that said it was editing this one.
pub async fn apply_manifest(
    context_name: &str,
    expect_api_version: &str,
    expect_kind: &str,
    expect_namespace: &str,
    expect_name: &str,
    yaml: &str,
) -> Result<String, String> {
    require_write()?;

    let mut obj: DynamicObject =
        serde_yaml::from_str(yaml).map_err(|e| format!("That isn't valid YAML: {e}"))?;

    let types = obj
        .types
        .clone()
        .ok_or_else(|| "The manifest needs both apiVersion and kind.".to_string())?;
    let gvk = GroupVersionKind::try_from(&types).map_err(|e| format!("Unrecognised apiVersion/kind: {e}"))?;

    let name = obj.metadata.name.clone().unwrap_or_default();
    let namespace = obj.metadata.namespace.clone().unwrap_or_default();
    if types.api_version != expect_api_version
        || gvk.kind != expect_kind
        || name != expect_name
        || namespace != expect_namespace
    {
        return Err(format!(
            "This editor is open on {expect_api_version} {expect_kind} {}, but the manifest describes {} {} {}. Change those back, or open the other object to edit it.",
            describe(expect_namespace, expect_name),
            types.api_version,
            gvk.kind,
            describe(&namespace, &name)
        ));
    }

    refuse_redacted_kind(&gvk)?;

    let client = client_for_context(context_name).await?;
    // Asked rather than guessed: the plural is not derivable from the kind for
    // every resource, and this has to work for CRDs the app has never seen.
    let (ar, caps): (_, ApiCapabilities) = kube::discovery::oneshot::pinned_kind(&client, &gvk)
        .await
        .map_err(|e| format!("The cluster doesn't recognise {}: {e}", gvk.kind))?;

    strip_server_owned(&mut obj);

    let api: Api<DynamicObject> = match caps.scope {
        Scope::Namespaced => Api::namespaced_with(client, expect_namespace, &ar),
        Scope::Cluster => Api::all_with(client, &ar),
    };

    api.replace(expect_name, &PostParams::default(), &obj).await.map_err(|e| describe_apply_error(&gvk.kind, e))?;

    Ok(format!("Saved {} {}", gvk.kind, describe(expect_namespace, expect_name)))
}

fn describe(namespace: &str, name: &str) -> String {
    if namespace.is_empty() {
        name.to_string()
    } else {
        format!("{namespace}/{name}")
    }
}

/// The API server's own words, with the two cases worth naming spelled out —
/// both arrive as a status code that says nothing on its own.
fn describe_apply_error(kind: &str, e: kube::Error) -> String {
    if let kube::Error::Api(resp) = &e {
        return match resp.code {
            409 => format!(
                "This {kind} changed in the cluster while you were editing it. Close and reopen the panel to pick up the current version, then redo your change. ({})",
                resp.message
            ),
            422 => format!("The cluster rejected this {kind}: {}", resp.message),
            403 => format!("Not allowed to update this {kind}: {}", resp.message),
            _ => format!("Failed to save the {kind}: {}", resp.message),
        };
    }
    format!("Failed to save the {kind}: {e}")
}

/// Kinds this app only ever shows redacted, and so must never write back.
///
/// The Secret panel's YAML has every value replaced by its size. The editor
/// does not offer to edit it, but this is the line that holds if that ever
/// changes: saving that text would overwrite every value in the Secret with
/// its placeholder, and there is no undo.
fn refuse_redacted_kind(gvk: &GroupVersionKind) -> Result<(), String> {
    if gvk.group.is_empty() && gvk.kind == "Secret" {
        return Err("Secrets can't be saved as YAML here: this app only shows them with their values redacted, so saving would overwrite every value. Change a key in the Secret panel's Keys view instead.".to_string());
    }
    Ok(())
}

const SECRET_CHANGED: &str = "This Secret changed in the cluster since it was read here. Reopen the key, or the panel, to pick up the current version, then redo your change.";

/// What a write to one key of a Secret does.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum SecretKeyChange<'a> {
    /// A key the Secret does not have yet.
    Add(&'a [u8]),
    /// A key it has, given a new value.
    Replace(&'a [u8]),
    Remove,
}

/// The keys a Secret of each built-in type must hold: the API server refuses
/// one without them, and a pod mounting it would fail if it did not.
fn required_secret_keys(secret_type: &str) -> &'static [&'static str] {
    match secret_type {
        "kubernetes.io/tls" => &["tls.crt", "tls.key"],
        "kubernetes.io/dockerconfigjson" => &[".dockerconfigjson"],
        "kubernetes.io/dockercfg" => &[".dockercfg"],
        "kubernetes.io/ssh-auth" => &["ssh-privatekey"],
        _ => &[],
    }
}

/// A value as the editor sends it: text as its UTF-8 bytes, or base64 for a
/// binary value, which text cannot carry.
pub fn decode_secret_value(value: &str, base64: bool) -> Result<Vec<u8>, String> {
    use base64::Engine;
    if !base64 {
        return Ok(value.as_bytes().to_vec());
    }
    let compact: String = value.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD.decode(compact).map_err(|e| format!("That isn't valid base64: {e}"))
}

/// The merge patch for one key, after refusing what would go wrong.
///
/// The patch names only that key, so the Secret's other values are never
/// read into the webview, and never written back. It carries the
/// resourceVersion the editor read the Secret at, which the API server holds
/// it to: a Secret changed since is refused rather than overwritten.
pub(crate) fn secret_key_patch(current: &Secret, key: &str, change: SecretKeyChange, resource_version: &str) -> Result<serde_json::Value, String> {
    use base64::Engine;
    let valid = !key.is_empty()
        && key.len() <= 253
        && key != "."
        && key != ".."
        && key.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    if !valid {
        return Err(format!("\"{key}\" can't be a Secret key: use letters, digits, '-', '_' and '.', at most 253 characters."));
    }
    if current.metadata.resource_version.as_deref() != Some(resource_version) {
        return Err(SECRET_CHANGED.to_string());
    }
    if current.immutable == Some(true) {
        return Err("This Secret is immutable: its keys can't be changed. Create a new Secret and point its consumers at it.".to_string());
    }
    let secret_type = current.type_.as_deref().unwrap_or("Opaque");
    if secret_type == "helm.sh/release.v1" {
        return Err("This Secret is a Helm release record. Changing it would corrupt the release; use helm instead.".to_string());
    }
    let has = current.data.as_ref().is_some_and(|d| d.contains_key(key));
    let value = match change {
        SecretKeyChange::Add(_) if has => return Err(format!("This Secret already has a key {key}. Edit that key instead.")),
        SecretKeyChange::Replace(_) | SecretKeyChange::Remove if !has => {
            return Err(format!("This Secret no longer has a key {key}: it changed since you opened it."))
        }
        SecretKeyChange::Remove if required_secret_keys(secret_type).contains(&key) => {
            return Err(format!("A {secret_type} Secret must have a key {key}, so it can't be removed."))
        }
        SecretKeyChange::Add(v) | SecretKeyChange::Replace(v) => serde_json::Value::String(base64::engine::general_purpose::STANDARD.encode(v)),
        SecretKeyChange::Remove => serde_json::Value::Null,
    };
    let mut data = serde_json::Map::new();
    data.insert(key.to_string(), value);
    Ok(serde_json::json!({ "metadata": { "resourceVersion": resource_version }, "data": data }))
}

/// Refuses a change to a Secret an ExternalSecret writes.
///
/// ESO puts its store's values back over any other change at the next
/// refresh, so the change would not last — and until then the Secret would
/// disagree with the store it mirrors. The value is changed in the store
/// instead. When the ExternalSecrets could not be listed it is refused too:
/// whether one writes it is not known.
fn refuse_external_secret_target(current: &Secret, targeting: Result<Vec<String>, String>) -> Result<(), String> {
    let targeting = targeting.map_err(|e| format!("Couldn't check whether an ExternalSecret writes this Secret, so it was not changed: {e}"))?;
    let writers = crate::external_secrets::external_secrets_writing(current, &targeting);
    if writers.is_empty() {
        return Ok(());
    }
    let (noun, verb) = if writers.len() == 1 { ("ExternalSecret", "writes") } else { ("ExternalSecrets", "write") };
    Err(format!(
        "{noun} {} {verb} this Secret from its store, so it can't be changed here: ESO would put the store's value back at its next refresh. Change the value in the store, then let the ExternalSecret sync.",
        writers.join(", ")
    ))
}

/// Adds, changes or removes one key of a Secret.
///
/// The only way this app writes a Secret, and narrower on purpose than the
/// YAML editor, which refuses them: see `secret_key_patch`, and
/// `refuse_external_secret_target`.
pub async fn set_secret_key(context_name: &str, namespace: &str, name: &str, key: &str, change: SecretKeyChange<'_>, resource_version: &str) -> Result<String, String> {
    require_write()?;
    let client = client_for_context(context_name).await?;
    let api: Api<Secret> = Api::namespaced(client.clone(), namespace);
    let (current, targeting) = tokio::join!(api.get(name), crate::external_secrets::external_secrets_targeting(&client, namespace, name));
    let current = current.map_err(|e| describe_secret_error(namespace, e))?;
    refuse_external_secret_target(&current, targeting)?;
    let patch = secret_key_patch(&current, key, change, resource_version)?;
    api.patch(name, &PatchParams::default(), &Patch::Merge(&patch)).await.map_err(|e| describe_secret_error(namespace, e))?;
    let what = match change {
        SecretKeyChange::Add(_) => format!("Added key {key} to"),
        SecretKeyChange::Replace(_) => format!("Saved key {key} of"),
        SecretKeyChange::Remove => format!("Removed key {key} from"),
    };
    Ok(format!("{what} Secret {}", describe(namespace, name)))
}

fn describe_secret_error(namespace: &str, e: kube::Error) -> String {
    if let kube::Error::Api(resp) = &e {
        return match resp.code {
            409 => format!("{SECRET_CHANGED} ({})", resp.message),
            422 => format!("The cluster rejected the change: {}", resp.message),
            403 => format!("Not allowed to change Secrets in {namespace}: this needs `get` and `patch` on `secrets`. ({})", resp.message),
            404 => "This Secret no longer exists.".to_string(),
            _ => format!("Failed to change the Secret: {}", resp.message),
        };
    }
    format!("Failed to change the Secret: {e}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::OwnerReference;

    #[test]
    fn a_secret_is_never_written_back() {
        assert!(refuse_redacted_kind(&GroupVersionKind::gvk("", "v1", "Secret")).is_err());
        // Only the core Secret: a CRD that happens to be called Secret is not
        // what this panel shows, and is not redacted.
        assert!(refuse_redacted_kind(&GroupVersionKind::gvk("example.io", "v1", "Secret")).is_ok());
        assert!(refuse_redacted_kind(&GroupVersionKind::gvk("", "v1", "ConfigMap")).is_ok());
    }

    fn secret(type_: &str, keys: &[&str], immutable: bool) -> Secret {
        Secret {
            metadata: k8s_openapi::apimachinery::pkg::apis::meta::v1::ObjectMeta {
                name: Some("s".into()),
                resource_version: Some("42".into()),
                ..Default::default()
            },
            type_: Some(type_.into()),
            immutable: Some(immutable),
            data: Some(keys.iter().map(|k| (k.to_string(), k8s_openapi::ByteString(b"old".to_vec()))).collect()),
            ..Default::default()
        }
    }

    #[test]
    fn a_secret_key_patch_names_only_that_key_at_the_version_read() {
        let s = secret("Opaque", &["password", "user"], false);
        let patch = secret_key_patch(&s, "password", SecretKeyChange::Replace(b"new"), "42").unwrap();
        assert_eq!(patch, serde_json::json!({ "metadata": { "resourceVersion": "42" }, "data": { "password": "bmV3" } }));
        let patch = secret_key_patch(&s, "user", SecretKeyChange::Remove, "42").unwrap();
        assert_eq!(patch["data"], serde_json::json!({ "user": null }), "null removes the key in a merge patch");
        assert!(secret_key_patch(&s, "token", SecretKeyChange::Add(b"t"), "42").is_ok());

        // Refused before anything is sent.
        assert!(secret_key_patch(&s, "password", SecretKeyChange::Replace(b"new"), "41").unwrap_err().contains("changed"));
        assert!(secret_key_patch(&s, "password", SecretKeyChange::Add(b"new"), "42").unwrap_err().contains("already has"));
        assert!(secret_key_patch(&s, "gone", SecretKeyChange::Replace(b"new"), "42").unwrap_err().contains("no longer has"));
        assert!(secret_key_patch(&s, "gone", SecretKeyChange::Remove, "42").is_err());
        for bad in ["", "a b", "a/b", "..", "é"] {
            assert!(secret_key_patch(&s, bad, SecretKeyChange::Add(b"v"), "42").is_err(), "{bad:?}");
        }
        assert!(secret_key_patch(&secret("Opaque", &["k"], true), "k", SecretKeyChange::Replace(b"v"), "42").unwrap_err().contains("immutable"));
        assert!(secret_key_patch(&secret("helm.sh/release.v1", &["release"], false), "release", SecretKeyChange::Replace(b"v"), "42").is_err());
        let tls = secret("kubernetes.io/tls", &["tls.crt", "tls.key", "ca.crt"], false);
        assert!(secret_key_patch(&tls, "tls.key", SecretKeyChange::Remove, "42").unwrap_err().contains("must have"));
        assert!(secret_key_patch(&tls, "ca.crt", SecretKeyChange::Remove, "42").is_ok());
        assert!(secret_key_patch(&tls, "tls.key", SecretKeyChange::Replace(b"k"), "42").is_ok());
    }

    #[test]
    fn a_secret_an_external_secret_writes_is_not_changed() {
        let plain = secret("Opaque", &["password"], false);
        assert!(refuse_external_secret_target(&plain, Ok(vec![])).is_ok());

        // Merge or Orphan: named as the target, not owning it.
        let err = refuse_external_secret_target(&plain, Ok(vec!["db".into()])).unwrap_err();
        assert!(err.starts_with("ExternalSecret db writes this Secret"), "{err}");

        // Owner, ESO's default — refused even before the list is consulted,
        // and named once when it is both.
        let mut owned = plain.clone();
        owned.metadata.owner_references = Some(vec![OwnerReference {
            api_version: "external-secrets.io/v1beta1".into(),
            kind: "ExternalSecret".into(),
            name: "db".into(),
            ..Default::default()
        }]);
        assert!(refuse_external_secret_target(&owned, Ok(vec![])).unwrap_err().contains("ExternalSecret db writes"));
        let err = refuse_external_secret_target(&owned, Ok(vec!["db".into(), "extra".into()])).unwrap_err();
        assert!(err.starts_with("ExternalSecrets db, extra write"), "{err}");

        // A kind of the same name from another group is not ESO.
        let mut other = plain.clone();
        other.metadata.owner_references = Some(vec![OwnerReference { api_version: "example.io/v1".into(), kind: "ExternalSecret".into(), name: "x".into(), ..Default::default() }]);
        assert!(refuse_external_secret_target(&other, Ok(vec![])).is_ok());

        // Not knowing is not leave to write.
        assert!(refuse_external_secret_target(&plain, Err("forbidden".into())).unwrap_err().contains("Couldn't check"));
    }

    #[test]
    fn a_secret_value_is_text_or_base64() {
        assert_eq!(decode_secret_value("p@ss\n", false).unwrap(), b"p@ss\n");
        assert_eq!(decode_secret_value("AP8Q\n", true).unwrap(), vec![0x00, 0xff, 0x10], "whitespace in pasted base64 is ignored");
        assert!(decode_secret_value("not base64!", true).is_err());
    }

    #[tokio::test]
    async fn a_secret_key_is_not_written_in_read_only_mode() {
        let _write_mode = write_mode_guard();
        set_write_enabled(false);
        let err = set_secret_key("ctx", "dev", "s", "k", SecretKeyChange::Replace(b"v"), "1").await.unwrap_err();
        assert!(err.contains("Read-only"), "{err}");
    }

    /// Sends the patches a key edit would to one Opaque Secret, as server-side
    /// dry runs, so nothing is stored: checks the API server takes their shape,
    /// removes a key on null, and holds them to the version read. Prints
    /// counts only.
    /// SECRET_EDIT_TEST_CONTEXT=<context> cargo test --lib
    /// mutate::tests::secret_key_patches_against_a_live_cluster -- --ignored --exact --nocapture
    #[tokio::test]
    #[ignore = "needs a reachable cluster; set SECRET_EDIT_TEST_CONTEXT to run"]
    async fn secret_key_patches_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("SECRET_EDIT_TEST_CONTEXT") else { return };
        let client = client_for_context(&ctx).await.unwrap();
        let all: Api<Secret> = Api::all(client.clone());
        let list = all.list(&kube::api::ListParams::default().fields("type=Opaque")).await.unwrap().items;
        let s = list
            .iter()
            .find(|s| s.metadata.namespace.as_deref() != Some("kube-system") && s.immutable != Some(true) && s.data.as_ref().is_some_and(|d| !d.is_empty()))
            .expect("an Opaque Secret with keys");
        let (namespace, name) = (s.metadata.namespace.clone().unwrap(), s.metadata.name.clone().unwrap());
        let rv = s.metadata.resource_version.clone().unwrap();
        let api: Api<Secret> = Api::namespaced(client, &namespace);
        let dry = PatchParams { dry_run: true, ..Default::default() };
        let first = s.data.as_ref().unwrap().keys().next().unwrap().clone();
        let probe = "fleet-dashboard-dry-run";

        let has = |s: &Secret, k: &str| s.data.as_ref().is_some_and(|d| d.contains_key(k));
        let added = api.patch(&name, &dry, &Patch::Merge(&secret_key_patch(s, probe, SecretKeyChange::Add(b"x"), &rv).unwrap())).await.expect("add");
        let replaced = api.patch(&name, &dry, &Patch::Merge(&secret_key_patch(s, &first, SecretKeyChange::Replace(b"x"), &rv).unwrap())).await.expect("replace");
        let removed = api.patch(&name, &dry, &Patch::Merge(&secret_key_patch(s, &first, SecretKeyChange::Remove, &rv).unwrap())).await.expect("remove");
        let mut stale = secret_key_patch(s, probe, SecretKeyChange::Add(b"x"), &rv).unwrap();
        stale["metadata"]["resourceVersion"] = serde_json::json!("1");
        let refused = matches!(api.patch(&name, &dry, &Patch::Merge(&stale)).await, Err(kube::Error::Api(ref r)) if r.code == 409);
        let others_kept = removed.data.as_ref().map_or(0, |d| d.len()) + 1 == s.data.as_ref().unwrap().len();
        let stored = api.get(&name).await.unwrap();
        println!(
            "added={} replaced={} removed={} others_kept={others_kept} stale_refused={refused} nothing_stored={}",
            has(&added, probe),
            replaced.data.as_ref().and_then(|d| d.get(&first)).is_some_and(|v| v.0 == b"x"),
            !has(&removed, &first),
            stored.metadata.resource_version.as_deref() == Some(rv.as_str()) && !has(&stored, probe),
        );
        assert!(has(&added, probe) && !has(&removed, &first) && others_kept && refused);
        assert!(stored.metadata.resource_version.as_deref() == Some(rv.as_str()) && !has(&stored, probe), "a dry run stored something");
    }

    /// Sends a key edit through `set_secret_key`, write mode on, for the
    /// target of every ExternalSecret and for as many Secrets no ExternalSecret
    /// writes. Each edit is held to resourceVersion "1", which no live Secret
    /// is at: whichever check stops it, nothing reaches the API server as a
    /// patch. The first must be refused for the ExternalSecret, the others get
    /// past that check and stop at the version. Prints counts only.
    /// EXTERNAL_SECRET_EDIT_TEST_CONTEXT=<context> cargo test --lib
    /// mutate::tests::external_secret_targets_are_refused_against_a_live_cluster -- --ignored --exact --nocapture
    #[tokio::test]
    #[ignore = "needs a reachable cluster with ESO; set EXTERNAL_SECRET_EDIT_TEST_CONTEXT to run"]
    async fn external_secret_targets_are_refused_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("EXTERNAL_SECRET_EDIT_TEST_CONTEXT") else { return };
        let _write_mode = write_mode_guard();
        let client = client_for_context(&ctx).await.unwrap();
        let externals = crate::external_secrets::get_external_secrets(&ctx).await.unwrap().external_secrets;
        let all: Api<Secret> = Api::all(client);
        let secrets = all.list(&kube::api::ListParams::default().fields("type=Opaque")).await.unwrap().items;
        let targets: std::collections::BTreeSet<(String, String)> = externals.iter().map(|e| (e.namespace.clone(), e.target_name.clone())).collect();
        let exists = |ns: &str, name: &str| secrets.iter().any(|s| s.metadata.namespace.as_deref() == Some(ns) && s.metadata.name.as_deref() == Some(name));
        let written: Vec<_> = targets.iter().filter(|(ns, name)| exists(ns, name)).take(10).collect();
        let free: Vec<(String, String)> = secrets
            .iter()
            .filter(|s| s.metadata.owner_references.is_none() && s.metadata.namespace.as_deref() != Some("kube-system"))
            .map(|s| (s.metadata.namespace.clone().unwrap(), s.metadata.name.clone().unwrap()))
            .filter(|t| !targets.contains(t))
            .take(written.len().max(3))
            .collect();

        set_write_enabled(true);
        let (mut refused, mut named_in_panel, mut passed, mut other) = (0, 0, 0, Vec::new());
        for (ns, name) in &written {
            let err = set_secret_key(&ctx, ns, name, "fleet-dashboard-probe", SecretKeyChange::Add(b"x"), "1").await.unwrap_err();
            refused += usize::from(err.contains("writes this Secret") || err.contains("write this Secret"));
            let o = crate::secrets::get_secret_detail(&ctx, ns, name).await.unwrap().overview;
            named_in_panel += usize::from(!o.external_secrets.is_empty() && o.external_secrets_error.is_none());
        }
        for (ns, name) in &free {
            match set_secret_key(&ctx, ns, name, "fleet-dashboard-probe", SecretKeyChange::Add(b"x"), "1").await {
                Err(e) if e.starts_with(SECRET_CHANGED) => passed += 1,
                Err(e) => other.push(e.chars().take(80).collect::<String>()),
                Ok(_) => panic!("a write was made"),
            }
        }
        set_write_enabled(false);
        println!(
            "external_secrets={} targets_present={} refused={refused} named_in_panel={named_in_panel} free={} passed_to_version_check={passed} other_errors={}",
            externals.len(),
            written.len(),
            free.len(),
            other.len()
        );
        assert!(!written.is_empty(), "no ExternalSecret target to probe");
        assert_eq!((refused, named_in_panel), (written.len(), written.len()));
        assert_eq!(passed, free.len(), "{other:?}");
    }

    fn pod_with(owner: Option<&str>, phase: Option<&str>, mirror: bool) -> Pod {
        let mut pod = Pod::default();
        pod.metadata.name = Some("p".into());
        if let Some(kind) = owner {
            pod.metadata.owner_references = Some(vec![OwnerReference {
                kind: kind.to_string(),
                name: "owner".into(),
                ..Default::default()
            }]);
        }
        if mirror {
            pod.metadata.annotations =
                Some([("kubernetes.io/config.mirror".to_string(), "x".to_string())].into_iter().collect());
        }
        if let Some(p) = phase {
            pod.status = Some(k8s_openapi::api::core::v1::PodStatus { phase: Some(p.into()), ..Default::default() });
        }
        pod
    }

    /// The skip rules are the whole safety story of a drain: evicting the wrong
    /// pod either destroys it outright or churns it for nothing.
    #[test]
    fn drain_skips_exactly_the_pods_kubectl_would() {
        assert!(drain_skip_reason(&pod_with(Some("ReplicaSet"), Some("Running"), false)).is_none());

        assert!(drain_skip_reason(&pod_with(Some("DaemonSet"), Some("Running"), false))
            .is_some_and(|r| r.contains("DaemonSet")));
        assert!(drain_skip_reason(&pod_with(None, Some("Running"), false))
            .is_some_and(|r| r.contains("not managed")));
        assert!(drain_skip_reason(&pod_with(Some("ReplicaSet"), Some("Running"), true))
            .is_some_and(|r| r.contains("mirror")));
        assert!(drain_skip_reason(&pod_with(Some("ReplicaSet"), Some("Succeeded"), false))
            .is_some_and(|r| r.contains("terminated")));
        assert!(drain_skip_reason(&pod_with(Some("ReplicaSet"), Some("Failed"), false)).is_some());
    }

    #[test]
    fn only_pod_templated_kinds_restart_and_only_scalable_kinds_scale() {
        for kind in ["Deployment", "StatefulSet", "DaemonSet"] {
            assert!(is_restartable(kind), "{kind} owns a pod template");
        }
        assert!(!is_restartable("Job"));

        assert!(is_scalable("Deployment"));
        assert!(is_scalable("StatefulSet"));
        // One pod per eligible node — the replica count isn't ours to set.
        assert!(!is_scalable("DaemonSet"));
    }

    /// Serialises every test that flips write mode.
    ///
    /// `WRITE_ENABLED` is one process-global `AtomicBool` and cargo runs these
    /// tests on parallel threads, so without this a test that sets it `false`
    /// can have it set `true` underneath it by a neighbour before its own
    /// assertion runs. Not hypothetical: that is what took
    /// `editing_is_refused_while_read_only` straight past the write gate and
    /// into a kubeconfig read, which then failed on a CI runner with no
    /// `~/.kube/config` — a race that presented as a missing file. Measured at
    /// 29 failures in 40 runs of this module before the lock, 0 after.
    ///
    /// Poison-tolerant deliberately: one failing test should report its own
    /// assertion, not turn every other test here into a panic about a poisoned
    /// mutex and hide the one that actually broke. Same idea as `ENV_LOCK` in
    /// kubeconfig.rs, which serialises `KUBECONFIG` for the same reason.
    static WRITE_MODE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn write_mode_guard() -> std::sync::MutexGuard<'static, ()> {
        WRITE_MODE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// The identity check is what keeps an edit an edit. Without it, changing
    /// `name` in the text turns "save this Deployment" into "write a different
    /// one", from a dialog that said otherwise.
    #[tokio::test]
    async fn an_edit_cannot_retarget_another_object() {
        let _write_mode = write_mode_guard();
        set_write_enabled(true);
        let yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: other\n  namespace: dev\n";
        let err = apply_manifest("ctx", "apps/v1", "Deployment", "dev", "mine", yaml).await.unwrap_err();
        assert!(err.contains("dev/mine") && err.contains("dev/other"), "{err}");

        // Same for the kind, and for the namespace.
        let yaml = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: mine\n  namespace: dev\n";
        assert!(apply_manifest("ctx", "apps/v1", "Deployment", "dev", "mine", yaml).await.is_err());
        let yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: mine\n  namespace: prod\n";
        assert!(apply_manifest("ctx", "apps/v1", "Deployment", "dev", "mine", yaml).await.is_err());

        set_write_enabled(false);
    }


    /// A kind is unique only within its group: two CRDs can both call
    /// themselves `Application`. Pinning the kind alone would let an edited
    /// apiVersion send the write at whichever one shares the name.
    #[tokio::test]
    async fn an_edit_cannot_hop_api_groups_under_the_same_kind() {
        let _write_mode = write_mode_guard();
        set_write_enabled(true);
        let yaml = "apiVersion: example.com/v1\nkind: Application\nmetadata:\n  name: mine\n  namespace: dev\n";
        let err = apply_manifest("ctx", "argoproj.io/v1alpha1", "Application", "dev", "mine", yaml).await.unwrap_err();
        assert!(err.contains("argoproj.io/v1alpha1") && err.contains("example.com/v1"), "{err}");

        // A version change within one group counts too — v1beta1 and v1 of a
        // CRD can be backed by different schemas.
        let yaml = "apiVersion: karpenter.sh/v1beta1\nkind: NodePool\nmetadata:\n  name: infra\n";
        assert!(apply_manifest("ctx", "karpenter.sh/v1", "NodePool", "", "infra", yaml).await.is_err());

        set_write_enabled(false);
    }

    /// These messages are built from continued string literals, where a lost
    /// `\`-escape turns the indentation into a run of real spaces that is
    /// invisible in the source. Asserted rather than eyeballed.
    #[tokio::test]
    async fn error_messages_carry_no_accidental_whitespace() {
        let _write_mode = write_mode_guard();
        set_write_enabled(true);
        let yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: other\n  namespace: dev\n";
        let err = apply_manifest("ctx", "apps/v1", "Deployment", "dev", "mine", yaml).await.unwrap_err();
        assert!(!err.contains("  "), "double space in: {err}");
        set_write_enabled(false);
    }

    /// Every check above sits behind the guard, or the editor becomes a way
    /// around read-only mode.
    #[tokio::test]
    async fn editing_is_refused_while_read_only() {
        let _write_mode = write_mode_guard();
        set_write_enabled(false);
        let yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: mine\n  namespace: dev\n";
        let err = apply_manifest("ctx", "apps/v1", "Deployment", "dev", "mine", yaml).await.unwrap_err();
        assert!(err.contains("Read-only"), "{err}");
    }

    #[test]
    fn strip_removes_what_the_server_owns_and_keeps_the_concurrency_token() {
        let mut obj: DynamicObject = serde_yaml::from_str(
            "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: c\n  uid: abc\n  generation: 4\n  resourceVersion: '77'\nstatus:\n  phase: Bound\ndata:\n  k: v\n",
        )
        .unwrap();
        strip_server_owned(&mut obj);

        assert!(obj.metadata.uid.is_none());
        assert!(obj.metadata.generation.is_none());
        assert!(obj.data.get("status").is_none(), "status is a subresource, not ours to send");
        assert!(obj.data.get("data").is_some(), "the actual content must survive");
        // The whole point: this is what turns a save into an optimistic check.
        assert_eq!(obj.metadata.resource_version.as_deref(), Some("77"));
    }

    /// The gate is the feature. If this ever defaults open, every other
    /// safeguard in the app is decoration.
    #[test]
    fn writes_are_refused_until_the_switch_is_on() {
        let _write_mode = write_mode_guard();
        set_write_enabled(false);
        assert!(!write_enabled());
        assert!(require_write().is_err());

        set_write_enabled(true);
        assert!(require_write().is_ok());

        set_write_enabled(false);
        assert!(require_write().is_err(), "must latch back off");
    }
}
