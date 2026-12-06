# AKS Fleet Dashboard

A native desktop, multi-cluster Kubernetes dashboard for Azure AKS
fleets — Rust (Tauri) backend talking directly to the Kubernetes API via
[`kube-rs`](https://kube.rs), Tailwind-styled frontend. Think a small,
purpose-built slice of Lens/Headlamp/Aptakube: a cluster switcher in the
sidebar, and per-cluster views for health, nodes, workloads, pods, resource
usage, and events.

It does **not** talk to Azure's control plane itself — it reads whatever
contexts are already in your kubeconfig, exactly like `kubectl` does. That's
deliberate: kubeconfig + `kubelogin`/Azure AD auth is what Lens, Headlamp,
Aptakube, and `kubectl` itself all build on, and it means this app doesn't
need to embed any Azure credentials or auth flows of its own.


## Install

On macOS and Linux, through Homebrew (below). On Windows, through Scoop — see
[Windows (x64)](#windows-x64) for the steps.

```bash
brew trust --tap aavishay/aks-fleet-dashboard
brew tap aavishay/aks-fleet-dashboard
brew install --cask aks-fleet-dashboard
```

Both first steps are one-offs. The order matters and is not the intuitive one:
as of Homebrew 7.0, `brew tap` verifies the tap by loading everything in it,
and loading a cask from an untrusted third-party tap is refused — so tapping
first fails with `invalid syntax in tap!` and deletes the clone it just made.
Trusting first works because `brew trust --tap` only records the name, and
accepts a tap that is not installed yet. Once tapped, the cask goes by its
short name.

To upgrade an existing install to the latest release:

```bash
brew upgrade --cask aks-fleet-dashboard
```

The same commands work on macOS and on Linux amd64 — the cask picks the right
artifact for the platform it is running on. See [macOS](#macos) and
[Linux (amd64)](#linux-amd64) for what differs.

### macOS

Universal build — native on both Apple Silicon and Intel Macs.

The app is ad-hoc signed rather than signed with an Apple Developer ID, so
macOS quarantines it on first launch ("cannot be opened because the developer
cannot be verified"). Clear the flag once after installing:

```bash
xattr -dr com.apple.quarantine "/Applications/AKS Fleet Dashboard.app"
```

### Linux (amd64)

Homebrew installs the AppImage into `~/Applications` and marks it executable.
x86-64 only — there is no arm64 Linux build yet. Two things differ from macOS:

- **API keys need a Secret Service.** Keys for the AI providers go to the
  system credential store, which on Linux means a running D-Bus secret
  service — `gnome-keyring` or `kwallet` on a normal desktop session. Without
  one, saving a key fails; everything else works, and the provider env vars
  (`ANTHROPIC_API_KEY` and friends) are honoured either way.
- **Ctrl replaces Cmd.** Every shortcut that is `⌘` on macOS is `Ctrl` on
  Linux. Press `?` in the app for the list, which labels itself per platform.

The AppImage is built on `ubuntu-22.04`, the oldest runner image GitHub still
offers, so it links against an older glibc than a 24.04 build would and
should reach correspondingly more distros. It needs a normal X11 or Wayland
session.

It is packaged with `linuxdeploy`, which pulls the app's library dependencies
into the image, so a host WebKitGTK install should not be required — but that
has not been confirmed on real hardware, and neither has first launch. If it
fails to start, installing your distribution's `webkit2gtk-4.1` runtime is
the first thing to try, and please open an issue.

### Windows (x64)

Through [Scoop](https://scoop.sh), which plays the part Homebrew does on the
other two platforms. Everything below runs in PowerShell, as your own user —
none of it needs an administrator prompt.

**1. Install Scoop**, if you don't have it yet, and `git`, which Scoop needs
to add a bucket:

```powershell
Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser
Invoke-RestMethod -Uri https://get.scoop.sh | Invoke-Expression
scoop install git
```

**2. Install the app:**

```powershell
scoop bucket add aks-fleet-dashboard https://github.com/aavishay/scoop-aks-fleet-dashboard
scoop install aks-fleet-dashboard
```

**3. Install the Azure CLI, `kubectl` and Azure's `kubelogin`**, which AKS
sign-in runs through:

```powershell
scoop install azure-cli kubectl azure-kubelogin
```

Take `azure-kubelogin`, not `kubelogin`: in Scoop that name belongs to an
unrelated OIDC plugin in the Extras bucket, and AKS sign-in fails with it.
If you'd rather not take `kubectl` and `kubelogin` from Scoop, install just
`azure-cli` here and then run `az aks install-cli`, which downloads those two —
it needs `az` already installed, so it cannot replace it.

**4. Add your clusters to kubeconfig:**

```powershell
az login
az aks get-credentials --resource-group <resource-group> --name <cluster-name>
```

Repeat the second line for every cluster you want in the dashboard. Each run
adds a context to `%USERPROFILE%\.kube\config` — merging into it is the
command's default, and there is no `--merge` flag; check them with
`kubectl config get-contexts`. The app reads that file, or the first one in
`KUBECONFIG` if you set it.

**5. Sign in once from the terminal**, so `kubelogin` has a token before the
app asks for one. Its sign-in prompt goes to a terminal, which the app does not
have:

```powershell
kubectl get nodes --context <cluster-name>
```

**6. Open the app** from the Start menu: **AKS Fleet Dashboard**. If a cluster
later shows "unreachable" because the token expired, run the same `kubectl`
command again and reopen the app.

To upgrade to the latest release:

```powershell
scoop update aks-fleet-dashboard
```

What differs from macOS:

- **Ctrl replaces Cmd**, as on Linux. Press `?` in the app for the list.
- **It renders in WebView2**, the Edge engine Windows 11 and an up-to-date
  Windows 10 already carry. If the window comes up blank, install the
  [WebView2 runtime](https://developer.microsoft.com/microsoft-edge/webview2/).
- **The installer is not code-signed.** Scoop unpacks it rather than running
  it, so installing through Scoop should not prompt. Running the
  `x64-setup.exe` from the release by hand may bring up SmartScreen's
  "Windows protected your PC": choose **More info → Run anyway**.

### Without Homebrew

Releases carry the artifacts directly:
[Releases](https://github.com/aavishay/aks-multicluster-dashboard/releases).
Take the `.dmg`, or the `.app.zip` if you would rather not mount a disk image.
Every release from 0.7.2 onward also carries an `x86_64.AppImage` for Linux —
`chmod +x` it and run it — and from 0.7.40 an `x64-setup.exe` for Windows,
which installs for your user alone and needs no admin rights.

### Optional: AI diagnosis

Any node, namespace, NAP NodePool, workload, pod, Job, CronJob, Service, Ingress, Gateway, Gateway API route, PVC, PersistentVolume, PodDisruptionBudget, admission webhook configuration, ConfigMap, Secret, ServiceAccount, ExternalSecret, SecretStore, ClusterSecretStore, HPA, KEDA
ScaledObject or ScaledJob, Argo CD application or Helm release can be diagnosed by an AI model: open it
and click **Diagnose** in its panel, or press `⌘D` on a focused row. An event offers the diagnosis of the
object it is about the same way — for a pod, with the logs of the container the event names; for a
ReplicaSet, its Deployment's, which covers its ReplicaSets — unless that object has since been deleted.
The app gathers the status, events and manifest behind it, plus what that kind of object needs:

- a pod: its recent logs, and the logs of its previous instance when the
  container has restarted — usually where a crash loop's crash is written;
- a NodePool: its NodeClaims worst first with the state of each one's node,
  the events on them, the pods Karpenter could not place on the pool and why,
  and its node class;
- a Service: its endpoints, the pods its selector matches with their
  readiness and probes — or, when it matches none, the pods and workloads
  that nearly match and the label that keeps each out — whether its target
  ports exist on those pods, and the Ingresses routing to it;
- an Ingress: whether its class exists and its controller is up, the
  controller's own log lines about it, each backend Service with its port and
  ready endpoints, and each TLS Secret — checked by key name and by the
  certificate's public fields (expiry, the hosts it names), never the private
  key — with cert-manager's view of it;
- a Gateway: its GatewayClass and whether its controller accepted it, each
  listener's certificate (checked the same way, with the ReferenceGrant one in
  another namespace needs), the proxies and LoadBalancer Service its
  controller created for it with that Service's events while it has no
  address, the routes attached to it failing first, and the controller's own
  log lines about it;
- a route (HTTPRoute, GRPCRoute, TLSRoute, TCPRoute, UDPRoute): each parent's
  verdict on it, with every listener of its Gateways checked against it —
  whether the parentRef picks it, whether its allowedRoutes admits the
  route's namespace and kind, which of its hostnames it serves — each backend
  Service, mirrored-to ones included, with its port and ready endpoints and
  the ReferenceGrant one in another namespace needs, other routes on the same
  listener claiming an overlapping hostname and the same match, and the
  controller's own log lines about it;
- a Job: its limits, status and conditions — why it failed (backoffLimit,
  activeDeadlineSeconds, its podFailurePolicy) — and its attempts with each
  container's exit code, OOM kills and evictions, with the logs of the worst
  attempt; a CronJob: its schedule and policies, whether it is suspended,
  never scheduled or held back by Forbid, its recent runs, and its newest
  failed run examined the same way;
- a StatefulSet: each ordinal's pod with the revision it runs and the state
  of the node under one stuck terminating, each ordinal's volume claim against
  its template, its governing Service, and the PodDisruptionBudgets over its
  pods;
- a Deployment: its rollout conditions, its ReplicaSets newest first with
  the pods each holds — and, for the newest, any pod it could not create and
  the events that say why — the HPAs that set its replicas, and the
  PodDisruptionBudgets over its pods;
- a DaemonSet: which nodes should run its pod — worked out from its
  nodeSelector, node affinity and tolerations, as its controller does — the
  reasons the others are left out, the nodes that should run one and have
  none, and its pods that are not ready, with their node, revision and
  scheduling message;
- an ExternalSecret: the provider's own sync error, its store with how it
  signs in and whether it is ready (and, for a ClusterSecretStore, whether it
  admits the namespace), the Secrets and ServiceAccount the store signs in
  with, the target Secret's type, key names and owner — never a value — the
  mapped keys it lacks, and ESO's controller with its log lines about it;
- a PersistentVolume: its phase and for how long — a Released one under
  Retain keeps its data and binds no new claim until its claimRef is
  cleared — the claim it is bound to (or, by a claimRef with no uid,
  reserved for) and whether that claim exists and names it back, its
  StorageClass and CSI driver, how many nodes satisfy
  its node affinity (a zonal disk in a zone with no nodes can never attach),
  its VolumeAttachments with their errors, and the pods that mount its claim;
- a Mutating or ValidatingWebhookConfiguration: each webhook's target,
  failurePolicy, timeout, rules, selectors and caBundle (the count and expiry
  of its certificates), and whether a Fail webhook is called for its own pods
  — which then can never come back once they are gone — or for kube-system's;
  each Service it calls with its port, ready endpoints, the pods behind it,
  the events of those not ready and error lines from their logs; the
  cert-manager Certificate its caBundle is injected from; and the Warning
  events anywhere in the cluster that name its webhooks, which is where an
  unreachable webhook's rejections land (reading those needs `list` on
  events cluster-wide);
- a ConfigMap or Secret: who uses it and how — env vars and envFrom, which
  are read only when a container starts, volume mounts, which refresh within
  about a minute, and `subPath` mounts, which never do — so the pods with a
  container that reads it only at start and began before its last recorded
  write are named (that write, from managedFields, is when the contents
  changed at the latest); the keys they ask for that are not there; what writes it (Helm, an ExternalSecret, cert-manager), which
  would undo a manual edit; for a TLS Secret, its certificate against the
  hosts its Ingresses and Gateway listeners serve; and for a Secret, the
  volumes that read it as their credentials (an azureFile share's key, a CSI
  driver's secret) and the PersistentVolumes, StorageClasses, Ingresses,
  Gateway listeners and ServiceAccounts that name it. Key names and sizes
  only: no value is sent;
- a ServiceAccount: the Azure identity it names and the federated
  credential that identity needs for this cluster — the cluster's issuer and
  the account's subject — the pods that run as it with whether each carries
  the `azure.workload.identity/use` label and which containers the webhook
  injected its token into (and whether that token is for the account's
  current client ID), the workloads whose pod template runs as it, the
  Workload Identity webhook, excerpts of its pods' log lines about signing in
  to Azure (`AADSTS…`) or being refused by RBAC, the roles bound to it, and
  its image pull secrets by type. The federated credential itself lives in
  Azure, which the app does not read: the diagnosis says what it must match;
- a SecretStore or ClusterSecretStore: its provider, how it signs in and
  whether it is ready, the Secrets and ServiceAccount it signs in with —
  checked by key name, never a value — the ExternalSecrets that use it with
  the failing ones grouped by their error (one error across all of them is
  the store's; one on a few is theirs), the namespaces a ClusterSecretStore
  refuses that some of them are in, and ESO's controller with its log lines
  about the store. Literal values a store can hold (the fake provider's data,
  a webhook's headers and body) are masked;
- a PodDisruptionBudget: the pods it covers with their readiness and the
  state of their nodes — a drain waiting on it shows as covered pods on
  cordoned nodes — the controllers behind them and the replicas each asks
  for, so a budget that can never allow a disruption is named, and any other
  budget over the same pods;
- a namespace: its ResourceQuotas with what each has used — and a quota on
  requests or limits with no LimitRange default for a pod that sets none —
  its LimitRanges and its Warning events; while it is stuck terminating,
  everything still in it with the objects holding finalizers, the API
  groups that could not be discovered, and the APIServices that are down;
- a PVC: its storage class or why it has none, the volume bound to it and
  the zone it is pinned to, the pods that mount it with the events of those
  not ready — where a failed attach or mount is reported — its volume
  attachments, and how full it is;
- an HPA: the requests and usage of every container in the pods it scales —
  sidecars injected by a webhook included, the usual reason a utilization
  target cannot be computed — any other HPA on the same target, and whether
  the metrics APIs it reads are available;
- a KEDA ScaledObject or ScaledJob: the KEDA operator's own log lines about
  it, where the actual scaler error usually is; where each credential its
  triggers use comes from — a `connectionFromEnv` variable traced to its
  Secret and key, checked by key name and never by value; the HPA it
  generated or the Jobs it ran; and whether KEDA itself is healthy.

A whole cluster can be diagnosed too, from the Overview: **Diagnose** above a
single cluster's tiles, or `⌘D` on a cluster's row when several are selected.
That one is a triage — what is failing across the cluster, so you know which
object to open next — read from the same lists the tabs show: nodes not Ready,
cordoned, reporting a fault condition or near full; failing pods grouped by
what they fail with (`CrashLoopBackOff`, `OOMKilled (exit 137)`,
`Unschedulable`) and pods restarting often; workloads short of replicas; the
last hour's Warning events grouped by reason, each with how many objects it hit
and whether it is new this hour or has been going on for weeks; APIServices
that are not available; admission webhooks failing the checks made on them
(a webhook that calls a URL is not checked); PodDisruptionBudgets that allow no
disruption, with whether an unready pod can still be evicted; ResourceQuotas nearly used up;
namespaces stuck terminating; volume claims not bound; and NodePools not
ready. It names a few objects per group and reads nothing from inside them,
which keeps it to a couple of thousand tokens on a cluster of a thousand pods.

It shows you exactly what will be sent, with a summary of what was redacted.
Nothing leaves the machine until you confirm.

It works with Claude, Gemini, or a local Ollama. Click the AI button in the
top bar to choose one and, for Claude or Gemini, paste an API key (from
[console.anthropic.com](https://console.anthropic.com) or
[aistudio.google.com](https://aistudio.google.com)). The key is stored in your
operating system's credential store — Keychain on macOS, the D-Bus secret
service on Linux, Credential Manager on Windows — never in the app or in a file
it owns.

An exported `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` takes precedence if you'd
rather not store one.

### Prerequisites

A working `kubectl` context per cluster — the app reads your existing
`~/.kube/config` and never stores credentials of its own:

```bash
az aks get-credentials --resource-group <rg> --name <cluster>
```

## Why this is source you build, not a binary we hand you

This was built and validated (`cargo check`, `cargo test`, `cargo clippy`,
`cargo build`, `tsc`, `vite build` — all green) inside a Linux cloud sandbox.
Tauri apps are native per-platform: a Linux build here doesn't produce a
macOS `.app`. To get an app you can double-click on your Mac (M-series), the
`npm run tauri build` step needs to run **on your Mac**, once, with its own
Xcode toolchain. Everything up to that point (all the Rust and TypeScript
logic) is already written and tested — this is a five-minute local build,
not a from-scratch project.

## 1. One-time prerequisites (on your Mac)

```bash
xcode-select --install                     # Xcode command line tools
brew install node rustup-init azure-cli kubelogin
rustup-init -y && source "$HOME/.cargo/env"
```

`kubelogin` is what lets `kubectl`/this app complete the Azure AD login for
each AKS cluster's API server; `az aks get-credentials` wires it in
automatically for AAD-integrated clusters.

## 2. Point kubeconfig at your AKS clusters

```bash
az login --use-device-code
# repeat for every cluster you want in the dashboard:
az aks get-credentials \
  --resource-group <resource-group> \
  --name <cluster-name>
```

Each run merges a context into `~/.kube/config` rather than overwriting it —
that is the command's default, and there is no `--merge` flag — so all your
clusters end up side by side — that's the list the app's
sidebar reads. Verify with `kubectl config get-contexts` before opening the
app.

If you use a non-default kubeconfig location, set `KUBECONFIG` in your shell
before launching the app (`export KUBECONFIG=/path/to/config`); the app
respects it the same way `kubectl` does.

RBAC needed per cluster: read access to `nodes`, `namespaces`, `pods`,
`events`, `deployments`/`statefulsets`/`daemonsets`, and (optional, for the
Resource Usage tab) `metrics.k8s.io` — e.g. bind your Azure AD user/group to
the built-in `view` ClusterRole, or `Azure Kubernetes Service RBAC Reader`
at the Azure role-assignment level.

The PV tab needs cluster-scoped read on `persistentvolumes`, which `view`
does not include, so with it alone that tab shows a permission error while the
others work. The Services tab also reads `endpointslices` to count ready
endpoints; without that, the Endpoints column shows "—" rather than failing.

The Secrets tab needs more than that: both of those roles leave Secrets out
on purpose, so with either one the tab shows a permission error for every
cluster. It needs `list` and `get` on `secrets` — for example
`Azure Kubernetes Service RBAC Writer`, or a role of your own that adds just
those two verbs. Changing a key, in write mode, needs `patch` on `secrets` too.

## 3. Install dependencies and run

```bash
cd aks-multicluster-dashboard
npm install
npm run tauri dev      # dev mode, hot reload
```

## 4. Build the installable app

```bash
npm run tauri build
```

Output lands under `src-tauri/target/release/bundle/` — a `.app` plus a
`.dmg` you can drag into `Applications` or hand to a teammate.

## What each tab shows

The tabs sit in eight groups — Overview, Cluster, Workloads, Network,
Storage, Config, Delivery and Insights — with the active group's tabs on a
second row. A group's badge adds up the problems in its tabs, ⌘1–⌘8 switch
groups (each remembers the tab you last used in it), and ⌘K jumps straight
to any tab. ⌘← and ⌘→ step back and forward through where you have been,
panels included: follow a link from one panel to another and ⌘← returns to
the first, on the same tab and scroll position.

Overview gives per-cluster health at a glance: Kubernetes version, nodes
ready, namespace count, pod health, warning event count. Nodes lists every
node with CPU/memory (capacity, allocatable, and — if `metrics-server` is
running — live usage), zone, instance type, and cordon status; a node's panel
opens on an Overview — why it is not Ready, any memory, disk or PID pressure,
whether it is cordoned, its taints, capacity against allocatable and use
(GPUs included), and the pods on it, the failing ones first. Workloads
covers Deployments/StatefulSets/DaemonSets with desired-vs-ready replica
counts; a workload's panel opens on an Overview — why a rollout is stuck, the
replica counts, strategy and revision, the HPA or KEDA object scaling it, its
pods and the Services that select it, its conditions, and what its pod
template runs and reads. Pods is a live pod table with restarts and per-pod CPU/memory; a pod's
panel opens on an Overview — each container's state, restarts, why it last
exited (OOMKilled, exit code), image and resources, the pod's conditions, its
node and owner, and every ConfigMap, Secret and PVC it uses, each a link.
Jobs lists every Job, failed first: its status, completions and how long it
ran, with the CronJob that made it. CronJobs lists each CronJob's schedule,
when it last ran and last succeeded, and the runs it keeps. A CronJob counts
as failed when its newest run did; its failed runs stay red under Jobs but
are counted once, on the CronJobs badge. A Job's panel links to its pods; a
CronJob's lists the runs it keeps, each opening its own.
Resource
Usage rolls the fleet's CPU/memory usage-vs-allocatable into two bars.
Namespaces lists each namespace with its status, flagging any stuck
Terminating. Webhooks lists the Mutating and ValidatingWebhookConfigurations, each
with its failure policies and the Services it calls, flagging one the API
server cannot reach — its Service is gone, lacks the port, or has no ready
endpoint — or whose caBundle has expired; its panel shows each webhook's
rules, selectors and CA bundle, its Service a link. Services shows type, cluster IP, external address, ports and
ready endpoints, flagging a LoadBalancer still waiting for an address and a
selector that matches no ready pod. Ingress shows class, hosts, the address
its controller published, TLS and backends, flagging one no controller has
picked up. Where the Gateway API is installed, Gateways lists each Gateway
with its class, address, listeners and how many routes attach to it, above
a line naming the GatewayClasses and their controllers; Routes lists
HTTPRoutes, GRPCRoutes and the experimental TLS, TCP and UDP routes with
their hostnames, the Gateways they attach to and the backends they send to.
Both flag any condition that is not True, the controller's own included
(Envoy Gateway's BackendsAvailable, when a backend has no ready endpoints),
or that is True where True is the fault (a listener's Conflicted), and read
a condition the controller wrote for an older spec as not yet decided.
A route's panel shows each Gateway's verdict on it and its rules' matches,
filters and backends, each Service a link; a Gateway's shows its listeners
and the routes attached to it, failing first. PVC and PV list claims and volumes with status, capacity, access
modes and storage class, each linking to the other; a claim not Bound and a
volume Failed or Pending are flagged. ConfigMaps lists each ConfigMap's keys,
total size and whether it is immutable; its values are fetched only when you
open one, where a Data view shows each key's value with a filter over names
and values. Those six share one panel: an Overview of what the row means, the
YAML, and the object's events.
Events surfaces recent cluster events, defaulting to warnings only; an
event's object opens its own panel when the app has one for that kind
(policies and the like stay plain text), a ReplicaSet's opens the
Deployment its name belongs to when the Workloads list has it, and the funnel
beside it narrows the table to that object. An event's reason or message opens
its own panel — the full message, the object and the field within it, how often
and over what span it fired, who reported it, every other event about the same
object, and its YAML. HPA lists
each autoscaler with its replicas and metrics; its panel opens on an Overview —
why it is not scaling when it is not, each metric against its target, the
scale-up and scale-down behavior (Kubernetes' defaults said as such), and the
KEDA ScaledObject that owns it, if one does. KEDA lists ScaledObjects and
ScaledJobs; their panel opens on an Overview — why one is not ready, whether
it is paused or in fallback, what it scales between which bounds and how often
it looks (KEDA's defaults applied where unset), each trigger with its
authentication and whether KEDA can read it, and the HPA it drives. NAP
lists Node Auto Provisioning's Karpenter NodePools with their node counts and
how much of their CPU and memory limits they have provisioned; a pool's panel
opens on an Overview — why it is not ready, whether it has hit a limit, what
nodes it may create (node class, weight, capacity type, requirements, taints
and labels), when Karpenter consolidates or replaces them (its defaults said
as such), and the nodes it has. GitOps
lists Argo CD Applications with their sync and health; an app's panel opens on
an Overview — why it is degraded or out of sync, what the last sync did and
each resource it failed to apply, its sources and destination, how it syncs,
the resources that need attention (each a link when the app deploys to the
cluster it runs in), its images and recent deployments — with a Diff of each
drifted resource beside it. Helm lists every release with its chart, status
and revision count, read straight from Helm's release Secrets; a release's
panel opens on an Overview — why it failed or is stuck pending, which chart
and app version it runs, which values it overrides, what it rendered (its
workloads with whether they are ready, each a link), its hooks and subcharts,
and every stored revision — beside its values, manifest and notes. Secrets
lists every Secret with its type and key count; its panel opens on an
Overview — what the type holds, who writes it (an ExternalSecret, a Helm
release, cert-manager, a ServiceAccount's token), a pull secret's registries,
and every certificate it holds with its names, issuer and expiry, flagged once
expired or within 30 days. Certificates are read in the backend and only their
public fields reach the window. The Keys view shows each key's name and size,
keeps values masked until you reveal one, and forgets them when it closes.
In write mode it also changes a Secret one key at a time — edit a value,
add a key or remove one — each held to the version it was read at, so a
Secret changed since is refused rather than overwritten; the confirmation
says when an owner (Helm, cert-manager) will put its own value back, and that
pods reading it as env vars need a restart. Immutable Secrets, Helm's release
records and Secrets an ExternalSecret writes (one that owns it or names it as
its target) are never written: ESO would put its store's value back, so the
panel links the ExternalSecret instead. Checking needs `list` on
`externalsecrets`; when that fails, the Secret is left unchanged. Helm's own release Secrets are listed without their contents,
which the Helm tab already shows. ServiceAccounts shows each account's Azure
workload identity (its client ID), image pull secrets and whether it mounts a
token. ExternalSecrets lists External Secrets Operator's syncs with their
store, target Secret and whether they are synced; one's panel opens on an
Overview — why a sync fails beside its store's own health, the target Secret
and whether it exists, how often it refreshes, and its creation, deletion and
template behaviour (ESO's defaults said as such). SecretStores lists External Secrets Operator's SecretStores and
ClusterSecretStores with their provider, vault, sign-in method and whether ESO
can reach them; a store's panel lists the ExternalSecrets reading from it. PDB
lists PodDisruptionBudgets with what each allows right now, flagging one that
blocks every eviction — the one a drain or node upgrade will wait on. The
sidebar auto-refreshes cluster health badges, and there's a refresh interval
selector (15s/30s/60s/5m/off) for the active tab, defaulting to 15s.

## What's intentionally not built yet

**Cost.** There's a stub tab explaining why: Kubernetes' own API has no
concept of Azure billing, so this needs the Azure Cost Management REST API
(or an in-cluster tool like OpenCost/Kubecost) rather than kubeconfig access.
A reasonable v2: add `src-tauri/src/cost.rs` with a Rust command that calls
Cost Management's `query` API scoped to each cluster's resource group
(needs an app registration with `Cost Management Reader` on the relevant
subscription(s)), and render it in the existing Cost tab in `src/main.ts`.

**Cluster comparison view.** Right now you switch between clusters one at a
time in the sidebar. A side-by-side or grid view across all clusters for a
single metric (e.g. "pods not ready across the fleet") would be a natural
next step if the single-cluster view proves too narrow day to day.

**Live push updates.** Data refreshes by polling on an interval, not via
Kubernetes watch streams — simpler and fine at this scale, but means events
between polls can be missed. `kube-rs` supports watch streams
(`kube::runtime::watcher`) if this becomes a real gap.

## Project layout

```
src-tauri/src/
  kubeconfig.rs   kubeconfig discovery + per-context kube::Client construction
  k8s.rs          all Kubernetes API calls (nodes, pods, workloads, events, metrics)
  models.rs       data structs shared with the frontend (keep in sync with src/types.ts)
  commands.rs     #[tauri::command] wrappers exposed to the frontend
  lib.rs          Tauri app wiring
src/
  api.ts          typed wrappers around Tauri's invoke()
  types.ts        TypeScript mirror of models.rs
  format.ts       cpu/memory/age/time formatting helpers
  main.ts         all UI state + rendering (single-file, no framework)
  styles.css      Tailwind v4 import + design tokens (dark theme)
```

## Troubleshooting

"No AKS clusters found" on launch means the app couldn't find (or parse)
`~/.kube/config` — check `kubectl config get-contexts` works first. A
cluster showing "unreachable" in the sidebar usually means its Azure AD
token expired; run `kubectl get nodes --context <name>` once to trigger a
fresh `kubelogin` device-code prompt, then reopen the app.

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE)
(`AGPL-3.0-only`).

Copyright (C) 2026 Avishay Ashkenazi

AGPL is strong copyleft: anyone who distributes this — or, under section 13,
runs a modified version as a network service others interact with — must make
the corresponding source available under the same terms.
