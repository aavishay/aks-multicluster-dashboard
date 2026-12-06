//! Serializable data types shared between the Rust backend and the TypeScript frontend.
//! Keep these in sync with `src/types.ts` on the frontend.

use serde::{Deserialize, Serialize};

#[derive(Serialize, Clone, Debug)]
pub struct ClusterEntry {
    pub context_name: String,
    pub cluster_name: String,
    pub server: String,
    pub namespace: Option<String>,
    /// Best-effort guess at whether this looks like an AKS context (cluster server
    /// hostname contains "azmk8s.io", or context name matches common az-cli naming).
    pub is_aks: bool,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct ClusterOverview {
    pub context_name: String,
    pub reachable: bool,
    pub error: Option<String>,
    pub kubernetes_version: Option<String>,
    pub node_count: usize,
    pub nodes_ready: usize,
    pub namespace_count: usize,
    pub pod_count: usize,
    pub pods_running: usize,
    pub pods_not_ready: usize,
    pub warning_event_count: usize,
}

#[derive(Serialize, Clone, Debug)]
pub struct NodeInfo {
    pub name: String,
    pub ready: bool,
    pub roles: Vec<String>,
    pub kubelet_version: String,
    pub os_image: String,
    pub instance_type: Option<String>,
    /// `karpenter.sh/nodepool` label — absent on a node NAP didn't provision.
    pub node_pool: Option<String>,
    pub zone: Option<String>,
    pub cpu_capacity: String,
    pub cpu_allocatable: String,
    pub memory_capacity: String,
    pub memory_allocatable: String,
    pub memory_allocatable_ki: Option<i64>,
    pub cpu_usage_millicores: Option<i64>,
    pub memory_usage_ki: Option<i64>,
    pub conditions: Vec<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
    pub unschedulable: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct PodInfo {
    pub name: String,
    pub namespace: String,
    pub node: Option<String>,
    pub phase: String,
    pub ready: String,
    pub restarts: i32,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
    /// The workload kind that owns this pod (e.g. "Deployment", "StatefulSet",
    /// "DaemonSet", "Job"), resolved through its ReplicaSet if it has one.
    pub owner_kind: Option<String>,
    pub owner_name: Option<String>,
    pub cpu_usage_millicores: Option<i64>,
    pub memory_usage_ki: Option<i64>,
    pub status_reason: Option<String>,
    /// The container that is failing, so a diagnosis targets it rather than
    /// the pod's first container. `None` for a pod-level failure
    /// such as `Evicted`, which belongs to no container.
    pub failure_container: Option<String>,
    /// The failing container's reason and message.
    ///
    /// Separate from `status_reason`, which is `pod.status.reason` and is only
    /// set for pod-level failures like `Evicted` — unset on every pod of a
    /// real fleet. What an operator actually needs is in the container's
    /// waiting or terminated state: "ImagePullBackOff: Back-off pulling image
    /// …: ErrImagePull: …".
    pub failure_message: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct PodManifest {
    pub containers: Vec<String>,
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    /// What the panel's Overview shows, read from the same fetch as the YAML.
    pub detail: PodDetail,
}

/// The facts a pod's YAML buries: where it runs, what each container is
/// doing and why it last stopped, and what it mounts. Mirrors `PodDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct PodDetail {
    pub phase: String,
    /// `status.reason` / `status.message`: set for a pod-level failure such as Evicted.
    pub reason: String,
    pub message: String,
    pub node: String,
    pub pod_ip: String,
    pub host_ip: String,
    pub qos_class: String,
    pub service_account: String,
    pub priority_class: String,
    pub restart_policy: String,
    pub start_time: Option<String>,
    /// The controller that owns it as the API records it — usually a
    /// ReplicaSet; the row's `owner_*` already resolves that to its Deployment.
    pub controller_kind: String,
    pub controller_name: String,
    pub init_containers: Vec<ContainerDetail>,
    pub containers: Vec<ContainerDetail>,
    pub conditions: Vec<PodConditionInfo>,
    /// Every ConfigMap, Secret and PersistentVolumeClaim it reads, deduplicated,
    /// with how — so the panel can link to each.
    pub references: Vec<PodReference>,
}

/// One container (or init container) of a pod: its spec and its status merged.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct ContainerDetail {
    pub name: String,
    pub image: String,
    pub ready: bool,
    pub restart_count: i32,
    /// `running`, `waiting`, `terminated`, or empty before the kubelet reports.
    pub state: String,
    /// Waiting: `CrashLoopBackOff`, `ImagePullBackOff`… Terminated: `Completed`, `OOMKilled`, `Error`.
    pub state_reason: String,
    pub state_message: String,
    /// When it started running, or when it finished.
    pub state_since: Option<String>,
    pub exit_code: Option<i32>,
    /// Why the previous run ended — the line that explains a restart loop.
    pub last_reason: String,
    pub last_exit_code: Option<i32>,
    pub last_finished: Option<String>,
    pub last_message: String,
    pub cpu_request: String,
    pub cpu_limit: String,
    pub memory_request: String,
    pub memory_limit: String,
    /// `8080/TCP`, or `http 8080/TCP` when named.
    pub ports: Vec<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct PodConditionInfo {
    pub condition_type: String,
    pub status: String,
    pub reason: String,
    pub message: String,
    pub last_transition: Option<String>,
}

/// An object a pod reads. `kind` is `ConfigMap`, `Secret` or `PersistentVolumeClaim`.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PodReference {
    pub kind: String,
    pub name: String,
    /// How it is used, deduplicated: `volume`, `env`, `envFrom`, `imagePull`.
    pub via: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct NodeManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    /// What the panel's Overview shows, read from the same fetch as the YAML.
    pub detail: NodeDetail,
}

/// The facts a node's YAML buries: why it is not Ready, what is pressuring
/// it, what keeps pods off it, and what it has to give. Mirrors `NodeDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct NodeDetail {
    /// The facts below come from the node itself, not the Nodes tab's row, so
    /// the Overview is right even when opened before that tab has loaded.
    pub unschedulable: bool,
    pub roles: Vec<String>,
    pub instance_type: String,
    pub zone: String,
    /// `karpenter.sh/nodepool`: a NAP pool. Empty for any other node.
    pub nap_pool: String,
    /// `agentpool`: the AKS node pool, for a node NAP did not provision.
    pub agent_pool: String,
    pub kubelet_version: String,
    pub os_image: String,
    pub created_at: Option<String>,
    pub conditions: Vec<PodConditionInfo>,
    /// `key=value:Effect`, or `key:Effect` without a value.
    pub taints: Vec<String>,
    /// `key=value`, sorted.
    pub labels: Vec<String>,
    pub kernel_version: String,
    pub container_runtime: String,
    pub architecture: String,
    pub operating_system: String,
    pub internal_ip: String,
    pub external_ip: String,
    pub pod_cidrs: Vec<String>,
    /// The cloud's own ID for it — on AKS, the VMSS instance.
    pub provider_id: String,
    /// Every resource the node reports, as the API spells the quantity:
    /// cpu, memory, pods, ephemeral-storage, and any extended ones (GPUs).
    pub capacity: std::collections::BTreeMap<String, String>,
    pub allocatable: std::collections::BTreeMap<String, String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct WorkloadManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    /// From the workload's own pod template — same for every pod it owns,
    /// so there's no need to ask any particular pod instance for this.
    pub containers: Vec<String>,
    /// What the panel's Overview shows, read from the same fetch as the YAML.
    pub detail: WorkloadDetail,
}

/// The facts a workload's YAML buries: how it rolls out, what it selects,
/// whether the controller has caught up, and what its pods are built from.
/// Mirrors `WorkloadDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct WorkloadDetail {
    /// `RollingUpdate (max surge 25%, max unavailable 25%)`, `Recreate`, `OnDelete`…
    pub strategy: String,
    /// `key=value` for matchLabels, `key In (a, b)` for each expression.
    pub selector: Vec<String>,
    /// The pod template's labels, `key=value` — what a Service selects on.
    pub template_labels: Vec<String>,
    /// Deployment: the `deployment.kubernetes.io/revision` annotation.
    /// StatefulSet: `currentRevision`, and `updateRevision` when a rollout is underway.
    pub revision: String,
    pub update_revision: String,
    pub generation: i64,
    pub observed_generation: i64,
    /// Deployment `spec.paused`: rollouts are held until it is resumed.
    pub paused: bool,
    /// StatefulSet: the headless Service that gives its pods stable names.
    pub service_name: String,
    pub pod_management_policy: String,
    /// StatefulSet volumeClaimTemplates: one PVC per pod is created from each.
    pub volume_claim_templates: Vec<String>,
    /// DaemonSet / pod template `nodeSelector`, `key=value`.
    pub node_selector: Vec<String>,
    /// DaemonSet: pods running where they should not.
    pub misscheduled: i32,
    pub conditions: Vec<PodConditionInfo>,
    /// The pod template's containers, spec only — there is no status for a template.
    pub init_containers: Vec<ContainerDetail>,
    pub containers: Vec<ContainerDetail>,
    pub references: Vec<PodReference>,
}

#[derive(Serialize, Clone, Debug)]
pub struct WorkloadInfo {
    pub kind: String,
    pub name: String,
    pub namespace: String,
    pub desired: i32,
    pub ready: i32,
    pub updated: i32,
    pub available: i32,
    pub healthy: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
    /// What version is running: the `app.kubernetes.io/version` label where
    /// set, otherwise the first container's image tag.
    pub version: String,
    /// Whether `version` came from the label (true) or was derived from an
    /// image tag (false) — the label can drift from the image actually
    /// deployed, so the UI says which it is.
    pub version_from_label: bool,
    /// Main containers' images (init containers excluded).
    pub images: Vec<String>,
    /// `helm.sh/chart` label, e.g. "apisix-2.14.0", when Helm installed it.
    pub chart: Option<String>,
    /// The most informative failing condition, shown as the status tooltip.
    ///
    /// Controllers mostly report `MinimumReplicasUnavailable: Deployment does
    /// not have minimum availability`, which restates the ready count and
    /// explains nothing — so `ProgressDeadlineExceeded` and `ReplicaFailure`
    /// are preferred when present, being the two that name a cause.
    pub failure_message: Option<String>,
}

/// One entry of a workload's rollout history — a ReplicaSet for a Deployment,
/// or a ControllerRevision for a StatefulSet/DaemonSet.
#[derive(Serialize, Clone, Debug)]
pub struct WorkloadRevisionInfo {
    pub revision: i64,
    /// The ReplicaSet / ControllerRevision name.
    pub name: String,
    /// Desired replicas for this revision. `None` for a ControllerRevision,
    /// which is a stored pod template rather than a running replica set.
    pub replicas: Option<i32>,
    pub ready_replicas: Option<i32>,
    /// The images this revision runs — effectively the version it pinned.
    pub images: Vec<String>,
    /// This revision's pod template as YAML, normalised for diffing (hash
    /// labels stripped). Carried in the list rather than fetched per
    /// comparison: the underlying objects are already transferred by the same
    /// call, so this costs no extra round trip and makes comparing instant.
    pub template_yaml: String,
    /// The newest revision, i.e. the one the workload is currently on.
    pub current: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct EventInfo {
    pub namespace: String,
    /// `Kind/name`, as the table shows and filters it.
    pub involved_object: String,
    /// The same object, structured, so the row can open its panel: the API
    /// group decides which panel a kind belongs to.
    pub object_api_version: String,
    pub object_kind: String,
    pub object_namespace: String,
    pub object_name: String,
    /// The object's UID, telling it apart from a deleted and recreated
    /// object of the same name whose events are still retained.
    pub object_uid: String,
    /// The Event object's own name, for fetching it — not shown.
    pub name: String,
    /// When it was first observed; RFC 3339.
    pub first_seen: Option<String>,
    /// What reported it: `kubelet on aks-node-1`, `deployment-controller`.
    pub source: String,
    /// The part of the object it concerns, e.g. `spec.containers{api}`.
    pub field_path: String,
    /// `events.k8s.io` only: what was done, e.g. `Scheduling`.
    pub action: String,
    /// A second object it involves, as `Kind/name`.
    pub related: String,
    pub reason: String,
    pub message: String,
    pub event_type: String,
    pub count: i32,
    pub last_seen: Option<String>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct ResourceUsageSummary {
    pub metrics_available: bool,
    pub cpu_used_millicores: i64,
    pub cpu_allocatable_millicores: i64,
    pub memory_used_ki: i64,
    pub memory_allocatable_ki: i64,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum MetricsBackendKind {
    Prometheus,
    VictoriaMetrics,
}

/// A Prometheus-API-compatible time-series backend (Prometheus or
/// VictoriaMetrics) discovered by scanning Service objects cluster-wide.
/// Queried through the API server's service-proxy subresource, so no direct
/// network route to the in-cluster Service is required — the same path
/// `fetch_node_metrics` already uses for `metrics.k8s.io`.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct MetricsBackendInfo {
    pub kind: MetricsBackendKind,
    pub namespace: String,
    pub service_name: String,
    pub port: i32,
    /// Path prefix inserted before `/api/v1/query_range`. Empty for
    /// Prometheus and single-node VictoriaMetrics; VictoriaMetrics cluster
    /// mode's `vmselect` component nests the Prometheus-compatible API under
    /// `/select/0/prometheus`.
    pub api_path_prefix: String,
}

/// Outcome of probing a candidate backend, so the user gets a verdict before
/// committing to an override rather than discovering it's wrong via an empty
/// graph.
#[derive(Serialize, Clone, Debug)]
pub struct MetricsBackendTestResult {
    pub ok: bool,
    pub message: String,
    /// Series count for the cAdvisor metric the graphs depend on. A reachable
    /// endpoint reporting zero here answers PromQL but has no container
    /// metrics — which would render empty graphs, so it's worth surfacing
    /// separately from an outright connection failure.
    pub container_series: Option<i64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct MetricSample {
    pub timestamp: i64,
    pub value: f64,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct MetricsOverTimeResult {
    pub backend: Option<MetricsBackendInfo>,
    pub error: Option<String>,
    pub cpu_cores: Vec<MetricSample>,
    pub memory_bytes: Vec<MetricSample>,
    pub ephemeral_storage_bytes: Vec<MetricSample>,
    /// GPU series, empty unless DCGM exporter is running *and* this node, pod
    /// or workload actually touches a GPU. Empty is the answer for most of
    /// them, and is what tells the UI not to draw the charts — no separate
    /// "has a GPU" lookup needed.
    pub gpu_util_percent: Vec<MetricSample>,
    pub gpu_memory_bytes: Vec<MetricSample>,
    pub gpu_tensor_percent: Vec<MetricSample>,
}

/// One ArgoCD `Application` (`applications.argoproj.io`), flattened out of its
/// dynamic (non-`k8s_openapi`-typed) CRD shape into the handful of fields the
/// GitOps tab shows.
#[derive(Serialize, Clone, Debug)]
pub struct GitOpsAppInfo {
    pub namespace: String,
    pub name: String,
    pub destination_namespace: String,
    pub sync_status: String,
    pub health_status: String,
    pub repo_url: String,
    pub path: String,
    pub target_revision: String,
    pub revision: String,
    /// `status.operationState.finishedAt`, falling back to `.startedAt` for a
    /// sync still in progress. Deliberately not `status.reconciledAt`: that
    /// timestamp advances on every diff/comparison pass ArgoCD runs (every
    /// few minutes, regardless of whether anything was actually synced), so
    /// it would read as "a few minutes ago" for nearly every app and make
    /// this column useless for spotting one that's gone stale.
    pub last_synced_at: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

/// `installed: false` means no `applications.argoproj.io` CRD was found in
/// this cluster (ArgoCD isn't deployed there) — reported this way, rather
/// than as an error, so it renders as an explanatory message the same way an
/// absent metrics backend does on the Metrics tab.
#[derive(Serialize, Clone, Debug, Default)]
pub struct GitOpsResult {
    pub installed: bool,
    pub error: Option<String>,
    pub apps: Vec<GitOpsAppInfo>,
}

/// One resource an ArgoCD `Application` manages that is **not** Synced, with
/// both sides of its diff already normalised for line-diffing.
///
/// A word on what this diff is, because it is not what ArgoCD's own diff is.
/// ArgoCD compares the manifests rendered from Git against the live cluster,
/// and computes that in its repo-server — the result is cached in Redis and is
/// *not* stored on the `Application` resource. `status.resources[]` names each
/// drifted resource and nothing more. So an app holding only a kubeconfig
/// cannot reproduce it.
///
/// What a kubeconfig *can* see is the `last-applied-configuration` annotation
/// each resource carries: what was most recently applied to it. Diffing that
/// against the live object shows **drift** — a change made to the cluster
/// after the last apply. That is a genuinely useful and different question,
/// and it is the one this struct answers. It is deliberately not dressed up as
/// ArgoCD's answer; the UI says which it is.
#[derive(Serialize, Clone, Debug)]
pub struct GitOpsResourceDiff {
    /// Empty for core resources — `status.resources[]` omits the `group` key
    /// entirely rather than setting it null, so "" here means core/v1.
    pub group: String,
    pub version: String,
    pub kind: String,
    /// Empty for cluster-scoped resources.
    pub namespace: String,
    pub name: String,
    /// Carried through from `status.resources[].status` so the UI can label a
    /// row with what ArgoCD actually said, rather than assuming "OutOfSync".
    pub sync_status: String,
    /// The `last-applied-configuration` annotation, normalised. Empty when
    /// `desired_available` is false.
    pub desired_yaml: String,
    /// The live object, normalised, with server-assigned defaults suppressed.
    pub live_yaml: String,
    /// The same live object with nothing suppressed. Both variants ship in one
    /// payload for the same reason `ObjectManifest` carries two: the toggle
    /// then costs no round trip, and — more importantly — cannot end up
    /// showing a *different* live object than the one already on screen.
    pub live_yaml_full: String,
    /// How many lines `live_yaml` hides relative to `live_yaml_full`, so the
    /// UI can say so instead of quietly showing less.
    ///
    /// Counted as the line-count delta between the two rendered strings, not
    /// as a count of suppression rules that fired: one rule can remove a
    /// list-valued field worth several lines (`clusterIPs`, `ipFamilies`).
    pub suppressed_lines: usize,
    /// False when the resource carries no `last-applied-configuration` — which
    /// is the normal state for anything applied server-side (`kubectl apply
    /// --server-side`, or ArgoCD configured for SSA), where the equivalent
    /// information lives in `managedFields` in a form that cannot be
    /// reconstituted into a manifest. Not an error: there is simply nothing to
    /// compare against, and saying so beats rendering an empty diff that reads
    /// as "no drift".
    pub desired_available: bool,
    /// Set when this one resource could not be read at all — RBAC on its kind,
    /// or it has since been deleted. Per-resource rather than failing the
    /// whole panel, because an app can manage many resources and a token
    /// commonly lacks `get` on a few of their kinds.
    pub error: Option<String>,
}

impl GitOpsResourceDiff {
    /// Whether this resource actually drifted.
    ///
    /// One definition, because the two readers disagreeing would mean a
    /// bounded scan stopping on a different count than the one it reports.
    /// Note what it excludes: `desired_available == false` is *not* drift —
    /// there was nothing to compare, and an empty desired side would
    /// otherwise make every server-side-applied resource look rewritten.
    pub fn has_drift(&self) -> bool {
        self.desired_available && self.desired_yaml != self.live_yaml
    }
}

/// Azure Node Auto Provisioning (NAP) is AKS's managed Karpenter, so the
/// resources are Karpenter's own CRDs rather than anything Azure-specific.
/// `installed: false` distinguishes "this cluster has no NAP" from "NAP is on
/// but has no node pools", which look identical from an empty list.
#[derive(Serialize, Clone, Debug)]
pub struct NapResult {
    pub installed: bool,
    pub error: Option<String>,
    pub node_pools: Vec<NapNodePoolInfo>,
}

/// One object rendered to YAML twice, so a detail panel's "show managed
/// fields" toggle can switch between them without a second round trip.
///
/// Shared by every CRD-backed detail panel — ArgoCD Applications, Karpenter
/// NodePools, KEDA ScaledObjects — which all reach the same DynamicObject and
/// render it the same way. The two aliases below keep the per-domain names
/// their panels already use.
#[derive(Serialize, Clone, Debug)]
pub struct ObjectManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
}

/// An External Secrets Operator `ExternalSecret`. Mirrors `ExternalSecretInfo`
/// in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ExternalSecretInfo {
    pub namespace: String,
    pub name: String,
    /// `SecretStore` or `ClusterSecretStore` — which one decides where the
    /// store lives, so it is shown alongside the name.
    pub store_kind: String,
    pub store_name: String,
    /// The Secret it writes. `spec.target.name`, which defaults to the
    /// ExternalSecret's own name.
    pub target_name: String,
    /// `spec.target.template.type`, or `Opaque` — what ESO creates by default.
    pub target_type: String,
    /// `spec.refreshInterval` as written, e.g. `1h`. Empty means ESO's default.
    pub refresh_interval: String,
    /// Entries in `spec.data` — one Secret key each.
    pub data_count: usize,
    /// Entries in `spec.dataFrom` — each can yield any number of keys.
    pub data_from_count: usize,
    /// The `Ready` condition is `True`.
    pub ready: bool,
    /// Why not, from the `Ready` condition: `SecretSyncedError`, say. Empty
    /// when there is no condition yet — a brand new object ESO has not reached.
    pub reason: String,
    /// The condition's message: the provider's own error when a sync fails.
    pub message: String,
    /// `status.refreshTime` — when ESO last synced it.
    pub last_refresh: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

/// `installed: false` means no served version of the CRD answered — ESO is not
/// on this cluster.
#[derive(Serialize, Clone, Debug)]
pub struct ExternalSecretsResult {
    pub installed: bool,
    pub error: Option<String>,
    pub external_secrets: Vec<ExternalSecretInfo>,
}

/// One `spec.data` entry: which remote key feeds which Secret key.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ExternalSecretMapping {
    pub secret_key: String,
    pub remote_key: String,
    pub property: String,
    pub version: String,
}

/// What the ExternalSecret panel loads.
#[derive(Serialize, Clone, Debug)]
pub struct ExternalSecretDetail {
    pub mappings: Vec<ExternalSecretMapping>,
    /// `spec.dataFrom`, one readable line per entry.
    pub data_from: Vec<String>,
    pub manifest: ObjectManifest,
    /// What the panel's Overview shows, read from the same fetch.
    pub overview: ExternalSecretOverview,
}

/// What an ExternalSecret's YAML buries, with ESO's defaults applied.
/// Mirrors `ExternalSecretOverview` in types.ts.
#[derive(Serialize, Clone, Debug)]
pub struct ExternalSecretOverview {
    /// The same facts the list row carries, from this fetch rather than the
    /// list, so the Overview is right however the panel was opened.
    pub info: ExternalSecretInfo,
    /// `Owner` (the default), `Orphan`, `Merge` or `None`.
    pub creation_policy: String,
    /// `Retain` (the default), `Delete` or `Merge`.
    pub deletion_policy: String,
    /// `Periodic` (the default), `OnChange` or `CreatedOnce`.
    pub refresh_policy: String,
    pub target_immutable: bool,
    /// `spec.target.template` is set: the Secret's keys are rendered, not copied.
    pub template: bool,
    pub template_engine: String,
    /// `Replace` (the default) or `Merge`: what happens to keys the template does not name.
    pub template_merge_policy: String,
    /// Keys the template writes.
    pub template_keys: Vec<String>,
    /// `status.binding.name`: the Secret ESO last wrote.
    pub synced_secret: String,
    pub conditions: Vec<PodConditionInfo>,
}

/// One key of a Secret: its name and decoded size, never its value.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SecretKeyInfo {
    pub name: String,
    /// Decoded length, not the base64 length the API sends — what a reader
    /// means by "how big is this value".
    pub bytes: usize,
}

/// One Secret as the Secrets tab lists it. Mirrors `SecretInfo` in types.ts.
#[derive(Serialize, Clone, Debug)]
pub struct SecretInfo {
    pub namespace: String,
    pub name: String,
    /// `type` in the API, e.g. `Opaque` or `kubernetes.io/tls`.
    pub secret_type: String,
    /// `None` for a Helm release Secret, which is listed metadata-only and so
    /// has no key list to report — see `secrets.rs` for why. Not an empty
    /// list: an empty list would claim the Secret has no keys, which is false.
    pub keys: Option<Vec<SecretKeyInfo>>,
    pub immutable: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

/// What the Secret detail panel loads: the key list and the redacted YAML.
#[derive(Serialize, Clone, Debug)]
pub struct SecretDetail {
    pub keys: Vec<SecretKeyInfo>,
    pub manifest: ObjectManifest,
    /// What the panel's Overview shows — about the Secret, never its values.
    pub overview: SecretOverview,
    /// The version read, which a key's edit is held to.
    pub resource_version: String,
}

/// The certificates in one key, read in Rust; only their public metadata
/// crosses to the webview.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct SecretCertificates {
    pub key: String,
    /// In the bundle's order; capped at `CERTS_SHOWN`.
    pub certificates: Vec<crate::x509::CertificateInfo>,
    /// The end-entity certificate whose expiry breaks whatever uses this key,
    /// found among all of them before the cap. `None` for a bundle of CAs.
    pub leaf: Option<crate::x509::CertificateInfo>,
    /// How many the key holds — more than shown for a CA bundle.
    pub total: usize,
}

/// An object that owns the Secret, from `ownerReferences`.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct SecretOwner {
    pub kind: String,
    pub name: String,
}

/// What a Secret is for and who writes it. Mirrors `SecretOverview` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct SecretOverview {
    /// From the fetched Secret itself, so the Overview needs no list row.
    pub secret_type: String,
    pub immutable: bool,
    pub created_at: Option<String>,
    pub owners: Vec<SecretOwner>,
    /// `app.kubernetes.io/managed-by`.
    pub managed_by: String,
    /// `meta.helm.sh/release-name` and `-namespace`: the Helm release that created it.
    pub helm_release: String,
    pub helm_namespace: String,
    /// cert-manager's `cert-manager.io/certificate-name`, `issuer-name` and `issuer-kind`.
    pub cert_manager_certificate: String,
    pub cert_manager_issuer: String,
    pub cert_manager_issuer_kind: String,
    /// `kubernetes.io/service-account.name`, for a service-account token.
    pub service_account: String,
    /// The ExternalSecrets that write it: those that own it and, in the
    /// detail panel, any in its namespace that name it as their target. Its
    /// keys can't be changed here while one does.
    pub external_secrets: Vec<String>,
    /// Why the ExternalSecrets in its namespace could not be listed. Its keys
    /// can't be changed here then either: whether one writes it is unknown.
    pub external_secrets_error: Option<String>,
    /// Each key holding PEM certificates.
    pub certificates: Vec<SecretCertificates>,
    /// The registry hosts a pull secret holds credentials for — hosts only.
    pub registries: Vec<String>,
}

/// One revealed value. Exactly one of `text` and `base64` is set.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SecretValue {
    pub bytes: usize,
    /// The value, when it is valid UTF-8 — passwords, tokens, PEM files.
    pub text: Option<String>,
    /// Otherwise the raw bytes as base64 (a keystore, say), so a binary value
    /// can still be copied without being mangled into text.
    pub base64: Option<String>,
    /// The Secret's version this value was read at: an edit of it is held to
    /// that version, so a change made since is refused, not overwritten.
    pub resource_version: String,
}

#[derive(Serialize, Clone, Debug)]
pub struct NapNodePoolManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    /// What the panel's Overview shows, read from the same fetch as the YAML.
    pub detail: NapDetail,
}

/// One scheduling requirement nodes from the pool must meet.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct NapRequirement {
    pub key: String,
    /// `In`, `NotIn`, `Exists`, `DoesNotExist`, `Gt`, `Lt`.
    pub operator: String,
    pub values: Vec<String>,
    /// At least this many distinct values must remain possible — Karpenter's
    /// guard against narrowing to a single instance type.
    pub min_values: Option<i64>,
}

/// A disruption budget: how many nodes Karpenter may disrupt at once, for
/// which reasons, and when.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct NapBudget {
    /// A count or a percentage, `"0"` blocking disruption outright.
    pub nodes: String,
    /// Empty for every reason.
    pub reasons: Vec<String>,
    /// A cron schedule the budget is active from, for `duration`; empty for always.
    pub schedule: String,
    pub duration: String,
}

/// What the pool has provisioned of one resource, against its limit.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct NapResourceUse {
    /// `cpu`, `memory`, `nodes`, `nvidia.com/gpu`…
    pub name: String,
    /// `millicores`, `ki` or `count` — how `used` and `limit` are measured.
    pub unit: String,
    pub used: i64,
    /// `None` when the pool sets no limit for it, which Karpenter treats as unbounded.
    pub limit: Option<i64>,
}

/// What a NodePool's YAML buries. Mirrors `NapDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct NapDetail {
    pub node_class_kind: String,
    pub node_class_name: String,
    /// Higher is tried first; `None` is the lowest.
    pub weight: Option<i64>,
    pub requirements: Vec<NapRequirement>,
    /// `key=value:Effect`, on every node the pool creates.
    pub taints: Vec<String>,
    /// Taints expected to be removed once the node is initialised.
    pub startup_taints: Vec<String>,
    /// `key=value` labels on every node the pool creates.
    pub labels: Vec<String>,
    /// How long a node lives before Karpenter replaces it, or `Never`;
    /// Karpenter's default of 720h applied when unset.
    pub expire_after: String,
    /// How long a draining node may take before it is forced; empty for no limit.
    pub termination_grace_period: String,
    /// `WhenEmptyOrUnderutilized` or `WhenEmpty` (v1beta1: `WhenUnderutilized`);
    /// Karpenter's default for the pool's API version applied.
    pub consolidation_policy: String,
    /// How long a node must stay empty or underutilized first, or `Never`;
    /// empty for a v1beta1 pool that sets none, which has no delay.
    pub consolidate_after: String,
    /// The pool's budgets, or Karpenter's default of 10% when it sets none.
    pub budgets: Vec<NapBudget>,
    pub budgets_default: bool,
    pub resources: Vec<NapResourceUse>,
    pub conditions: Vec<PodConditionInfo>,
}

/// One Karpenter `NodePool` — the provisioning policy — plus its own live
/// rollup of what it has actually provisioned (`status.resources`), which is
/// both the node count and the "used" side of the usage/limit columns below.
#[derive(Serialize, Clone, Debug)]
pub struct NapNodePoolInfo {
    pub name: String,
    /// `spec.template.spec.nodeClassRef.name` — the AKSNodeClass supplying the
    /// image/VM configuration for nodes this pool creates.
    pub node_class: String,
    pub ready: bool,
    /// Why the pool isn't ready, when it isn't; empty otherwise.
    pub status_reason: String,
    /// `status.resources.nodes` — the pool's own count of what it has
    /// provisioned.
    pub nodes: i64,
    /// Provisioned capacity vs the cap, both normalised to millicores/KiB so
    /// the UI can format them the way the Nodes tab does.
    ///
    /// "Used" is `status.resources`, the aggregate capacity of the nodes this
    /// pool owns — which is precisely what Karpenter's limits bound, and what
    /// it stops provisioning against. It is not live utilisation.
    pub cpu_used_millicores: i64,
    /// `None` when the pool sets no limit, which Karpenter treats as
    /// unbounded — distinct from a limit of zero.
    pub cpu_limit_millicores: Option<i64>,
    pub memory_used_ki: i64,
    pub memory_limit_ki: Option<i64>,
    pub weight: i64,
    /// Capacity types the pool may provision ("spot", "on-demand"), from the
    /// `karpenter.sh/capacity-type` requirement.
    pub capacity_types: String,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

/// One `HorizontalPodAutoscaler`.
///
/// Unlike the KEDA and Karpenter tabs beside it, this needs no `installed`
/// flag: `autoscaling/v2` is part of Kubernetes itself rather than an addon,
/// so an empty list means "nothing is autoscaled here", never "the API is
/// missing". That is also why it is read through `k8s-openapi`'s generated
/// type instead of a `DynamicObject` — the metric shapes below are nested
/// enough that hand-walking the JSON would be the error-prone way to do it.
#[derive(Serialize, Clone, Debug)]
pub struct HpaInfo {
    pub namespace: String,
    pub name: String,
    /// `spec.scaleTargetRef` — nearly always a Deployment.
    pub target_kind: String,
    pub target_name: String,
    pub min_replicas: i64,
    pub max_replicas: i64,
    pub current_replicas: i64,
    /// What the HPA has decided it wants. Differs from `current_replicas`
    /// while a scale is in flight, and is the more interesting of the two when
    /// they disagree.
    pub desired_replicas: i64,
    /// Current against target, per metric, in the manifest's declaration
    /// order: `cpu: 1%/70%, memory: 42%/80%`. The same summary
    /// `kubectl get hpa` prints, and the reason this tab is worth having next
    /// to the Workloads one.
    pub targets: String,
    /// `AbleToScale` — false when the HPA cannot act at all (a missing target,
    /// or a failed scale subresource call).
    pub able_to_scale: bool,
    /// `ScalingActive` — false when the metrics themselves are unavailable,
    /// which is the classic HPA failure and looks identical to "idle" in the
    /// replica counts alone.
    pub scaling_active: bool,
    /// `ScalingLimited` — the HPA wants to move further but is held at `min`
    /// or `max`. Not a fault, but it is the thing to know before wondering why
    /// load is not being absorbed.
    pub scaling_limited: bool,
    /// The reason and message off whichever condition is unhealthy, since that
    /// is where the actual diagnosis lives (`FailedGetResourceMetric` and
    /// friends). Empty when everything is fine.
    pub condition_reason: String,
    pub last_scale_at: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

/// KEDA autoscalers. Same `installed` reasoning as `NapResult`.
#[derive(Serialize, Clone, Debug)]
pub struct KedaResult {
    pub installed: bool,
    pub error: Option<String>,
    pub scaled_objects: Vec<KedaScaledObjectInfo>,
}

/// A KEDA `ScaledObject` or `ScaledJob`. Both are listed together with `kind`
/// telling them apart: they answer the same operational question ("what is
/// event-scaling here, and is it working"), and separating them into two
/// tables would split that view for no benefit.
#[derive(Serialize, Clone, Debug)]
pub struct KedaScaledObjectInfo {
    pub namespace: String,
    pub name: String,
    pub kind: String,
    /// What's being scaled. For a ScaledJob this is the Job template rather
    /// than an existing workload, so `target_kind` is "Job".
    pub target_kind: String,
    pub target_name: String,
    pub min_replicas: i64,
    pub max_replicas: i64,
    /// Trigger types in declaration order, comma-joined (e.g. "azure-servicebus, cron").
    pub triggers: String,
    pub ready: bool,
    /// KEDA reports Active separately from Ready: Ready means the autoscaler
    /// is wired up, Active means a trigger is currently firing.
    pub active: bool,
    pub paused: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    /// When the object was created, RFC 3339 in UTC: what the age above is
    /// counted from, for the frontend's exact-time tooltip. `None` when the
    /// API server sent no `creationTimestamp`.
    pub created_at: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct GitOpsAppManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    /// What the panel's Overview shows, read from the same fetch as the YAML.
    pub detail: GitOpsDetail,
}

/// One source of an Application (several for a multi-source app).
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsSourceInfo {
    pub repo_url: String,
    pub path: String,
    pub chart: String,
    pub target_revision: String,
    /// The revision it is synced to (a commit ID shortened) — index-aligned with the sources.
    pub revision: String,
}

/// One resource the Application manages, from `status.resources`.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsManagedResource {
    pub group: String,
    pub kind: String,
    pub namespace: String,
    pub name: String,
    /// `Synced` or `OutOfSync`.
    pub status: String,
    /// `Healthy`, `Progressing`, `Degraded`, `Missing`, `Suspended`; empty for
    /// a kind Argo CD assigns no health to.
    pub health: String,
    pub health_message: String,
    pub requires_pruning: bool,
}

/// A resource the last sync failed to apply, or a hook that failed, with
/// Argo CD's reason.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsSyncFailure {
    /// `PreSync`, `Sync`, `PostSync`… for a hook; empty for a resource.
    pub hook_type: String,
    pub kind: String,
    pub namespace: String,
    pub name: String,
    pub message: String,
}

/// One past deployment, newest first.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsHistoryEntry {
    /// One per source, in the sources' order; commit IDs shortened.
    pub revisions: Vec<String>,
    pub deployed_at: Option<String>,
}

/// An Argo CD condition. They have no status: one exists only while it holds.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsCondition {
    /// `ComparisonError`, `SyncError`, `OrphanedResourceWarning`…
    pub condition_type: String,
    pub message: String,
    pub last_transition: Option<String>,
}

/// What an Application's YAML buries. Mirrors `GitOpsDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GitOpsDetail {
    pub project: String,
    pub sources: Vec<GitOpsSourceInfo>,
    pub destination_server: String,
    pub destination_name: String,
    pub destination_namespace: String,
    /// Deploys to the cluster Argo CD runs in — the one this panel is open on,
    /// so its resources can be linked to their own panels.
    pub destination_in_cluster: bool,
    pub sync_status: String,
    pub health_status: String,
    pub health_message: String,
    pub automated: bool,
    pub prune: bool,
    pub self_heal: bool,
    pub sync_options: Vec<String>,
    pub retry_limit: Option<i64>,
    /// The last sync operation: `Succeeded`, `Failed`, `Error`, `Running`…
    pub operation_phase: String,
    pub operation_message: String,
    pub operation_started: Option<String>,
    pub operation_finished: Option<String>,
    pub operation_retries: Option<i64>,
    pub sync_failures: Vec<GitOpsSyncFailure>,
    pub resources: Vec<GitOpsManagedResource>,
    /// `status.resourceHealthSource: appTree` (the Argo CD 3 default): each
    /// resource's health lives in Argo CD's app tree, not on the Application,
    /// so `resources[].health` is empty and can't say what is unhealthy.
    pub resource_health_in_tree: bool,
    pub conditions: Vec<GitOpsCondition>,
    pub images: Vec<String>,
    pub history: Vec<GitOpsHistoryEntry>,
}

/// What a drain asked the API server to do, and what it declined.
///
/// Split three ways rather than reported as a count, because the interesting
/// cases are the ones that didn't move: a PodDisruptionBudget refusing an
/// eviction is the answer you actually came for.
#[derive(Serialize, Clone, Debug)]
pub struct DrainReport {
    pub node: String,
    pub cordoned: bool,
    pub evicting: Vec<String>,
    pub skipped: Vec<String>,
    pub failed: Vec<String>,
}

/// One Helm release at its latest revision, decoded out of the
/// `helm.sh/release.v1` Secret that Helm uses as its storage backend.
/// Mirrors a row of `helm list --all-namespaces`.
#[derive(Serialize, Clone, Debug)]
pub struct HelmReleaseInfo {
    pub namespace: String,
    pub name: String,
    pub revision: i64,
    pub status: String,
    pub chart_name: String,
    pub chart_version: String,
    pub app_version: String,
    /// Helm's own summary of what the last operation did ("Install complete",
    /// or an upgrade's failure reason).
    pub description: String,
    pub last_deployed: Option<String>,
    pub first_deployed: Option<String>,
    /// How many revisions Helm still has stored for this release.
    pub revision_count: i64,
    /// How many of those are in `failed` state.
    ///
    /// Read off the `status` label the listing already walks, so it costs no
    /// extra request. Worth carrying because the current revision alone hides
    /// it completely: a release that failed to upgrade fifteen times and then
    /// succeeded reads as plain `deployed`.
    pub failed_revisions: i64,
    /// Age since `last_deployed`, matching the other tabs' Age columns.
    pub age_days: i64,
    pub age_seconds: i64,
}


/// Everything a pod diagnosis will send, assembled and redacted but not yet
/// sent — returned to the frontend so the exact payload can be inspected
/// first. Sending log data is the highest-exposure thing this app does, so it
/// is shown rather than implied.
#[derive(Serialize, Clone, Debug)]
pub struct ClaudeDiagnosisPayload {
    /// The verbatim user message that will be sent.
    pub prompt: String,
    /// What redaction removed, e.g. "Redacted: 3× email address, 1× JWT".
    pub redaction_summary: String,
    /// Set when logs were trimmed, e.g. "showing the last 200 of 400 lines".
    pub log_note: Option<String>,
    /// Rough size estimate (~4 chars/token) for conveying scale. Not a
    /// count_tokens call — that would send the payload before approval.
    pub approx_tokens: u32,
}

/// One stored revision of a Helm release.
///
/// `description` is the field worth having: on a failure Helm records the
/// actual error there — the RBAC denial, the timeout, the immutable field —
/// and it exists nowhere else once the revision is superseded.
#[derive(Serialize, Clone, Debug)]
pub struct HelmRevisionInfo {
    pub revision: i64,
    pub status: String,
    /// Empty when this revision's payload was not read. The listing knows
    /// every revision's status from its label, but the description costs a
    /// decode, so only the ones worth reading are fetched.
    pub description: String,
    pub deployed_at: Option<String>,
}

/// `helm get values` / `helm get manifest` / `helm get notes` for one release,
/// fetched on demand rather than as part of the list.
#[derive(Serialize, Clone, Debug)]
pub struct HelmReleaseDetail {
    /// User-supplied values (Helm's `config`), rendered as YAML. Empty when
    /// the release was installed with no overrides.
    pub values_yaml: String,
    /// The chart's own default values, for comparison against the above.
    pub default_values_yaml: String,
    pub manifest: String,
    pub notes: String,
    /// What the panel's Overview shows, read from the same payload.
    pub overview: HelmOverview,
}

/// A subchart the chart depends on, with whether Helm enabled it for this release.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HelmDependency {
    pub name: String,
    pub alias: String,
    pub version: String,
    pub repository: String,
    /// The values path that switches it on or off, e.g. `redis.enabled`.
    pub condition: String,
    /// As Helm evaluated it for this release.
    pub enabled: bool,
}

/// One object the release rendered, from its manifest.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HelmResource {
    pub api_version: String,
    pub kind: String,
    /// As written in the manifest; empty when the chart leaves it to the
    /// release namespace, or for a cluster-scoped kind.
    pub namespace: String,
    pub name: String,
    /// Whether the kind is namespaced, from the API server's discovery for
    /// its group and version. `None` when discovery could not say — a CRD
    /// since removed, or a group the reader may not discover.
    pub namespaced: Option<bool>,
}

/// A chart hook and how its last run went.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HelmHook {
    pub name: String,
    pub kind: String,
    /// `pre-install`, `post-upgrade`, `test`…
    pub events: Vec<String>,
    /// `Succeeded`, `Failed`, `Running`; empty if it has not run.
    pub phase: String,
    pub completed_at: Option<String>,
}

/// One stored revision, from its Secret's labels alone.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HelmHistoryEntry {
    pub revision: i64,
    pub status: String,
    /// Helm's `modifiedAt` label, RFC 3339 UTC.
    pub modified_at: Option<String>,
}

/// What a release's payload buries. Mirrors `HelmOverview` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HelmOverview {
    pub status: String,
    pub description: String,
    pub first_deployed: Option<String>,
    pub last_deployed: Option<String>,
    pub chart_name: String,
    pub chart_version: String,
    pub app_version: String,
    pub chart_description: String,
    pub home: String,
    pub sources: Vec<String>,
    /// The chart's Kubernetes version constraint, e.g. `>=1.25.0-0`.
    pub kube_version: String,
    pub deprecated: bool,
    pub dependencies: Vec<HelmDependency>,
    /// Top-level keys of the user-supplied values.
    pub overridden_keys: Vec<String>,
    pub resources: Vec<HelmResource>,
    pub hooks: Vec<HelmHook>,
    /// Every stored revision, newest first.
    pub history: Vec<HelmHistoryEntry>,
    /// Why the history could not be listed, when it could not.
    pub history_error: Option<String>,
}

/// A Namespace. Mirrors `NamespaceInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct NamespaceInfo {
    pub name: String,
    /// `Active`, or `Terminating` while its contents are being deleted — a
    /// namespace stuck there is the usual reason to come looking.
    pub status: String,
    /// `key=value`, sorted, for display and filtering.
    pub labels: Vec<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A Service. Mirrors `ServiceInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ServiceInfo {
    pub namespace: String,
    pub name: String,
    /// `ClusterIP`, `NodePort`, `LoadBalancer` or `ExternalName`.
    pub service_type: String,
    /// `None` for a headless Service, as kubectl prints it.
    pub cluster_ip: String,
    /// What reaches it from outside: a LoadBalancer's assigned IPs or
    /// hostnames, `spec.externalIPs`, or an ExternalName's target. Empty when
    /// there is none — including a LoadBalancer still waiting for one.
    pub external: Vec<String>,
    /// kubectl's `PORT(S)` shape: `80/TCP`, or `80:30080/TCP` with a node port.
    pub ports: Vec<String>,
    /// `key=value`, sorted. Empty for a selector-less Service.
    pub selector: Vec<String>,
    /// A LoadBalancer with no address yet: provisioning, or stuck.
    pub pending_load_balancer: bool,
    /// Ready endpoints behind it, from its EndpointSlices. `None` when there is
    /// nothing to count against — no selector, or an ExternalName — or when
    /// EndpointSlices could not be listed.
    pub endpoints_ready: Option<i64>,
    pub endpoints_total: Option<i64>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// One `host` + `path` → backend line of an Ingress.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct IngressRuleInfo {
    /// `*` for a rule with no host.
    pub host: String,
    pub path: String,
    /// `service:port`, or `Kind/name` for a resource backend.
    pub backend: String,
}

/// An Ingress (networking.k8s.io/v1). Mirrors `IngressInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct IngressInfo {
    pub namespace: String,
    pub name: String,
    /// `spec.ingressClassName`, falling back to the older
    /// `kubernetes.io/ingress.class` annotation. Empty: the cluster default.
    pub class: String,
    /// Every host its rules name, deduplicated; `*` for a host-less rule.
    pub hosts: Vec<String>,
    /// What the controller published in `status.loadBalancer`: IPs or
    /// hostnames. Empty until a controller has picked it up.
    pub address: Vec<String>,
    pub tls: bool,
    pub rules: Vec<IngressRuleInfo>,
    pub default_backend: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// Everything the Gateways and Routes tabs show for one cluster, read at
/// once. Mirrors `GatewayApiResult` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct GatewayApiResult {
    /// The `gateway.networking.k8s.io` group is served at all.
    pub installed: bool,
    /// Kinds that are served but failed to list, one line each; the others
    /// are still here.
    pub error: Option<String>,
    pub classes: Vec<GatewayClassInfo>,
    pub gateways: Vec<GatewayInfo>,
    pub routes: Vec<RouteInfo>,
}

/// A GatewayClass. Mirrors `GatewayClassInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct GatewayClassInfo {
    pub name: String,
    /// `spec.controllerName`: the implementation that runs its Gateways.
    pub controller: String,
    pub description: String,
    pub conditions: Vec<PodConditionInfo>,
    pub healthy: bool,
    /// The first condition that is not True, or why there are none.
    pub problem: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A Gateway. Mirrors `GatewayInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct GatewayInfo {
    pub namespace: String,
    pub name: String,
    pub class: String,
    /// `status.addresses`: what the controller published. Empty until then.
    pub addresses: Vec<String>,
    pub listeners: Vec<GatewayListenerInfo>,
    /// Summed over its listeners, as each listener's status counts them.
    pub attached_routes: i64,
    pub conditions: Vec<PodConditionInfo>,
    pub healthy: bool,
    /// Its own first condition that is not True, else a listener's.
    pub problem: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// One listener of a Gateway: its spec, and what its status says.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct GatewayListenerInfo {
    pub name: String,
    pub protocol: String,
    pub port: i64,
    pub hostname: String,
    /// `Terminate` or `Passthrough`; empty without TLS.
    pub tls_mode: String,
    /// Certificate references by name (`ns/name` across namespaces); never
    /// their contents.
    pub certificates: Vec<String>,
    /// `allowedRoutes.namespaces.from`: Same, All or Selector.
    pub allowed_namespaces: String,
    /// None when the controller has not reported on this listener.
    pub attached_routes: Option<i64>,
    pub conditions: Vec<PodConditionInfo>,
    pub problem: Option<String>,
}

/// An HTTPRoute, GRPCRoute, TLSRoute, TCPRoute or UDPRoute. Mirrors
/// `RouteInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RouteInfo {
    pub kind: String,
    pub namespace: String,
    pub name: String,
    pub hostnames: Vec<String>,
    pub parents: Vec<RouteParentInfo>,
    pub rules: Vec<RouteRuleInfo>,
    pub healthy: bool,
    /// The first parent's problem, named by the parent.
    pub problem: Option<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A parent a route attaches to (a Gateway, usually), and what that parent's
/// controller reported about the attachment.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RouteParentInfo {
    /// `gateway.networking.k8s.io` unless the route names another group.
    pub group: String,
    pub kind: String,
    pub namespace: String,
    pub name: String,
    /// `sectionName` and/or `port`: the listener it picks. Empty for all.
    pub section: String,
    /// The same two as given, for finding the listeners it picks.
    #[serde(skip)]
    pub section_name: String,
    #[serde(skip)]
    pub port: Option<i64>,
    pub controller: String,
    pub conditions: Vec<PodConditionInfo>,
    /// The first condition that is not True, or that nothing reported.
    pub problem: Option<String>,
}

/// One rule of a route: what it matches, what it does, where it sends.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RouteRuleInfo {
    pub name: String,
    /// Each match on its own line: `GET PathPrefix /api header x-env=canary`.
    /// Empty for the kinds that have none (TLS, TCP, UDP).
    pub matches: Vec<String>,
    /// Each match in a form two routes can be compared by: defaults filled
    /// in, headers and query parameters sorted, header names lowercased. A
    /// rule of a kind without matches has one key that matches everything.
    #[serde(skip)]
    pub match_keys: Vec<String>,
    /// Filter types: RequestRedirect, URLRewrite, RequestHeaderModifier, …
    pub filters: Vec<String>,
    pub backends: Vec<RouteBackendInfo>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct RouteBackendInfo {
    /// Empty, the core group, unless the route names another.
    pub group: String,
    /// `Service` unless the route names another kind.
    pub kind: String,
    /// The route's own namespace unless it names another.
    pub namespace: String,
    pub name: String,
    pub port: Option<i64>,
    pub weight: Option<i64>,
}

/// A PersistentVolumeClaim. Mirrors `PvcInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PvcInfo {
    pub namespace: String,
    pub name: String,
    /// `Bound`, `Pending` or `Lost`.
    pub status: String,
    /// The PersistentVolume it is bound to. Empty until bound.
    pub volume: String,
    /// What the bound volume provides (`status.capacity.storage`). Empty until bound.
    pub capacity: String,
    /// What was asked for (`spec.resources.requests.storage`).
    pub requested: String,
    /// kubectl's abbreviations: RWO, ROX, RWX, RWOP.
    pub access_modes: Vec<String>,
    pub storage_class: String,
    pub volume_mode: String,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A PersistentVolume. Mirrors `PvInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct PvInfo {
    pub name: String,
    pub capacity: String,
    pub access_modes: Vec<String>,
    /// `Retain`, `Delete` or `Recycle`.
    pub reclaim_policy: String,
    /// `Available`, `Bound`, `Released`, `Failed` or `Pending`.
    pub status: String,
    /// The claim it is bound to, as `namespace/name`. Empty when unclaimed.
    pub claim_namespace: String,
    pub claim_name: String,
    pub storage_class: String,
    /// What backs it: the CSI driver (`disk.csi.azure.com`), or the in-tree
    /// volume type for an older volume (`azureDisk`, `nfs`, `hostPath`, …).
    pub source: String,
    /// `status.reason`, set when a volume has Failed.
    pub reason: String,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// One key of a ConfigMap, without its value. Mirrors `ConfigMapKeyInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ConfigMapKeyInfo {
    pub name: String,
    /// Length in bytes: the text for `data`, the decoded bytes for `binaryData`.
    pub bytes: usize,
    /// From `binaryData`, which has no text to show.
    pub binary: bool,
}

/// A ConfigMap, listed with its keys and their sizes but not their values:
/// a cluster's ConfigMaps can run to megabytes (dashboards, CA bundles, whole
/// config files), which the table does not need. Mirrors `ConfigMapInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ConfigMapInfo {
    pub namespace: String,
    pub name: String,
    pub keys: Vec<ConfigMapKeyInfo>,
    pub total_bytes: usize,
    pub immutable: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A ServiceAccount: which Azure identity its pods get, and what it pulls
/// images with. Mirrors `ServiceAccountInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct ServiceAccountInfo {
    pub namespace: String,
    pub name: String,
    /// `azure.workload.identity/client-id`: the managed identity or app its
    /// pods sign in to Azure as, through Workload Identity.
    pub workload_identity_client_id: String,
    /// `azure.workload.identity/tenant-id`, when it overrides the cluster's.
    pub workload_identity_tenant_id: String,
    /// `azure.workload.identity/service-account-token-expiration`, in seconds.
    pub workload_identity_token_expiration: String,
    pub image_pull_secrets: Vec<String>,
    /// Legacy token Secrets listed on the account.
    pub secrets: Vec<String>,
    /// `None` when unset, which Kubernetes treats as true.
    pub automount_token: Option<bool>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A Job or CronJob, a row of the Jobs tab. One shape for both, as the
/// Workloads tab has for its three kinds: the Job fields are empty on a
/// CronJob and the other way round. Mirrors `JobInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct JobInfo {
    /// `Job` or `CronJob`.
    pub kind: String,
    pub namespace: String,
    pub name: String,
    /// What made a Job: `CronJob/<name>`, `ScaledJob/<name>`, or empty.
    pub owner: String,
    /// A Job: Running, Complete, Failed, Suspended or Pending. A CronJob:
    /// Active while a run is in progress, Suspended, or Scheduled.
    pub status: String,
    /// False for a failed Job, and for a CronJob whose newest run failed.
    pub healthy: bool,
    /// Why it is not healthy: the Failed condition's reason and message.
    pub failure_message: Option<String>,
    /// A Job's desired completions; `None` for a work-queue Job.
    pub completions: Option<i32>,
    pub succeeded: i32,
    pub failed: i32,
    /// A Job's running pods, or a CronJob's running Jobs.
    pub active: i32,
    /// From a Job's start to its completion, or to now while it runs.
    pub duration_seconds: Option<i64>,
    pub schedule: String,
    pub time_zone: Option<String>,
    pub suspend: bool,
    pub last_schedule_time: Option<String>,
    pub last_successful_time: Option<String>,
    /// A CronJob's Jobs, newest first.
    pub jobs: Vec<String>,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A webhook's CEL matchCondition. Mirrors `WebhookMatchCondition` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct WebhookMatchCondition {
    pub name: String,
    pub expression: String,
}

/// One webhook of a Mutating or ValidatingWebhookConfiguration, and whether
/// the API server can reach it. Mirrors `WebhookInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct WebhookInfo {
    pub name: String,
    /// `ns/name:port/path` for a Service, or the URL.
    pub target: String,
    /// Empty for a URL.
    pub service_namespace: String,
    pub service_name: String,
    pub port: i32,
    /// `Fail` (the default) or `Ignore`.
    pub failure_policy: String,
    pub timeout_seconds: i32,
    pub side_effects: String,
    pub match_policy: String,
    /// `IfNeeded` or `Never`; empty for a validating webhook.
    pub reinvocation_policy: String,
    /// Each rule as `CREATE,UPDATE pods, deployments (groups core, apps)`.
    pub rules: Vec<String>,
    /// As label selector queries; empty matches everything.
    pub namespace_selector: String,
    pub object_selector: String,
    /// Its CEL matchConditions, each with its expression: they can exclude
    /// what both selectors pick, and nothing here evaluates them.
    pub match_conditions: Vec<WebhookMatchCondition>,
    /// How many certificates its caBundle holds, and when the last to
    /// expire does (RFC 3339).
    pub ca_certificates: usize,
    pub ca_expires_at: Option<String>,
    /// Ready endpoints behind its Service's port; `None` for a URL, an
    /// ExternalName, or when they could not be read.
    pub ready_endpoints: Option<usize>,
    pub healthy: bool,
    pub problem: Option<String>,
}

/// A Mutating or ValidatingWebhookConfiguration. Mirrors
/// `WebhookConfigInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct WebhookConfigInfo {
    /// `MutatingWebhookConfiguration` or `ValidatingWebhookConfiguration`.
    pub kind: String,
    pub name: String,
    pub webhooks: Vec<WebhookInfo>,
    pub healthy: bool,
    /// The first failing webhook's problem, by name.
    pub problem: Option<String>,
    /// Whether a failing webhook has failurePolicy Fail, so the API server
    /// rejects what it matches rather than admitting it unchecked.
    pub blocking: bool,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// A PodDisruptionBudget, and whether it lets a drain through. Mirrors
/// `PdbInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct PdbInfo {
    pub namespace: String,
    pub name: String,
    /// As written: a count or a percentage. At most one of the two is set.
    pub min_available: Option<String>,
    pub max_unavailable: Option<String>,
    /// `key=value` and `key In (a,b)` terms.
    pub selector: Vec<String>,
    pub current_healthy: i32,
    pub desired_healthy: i32,
    pub expected_pods: i32,
    /// How many pods may be evicted right now; 0 blocks every voluntary eviction.
    pub disruptions_allowed: i32,
    /// `IfHealthyBudget` (the default) or `AlwaysAllow`.
    pub unhealthy_pod_eviction_policy: String,
    /// The DisruptionAllowed condition's reason and message.
    pub reason: String,
    pub message: String,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// An External Secrets Operator `SecretStore` or `ClusterSecretStore`:
/// where ExternalSecrets read from, and whether ESO can reach it. Mirrors
/// `SecretStoreInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct SecretStoreInfo {
    /// `SecretStore` or `ClusterSecretStore`.
    pub kind: String,
    /// Empty for a ClusterSecretStore.
    pub namespace: String,
    pub name: String,
    /// The `spec.provider` key: `azurekv`, `aws`, `vault`, `gcpsm`…
    pub provider: String,
    /// Where it reads from: an Azure vault URL, a Vault server, an AWS region.
    pub target: String,
    /// How it signs in: `ManagedIdentity`, `WorkloadIdentity`, `ServicePrincipal`…
    pub auth: String,
    /// The identity it signs in as, when it names one.
    pub identity: String,
    pub ready: bool,
    pub reason: String,
    pub message: String,
    /// `ReadOnly`, `WriteOnly` or `ReadWrite`.
    pub capabilities: String,
    pub age_days: i64,
    pub age_seconds: i64,
    pub created_at: Option<String>,
}

/// The SecretStores tab's result. `installed: false` means ESO's CRDs are not
/// registered on the cluster.
#[derive(Serialize, Clone, Debug)]
pub struct SecretStoresResult {
    pub installed: bool,
    pub error: Option<String>,
    pub stores: Vec<SecretStoreInfo>,
}

/// One key of a ConfigMap with its value, for the panel's Data view.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ConfigMapEntry {
    pub key: String,
    /// The text. Empty for a `binaryData` key, which is not shown.
    pub value: String,
    pub binary: bool,
    pub bytes: usize,
}

/// An HPA's YAML and what its panel's Overview shows, from one fetch.
#[derive(Serialize, Clone, Debug)]
pub struct HpaManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    pub detail: HpaDetail,
}

/// One declared metric beside its current reading. Mirrors `HpaMetricRow` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct HpaMetricRow {
    /// `Resource`, `ContainerResource`, `Pods`, `Object` or `External`.
    pub kind: String,
    /// `cpu`, `sidecar/memory`, `queue_length`.
    pub name: String,
    /// `70%`, or a quantity.
    pub target: String,
    /// The same form, or `<unknown>` when the HPA has no reading.
    pub current: String,
}

/// What an HPA's YAML buries. Mirrors `HpaDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct HpaDetail {
    /// The replica bounds and counts, target and last scale, from the same
    /// object as the metrics and conditions below. Not from the table's row,
    /// which refreshes on its own clock: mixing the two could pair one
    /// revision's replica count with another's ScalingLimited message.
    pub target_kind: String,
    pub target_name: String,
    pub min_replicas: i64,
    pub max_replicas: i64,
    pub current_replicas: i64,
    pub desired_replicas: i64,
    pub last_scale_at: Option<String>,
    pub metrics: Vec<HpaMetricRow>,
    /// How it scales up and down, one line per rule — or Kubernetes' defaults,
    /// said as such, when `behavior` is not set.
    pub scale_up: Vec<String>,
    pub scale_down: Vec<String>,
    pub behavior_is_default: bool,
    pub conditions: Vec<PodConditionInfo>,
    /// The object that owns it, when one does — a KEDA ScaledObject creates and
    /// owns the HPA that does its scaling.
    pub owner_kind: String,
    pub owner_name: String,
}

/// A KEDA object's YAML and what its panel's Overview shows, from one fetch.
#[derive(Serialize, Clone, Debug)]
pub struct KedaManifest {
    pub yaml_full: String,
    pub yaml_without_managed_fields: String,
    pub detail: KedaDetail,
}

/// One trigger of a ScaledObject or ScaledJob. Mirrors `KedaTriggerInfo` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct KedaTriggerInfo {
    /// `azure-servicebus`, `prometheus`, `cpu`, `cron`…
    pub trigger_type: String,
    /// `spec.triggers[].name`, when set.
    pub name: String,
    /// `key=value`, in key order — what the scaler is told to watch.
    pub metadata: Vec<String>,
    /// `TriggerAuthentication/name` or `ClusterTriggerAuthentication/name`.
    pub auth_ref: String,
    /// `AverageValue`, `Value` or `Utilization`, when set.
    pub metric_type: String,
    /// From `status.health`: `Happy` or `Failing`, and how many failures in a
    /// row. Empty when KEDA has not reported on this trigger.
    pub health: String,
    pub failures: Option<i64>,
}

/// What a KEDA object's YAML buries. Mirrors `KedaDetail` in types.ts.
#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct KedaDetail {
    pub target_kind: String,
    pub target_name: String,
    /// With KEDA's defaults applied when unset: min 0, max 100. Both kinds.
    pub min_replicas: i64,
    pub max_replicas: i64,
    /// Replicas while no trigger is active, when set — below `min_replicas`.
    pub idle_replicas: Option<i64>,
    /// Seconds between checks of each trigger; KEDA's default is 30.
    pub polling_interval: i64,
    /// Seconds after the last activity before scaling to idle/zero; default 300.
    /// ScaledObject only.
    pub cooldown_period: Option<i64>,
    /// What KEDA does when a scaler keeps failing, per `fallback.behavior`.
    pub fallback: String,
    /// Set by the `autoscaling.keda.sh/paused` annotation (parsed as KEDA
    /// parses it), or by `paused-replicas` on a ScaledObject.
    pub paused: bool,
    pub paused_replicas: Option<String>,
    /// The HPA KEDA created to do the scaling (`status.hpaName`). ScaledObject only.
    pub hpa_name: String,
    pub last_active: Option<String>,
    /// ScaledJob: `default`, `custom`, `accurate` or `eager`.
    pub scaling_strategy: String,
    pub triggers: Vec<KedaTriggerInfo>,
    pub conditions: Vec<PodConditionInfo>,
}
