import { Channel, invoke } from "@tauri-apps/api/core";

/**
 * Mirrors `exec::ExecEvent`. `data` is base64 rather than text because the
 * remote stdout is a byte stream: escape sequences and multi-byte characters
 * both split across reads, and decoding per chunk would corrupt them.
 */
export type ExecEvent = { kind: "output"; data: string } | { kind: "exit"; message: string };

export interface ExecStartTarget {
  ctx: string;
  namespace: string;
  pod: string;
  container: string;
  command: string[];
}
import type {
  AiAuthState,
  AiProvider,
  ClaudeDiagnosisPayload,
  ClusterEntry,
  ClusterOverview,
  EventInfo,
  GitOpsAppManifest,
  GitOpsResourceDiff,
  GitOpsResult,
  HpaInfo,
  ExternalSecretDetail,
  ExternalSecretsResult,
  SecretDetail,
  SecretInfo,
  SecretValue,
  HelmReleaseDetail,
  HelmReleaseInfo,
  KedaResult,
  MetricsBackendInfo,
  DrainReport,
  NapNodePoolManifest,
  ObjectManifest,
  HpaManifest,
  KedaManifest,
  NamespaceInfo,
  ServiceInfo,
  GatewayApiResult,
  IngressInfo,
  PvcInfo,
  PvInfo,
  ResourceKind,
  ConfigMapInfo,
  PdbInfo,
  WebhookConfigInfo,
  JobInfo,
  SecretStoresResult,
  ServiceAccountInfo,
  ConfigMapEntry,
  MetricsBackendTestResult,
  MetricsOverTimeResult,
  NapResult,
  NodeInfo,
  NodeManifest,
  PodInfo,
  PodManifest,
  ResourceUsageSummary,
  WorkloadInfo,
  WorkloadManifest,
  WorkloadRevisionInfo,
} from "./types";

export const api = {
  listClusters: () => invoke<ClusterEntry[]>("list_clusters"),
  kubeconfigPath: () => invoke<string | null>("kubeconfig_path"),

  // Write mode. `setWriteEnabled` returns the backend's own view rather than
  // echoing the argument, so the UI can only ever show a state the guard
  // actually holds.
  getWriteEnabled: () => invoke<boolean>("get_write_enabled"),
  setWriteEnabled: (enabled: boolean) => invoke<boolean>("set_write_enabled", { enabled }),
  deletePod: (contextName: string, namespace: string, name: string) =>
    invoke<string>("delete_pod", { contextName, namespace, name }),
  restartWorkload: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<string>("restart_workload", { contextName, kind, namespace, name }),
  scaleWorkload: (contextName: string, kind: string, namespace: string, name: string, replicas: number) =>
    invoke<string>("scale_workload", { contextName, kind, namespace, name, replicas }),
  setNodeSchedulable: (contextName: string, name: string, schedulable: boolean) =>
    invoke<string>("set_node_schedulable", { contextName, name, schedulable }),
  drainNode: (contextName: string, name: string) => invoke<DrainReport>("drain_node", { contextName, name }),
  applyManifest: (contextName: string, apiVersion: string, kind: string, namespace: string, name: string, yaml: string) =>
    invoke<string>("apply_manifest", { contextName, apiVersion, kind, namespace, name, yaml }),
  getOverview: (contextName: string) => invoke<ClusterOverview>("get_cluster_overview", { contextName }),
  getNodes: (contextName: string) => invoke<NodeInfo[]>("get_nodes", { contextName }),
  getNodeManifest: (contextName: string, nodeName: string) =>
    invoke<NodeManifest>("get_node_manifest", { contextName, nodeName }),
  getNodeEvents: (contextName: string, nodeName: string) =>
    invoke<EventInfo[]>("get_node_events", { contextName, nodeName }),
  getPods: (contextName: string, namespace?: string) => invoke<PodInfo[]>("get_pods", { contextName, namespace }),
  /**
   * Same data as `getPods`, but paged server-side. `onPage` fires per page as
   * it arrives, for progressive display.
   *
   * The RESOLVED VALUE is the authoritative complete list — never total up the
   * `onPage` pages instead. Tauri delivers a channel payload over 8KB (which
   * every pod page is) by evaluating JS that makes a second async round trip
   * to fetch the body before invoking the callback, while a command's return
   * value resolves its promise directly. This promise therefore resolves
   * before the final page's callback runs, so page-summing silently loses the
   * last page.
   */
  streamPods: (contextName: string, namespace: string | undefined, onPage: (page: PodInfo[]) => void) => {
    const channel = new Channel<PodInfo[]>();
    channel.onmessage = onPage;
    return invoke<PodInfo[]>("stream_pods", { contextName, namespace, onPage: channel });
  },
  getWorkloads: (contextName: string) => invoke<WorkloadInfo[]>("get_workloads", { contextName }),
  getWorkloadManifest: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<WorkloadManifest>("get_workload_manifest", { contextName, kind, namespace, name }),
  getWorkloadEvents: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<EventInfo[]>("get_workload_events", { contextName, kind, namespace, name }),
  getWorkloadRevisions: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<WorkloadRevisionInfo[]>("get_workload_revisions", { contextName, kind, namespace, name }),
  getEvents: (contextName: string, warningsOnly: boolean) =>
    invoke<EventInfo[]>("get_events", { contextName, warningsOnly }),
  getResourceUsage: (contextName: string) => invoke<ResourceUsageSummary>("get_resource_usage", { contextName }),
  getMetricsOverTime: (contextName: string, rangeMinutes: number, overrideBackend?: MetricsBackendInfo | null) =>
    invoke<MetricsOverTimeResult>("get_metrics_over_time", { contextName, rangeMinutes, overrideBackend }),
  getPodManifest: (contextName: string, namespace: string, podName: string) =>
    invoke<PodManifest>("get_pod_manifest", { contextName, namespace, podName }),
  getPodEvents: (contextName: string, namespace: string, podName: string) =>
    invoke<EventInfo[]>("get_pod_events", { contextName, namespace, podName }),
  getPodLogs: (contextName: string, namespace: string, podName: string, container: string, tail: boolean, lines: number) =>
    invoke<string>("get_pod_logs", { contextName, namespace, podName, container, tail, lines }),
  /** Starts a live-follow log stream; `onLine` fires once per line until `stopPodLogStream` cancels it. */
  startPodLogStream: (
    contextName: string,
    namespace: string,
    podName: string,
    container: string,
    onLine: (line: string) => void,
  ) => {
    const channel = new Channel<string>();
    channel.onmessage = onLine;
    return invoke<number>("start_pod_log_stream", { contextName, namespace, podName, container, onLine: channel });
  },
  stopPodLogStream: (streamId: number) => invoke<void>("stop_pod_log_stream", { streamId }),
  getPodMetricsOverTime: (
    contextName: string,
    namespace: string,
    podName: string,
    rangeMinutes: number,
    overrideBackend?: MetricsBackendInfo | null,
  ) => invoke<MetricsOverTimeResult>("get_pod_metrics_over_time", { contextName, namespace, podName, rangeMinutes, overrideBackend }),
  /** Merged, chronologically-interleaved Head/Tail across every pod passed in, each line prefixed with its source pod. */
  getWorkloadLogs: (
    contextName: string,
    namespace: string,
    podNames: string[],
    container: string,
    tail: boolean,
    lines: number,
  ) => invoke<string>("get_workload_logs", { contextName, namespace, podNames, container, tail, lines }),
  /** Same idea as `startPodLogStream`, but one stream per pod feeding the same `onLine` callback, each line prefixed with its source pod. */
  startWorkloadLogStream: (
    contextName: string,
    namespace: string,
    podNames: string[],
    container: string,
    onLine: (line: string) => void,
  ) => {
    const channel = new Channel<string>();
    channel.onmessage = onLine;
    return invoke<number>("start_workload_log_stream", { contextName, namespace, podNames, container, onLine: channel });
  },
  getNodeMetricsOverTime: (
    contextName: string,
    nodeName: string,
    rangeMinutes: number,
    overrideBackend?: MetricsBackendInfo | null,
  ) => invoke<MetricsOverTimeResult>("get_node_metrics_over_time", { contextName, nodeName, rangeMinutes, overrideBackend }),
  getWorkloadMetricsOverTime: (
    contextName: string,
    kind: string,
    namespace: string,
    name: string,
    rangeMinutes: number,
    overrideBackend?: MetricsBackendInfo | null,
  ) => invoke<MetricsOverTimeResult>("get_workload_metrics_over_time", { contextName, kind, namespace, name, rangeMinutes, overrideBackend }),
  getHelmReleases: (contextName: string) => invoke<HelmReleaseInfo[]>("get_helm_releases", { contextName }),
  getHelmReleaseDetail: (contextName: string, namespace: string, name: string, revision: number) =>
    invoke<HelmReleaseDetail>("get_helm_release_detail", { contextName, namespace, name, revision }),
  listMetricsBackends: (contextName: string) =>
    invoke<MetricsBackendInfo[]>("list_metrics_backends", { contextName }),
  testMetricsBackend: (contextName: string, backend: MetricsBackendInfo) =>
    invoke<MetricsBackendTestResult>("test_metrics_backend", { contextName, backend }),
  aiAuthStatus: () => invoke<AiAuthState>("ai_auth_status"),
  aiSetSettings: (provider: AiProvider, model: string, baseUrl: string) =>
    invoke<AiAuthState>("ai_set_settings", { provider, model, baseUrl }),
  /** Stores a pasted key in the OS keychain; the key is never persisted frontend-side. */
  aiSetApiKey: (provider: AiProvider, apiKey: string) => invoke<AiAuthState>("ai_set_api_key", { provider, apiKey }),
  aiClearApiKey: (provider: AiProvider) => invoke<AiAuthState>("ai_clear_api_key", { provider }),
  /** Assembles the redacted diagnosis payload without sending it, for preview. */
  aiBuildDiagnosis: (contextName: string, namespace: string, podName: string, container: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_diagnosis", { contextName, namespace, podName, container }),
  aiBuildWorkloadDiagnosis: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_workload_diagnosis", { contextName, kind, namespace, name }),
  aiBuildGitOpsDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_gitops_diagnosis", { contextName, namespace, name }),
  aiBuildHelmDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_helm_diagnosis", { contextName, namespace, name }),
  aiBuildNodeDiagnosis: (contextName: string, nodeName: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_node_diagnosis", { contextName, nodeName }),
  aiBuildNapDiagnosis: (contextName: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_nap_diagnosis", { contextName, name }),
  aiBuildHpaDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_hpa_diagnosis", { contextName, namespace, name }),
  aiBuildKedaDiagnosis: (contextName: string, namespace: string, kind: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_keda_diagnosis", { contextName, namespace, kind, name }),
  aiBuildServiceDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_service_diagnosis", { contextName, namespace, name }),
  aiBuildIngressDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_ingress_diagnosis", { contextName, namespace, name }),
  aiBuildGatewayDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_gateway_diagnosis", { contextName, namespace, name }),
  aiBuildRouteDiagnosis: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_route_diagnosis", { contextName, kind, namespace, name }),
  aiBuildNamespaceDiagnosis: (contextName: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_namespace_diagnosis", { contextName, name }),
  aiBuildPvcDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_pvc_diagnosis", { contextName, namespace, name }),
  aiBuildJobDiagnosis: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_job_diagnosis", { contextName, kind, namespace, name }),
  aiBuildExternalSecretDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_external_secret_diagnosis", { contextName, namespace, name }),
  aiBuildPvDiagnosis: (contextName: string, name: string) => invoke<ClaudeDiagnosisPayload>("ai_build_pv_diagnosis", { contextName, name }),
  aiBuildWebhookDiagnosis: (contextName: string, kind: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_webhook_diagnosis", { contextName, kind, name }),
  aiBuildClusterDiagnosis: (contextName: string) => invoke<ClaudeDiagnosisPayload>("ai_build_cluster_diagnosis", { contextName }),
  aiBuildConfigDiagnosis: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_config_diagnosis", { contextName, kind, namespace, name }),
  aiBuildServiceAccountDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_service_account_diagnosis", { contextName, namespace, name }),
  aiBuildSecretStoreDiagnosis: (contextName: string, kind: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_secret_store_diagnosis", { contextName, kind, namespace, name }),
  aiBuildPdbDiagnosis: (contextName: string, namespace: string, name: string) =>
    invoke<ClaudeDiagnosisPayload>("ai_build_pdb_diagnosis", { contextName, namespace, name }),
  /**
   * Sends an already-previewed diagnosis payload; `onToken` fires per text delta.
   *
   * `kind` selects the system prompt on the Rust side — "Pod" or a workload
   * kind. It is not the prompt itself: what the model is told to do stays
   * behind the IPC boundary.
   */
  aiDiagnose: (prompt: string, kind: string, onToken: (chunk: string) => void) => {
    const channel = new Channel<string>();
    channel.onmessage = onToken;
    return invoke<void>("ai_diagnose", { prompt, kind, onToken: channel });
  },
  getNapNodePools: (contextName: string) => invoke<NapResult>("get_nap_node_pools", { contextName }),
  getNapNodePoolManifest: (contextName: string, name: string) =>
    invoke<NapNodePoolManifest>("get_nap_node_pool_manifest", { contextName, name }),
  getNapNodePoolEvents: (contextName: string, name: string) =>
    invoke<EventInfo[]>("get_nap_node_pool_events", { contextName, name }),
  getNapNodePoolMetricsOverTime: (contextName: string, name: string, rangeMinutes: number, overrideBackend?: MetricsBackendInfo | null) =>
    invoke<MetricsOverTimeResult>("get_nap_node_pool_metrics_over_time", { contextName, name, rangeMinutes, overrideBackend }),
  getKedaScaledObjects: (contextName: string) => invoke<KedaResult>("get_keda_scaled_objects", { contextName }),
  getKedaManifest: (contextName: string, namespace: string, kind: string, name: string) =>
    invoke<KedaManifest>("get_keda_manifest", { contextName, namespace, kind, name }),
  getKedaEvents: (contextName: string, namespace: string, kind: string, name: string) =>
    invoke<EventInfo[]>("get_keda_events", { contextName, namespace, kind, name }),
  getSecrets: (contextName: string) => invoke<SecretInfo[]>("get_secrets", { contextName }),
  getSecretDetail: (contextName: string, namespace: string, name: string) =>
    invoke<SecretDetail>("get_secret_detail", { contextName, namespace, name }),
  /** The one call that returns a Secret value — a single key, on an explicit Reveal. */
  getSecretValue: (contextName: string, namespace: string, name: string, key: string) =>
    invoke<SecretValue>("get_secret_value", { contextName, namespace, name, key }),
  /**
   * Adds a key to a Secret (`add`), or gives one it has a new value: text, or
   * base64 for a binary value. Held to `resourceVersion`, so a Secret changed
   * since it was read is refused rather than overwritten. Write mode only.
   */
  setSecretKey: (contextName: string, namespace: string, name: string, key: string, value: string, base64: boolean, add: boolean, resourceVersion: string) =>
    invoke<string>("set_secret_key", { contextName, namespace, name, key, value, base64, add, resourceVersion }),
  removeSecretKey: (contextName: string, namespace: string, name: string, key: string, resourceVersion: string) =>
    invoke<string>("remove_secret_key", { contextName, namespace, name, key, resourceVersion }),
  getNamespaces: (contextName: string) => invoke<NamespaceInfo[]>("get_namespaces", { contextName }),
  getServices: (contextName: string) => invoke<ServiceInfo[]>("get_services", { contextName }),
  getIngresses: (contextName: string) => invoke<IngressInfo[]>("get_ingresses", { contextName }),
  getGatewayApi: (contextName: string) => invoke<GatewayApiResult>("get_gateway_api", { contextName }),
  getPvcs: (contextName: string) => invoke<PvcInfo[]>("get_pvcs", { contextName }),
  getPvs: (contextName: string) => invoke<PvInfo[]>("get_pvs", { contextName }),
  getConfigMaps: (contextName: string) => invoke<ConfigMapInfo[]>("get_configmaps", { contextName }),
  getConfigMapData: (contextName: string, namespace: string, name: string) =>
    invoke<ConfigMapEntry[]>("get_configmap_data", { contextName, namespace, name }),
  /** The shared panel's YAML; `namespace` is "" for Namespace and PersistentVolume. */
  getResourceManifest: (contextName: string, kind: ResourceKind, namespace: string, name: string) =>
    invoke<ObjectManifest>("get_resource_manifest", { contextName, kind, namespace, name }),
  getResourceEvents: (contextName: string, kind: ResourceKind, namespace: string, name: string) =>
    invoke<EventInfo[]>("get_resource_events", { contextName, kind, namespace, name }),
  getExternalSecrets: (contextName: string) => invoke<ExternalSecretsResult>("get_external_secrets", { contextName }),
  getSecretStores: (contextName: string) => invoke<SecretStoresResult>("get_secret_stores", { contextName }),
  getObjectEvents: (contextName: string, kind: string, namespace: string, name: string, uid: string) =>
    invoke<EventInfo[]>("get_object_events", { contextName, kind, namespace, name, uid }),
  getServiceAccounts: (contextName: string) => invoke<ServiceAccountInfo[]>("get_service_accounts", { contextName }),
  getPdbs: (contextName: string) => invoke<PdbInfo[]>("get_pdbs", { contextName }),
  getWebhooks: (contextName: string) => invoke<WebhookConfigInfo[]>("get_webhooks", { contextName }),
  getJobs: (contextName: string) => invoke<JobInfo[]>("get_jobs", { contextName }),
  getExternalSecretDetail: (contextName: string, namespace: string, name: string) =>
    invoke<ExternalSecretDetail>("get_external_secret_detail", { contextName, namespace, name }),
  getExternalSecretEvents: (contextName: string, namespace: string, name: string) =>
    invoke<EventInfo[]>("get_external_secret_events", { contextName, namespace, name }),
  getHpas: (contextName: string) => invoke<HpaInfo[]>("get_hpas", { contextName }),
  getHpaManifest: (contextName: string, namespace: string, name: string) =>
    invoke<HpaManifest>("get_hpa_manifest", { contextName, namespace, name }),
  getHpaEvents: (contextName: string, namespace: string, name: string) =>
    invoke<EventInfo[]>("get_hpa_events", { contextName, namespace, name }),
  getGitOpsApps: (contextName: string) => invoke<GitOpsResult>("get_gitops_apps", { contextName }),
  getGitOpsManifest: (contextName: string, namespace: string, name: string) =>
    invoke<GitOpsAppManifest>("get_gitops_manifest", { contextName, namespace, name }),
  getGitOpsEvents: (contextName: string, namespace: string, name: string) =>
    invoke<EventInfo[]>("get_gitops_events", { contextName, namespace, name }),
  getGitOpsDiff: (contextName: string, namespace: string, name: string) =>
    invoke<GitOpsResourceDiff[]>("get_gitops_diff", { contextName, namespace, name }),
  /**
   * Opens a PTY-backed shell and returns its session id. Write mode is
   * required, and enforced in the backend rather than only here — the UI gate
   * is a courtesy, not the boundary.
   */
  startPodExec: (target: ExecStartTarget, cols: number, rows: number, onEvent: (event: ExecEvent) => void) => {
    const channel = new Channel<ExecEvent>();
    channel.onmessage = onEvent;
    return invoke<number>("start_pod_exec", {
      contextName: target.ctx,
      namespace: target.namespace,
      podName: target.pod,
      container: target.container,
      command: target.command,
      cols,
      rows,
      onEvent: channel,
    });
  },
  sendPodExecStdin: (sessionId: number, data: string) => invoke<void>("send_pod_exec_stdin", { sessionId, data }),
  resizePodExec: (sessionId: number, cols: number, rows: number) =>
    invoke<void>("resize_pod_exec", { sessionId, cols, rows }),
  stopPodExec: (sessionId: number) => invoke<void>("stop_pod_exec", { sessionId }),
};
