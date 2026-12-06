//! A whole cluster's triage: what is wrong across it, for the Overview's
//! Diagnose.
//!
//! Each object has its own diagnosis; this one is for the question before
//! that — "what is wrong with this cluster?" — so it reads the lists the tabs
//! read, keeps only what is failing, and leaves the detail to the object's
//! own diagnosis. Every read fails on its own: a list RBAC forbids is named
//! in its section and the rest are still there.

use crate::k8s;
use crate::kubeconfig::client_for_context;
use crate::models::{EventInfo, NamespaceInfo, NapResult, NodeInfo, PdbInfo, PodInfo, PvcInfo, WebhookConfigInfo, WorkloadInfo};
use k8s_openapi::api::core::v1::ResourceQuota;
use k8s_openapi::kube_aggregator::pkg::apis::apiregistration::v1::APIService;
use kube::api::{Api, ListParams};

/// How far back the Warning events go.
pub(crate) const WARNING_WINDOW_SECONDS: i64 = 3600;

/// Everything a cluster's diagnosis reads.
pub struct ClusterDiagnostics {
    pub version: Result<String, String>,
    pub nodes: Result<Vec<NodeInfo>, String>,
    pub pods: Result<Vec<PodInfo>, String>,
    /// The workloads read, and each kind that could not be listed.
    pub workloads: Result<(Vec<WorkloadInfo>, Vec<String>), String>,
    /// Warning events, newest first, as many as the Events tab keeps.
    pub warnings: Result<Vec<EventInfo>, String>,
    pub api_services: Result<Vec<APIService>, String>,
    pub webhooks: Result<Vec<WebhookConfigInfo>, String>,
    pub pdbs: Result<Vec<PdbInfo>, String>,
    pub quotas: Result<Vec<ResourceQuota>, String>,
    pub namespaces: Result<Vec<NamespaceInfo>, String>,
    pub pvcs: Result<Vec<PvcInfo>, String>,
    pub nap: Result<NapResult, String>,
}

/// Whether a pod is failing, as the Pods tab judges it: not running or
/// done, or a container in a failing state.
pub(crate) fn pod_is_failing(p: &PodInfo) -> bool {
    !(p.phase == "Running" || p.phase == "Succeeded") || p.failure_message.is_some()
}

/// What a failing pod is failing with, to group it by: its container's
/// reason (`CrashLoopBackOff`, `Error (exit 1)`), its pod-level reason
/// (`Evicted`), or its phase.
///
/// A container failure is reported as `container: Reason: message`, so the
/// container's name is dropped first — grouping by it puts every pod of a
/// Deployment in a group of its own name, whatever each fails with.
pub(crate) fn pod_failure_reason(p: &PodInfo) -> String {
    if let Some(m) = p.failure_message.as_deref() {
        let m = match p.failure_container.as_deref() {
            Some(c) => m.strip_prefix(c).and_then(|rest| rest.strip_prefix(": ")).unwrap_or(m),
            None => m,
        };
        let reason = m.split(':').next().unwrap_or(m).trim();
        // A reason is one word, or one word and its exit code.
        let word = reason.split(" (exit ").next().unwrap_or(reason);
        if !word.is_empty() && !word.contains(' ') {
            return reason.to_string();
        }
    }
    p.status_reason.clone().filter(|r| !r.is_empty()).unwrap_or_else(|| p.phase.clone())
}

pub async fn get_cluster_diagnostics(context_name: &str) -> Result<ClusterDiagnostics, String> {
    let client = client_for_context(context_name).await?;
    let all = ListParams::default();
    let api_services_api: Api<APIService> = Api::all(client.clone());
    let quotas_api: Api<ResourceQuota> = Api::all(client.clone());
    let version = async { client.apiserver_version().await.map(|v| v.git_version).map_err(|e| format!("Failed to read the API server's version: {e}")) };
    let (version, nodes, pods, workloads, warnings, api_services, webhooks, pdbs, quotas, namespaces, pvcs, nap) = tokio::join!(
        version,
        k8s::get_nodes(context_name),
        k8s::get_pods(context_name, None),
        k8s::get_workloads_and_errors(context_name),
        k8s::get_events(context_name, true),
        api_services_api.list(&all),
        crate::webhooks::read_webhooks(&client),
        crate::resources::get_pdbs(context_name),
        quotas_api.list(&all),
        crate::resources::get_namespaces(context_name),
        crate::resources::get_pvcs(context_name),
        k8s::get_nap_node_pools(context_name),
    );
    Ok(ClusterDiagnostics {
        version,
        nodes,
        pods,
        workloads,
        warnings,
        api_services: api_services.map(|l| l.items).map_err(|e| format!("Failed to list APIServices: {e}")),
        webhooks,
        pdbs,
        quotas: quotas.map(|l| l.items).map_err(|e| format!("Failed to list ResourceQuotas: {e}")),
        namespaces,
        pvcs,
        nap,
    })
}

#[cfg(test)]
mod tests {
    /// Builds the cluster diagnosis payload and prints counts only:
    /// CLUSTER_DIAG_TEST_CONTEXT=<context> cargo test --lib
    /// cluster_diagnosis::tests::cluster_diagnosis_against_a_live_cluster -- --ignored --exact --nocapture
    #[tokio::test]
    #[ignore = "needs a reachable cluster; set CLUSTER_DIAG_TEST_CONTEXT to run"]
    async fn cluster_diagnosis_against_a_live_cluster() {
        let Ok(ctx) = std::env::var("CLUSTER_DIAG_TEST_CONTEXT") else { return };
        let d = super::get_cluster_diagnostics(&ctx).await.expect("diagnostics");
        let len = |r: Result<usize, &String>| r.map_err(|e| e.chars().take(80).collect::<String>());
        println!(
            "nodes={:?} pods={:?} failing pods={:?} workloads={:?} short={:?} warnings={:?} apiservices={:?} webhooks={:?} pdbs={:?} quotas={:?} namespaces={:?} pvcs={:?} nap installed={:?}",
            len(d.nodes.as_ref().map(Vec::len)),
            len(d.pods.as_ref().map(Vec::len)),
            len(d.pods.as_ref().map(|p| p.iter().filter(|p| super::pod_is_failing(p)).count())),
            len(d.workloads.as_ref().map(|(w, _)| w.len())),
            len(d.workloads.as_ref().map(|(w, _)| w.iter().filter(|w| !w.healthy && w.desired > 0).count())),
            len(d.warnings.as_ref().map(Vec::len)),
            len(d.api_services.as_ref().map(Vec::len)),
            len(d.webhooks.as_ref().map(Vec::len)),
            len(d.pdbs.as_ref().map(Vec::len)),
            len(d.quotas.as_ref().map(Vec::len)),
            len(d.namespaces.as_ref().map(Vec::len)),
            len(d.pvcs.as_ref().map(Vec::len)),
            d.nap.as_ref().map(|n| n.installed).ok(),
        );
        let p = crate::claude::build_cluster_diagnosis_payload(&ctx).await.expect("payload");
        let sections: Vec<(String, usize)> = p.prompt.split("\n## ").skip(1).map(|sec| (sec.lines().next().unwrap_or_default().chars().take(28).collect(), sec.lines().count() - 1)).collect();
        // A read that failed renders as "(<what> unavailable: <error>)" on a
        // line of its own; an event message that says "unavailable" is not one.
        let failed: Vec<String> = p
            .prompt
            .split("\n## ")
            .skip(1)
            .filter(|sec| sec.lines().any(|l| l.starts_with('(') && l.contains(" unavailable: ")))
            .map(|sec| sec.lines().next().unwrap_or_default().to_string())
            .collect();
        println!("tokens={} failed sections={failed:?} sections={sections:?}", p.approx_tokens);
        // The reasons and counts each group leads with, never the objects or messages.
        for line in p.prompt.lines().filter(|l| l.starts_with("- ")) {
            let head: String = line.split(", e.g.").next().unwrap_or_default().split(" — ").next().unwrap_or_default().split(':').take(2).collect::<Vec<_>>().join(":");
            let redacted: String = head.split_whitespace().map(|w| if w.contains('/') { "<obj>" } else { w }).collect::<Vec<_>>().join(" ");
            println!("  {}", redacted.chars().take(110).collect::<String>());
        }
        assert!(failed.is_empty(), "sections that could not be read: {failed:?}");
        assert!(p.approx_tokens < 12_000, "the triage stays small: {}", p.approx_tokens);
    }

    fn pod(phase: &str, failure: Option<(&str, &str)>, reason: Option<&str>) -> crate::models::PodInfo {
        crate::models::PodInfo {
            name: "p".into(),
            namespace: "n".into(),
            node: None,
            phase: phase.into(),
            ready: "0/1".into(),
            restarts: 0,
            age_days: 0,
            age_seconds: 0,
            created_at: None,
            owner_kind: None,
            owner_name: None,
            cpu_usage_millicores: None,
            memory_usage_ki: None,
            status_reason: reason.map(str::to_string),
            // A container failure carries its container, as k8s::pod_failure
            // reports it; an empty name stands for a pod-level failure.
            failure_container: failure.map(|(c, _)| c.to_string()).filter(|c| !c.is_empty()),
            failure_message: failure.map(|(c, m)| if c.is_empty() { m.to_string() } else { format!("{c}: {m}") }),
        }
    }

    #[test]
    fn a_failing_pod_is_grouped_by_what_it_fails_with() {
        // The container's name is not the reason: two Deployments' pods
        // crash-looping are one group, not one per container.
        let crash = pod("Running", Some(("barcode-service", "CrashLoopBackOff: back-off 5m0s restarting failed container")), None);
        assert!(super::pod_is_failing(&crash));
        assert_eq!(super::pod_failure_reason(&crash), "CrashLoopBackOff");
        let other = pod("Running", Some(("api", "CrashLoopBackOff: back-off 10s")), None);
        assert_eq!(super::pod_failure_reason(&other), super::pod_failure_reason(&crash));
        // A terminated container keeps its exit code, which tells causes apart.
        let oom = pod("Running", Some(("worker", "OOMKilled (exit 137)")), None);
        assert_eq!(super::pod_failure_reason(&oom), "OOMKilled (exit 137)");
        let error = pod("Running", Some(("worker", "Error (exit 1): config file missing")), None);
        assert_eq!(super::pod_failure_reason(&error), "Error (exit 1)");
        // A container named like a reason is still stripped only once.
        let named = pod("Pending", Some(("ImagePullBackOff", "ErrImagePull: not found")), None);
        assert_eq!(super::pod_failure_reason(&named), "ErrImagePull");
        // Pod-level failures carry no container.
        let unschedulable = pod("Pending", Some(("", "Unschedulable: 0/3 nodes are available")), None);
        assert_eq!(super::pod_failure_reason(&unschedulable), "Unschedulable");
        let evicted = pod("Failed", None, Some("Evicted"));
        assert_eq!(super::pod_failure_reason(&evicted), "Evicted");
        let pending = pod("Pending", None, None);
        assert_eq!(super::pod_failure_reason(&pending), "Pending");
        // A message that does not lead with a reason falls back to the phase.
        let odd = pod("Pending", Some(("", "container is waiting for something")), None);
        assert_eq!(super::pod_failure_reason(&odd), "Pending");
        assert!(!super::pod_is_failing(&pod("Succeeded", None, None)));
    }
}
