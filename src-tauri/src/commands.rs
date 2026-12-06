use crate::models::*;
use crate::{ai, claude, external_secrets, gateway_api, helm, k8s, kubeconfig, metrics_backend, mutate, resources, retry, secrets};
use std::future::Future;
use std::time::Duration;

/// Ceiling on any single cluster operation, enforced here rather than relying
/// on transport timeouts alone.
///
/// The failure mode this exists for: a private-link AKS cluster reached from
/// outside its VNet completes the TCP handshake (the private endpoint's NIC
/// answers) but never returns a response. Without a deadline the tab sits on
/// "Loading…" indefinitely with no error to explain why, and each stalled
/// request pins its connection — and descriptors — until the read timeout
/// elapses. Cancelling the future here drops the connection and frees them.
///
/// Set to `kubeconfig::SLOW_CLUSTER_TIMEOUT` — the same constant
/// `READ_TIMEOUT`/`WRITE_TIMEOUT` use — rather than an independent literal.
/// This used to be its own 60s value, tighter than what the transport layer
/// itself was already configured to allow, so this deadline (not the HTTP
/// client) was the thing declaring a live cluster "unreachable". Sharing the
/// constant makes that drift impossible instead of relying on a comment to
/// keep two numbers in sync by hand.
///
/// Measured directly against a real private-link cluster under degraded
/// (but not dead) network conditions: DNS/connect/TLS together took under
/// 20s, but transferring the node list alone (a few MB — ordinary for ~130
/// nodes, not bloated) took over 90s and was still incomplete, implying well
/// under 50 KB/s effective throughput on that path at the time. A cluster in
/// that state is genuinely reachable and will finish given enough time; 60s
/// was failing it before it could.
const OPERATION_TIMEOUT: Duration = kubeconfig::SLOW_CLUSTER_TIMEOUT;

async fn with_deadline<T>(
    context_name: &str,
    operation: impl Future<Output = Result<T, String>>,
) -> Result<T, String> {
    match tokio::time::timeout(OPERATION_TIMEOUT, operation).await {
        Ok(result) => result,
        Err(_) => Err(format!(
            "Timed out after {}s talking to '{context_name}'. If this is a private cluster, \
             check that you're connected to the VPN and that this machine is allowed to reach \
             the cluster's private endpoint.",
            OPERATION_TIMEOUT.as_secs()
        )),
    }
}

/// Wraps `with_deadline`, re-running `operation` a couple of times if it
/// fails with what looks like a transient network error (see
/// `retry::retry_transient` for the classification and backoff). Safe to
/// layer over every *read* in this file — and only those; the write commands
/// use `with_deadline` directly. Each read is a GET/LIST
/// (or, for the log-follow streams, has its own independent per-line error
/// handling), so re-issuing a request after a blip can't cause any
/// duplicated side effect.
async fn with_retry<T, F, Fut>(context_name: &str, mut operation: F) -> Result<T, String>
where
    F: FnMut() -> Fut,
    Fut: Future<Output = Result<T, String>>,
{
    retry::retry_transient(|| with_deadline(context_name, operation())).await
}

// ---------------------------------------------------------------------------
// Write mode, and the operations it gates
//
// The switch is mirrored in the backend rather than kept in the frontend
// alone: see `mutate::require_write`.
//
// These take `with_deadline` but not `with_retry`, and the two halves have
// different reasons. No retry: re-issuing a read costs a round trip, but
// re-issuing a write risks doing it twice. Still a deadline: a private-link
// cluster that accepts the connection and never answers would otherwise leave
// the confirmation dialog on "Working…" with nothing to cancel it.
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn get_write_enabled() -> bool {
    mutate::write_enabled()
}

#[tauri::command]
pub fn set_write_enabled(enabled: bool) -> bool {
    mutate::set_write_enabled(enabled);
    mutate::write_enabled()
}

#[tauri::command]
pub async fn delete_pod(context_name: String, namespace: String, name: String) -> Result<String, String> {
    with_deadline(&context_name, mutate::delete_pod(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn restart_workload(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<String, String> {
    with_deadline(&context_name, mutate::restart_workload(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn scale_workload(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
    replicas: i32,
) -> Result<String, String> {
    with_deadline(&context_name, mutate::scale_workload(&context_name, &kind, &namespace, &name, replicas)).await
}

#[tauri::command]
pub async fn set_node_schedulable(context_name: String, name: String, schedulable: bool) -> Result<String, String> {
    with_deadline(&context_name, mutate::set_node_schedulable(&context_name, &name, schedulable)).await
}

#[tauri::command]
pub async fn apply_manifest(
    context_name: String,
    api_version: String,
    kind: String,
    namespace: String,
    name: String,
    yaml: String,
) -> Result<String, String> {
    with_deadline(
        &context_name,
        mutate::apply_manifest(&context_name, &api_version, &kind, &namespace, &name, &yaml),
    )
    .await
}

/// Adds a key to a Secret (`add`), or gives one it has a new value. The value
/// is text, or base64 for a binary one.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn set_secret_key(
    context_name: String,
    namespace: String,
    name: String,
    key: String,
    value: String,
    base64: bool,
    add: bool,
    resource_version: String,
) -> Result<String, String> {
    let bytes = mutate::decode_secret_value(&value, base64)?;
    let change = if add { mutate::SecretKeyChange::Add(&bytes) } else { mutate::SecretKeyChange::Replace(&bytes) };
    with_deadline(&context_name, mutate::set_secret_key(&context_name, &namespace, &name, &key, change, &resource_version)).await
}

#[tauri::command]
pub async fn remove_secret_key(context_name: String, namespace: String, name: String, key: String, resource_version: String) -> Result<String, String> {
    with_deadline(&context_name, mutate::set_secret_key(&context_name, &namespace, &name, &key, mutate::SecretKeyChange::Remove, &resource_version)).await
}

#[tauri::command]
pub async fn drain_node(context_name: String, name: String) -> Result<DrainReport, String> {
    with_deadline(&context_name, mutate::drain_node(&context_name, &name)).await
}

#[tauri::command]
pub fn list_clusters() -> Result<Vec<ClusterEntry>, String> {
    kubeconfig::list_contexts()
}

#[tauri::command]
pub async fn get_cluster_overview(context_name: String) -> Result<ClusterOverview, String> {
    // The overview backs the sidebar's per-cluster health dot, so failures are
    // reported in-band as `reachable: false` rather than as a command error —
    // including a timeout, which is the shape an unreachable private cluster
    // takes. That way such a cluster settles on "unreachable" with a reason
    // instead of being stuck on "checking…".
    match with_retry(&context_name, || k8s::get_overview(&context_name)).await {
        Ok(overview) => Ok(overview),
        Err(error) => Ok(ClusterOverview {
            context_name,
            reachable: false,
            error: Some(error),
            ..Default::default()
        }),
    }
}

#[tauri::command]
pub async fn get_nodes(context_name: String) -> Result<Vec<NodeInfo>, String> {
    with_retry(&context_name, || k8s::get_nodes(&context_name)).await
}

#[tauri::command]
pub async fn get_node_manifest(context_name: String, node_name: String) -> Result<NodeManifest, String> {
    with_retry(&context_name, || k8s::get_node_manifest(&context_name, &node_name)).await
}

#[tauri::command]
pub async fn get_node_events(context_name: String, node_name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_node_events(&context_name, &node_name)).await
}

#[tauri::command]
pub async fn get_pods(context_name: String, namespace: Option<String>) -> Result<Vec<PodInfo>, String> {
    with_retry(&context_name, || k8s::get_pods(&context_name, namespace.clone())).await
}

#[tauri::command]
pub async fn stream_pods(
    context_name: String,
    namespace: Option<String>,
    on_page: tauri::ipc::Channel<Vec<PodInfo>>,
) -> Result<Vec<PodInfo>, String> {
    // Not wrapped in with_retry, same reasoning as the log streams below: a
    // retry that re-runs the whole operation from scratch would re-send
    // pages the frontend already appended, double-counting pods rather than
    // recovering cleanly.
    with_deadline(&context_name, k8s::stream_pods(&context_name, namespace, on_page)).await
}

#[tauri::command]
pub async fn get_workloads(context_name: String) -> Result<Vec<WorkloadInfo>, String> {
    with_retry(&context_name, || k8s::get_workloads(&context_name)).await
}

#[tauri::command]
pub async fn get_workload_manifest(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<WorkloadManifest, String> {
    with_retry(&context_name, || {
        k8s::get_workload_manifest(&context_name, &kind, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn get_workload_events(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || {
        k8s::get_workload_events(&context_name, &kind, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn get_workload_revisions(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<Vec<WorkloadRevisionInfo>, String> {
    with_retry(&context_name, || {
        k8s::get_workload_revisions(&context_name, &kind, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn get_events(context_name: String, warnings_only: bool) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_events(&context_name, warnings_only)).await
}

#[tauri::command]
pub async fn get_resource_usage(context_name: String) -> Result<ResourceUsageSummary, String> {
    with_retry(&context_name, || k8s::get_resource_usage(&context_name)).await
}

#[tauri::command]
pub async fn get_metrics_over_time(
    context_name: String,
    range_minutes: i64,
    override_backend: Option<MetricsBackendInfo>,
) -> Result<MetricsOverTimeResult, String> {
    with_retry(&context_name, || {
        metrics_backend::get_metrics_over_time(&context_name, range_minutes, override_backend.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_pod_manifest(
    context_name: String,
    namespace: String,
    pod_name: String,
) -> Result<PodManifest, String> {
    with_retry(&context_name, || {
        k8s::get_pod_manifest(&context_name, &namespace, &pod_name)
    })
    .await
}

#[tauri::command]
pub async fn get_pod_events(
    context_name: String,
    namespace: String,
    pod_name: String,
) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || {
        k8s::get_pod_events(&context_name, &namespace, &pod_name)
    })
    .await
}

#[tauri::command]
pub async fn get_pod_logs(
    context_name: String,
    namespace: String,
    pod_name: String,
    container: String,
    tail: bool,
    lines: i64,
) -> Result<String, String> {
    with_retry(&context_name, || {
        k8s::get_pod_logs(&context_name, &namespace, &pod_name, &container, tail, lines)
    })
    .await
}

#[tauri::command]
pub async fn start_pod_log_stream(
    context_name: String,
    namespace: String,
    pod_name: String,
    container: String,
    on_line: tauri::ipc::Channel<String>,
) -> Result<u64, String> {
    with_deadline(
        &context_name,
        k8s::start_pod_log_stream(&context_name, &namespace, &pod_name, &container, on_line),
    )
    .await
}

#[tauri::command]
pub fn stop_pod_log_stream(stream_id: u64) {
    k8s::stop_pod_log_stream(stream_id);
}

#[tauri::command]
pub async fn get_workload_logs(
    context_name: String,
    namespace: String,
    pod_names: Vec<String>,
    container: String,
    tail: bool,
    lines: i64,
) -> Result<String, String> {
    with_retry(&context_name, || {
        k8s::get_workload_logs(&context_name, &namespace, &pod_names, &container, tail, lines)
    })
    .await
}

#[tauri::command]
pub async fn start_workload_log_stream(
    context_name: String,
    namespace: String,
    pod_names: Vec<String>,
    container: String,
    on_line: tauri::ipc::Channel<String>,
) -> Result<u64, String> {
    with_deadline(
        &context_name,
        k8s::start_workload_log_stream(&context_name, &namespace, &pod_names, &container, on_line),
    )
    .await
}

#[tauri::command]
pub async fn get_pod_metrics_over_time(
    context_name: String,
    namespace: String,
    pod_name: String,
    range_minutes: i64,
    override_backend: Option<MetricsBackendInfo>,
) -> Result<MetricsOverTimeResult, String> {
    with_retry(&context_name, || {
        metrics_backend::get_pod_metrics_over_time(&context_name, &namespace, &pod_name, range_minutes, override_backend.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_node_metrics_over_time(
    context_name: String,
    node_name: String,
    range_minutes: i64,
    override_backend: Option<MetricsBackendInfo>,
) -> Result<MetricsOverTimeResult, String> {
    with_retry(&context_name, || {
        metrics_backend::get_node_metrics_over_time(&context_name, &node_name, range_minutes, override_backend.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_workload_metrics_over_time(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
    range_minutes: i64,
    override_backend: Option<MetricsBackendInfo>,
) -> Result<MetricsOverTimeResult, String> {
    with_retry(&context_name, || {
        metrics_backend::get_workload_metrics_over_time(&context_name, &kind, &namespace, &name, range_minutes, override_backend.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_helm_releases(context_name: String) -> Result<Vec<HelmReleaseInfo>, String> {
    with_retry(&context_name, || helm::get_helm_releases(&context_name)).await
}

#[tauri::command]
pub async fn get_helm_release_detail(
    context_name: String,
    namespace: String,
    name: String,
    revision: i64,
) -> Result<HelmReleaseDetail, String> {
    with_retry(&context_name, || {
        helm::get_helm_release_detail(&context_name, &namespace, &name, revision)
    })
    .await
}

#[tauri::command]
pub async fn get_nap_node_pools(context_name: String) -> Result<NapResult, String> {
    with_retry(&context_name, || k8s::get_nap_node_pools(&context_name)).await
}

/// Every HorizontalPodAutoscaler in the cluster. No `installed` flag to carry,
/// unlike the KEDA and NAP reads below: `autoscaling/v2` ships with Kubernetes.
#[tauri::command]
pub async fn get_secrets(context_name: String) -> Result<Vec<SecretInfo>, String> {
    with_retry(&context_name, || secrets::get_secrets(&context_name)).await
}

#[tauri::command]
pub async fn get_secret_detail(context_name: String, namespace: String, name: String) -> Result<SecretDetail, String> {
    with_retry(&context_name, || secrets::get_secret_detail(&context_name, &namespace, &name)).await
}

/// The one command that returns a Secret value — a single key, on an explicit
/// Reveal. Retried like the rest: it is a read, and a transient failure here is
/// no more meaningful than anywhere else.
#[tauri::command]
pub async fn get_secret_value(context_name: String, namespace: String, name: String, key: String) -> Result<SecretValue, String> {
    with_retry(&context_name, || secrets::get_secret_value(&context_name, &namespace, &name, &key)).await
}

#[tauri::command]
pub async fn get_external_secrets(context_name: String) -> Result<ExternalSecretsResult, String> {
    with_retry(&context_name, || external_secrets::get_external_secrets(&context_name)).await
}

#[tauri::command]
pub async fn get_external_secret_detail(context_name: String, namespace: String, name: String) -> Result<ExternalSecretDetail, String> {
    with_retry(&context_name, || external_secrets::get_external_secret_detail(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_external_secret_events(context_name: String, namespace: String, name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || external_secrets::get_external_secret_events(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_hpas(context_name: String) -> Result<Vec<HpaInfo>, String> {
    with_retry(&context_name, || k8s::get_hpas(&context_name)).await
}

#[tauri::command]
pub async fn get_hpa_manifest(context_name: String, namespace: String, name: String) -> Result<HpaManifest, String> {
    with_retry(&context_name, || k8s::get_hpa_manifest(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_hpa_events(context_name: String, namespace: String, name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_hpa_events(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_keda_scaled_objects(context_name: String) -> Result<KedaResult, String> {
    with_retry(&context_name, || k8s::get_keda_scaled_objects(&context_name)).await
}

#[tauri::command]
pub async fn get_keda_manifest(
    context_name: String,
    namespace: String,
    kind: String,
    name: String,
) -> Result<KedaManifest, String> {
    with_retry(&context_name, || k8s::get_keda_manifest(&context_name, &namespace, &kind, &name)).await
}

#[tauri::command]
pub async fn get_keda_events(
    context_name: String,
    namespace: String,
    kind: String,
    name: String,
) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_keda_events(&context_name, &namespace, &kind, &name)).await
}

#[tauri::command]
pub async fn get_nap_node_pool_manifest(context_name: String, name: String) -> Result<NapNodePoolManifest, String> {
    with_retry(&context_name, || k8s::get_nap_node_pool_manifest(&context_name, &name)).await
}

#[tauri::command]
pub async fn get_nap_node_pool_events(context_name: String, name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_nap_node_pool_events(&context_name, &name)).await
}

#[tauri::command]
pub async fn get_nap_node_pool_metrics_over_time(
    context_name: String,
    name: String,
    range_minutes: i64,
    override_backend: Option<MetricsBackendInfo>,
) -> Result<MetricsOverTimeResult, String> {
    with_retry(&context_name, || {
        metrics_backend::get_nap_node_pool_metrics_over_time(&context_name, &name, range_minutes, override_backend.clone())
    })
    .await
}

#[tauri::command]
pub async fn get_gitops_apps(context_name: String) -> Result<GitOpsResult, String> {
    with_retry(&context_name, || k8s::get_gitops_apps(&context_name)).await
}

#[tauri::command]
pub async fn get_gitops_manifest(context_name: String, namespace: String, name: String) -> Result<GitOpsAppManifest, String> {
    with_retry(&context_name, || k8s::get_gitops_manifest(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_gitops_events(context_name: String, namespace: String, name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_gitops_events(&context_name, &namespace, &name)).await
}

/// Every not-Synced resource this Application manages, with both sides of its
/// drift diff. Read-only, so `with_retry` applies like the rest of this group;
/// the borrowed arguments matter because that closure can run more than once.
#[tauri::command]
pub async fn get_gitops_diff(context_name: String, namespace: String, name: String) -> Result<Vec<GitOpsResourceDiff>, String> {
    with_retry(&context_name, || k8s::get_gitops_diff(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn list_metrics_backends(context_name: String) -> Result<Vec<MetricsBackendInfo>, String> {
    with_retry(&context_name, || metrics_backend::list_metrics_backends(&context_name)).await
}

#[tauri::command]
pub async fn test_metrics_backend(
    context_name: String,
    backend: MetricsBackendInfo,
) -> Result<MetricsBackendTestResult, String> {
    // Not wrapped in `with_retry`: this is a deliberate probe whose whole
    // purpose is to report a failure verbatim, so retrying would just delay
    // the answer the user asked for.
    with_deadline(&context_name, metrics_backend::test_metrics_backend(&context_name, backend)).await
}

#[tauri::command]
pub fn ai_auth_status() -> ai::AiAuthState {
    // Infallible by design: "no key configured" is a state the UI renders,
    // not an error it has to handle.
    ai::auth_status()
}

/// Selects the provider and its model / base URL, and reports the resulting
/// state — which is what the panel renders, so it can never show a provider
/// the backend isn't actually pointed at.
#[tauri::command]
pub fn ai_set_settings(provider: String, model: String, base_url: String) -> Result<ai::AiAuthState, String> {
    ai::set_settings(&provider, &model, &base_url)?;
    Ok(ai::auth_status())
}

#[tauri::command]
pub fn ai_set_api_key(provider: String, api_key: String) -> Result<ai::AiAuthState, String> {
    ai::set_api_key(&provider, &api_key)?;
    Ok(ai::auth_status())
}

#[tauri::command]
pub fn ai_clear_api_key(provider: String) -> Result<ai::AiAuthState, String> {
    ai::clear_api_key(&provider)?;
    Ok(ai::auth_status())
}

/// Assembles and returns the diagnosis payload *without* sending it, so the UI
/// can show exactly what would leave the machine before anything does.
#[tauri::command]
pub async fn ai_build_diagnosis(
    context_name: String,
    namespace: String,
    pod_name: String,
    container: String,
) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || {
        claude::build_diagnosis_payload(&context_name, &namespace, &pod_name, &container)
    })
    .await
}

#[tauri::command]
pub async fn ai_build_workload_diagnosis(
    context_name: String,
    kind: String,
    namespace: String,
    name: String,
) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || {
        claude::build_workload_diagnosis_payload(&context_name, &kind, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn ai_build_gitops_diagnosis(
    context_name: String,
    namespace: String,
    name: String,
) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || {
        claude::build_gitops_diagnosis_payload(&context_name, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn ai_build_helm_diagnosis(
    context_name: String,
    namespace: String,
    name: String,
) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || {
        claude::build_helm_diagnosis_payload(&context_name, &namespace, &name)
    })
    .await
}

#[tauri::command]
pub async fn ai_build_node_diagnosis(context_name: String, node_name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_node_diagnosis_payload(&context_name, &node_name)).await
}

#[tauri::command]
pub async fn ai_build_nap_diagnosis(context_name: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_nap_diagnosis_payload(&context_name, &name)).await
}

#[tauri::command]
pub async fn ai_build_hpa_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_hpa_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_service_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_service_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_namespace_diagnosis(context_name: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_namespace_diagnosis_payload(&context_name, &name)).await
}

#[tauri::command]
pub async fn ai_build_ingress_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_ingress_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_gateway_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_gateway_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_route_diagnosis(context_name: String, kind: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_route_diagnosis_payload(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_job_diagnosis(context_name: String, kind: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_job_diagnosis_payload(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_pdb_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_pdb_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_external_secret_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_external_secret_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_secret_store_diagnosis(context_name: String, kind: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_secret_store_diagnosis_payload(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_service_account_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_service_account_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_config_diagnosis(context_name: String, kind: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_config_diagnosis_payload(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_pv_diagnosis(context_name: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_pv_diagnosis_payload(&context_name, &name)).await
}

#[tauri::command]
pub async fn ai_build_cluster_diagnosis(context_name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_cluster_diagnosis_payload(&context_name)).await
}

#[tauri::command]
pub async fn ai_build_webhook_diagnosis(context_name: String, kind: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_webhook_diagnosis_payload(&context_name, &kind, &name)).await
}

#[tauri::command]
pub async fn ai_build_pvc_diagnosis(context_name: String, namespace: String, name: String) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_pvc_diagnosis_payload(&context_name, &namespace, &name)).await
}

#[tauri::command]
pub async fn ai_build_keda_diagnosis(
    context_name: String,
    namespace: String,
    kind: String,
    name: String,
) -> Result<ClaudeDiagnosisPayload, String> {
    with_retry(&context_name, || claude::build_keda_diagnosis_payload(&context_name, &namespace, &kind, &name)).await
}

#[tauri::command]
pub async fn ai_diagnose(
    prompt: String,
    kind: String,
    on_token: tauri::ipc::Channel<String>,
) -> Result<(), String> {
    claude::diagnose(&prompt, &kind, on_token).await
}

#[tauri::command]
pub fn kubeconfig_path() -> Option<String> {
    kubeconfig::kubeconfig_path().map(|p| p.display().to_string())
}

// ---------------------------------------------------------------------------
// Interactive exec
// ---------------------------------------------------------------------------

/// Opens a PTY-backed shell. `with_deadline` bounds only the connection
/// handshake — the returned id refers to a session that then lives until the
/// remote process exits or `stop_pod_exec` is called, which is deliberately
/// not on a timer.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn start_pod_exec(
    context_name: String,
    namespace: String,
    pod_name: String,
    container: String,
    command: Vec<String>,
    cols: u16,
    rows: u16,
    on_event: tauri::ipc::Channel<crate::exec::ExecEvent>,
) -> Result<u64, String> {
    with_deadline(
        &context_name,
        crate::exec::start_pod_exec(
            &context_name,
            &namespace,
            &pod_name,
            &container,
            command,
            cols,
            rows,
            on_event,
        ),
    )
    .await
}

#[tauri::command]
pub async fn send_pod_exec_stdin(session_id: u64, data: String) -> Result<(), String> {
    crate::exec::send_pod_exec_stdin(session_id, data).await
}

#[tauri::command]
pub async fn resize_pod_exec(session_id: u64, cols: u16, rows: u16) {
    crate::exec::resize_pod_exec(session_id, cols, rows).await;
}

#[tauri::command]
pub fn stop_pod_exec(session_id: u64) {
    crate::exec::stop_pod_exec(session_id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn with_retry_recovers_from_a_transient_failure() {
        let attempts = std::cell::Cell::new(0);
        let result = with_retry("test-ctx", || {
            attempts.set(attempts.get() + 1);
            let this_attempt = attempts.get();
            async move {
                if this_attempt < 2 {
                    Err("connection reset by peer (os error 54)".to_string())
                } else {
                    Ok(42)
                }
            }
        })
        .await;
        assert_eq!(result, Ok(42));
        assert_eq!(attempts.get(), 2, "should have recovered on the second attempt");
    }

    #[tokio::test]
    async fn with_retry_does_not_retry_a_non_transient_error() {
        let attempts = std::cell::Cell::new(0);
        let result = with_retry("test-ctx", || {
            attempts.set(attempts.get() + 1);
            async move { Err::<(), _>("pods \"x\" not found".to_string()) }
        })
        .await;
        assert!(result.is_err());
        assert_eq!(attempts.get(), 1, "a non-transient error should not be retried at all");
    }
}

#[tauri::command]
pub async fn get_namespaces(context_name: String) -> Result<Vec<NamespaceInfo>, String> {
    with_retry(&context_name, || resources::get_namespaces(&context_name)).await
}

#[tauri::command]
pub async fn get_services(context_name: String) -> Result<Vec<ServiceInfo>, String> {
    with_retry(&context_name, || resources::get_services(&context_name)).await
}

#[tauri::command]
pub async fn get_ingresses(context_name: String) -> Result<Vec<IngressInfo>, String> {
    with_retry(&context_name, || resources::get_ingresses(&context_name)).await
}

/// GatewayClasses, Gateways and every route kind, read together: the
/// Gateways and Routes tabs share it.
#[tauri::command]
pub async fn get_gateway_api(context_name: String) -> Result<GatewayApiResult, String> {
    with_retry(&context_name, || gateway_api::get_gateway_api(&context_name)).await
}

#[tauri::command]
pub async fn get_pvcs(context_name: String) -> Result<Vec<PvcInfo>, String> {
    with_retry(&context_name, || resources::get_pvcs(&context_name)).await
}

#[tauri::command]
pub async fn get_pvs(context_name: String) -> Result<Vec<PvInfo>, String> {
    with_retry(&context_name, || resources::get_pvs(&context_name)).await
}

/// The YAML behind the Namespaces, Services, Ingress, PVC, PV and ConfigMaps
/// panels, which share one panel; `namespace` is empty for the two
/// cluster-scoped kinds.
#[tauri::command]
pub async fn get_resource_manifest(context_name: String, kind: String, namespace: String, name: String) -> Result<ObjectManifest, String> {
    with_retry(&context_name, || resources::get_resource_manifest(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_resource_events(context_name: String, kind: String, namespace: String, name: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || resources::get_resource_events(&context_name, &kind, &namespace, &name)).await
}

#[tauri::command]
pub async fn get_configmaps(context_name: String) -> Result<Vec<ConfigMapInfo>, String> {
    with_retry(&context_name, || resources::get_configmaps(&context_name)).await
}

#[tauri::command]
pub async fn get_object_events(context_name: String, kind: String, namespace: String, name: String, uid: String) -> Result<Vec<EventInfo>, String> {
    with_retry(&context_name, || k8s::get_object_events(&context_name, &kind, &namespace, &name, &uid)).await
}

#[tauri::command]
pub async fn get_service_accounts(context_name: String) -> Result<Vec<ServiceAccountInfo>, String> {
    with_retry(&context_name, || resources::get_service_accounts(&context_name)).await
}

#[tauri::command]
pub async fn get_jobs(context_name: String) -> Result<Vec<JobInfo>, String> {
    with_retry(&context_name, || resources::get_jobs(&context_name)).await
}

#[tauri::command]
pub async fn get_pdbs(context_name: String) -> Result<Vec<PdbInfo>, String> {
    with_retry(&context_name, || resources::get_pdbs(&context_name)).await
}

#[tauri::command]
pub async fn get_webhooks(context_name: String) -> Result<Vec<crate::models::WebhookConfigInfo>, String> {
    with_retry(&context_name, || crate::webhooks::get_webhooks(&context_name)).await
}

#[tauri::command]
pub async fn get_secret_stores(context_name: String) -> Result<SecretStoresResult, String> {
    with_retry(&context_name, || external_secrets::get_secret_stores(&context_name)).await
}

#[tauri::command]
pub async fn get_configmap_data(context_name: String, namespace: String, name: String) -> Result<Vec<ConfigMapEntry>, String> {
    with_retry(&context_name, || resources::get_configmap_data(&context_name, &namespace, &name)).await
}
