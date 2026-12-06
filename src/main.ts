import "./styles.css";
import { ANSI_BASE16, xterm256ToHex } from "./ansi";
import { api } from "./api";
import { closeExec, isExecEnded, isExecOpen, openExec, syncExecFontMetrics } from "./exec";
import { MONO_TEXT_CLASSES } from "./typography";
import { exactTime, formatAgeDetailed, formatBytes, formatKi, formatMillicores, formatPct, relativeTime, timeTitle } from "./format";
import type {
  AiAuthState,
  IngressInfo,
  GatewayApiResult,
  GatewayClassInfo,
  GatewayInfo,
  RouteBackendInfo,
  RouteParentInfo,
  RouteKind,
  RouteInfo,
  NamespaceInfo,
  PvcInfo,
  PvInfo,
  ResourceKind,
  ServiceInfo,
  ConfigMapEntry,
  ContainerDetail,
  HpaManifest,
  HpaMetricRow,
  KedaManifest,
  KedaTriggerInfo,
  PodConditionInfo,
  PodReference,
  ConfigMapInfo,
  PdbInfo,
  WebhookConfigInfo,
  WebhookKind,
  JobInfo,
  SecretStoreInfo,
  SecretStoresResult,
  ServiceAccountInfo,
  AiProvider,
  ClaudeDiagnosisPayload,
  ClusterEntry,
  ClusterOverview,
  EventInfo,
  GitOpsAppInfo,
  GitOpsAppManifest,
  GitOpsSourceInfo,
  GitOpsResourceDiff,
  GitOpsResult,
  ExternalSecretDetail,
  ExternalSecretInfo,
  ExternalSecretsResult,
  HpaInfo,
  KedaResult,
  SecretDetail,
  SecretInfo,
  SecretValue,
  KedaScaledObjectInfo,
  HelmReleaseDetail,
  MetricsBackendInfo,
  MetricsBackendTestResult,
  HelmReleaseInfo,
  MetricSample,
  MetricsOverTimeResult,
  NapNodePoolInfo,
  NapBudget,
  NapNodePoolManifest,
  NapRequirement,
  NapResourceUse,
  NapResult,
  ObjectManifest,
  NodeInfo,
  NodeManifest,
  PodInfo,
  PodManifest,
  ResourceUsageSummary,
  TabId,
  WorkloadInfo,
  WorkloadManifest,
  WorkloadRevisionInfo,
} from "./types";

// ---------------------------------------------------------------------------
// Keyboard conventions
// ---------------------------------------------------------------------------

// One build now renders in WKWebView on macOS and WebKitGTK on Linux, so it
// has to speak both keyboard conventions: Cmd is the primary modifier on
// macOS, Ctrl everywhere else. Read once at load — the platform underneath a
// running window does not change. `navigator.platform` is deprecated but is
// still what every engine reports most reliably here; the userAgent is the
// fallback for whenever it finally goes away.
const IS_MAC = /mac/i.test(navigator.platform || navigator.userAgent);

/** True when the event carries the platform's primary shortcut modifier. */
function hasPrimaryModifier(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey : e.ctrlKey;
}

// Shortcut labels. The macOS glyph sits flush against the key (⌘A), but "Ctrl"
// is a word and needs a separator: a "+" between alphanumerics, a space before
// anything else, because "Ctrl +" reads better than "Ctrl++".
function withMod(key: string): string {
  if (IS_MAC) return `⌘${key}`;
  return /^[A-Za-z0-9]$/.test(key) ? `Ctrl+${key}` : `Ctrl ${key}`;
}

/** Option on macOS, Alt elsewhere — the same physical key, a different name. */
function withAlt(key: string): string {
  if (IS_MAC) return `⌥${key}`;
  return /^[A-Za-z0-9]$/.test(key) ? `Alt+${key}` : `Alt ${key}`;
}

// ---------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------

type Theme = "light" | "dark";

const THEME_STORAGE_KEY = "aks-dashboard-theme";

function getInitialTheme(): Theme {
  const stored = localStorage.getItem(THEME_STORAGE_KEY);
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function applyTheme(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  localStorage.setItem(THEME_STORAGE_KEY, theme);
}

// Set before the first render() so the window never flashes the wrong theme.
const initialTheme = getInitialTheme();
applyTheme(initialTheme);

function toggleTheme() {
  state.theme = state.theme === "light" ? "dark" : "light";
  applyTheme(state.theme);
  render();
}

// ---------------------------------------------------------------------------
// UI scale (zoom)
//
// All of the app's Tailwind text/spacing utilities are rem-based, so setting
// the root element's font-size scales the whole UI proportionally — text,
// padding, gaps and borders together — rather than just growing text into
// unchanged spacing.
//
// Deliberately *not* CSS `zoom`/`transform: scale()`: several places here
// position fixed-position overlays (the enum-filter dropdown panel, the chart
// hover tooltip) from a trigger's `getBoundingClientRect()`, and a zoomed or
// scaled root makes those rects disagree with the viewport coordinates a
// `position: fixed` element is laid out in — so the panel lands away from its
// button. Scaling the rem basis keeps one coordinate space, and stays crisp
// at every step instead of resampling the rendered output.
//
// One numeric ladder backs both entry points: the topbar "A" button cycles
// through it, and Cmd+Plus/Cmd+Minus step along it (Cmd+0 returns to 100%).
// ---------------------------------------------------------------------------

/** Percentages of the browser's default root font-size, ascending. 100 must be present — it's the reset target and the default. */
const UI_SCALE_STEPS = [75, 87.5, 100, 112.5, 125, 150, 175] as const;
const DEFAULT_UI_SCALE = 100;

const UI_SCALE_STORAGE_KEY = "aks-dashboard-ui-scale";
/** Superseded by `UI_SCALE_STORAGE_KEY`; still read once so an existing small/normal/large preference carries over instead of silently resetting. */
const LEGACY_FONT_SIZE_STORAGE_KEY = "aks-dashboard-font-size";

function getInitialUiScale(): number {
  const stored = Number(localStorage.getItem(UI_SCALE_STORAGE_KEY));
  if (UI_SCALE_STEPS.includes(stored as (typeof UI_SCALE_STEPS)[number])) return stored;

  switch (localStorage.getItem(LEGACY_FONT_SIZE_STORAGE_KEY)) {
    case "small":
      return 87.5;
    case "large":
      return 125;
    default:
      return DEFAULT_UI_SCALE;
  }
}

function applyUiScale(scale: number) {
  // Inline style rather than a `data-` attribute plus a stylesheet rule per
  // step, so the ladder can grow by editing one array.
  document.documentElement.style.fontSize = `${scale}%`;
  localStorage.setItem(UI_SCALE_STORAGE_KEY, String(scale));
}

// Set before the first render() so the window never flashes the wrong size.
const initialUiScale = getInitialUiScale();
applyUiScale(initialUiScale);

function setUiScale(scale: number) {
  if (scale === state.uiScale) return;
  state.uiScale = scale;
  applyUiScale(scale);
  // The shell lives outside `#app`, so render() cannot reach it — and its font
  // size is taken from the same rem-based `text-xs` the zoom scales. Left out,
  // the terminal would be the one pane that ignored the zoom.
  syncExecFontMetrics();
  render();
}

/** Nearest ladder index to the current scale, so a value from an older build (or a hand-edited localStorage entry) still steps sensibly. */
function currentUiScaleIndex(): number {
  let nearest = 0;
  UI_SCALE_STEPS.forEach((step, i) => {
    if (Math.abs(step - state.uiScale) < Math.abs(UI_SCALE_STEPS[nearest] - state.uiScale)) nearest = i;
  });
  return nearest;
}

/** Cmd+Plus / Cmd+Minus: one step along the ladder, stopping at either end. */
function stepUiScale(delta: number) {
  const next = currentUiScaleIndex() + delta;
  if (next < 0 || next >= UI_SCALE_STEPS.length) return;
  setUiScale(UI_SCALE_STEPS[next]);
}

/**
 * Back to 100%. Reached from Cmd+0 and from the zoom button.
 *
 * The button resets rather than stepping to the next rung because it now
 * shows the current percentage on its face: its job is to say where you are
 * and give you one click back to normal. Stepping stays on Cmd+ / Cmd−, which
 * is where a reader reaches for it anyway.
 */
function resetUiScale() {
  setUiScale(DEFAULT_UI_SCALE);
}

// ---------------------------------------------------------------------------
// Time-series datasource override
//
// The backend auto-discovers a Prometheus/VictoriaMetrics Service per cluster
// by scoring Service names, which is a heuristic and can pick wrong — on a
// VictoriaMetrics k8s-stack cluster several scrape-target Services match the
// same name substrings as the real query endpoint. An override here wins
// outright and skips discovery entirely, so it also works on a cluster where
// discovery finds nothing at all.
//
// Keyed by kubeconfig context, since each cluster has its own backend.
// ---------------------------------------------------------------------------

const METRICS_BACKEND_STORAGE_KEY = "aks-dashboard-metrics-backends";

function loadMetricsBackendOverrides(): Map<string, MetricsBackendInfo> {
  try {
    const raw = localStorage.getItem(METRICS_BACKEND_STORAGE_KEY);
    if (!raw) return new Map();
    const parsed = JSON.parse(raw) as Record<string, MetricsBackendInfo>;
    return new Map(Object.entries(parsed));
  } catch {
    // A malformed entry (hand-edited, or written by an older build) shouldn't
    // stop the app from starting — fall back to pure auto-discovery.
    return new Map();
  }
}

function saveMetricsBackendOverrides() {
  localStorage.setItem(
    METRICS_BACKEND_STORAGE_KEY,
    JSON.stringify(Object.fromEntries(state.metricsBackendOverrides)),
  );
}

/** The override for a context, or null to let the backend auto-discover. */
function metricsBackendFor(ctx: string): MetricsBackendInfo | null {
  return state.metricsBackendOverrides.get(ctx) ?? null;
}

// ---------------------------------------------------------------------------
// Sidebar collapse
// ---------------------------------------------------------------------------

const SIDEBAR_COLLAPSED_STORAGE_KEY = "aks-dashboard-sidebar-collapsed";

function getInitialSidebarCollapsed(): boolean {
  return localStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY) === "true";
}

function toggleSidebar() {
  state.sidebarCollapsed = !state.sidebarCollapsed;
  localStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, String(state.sidebarCollapsed));
  render();
}

// ---------------------------------------------------------------------------
// Detail panel width
//
// Read here rather than beside the drag itself because `state`'s initializer
// calls `getInitialDetailWidth`, and a `const` declared further down the file
// is still in its temporal dead zone at that point.
// ---------------------------------------------------------------------------

const DETAIL_WIDTH_STORAGE_KEY = "aks-dashboard-detail-width";

/** 48rem — what `max-w-3xl` gave these panels before the width became a preference. */
const DEFAULT_DETAIL_WIDTH = 768;

/**
 * Narrow enough to park a panel beside a table and still read both, wide
 * enough that the header row (title, Restart, Scale…, the write toggle and ✕)
 * does not collapse into itself.
 */
const MIN_DETAIL_WIDTH = 360;

function getInitialDetailWidth(): number {
  const stored = Number(localStorage.getItem(DETAIL_WIDTH_STORAGE_KEY));
  // `Number(null)` and `Number("")` are both 0, so `> 0` covers a missing key
  // as well as a hand-edited junk one.
  return Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_DETAIL_WIDTH;
}

// ---------------------------------------------------------------------------
// Table pagination
//
// Display-only, deliberately: `recordTableSnapshot` keeps recording the whole
// filtered set, so "select all" and "Copy to clipboard" still cover every
// matching row and not just the visible page. Paging that too would quietly
// cap an export at the page size, which is the opposite of what the tables
// are for.
// ---------------------------------------------------------------------------

/**
 * A page holds exactly the rows that fit the table on screen, so there is no
 * page-size setting and nothing to choose. `state.pageSize` is derived from
 * the rendered layout after each render — see `settleAutoPageSize` — and this
 * provisional value only has to survive the very first render, before
 * anything has been measured.
 */
const PROVISIONAL_PAGE_SIZE = 25;

/**
 * Total pages for `total` rows at the current page size.
 *
 * Floored at 1 so an empty table can't report 0 pages, which would clamp
 * `currentPage` to 0 and hand `pageSlice` a negative start offset.
 */
function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / state.pageSize));
}

/** The stored page clamped into range for `total` rows — a filter that shrinks the table can leave it past the end. Pure: never writes state mid-render. */
function currentPage(tab: TabId, total: number): number {
  return Math.min(Math.max(1, state.tablePage[tab] ?? 1), pageCount(total));
}

/**
 * Set while a deliberate page step is rendering, so `settleAutoPageSize` may
 * re-size the page but must not re-anchor it. See the note at that call.
 *
 * Saved and restored rather than simply cleared: the render below can settle
 * recursively, and each nested render must stay inside the step rather than
 * the innermost one declaring it over.
 */
let pageStepInFlight = false;

function setTablePage(tab: TabId, page: number) {
  state.tablePage[tab] = Math.max(1, page);
  const outer = pageStepInFlight;
  pageStepInFlight = true;
  try {
    render();
  } finally {
    pageStepInFlight = outer;
  }
}

/** Back to page 1, for when the row set changes under the reader (a filter edit, say) and holding the old page would land them somewhere unrelated. */
function resetTablePage(tab: TabId) {
  delete state.tablePage[tab];
}

/** The slice of `rows` belonging to this tab's current page. */
function pageSlice<T>(tab: TabId, rows: T[]): T[] {
  const start = (currentPage(tab, rows.length) - 1) * state.pageSize;
  return rows.slice(start, start + state.pageSize);
}

/**
 * The range readout plus prev/next.
 *
 * Rendered for any non-empty table, even one that fits on a single page.
 * That is deliberate: the page size is computed from the height left over
 * for the table, so a bar that appeared and disappeared with the page size
 * would change the very measurement it depends on, and the two could chase
 * each other between renders. Occupying the same space always makes the
 * measurement stable, and the readout is worth showing regardless.
 */
function renderPagination(tab: TabId, total: number): string {
  if (total === 0) return "";
  const pages = pageCount(total);
  const page = currentPage(tab, total);
  const first = (page - 1) * state.pageSize + 1;
  const last = Math.min(total, page * state.pageSize);

  const step = (label: string, target: number, disabled: boolean, title: string) =>
    `<button type="button" title="${esc(title)}" ${disabled ? "disabled" : ""}
       onclick="window.__app.setTablePage(${jsArg(tab)}, ${target})"
       class="rounded border border-gridline px-2 py-1 ${
         disabled ? "cursor-default text-ink-muted opacity-40" : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
       }">${label}</button>`;

  return `
    <div class="mt-2 flex items-center justify-between text-xs text-ink-muted">
      <span class="tabular">${first}–${last} of ${total}</span>
      <span class="flex items-center gap-2">
        ${
          pages > 1
            ? `${step("‹", page - 1, page <= 1, "Previous page")}
               <span class="tabular">Page ${page} of ${pages}</span>
               ${step("›", page + 1, page >= pages, "Next page")}`
            : ""
        }
      </span>
    </div>`;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

/**
 * The Graph tab's state, identical across the Pod, Node and Workload detail
 * panels — each of those interfaces extends this, which is what lets a single
 * `renderMetricsGraphView` serve all three.
 */
interface MetricsViewState {
  metrics: MetricsOverTimeResult | null;
  metricsLoading: boolean;
  metricsError: string | null;
  metricsRangeMinutes: number;
}

/** Every detail panel opens its Graph tab on this window. */
const DEFAULT_METRICS_RANGE_MINUTES = 60;

const EMPTY_METRICS_VIEW_STATE: MetricsViewState = {
  metrics: null,
  metricsLoading: false,
  metricsError: null,
  metricsRangeMinutes: DEFAULT_METRICS_RANGE_MINUTES,
};

interface PodDetailState extends MetricsViewState {
  ctx: string;
  namespace: string;
  name: string;
  view: "overview" | "yaml" | "logs" | "events" | "graph";
  containers: string[];
  activeContainer: string;
  /**
   * The container the pod list says is failing, captured when the panel opens.
   *
   * Held separately from `activeContainer` because the two answer different
   * questions and only one of them survives the reader touching the container
   * picker. It is what the panel's Diagnose falls back to, and it seeds
   * `activeContainer` once the manifest names the containers.
   *
   * Empty when nothing is failing, or when the panel was opened for a pod that
   * is not in the loaded pod list — in which case this behaves exactly as it
   * did before it existed.
   */
  failureContainer: string;
  manifest: PodManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  /** Which match (0-based, in document order) is the "current" one — scrolled to and highlighted distinctly. */
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
  logMode: "head" | "tail";
  logLines: number;
  logText: string;
  logWrap: boolean;
  logSearch: string;
  logSearchIndex: number;
  logLoading: boolean;
  logError: string | null;
  following: boolean;
  /** Set once `start_pod_log_stream` resolves; `stop_pod_log_stream` needs it to cancel the right background task. */
  logStreamId: number | null;
}

interface NodeDetailState extends MetricsViewState {
  ctx: string;
  name: string;
  view: "overview" | "yaml" | "events" | "graph";
  manifest: NodeManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
}

interface WorkloadDetailState extends MetricsViewState {
  ctx: string;
  kind: string;
  namespace: string;
  name: string;
  view: "overview" | "yaml" | "logs" | "events" | "graph" | "revisions";
  manifest: WorkloadManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
  revisions: WorkloadRevisionInfo[] | null;
  revisionsError: string | null;
  revisionsLoading: boolean;
  /** Revision numbers picked for comparison, oldest selection first, at most two. */
  revisionCompare: number[];
  /** Pods owned by this workload, for the pod picker in the Logs tab — fetched lazily, once, the first time that tab is opened. */
  pods: string[] | null;
  podsError: string | null;
  podsLoading: boolean;
  activePod: string;
  /** From `manifest.containers` — same for every pod this workload owns, so there's no per-pod container fetch. */
  activeContainer: string;
  logMode: "head" | "tail";
  logLines: number;
  logText: string;
  logWrap: boolean;
  logSearch: string;
  logSearchIndex: number;
  logLoading: boolean;
  logError: string | null;
  following: boolean;
  logStreamId: number | null;
}

interface GitOpsDetailState {
  ctx: string;
  namespace: string;
  name: string;
  view: "overview" | "yaml" | "events" | "diff";
  manifest: GitOpsAppManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
  /** Every not-Synced resource this app manages. Fetched lazily on first visit to the Diff tab. */
  diff: GitOpsResourceDiff[] | null;
  diffError: string | null;
  diffLoading: boolean;
  /** Which of `diff` is on screen. An app can have several drifted resources. */
  diffResource: number;
  /**
   * Whether to show fields the API server defaulted. Off by default, and
   * purely client-side over two strings already in the payload — the same
   * arrangement as `showManagedFields`, and for the same second reason:
   * refetching on toggle could show a *different* live object than the one
   * the reader is already looking at.
   */
  showServerDefaults: boolean;
}

interface NapDetailState extends MetricsViewState {
  ctx: string;
  name: string;
  view: "overview" | "yaml" | "events" | "graph";
  manifest: NapNodePoolManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
}

/**
 * A KEDA ScaledObject or ScaledJob's detail panel.
 *
 * `targetKind`/`targetName` are copied off the row rather than re-read from
 * the manifest: they decide whether the Graph tab is offered at all, which
 * has to be known before the manifest arrives.
 */
interface HpaDetailState {
  ctx: string;
  namespace: string;
  name: string;
  view: "overview" | "yaml" | "events";
  manifest: HpaManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
}

/** A revealed key's lifecycle. Held only while the panel is open; closing it drops every value. */
type SecretReveal = { status: "loading" } | { status: "shown"; value: SecretValue } | { status: "error"; error: string };

/**
 * The Secret panel. Carries no values of its own: `detail` is key names,
 * sizes and redacted YAML, and a value exists here only once someone reveals
 * that one key.
 */
interface SecretDetailState {
  ctx: string;
  namespace: string;
  name: string;
  /** From the row, so the header is right before the detail call returns. */
  secretType: string;
  view: "overview" | "keys" | "yaml";
  detail: SecretDetail | null;
  detailError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  /**
   * Narrows the Keys view by key *name*. Never matched against values: they
   * are not on the page until revealed, and a filter that found them would
   * be a way to probe a value without revealing it.
   */
  keySearch: string;
  /**
   * The Keys view's cursor, moved by Up/Down and acted on by Enter. Held as the
   * key's *name* rather than an index, so narrowing the filter cannot silently
   * move it onto a different key.
   */
  keyCursor: string | null;
  /**
   * Keyed by the Secret's key name. A `Map`, not an object: `toString`,
   * `constructor` and `__proto__` are all valid Secret key names, and on a
   * plain object the first two resolve to inherited properties before anything
   * is revealed — which read as "shown" and crashed the render on `r.value` —
   * while assigning the third does not create an entry at all.
   */
  revealed: Map<string, SecretReveal>;
  /** A key being added or edited, in write mode. Its value is dropped with the panel, like a revealed one. */
  edit: SecretKeyEdit | null;
}

/**
 * A key being added or given a new value. `resourceVersion` is the Secret's
 * version the editor read — the value's, for a key it has; the panel's, for
 * a new one — and the save is held to it, so a Secret changed since is
 * refused rather than overwritten.
 */
interface SecretKeyEdit {
  /** The key; typed by the reader for a new one. */
  key: string;
  isNew: boolean;
  /** The value as it was read, to show what the save changes; null for a new key or a binary value. */
  original: string | null;
  draft: string;
  /** The draft is base64 — a binary value, which text cannot carry. */
  base64: boolean;
  resourceVersion: string;
  status: "loading" | "ready" | "error";
  error: string | null;
}

interface ExternalSecretDetailState {
  ctx: string;
  namespace: string;
  name: string;
  view: "overview" | "keys" | "yaml" | "events";
  detail: ExternalSecretDetail | null;
  detailError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
  /**
   * Narrows the Keys view. Matched against the Secret key, the remote key and
   * the property alike — unlike the Secret panel's filter, which sees names
   * only: an ExternalSecret holds references, never values, so every column
   * here is safe to search.
   */
  keySearch: string;
  /** Tab lists the Overview reads — the store's and the target Secret's — being fetched because they never loaded. */
  listsLoading: TabId[];
  listErrors: Partial<Record<TabId, string>>;
}

/**
 * The detail panel shared by the Namespaces, Services, Ingress, PVC and PV
 * tabs. One state and one renderer for all five rather than five copies: they
 * differ only in what the Overview lists, which reads the row already loaded
 * for the table, so only the YAML and events are fetched.
 */
interface ResourceDetailState {
  ctx: string;
  kind: ResourceKind;
  /** Empty for the cluster-scoped kinds, Namespace and PersistentVolume. */
  namespace: string;
  name: string;
  /** `data` is the ConfigMap's alone. */
  view: "overview" | "data" | "yaml" | "events";
  /** A ConfigMap's values, fetched when its Data view first opens. */
  data: ConfigMapEntry[] | null;
  dataError: string | null;
  dataLoading: boolean;
  dataSearch: string;
  manifest: ObjectManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
  /** Tab lists the Overview reads that are being fetched for it, because they had never loaded. */
  listsLoading: TabId[];
  /** Why one of those fetches failed. */
  listErrors: Partial<Record<TabId, string>>;
}

interface KedaDetailState extends MetricsViewState {
  ctx: string;
  namespace: string;
  kind: string;
  name: string;
  targetKind: string;
  targetName: string;
  view: "overview" | "yaml" | "events" | "graph";
  manifest: KedaManifest | null;
  manifestError: string | null;
  showManagedFields: boolean;
  yamlSearch: string;
  yamlSearchIndex: number;
  events: EventInfo[] | null;
  eventsError: string | null;
  eventsLoading: boolean;
}

/**
 * A pending cluster change, held until the reader confirms it.
 *
 * The action itself lives in `pendingConfirmAction` rather than in this state:
 * it is a closure over what is being changed, and inline handlers can only
 * carry strings.
 */
/**
 * An in-progress edit of one resource's YAML.
 *
 * There is only ever one, because the detail panels are mutually exclusive —
 * opening another closes this one, and with it the edit.
 */
interface YamlEditState {
  ctx: string;
  kind: string;
  /** Empty for cluster-scoped kinds (Node, NodePool). */
  namespace: string;
  name: string;
  /** Read off the manifest the server sent, and sent back so the save can be refused if the text now names a different resource. A kind alone is not unique — two CRDs can share one. */
  apiVersion: string;
  /** What was on screen when editing began, so the diff has something to compare against. */
  original: string;
  draft: string;
}

interface ConfirmState {
  title: string;
  body: string;
  confirmLabel: string;
  danger: boolean;
  /** Present when the action needs a number — scaling, so far. */
  numberInput: { label: string; value: number } | null;
  /** Present when the action is a change to a document, and seeing what changed is the whole point. */
  diff: { before: string; after: string } | null;
  busy: boolean;
  error: string | null;
}

interface HelmDetailState {
  ctx: string;
  namespace: string;
  name: string;
  revision: number;
  view: "overview" | "values" | "manifest" | "notes";
  detail: HelmReleaseDetail | null;
  detailError: string | null;
  /** Values tab only: show the chart's defaults instead of the user's overrides. */
  showDefaultValues: boolean;
  search: string;
  searchIndex: number;
}

/**
 * A diagnosis. It sends logs, manifests and events, so it is a two-step flow:
 * assemble + preview the redacted payload, then send only on an explicit
 * confirmation.
 */
interface ClaudeDiagnoseState {
  ctx: string;
  namespace: string;
  /** "Pod", or the workload kind. Picks the payload builder, and the system prompt the backend uses. */
  kind: string;
  name: string;
  /** The pod's container. Empty for a workload — the builder takes the first container off the pod template. */
  container: string;
  /** Assembled payload, or null while still being built. */
  payload: ClaudeDiagnosisPayload | null;
  /** True once the user has approved sending. */
  sent: boolean;
  /** Whether the assembled payload is expanded for review. */
  showPayload: boolean;
  answer: string;
  streaming: boolean;
  error: string | null;
}

interface AppState {
  theme: Theme;
  /** Root font-size as a percentage — scales the whole rem-based UI. One of `UI_SCALE_STEPS`. */
  uiScale: number;
  sidebarCollapsed: boolean;
  loadingClusters: boolean;
  clusterListError: string | null;
  kubeconfigPath: string | null;
  clusters: ClusterEntry[];
  /** Substring filter over the sidebar's cluster list (context/cluster name); purely a display filter, doesn't affect selection. */
  clusterFilter: string;
  selectedContexts: Set<string>;
  /** Contexts currently retrying a failed connection via the sidebar's Reconnect button. */
  reconnecting: Set<string>;
  /** Cmd+S cluster quick-switcher; null when closed. Toggling a cluster doesn't close it, so several can be picked in one go. */
  clusterPalette: {
    query: string;
    highlightedIndex: number;
    /** The selection as it stood when the palette opened, listed first — see `clusterPaletteVisible`. */
    selectedAtOpen: Set<string>;
  } | null;
  /** The ⌘K tab switcher. */
  tabPalette: { query: string; highlightedIndex: number } | null;
  activeTab: TabId;
  overviews: Map<string, ClusterOverview>;
  nodes: Map<string, NodeInfo[]>;
  pods: Map<string, PodInfo[]>;
  /**
   * Contexts where every page of a pods fetch has actually landed — NOT the
   * same as `pods.has(ctx)`, which goes true after just the first page of a
   * first load. Governs whether the next pods fetch for a context is
   * treated as a first load (progressive render, roll back on error) or a
   * refresh (silent accumulate, preserve stale data on error): a first load
   * interrupted after page one must still count as incomplete, or a later
   * failed refresh would silently and permanently freeze that partial page
   * as if it were the whole cluster.
   */
  podsLoadedComplete: Set<string>;
  /**
   * Every first Pods load still streaming in, per cluster, each with when it
   * began. While a cluster has one, its rows in `state.pods` may be only the
   * pages that have arrived so far — see `podsStillArrivingNote`. A set and not
   * one slot because attempts overlap: with one slot, a newer attempt failing
   * cleared it while an older one was still streaming partial pages.
   */
  podsFirstLoadInFlight: Map<string, Set<{ startedAt: number }>>;
  workloads: Map<string, WorkloadInfo[]>;
  events: Map<string, EventInfo[]>;
  eventsWarningsOnly: boolean;
  nap: Map<string, NapResult>;
  /** Plain list, not a `*Result`: `autoscaling/v2` is never absent. */
  hpa: Map<string, HpaInfo[]>;
  secrets: Map<string, SecretInfo[]>;
  externalSecrets: Map<string, ExternalSecretsResult>;
  namespaces: Map<string, NamespaceInfo[]>;
  services: Map<string, ServiceInfo[]>;
  ingresses: Map<string, IngressInfo[]>;
  gatewayApi: Map<string, GatewayApiResult>;
  pvcs: Map<string, PvcInfo[]>;
  pvs: Map<string, PvInfo[]>;
  configmaps: Map<string, ConfigMapInfo[]>;
  serviceAccounts: Map<string, ServiceAccountInfo[]>;
  pdbs: Map<string, PdbInfo[]>;
  webhooks: Map<string, WebhookConfigInfo[]>;
  jobs: Map<string, JobInfo[]>;
  secretStores: Map<string, SecretStoresResult>;
  keda: Map<string, KedaResult>;
  gitops: Map<string, GitOpsResult>;
  helm: Map<string, HelmReleaseInfo[]>;
  resourceUsage: Map<string, ResourceUsageSummary>;
  metricsOverTime: Map<string, MetricsOverTimeResult>;
  metricsRangeMinutes: number;
  /** Per-context datasource override; absent means auto-discover. */
  metricsBackendOverrides: Map<string, MetricsBackendInfo>;
  /** Context whose datasource editor is open, or null. */
  metricsBackendEditor: string | null;
  /** Candidates discovered for the editor's context, and the probe verdict. */
  metricsBackendCandidates: MetricsBackendInfo[] | null;
  metricsBackendDraft: MetricsBackendInfo | null;
  metricsBackendTest: MetricsBackendTestResult | null;
  metricsBackendTesting: boolean;
  claudeAuth: AiAuthState | null;
  claudePanelOpen: boolean;
  claudeDiagnose: ClaudeDiagnoseState | null;
  sortState: Partial<Record<TabId, SortSpec>>;
  filterState: Partial<Record<TabId, Partial<Record<string, ColumnFilterState>>>>;
  /** filterKey (`${tab}:${col.key}`) of the currently open enum-filter dropdown, or null. */
  openEnumFilter: string | null;
  /** User-dragged width (px) of the slide-over detail panels. Clamped to the viewport on read, not on write. */
  detailPanelWidth: number;
  /** User-resized column widths (px), per tab per column key. Unset columns fall back to `defaultColumnWidth`. */
  columnWidths: Partial<Record<TabId, Record<string, number>>>;
  /** Row keys checked for clipboard copy, per tab. */
  selectedRows: Partial<Record<TabId, Set<string>>>;
  /**
   * How many rows fit the table on screen. Derived from the rendered layout
   * rather than chosen or persisted — see `settleAutoPageSize`.
   */
  pageSize: number;
  /**
   * Current page per table, 1-based. Not persisted: a page number is only
   * meaningful against a particular row set, and both the data and the
   * filters are gone by the next launch. Absent means page 1, and readers
   * clamp it into range rather than writing back during a render.
   */
  tablePage: Partial<Record<TabId, number>>;
  /**
   * Keyboard row cursor per table, as an index into the rows currently
   * RENDERED in that table's `<tbody>` — not into the full filtered set.
   *
   * Indexing what's actually on screen keeps this free of any pagination
   * knowledge: six of the ten tables paginate and four don't, so an index
   * into the filtered set would need to know which is which and offset
   * accordingly — one more parallel list to forget to update. Undefined
   * until the reader first presses Up/Down, so no cursor is drawn before
   * then.
   */
  focusedRow: Partial<Record<TabId, number>>;
  /** When true for a tab, only unhealthy rows (the red status dot) are shown — nodes/pods/workloads. */
  unhealthyOnly: Partial<Record<TabId, boolean>>;
  /** Transient "Copied N rows" / "Copy failed" message, cleared after a couple seconds. */
  copyToast: string | null;
  tabError: string | null;
  /**
   * Source of truth behind `tabError`, one entry per context that failed the
   * current active tab's last fetch attempt. Reconnecting a single cluster
   * needs to update just that context's line without disturbing any other
   * selected cluster's still-valid error — a plain joined string can't do
   * that once it's been concatenated, so this stays structured and
   * `recomputeTabError` derives the display string from it.
   */
  tabErrorsByContext: Map<string, string>;
  tabLoading: boolean;
  /** Which of the selected clusters' fetches haven't settled yet for the tab currently loading, shrinking as each one resolves. */
  tabLoadProgress: { total: number; pending: Set<string> } | null;
  /** `Date.now()` when the current tab load started, so the loading view can show elapsed time. */
  tabLoadStartedAt: number | null;
  lastUpdated: Date | null;
  autoRefreshSeconds: number;
  podDetail: PodDetailState | null;
  nodeDetail: NodeDetailState | null;
  workloadDetail: WorkloadDetailState | null;
  gitOpsDetail: GitOpsDetailState | null;
  /**
   * Whether cluster-changing actions are allowed. Mirrors the backend guard —
   * this copy only decides what the UI offers; `mutate::require_write` is what
   * actually stops a write.
   */
  writeEnabled: boolean;
  /** Whether the YAML pane wraps long lines. Off by default in both modes, so a 900-character last-applied-configuration annotation stays on one line you can skip past rather than a wall you have to scroll through. */
  yamlWrap: boolean;
  /** The `?` reference. There are more bindings here than anyone will discover by accident, and none of them announce themselves. */
  shortcutsOpen: boolean;
  confirm: ConfirmState | null;
  yamlEdit: YamlEditState | null;
  napDetail: NapDetailState | null;
  hpaDetail: HpaDetailState | null;
  secretDetail: SecretDetailState | null;
  externalSecretDetail: ExternalSecretDetailState | null;
  /** The one panel the Namespaces, Services, Ingress, PVC and PV tabs share. */
  resourceDetail: ResourceDetailState | null;
  kedaDetail: KedaDetailState | null;
  helmDetail: HelmDetailState | null;
}

const state: AppState = {
  theme: initialTheme,
  uiScale: initialUiScale,
  sidebarCollapsed: getInitialSidebarCollapsed(),
  loadingClusters: true,
  clusterListError: null,
  kubeconfigPath: null,
  clusters: [],
  clusterFilter: "",
  selectedContexts: new Set(),
  reconnecting: new Set(),
  clusterPalette: null,
  tabPalette: null,
  activeTab: "overview",
  overviews: new Map(),
  nodes: new Map(),
  pods: new Map(),
  podsLoadedComplete: new Set(),
  podsFirstLoadInFlight: new Map(),
  workloads: new Map(),
  events: new Map(),
  eventsWarningsOnly: true,
  nap: new Map(),
  hpa: new Map(),
  secrets: new Map(),
  externalSecrets: new Map(),
  namespaces: new Map(),
  services: new Map(),
  ingresses: new Map(),
  gatewayApi: new Map(),
  pvcs: new Map(),
  pvs: new Map(),
  configmaps: new Map(),
  serviceAccounts: new Map(),
  pdbs: new Map(),
  webhooks: new Map(),
  jobs: new Map(),
  secretStores: new Map(),
  keda: new Map(),
  gitops: new Map(),
  helm: new Map(),
  resourceUsage: new Map(),
  metricsOverTime: new Map(),
  metricsRangeMinutes: 60,
  metricsBackendOverrides: loadMetricsBackendOverrides(),
  metricsBackendEditor: null,
  metricsBackendCandidates: null,
  metricsBackendDraft: null,
  metricsBackendTest: null,
  metricsBackendTesting: false,
  claudeAuth: null,
  claudePanelOpen: false,
  claudeDiagnose: null,
  detailPanelWidth: getInitialDetailWidth(),
  sortState: {},
  filterState: {},
  openEnumFilter: null,
  columnWidths: {},
  selectedRows: {},
  pageSize: PROVISIONAL_PAGE_SIZE,
  tablePage: {},
  focusedRow: {},
  unhealthyOnly: {},
  copyToast: null,
  tabError: null,
  tabErrorsByContext: new Map(),
  tabLoading: false,
  tabLoadProgress: null,
  tabLoadStartedAt: null,
  lastUpdated: null,
  // Not persisted, so this is what every launch starts on. Safe to keep this
  // short only because `scheduleAutoRefresh` drops a tick that lands while the
  // previous pass is still fetching: against a slow cluster the pass rate is
  // bounded by how long a pass actually takes, not by this number.
  autoRefreshSeconds: 15,
  podDetail: null,
  nodeDetail: null,
  workloadDetail: null,
  gitOpsDetail: null,
  writeEnabled: false,
  yamlWrap: false,
  shortcutsOpen: false,
  confirm: null,
  yamlEdit: null,
  napDetail: null,
  hpaDetail: null,
  secretDetail: null,
  externalSecretDetail: null,
  resourceDetail: null,
  kedaDetail: null,
  helmDetail: null,
};

let refreshTimer: number | undefined;
/** How many refresh fetches are still in flight, counted by the `loadTabData` and `refreshSidebarBadges` wrappers so every caller is included — not just `runRefreshPass`. A timer tick landing while any is outstanding is dropped rather than stacked on top of it; see `scheduleAutoRefresh`. */
let refreshPassesInFlight = 0;
let requestGeneration = 0;
/** Bumped whenever the cluster selection changes, so a background prefetch loop targeting the old selection stops advancing (see `prefetchOtherTabsInBackground`). */
let backgroundPrefetchGeneration = 0;
/** Bumped on every open/close/switch of the pod detail panel, so a stale async fetch from a since-abandoned pod can't clobber the next one's state. */
let podDetailToken = 0;
/** Same idea as `podDetailToken`, for the node detail panel. */
let nodeDetailToken = 0;
/** Same idea as `podDetailToken`, for the workload detail panel. */
let workloadDetailToken = 0;
/** Same idea as `podDetailToken`, for the GitOps app detail panel. */
let gitOpsDetailToken = 0;
let napDetailToken = 0;
/** Same idea as `podDetailToken`, for the KEDA scaled object detail panel. */
let hpaDetailToken = 0;
let secretDetailToken = 0;
/** The tab the last render showed, so `render` can scroll a newly active tab into view once. */
let lastRenderedActiveTab: TabId | null = null;
let externalSecretDetailToken = 0;
let kedaDetailToken = 0;
let resourceDetailToken = 0;
/** Same idea as `podDetailToken`, for the Helm release detail panel. */
let helmDetailToken = 0;
/** Bumped per diagnosis request, so a stale stream can't append to a newer one. */
let claudeDiagnoseToken = 0;
/** rAF-batches streamed token appends, same as the log-follow path. */
let claudeRenderScheduled = false;
let logRenderScheduled = false;
/** rAF-batches the cluster palette's hover-driven re-renders, same idea as the log-follow path — a fast mouse sweep across several rows shouldn't force a full render() per row. */
let clusterPaletteHoverRenderScheduled = false;
/** Same idea for streamed pod pages: one repaint per frame, not one per arriving page. */
let podsStreamRenderScheduled = false;
/**
 * Set only by an explicit search action (typing a query, next/prev), so the
 * post-render scroll-to-current-match doesn't also fire on an unrelated
 * re-render (e.g. the auto-refresh timer) and yank the reader's scroll
 * position around — the same class of bug the YAML/log scroll-reset fixes
 * elsewhere in this file exist to avoid.
 */
let pendingSearchScroll = false;
/** Same idea as `pendingSearchScroll`, for the cluster palette's arrow-key navigation scrolling its highlighted row into view. */
let pendingClusterPaletteScroll = false;
let pendingTabPaletteScroll = false;
let tabPaletteHoverRenderScheduled = false;
/** Set when the row cursor moves, so the post-render pass scrolls it into view — but only then, never on an ordinary auto-refresh re-render. */
let pendingRowFocusScroll = false;
/**
 * `data-scroll-id` -> edge to snap a log view to on the next render, set
 * whenever fresh Head/Tail content just loaded: "bottom" for Tail, so the
 * most recent output is visible without scrolling down manually (the way a
 * terminal naturally ends up at the last line printed); "top" for Head, so
 * the earliest lines — the whole point of asking for the head — are what's
 * visible without scrolling up first. Consumed in `render()`, and only
 * removed once actually applied to a found element: the panel can open on
 * the YAML tab while logs prefetch silently in the background, so the log
 * `<pre>` may not exist in the DOM yet when its content first arrives, and
 * the pending scroll needs to survive until the Logs tab is actually shown.
 * Follow mode already pins to bottom on every render regardless, so this
 * only matters for a one-shot Head/Tail load.
 */
const pendingLogScroll = new Map<string, "top" | "bottom">();

// Re-renders once a second while a tab is loading, purely so the elapsed-time
// readout in the loading view ticks up — no state besides the clock changes.
// Only actually worth a render while that readout is the thing on screen
// (`renderLoadingState` only shows it pre-first-load, via the same
// `hasAnyDataForTab` check below); a background auto-refresh of an
// already-loaded tab leaves the existing table on screen untouched instead,
// so ticking on every one of its seconds would just be redrawing everything
// else in the app — including any open pod detail panel — for nothing.
let loadingTicker: number | undefined;

function startLoadingTicker() {
  if (loadingTicker !== undefined) return;
  loadingTicker = window.setInterval(() => {
    if (!state.tabLoading) {
      stopLoadingTicker();
    } else if (!hasAnyDataForTab()) {
      render();
    }
  }, 1000);
}

/**
 * Keeps the Pods header's "still loading … (Ns)" count moving while a first
 * load streams in over rows already on screen. Its own timer rather than the
 * loading ticker's: that one runs only while `loadTabData` holds `tabLoading`,
 * and a reconnect starts a load outside it, which left the seconds frozen.
 * Stops itself once no first load is in flight.
 */
let podsArrivingTicker: number | undefined;
function startPodsArrivingTicker() {
  if (podsArrivingTicker !== undefined) return;
  podsArrivingTicker = window.setInterval(() => {
    if (state.podsFirstLoadInFlight.size === 0) {
      window.clearInterval(podsArrivingTicker);
      podsArrivingTicker = undefined;
      // One last render on the way out: a load that a newer pass superseded
      // commits its rows without rendering (the loader renders for the current
      // pass only), which left the note frozen over a list already complete.
      if (state.activeTab === "pods") render();
    } else if (state.activeTab === "pods") {
      render();
    }
  }, 1000);
}

function stopLoadingTicker() {
  if (loadingTicker === undefined) return;
  window.clearInterval(loadingTicker);
  loadingTicker = undefined;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function esc(s: string | null | undefined): string {
  if (s === null || s === undefined) return "";
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * A value safe to splice into an inline event-handler attribute as a JS
 * string-literal argument, e.g. `onclick="fn(${jsArg(x)})"`.
 *
 * `esc()` alone is not enough here even though it escapes quotes: HTML
 * entities are decoded back to literal characters *before* the browser parses
 * the attribute text as JS, so an `esc()`-escaped quote reappears as a real
 * `'` in the JS source and can terminate the string literal early — a classic
 * mixed-context escaping bug, not a hypothetical one. `JSON.stringify`
 * produces a complete JS string literal (quotes, backslashes and control
 * characters all escaped); `esc()` on top of that only neutralizes the outer
 * HTML attribute delimiter, and round-trips cleanly since JSON's escapes are
 * plain backslash sequences that HTML has no reason to alter.
 */
function jsArg(value: string): string {
  return esc(JSON.stringify(value));
}

// ---------------------------------------------------------------------------
// Column sorting
//
// Each table defines its columns as a `value(row)` accessor returning either
// a number or a string. Numeric and enum-like columns (health, phase, kind)
// return a number — a raw metric or a rank in a defined order — so they
// compare numerically; free-text columns return a string and compare via
// localeCompare. The comparator picks based on the runtime type, so callers
// never have to declare a column "type" separately from its accessor.
// ---------------------------------------------------------------------------

type SortDirection = "asc" | "desc";

interface SortSpec {
  column: string;
  direction: SortDirection;
}

/// How a column's values compare (sorting) and how the user narrows them
/// down (filtering): "number" gets a numeric min/max range, "enum" gets a
/// single-select dropdown built from the values actually present, "string"
/// gets a substring search box.
type ColumnFilterType = "string" | "number" | "enum";

interface ColumnDef<T> {
  key: string;
  label: string;
  value: (row: T) => string | number;
  /** Omit for columns not worth filtering (e.g. a derived timestamp). */
  filter?: ColumnFilterType;
  /**
   * Text used when copying rows to the clipboard, if it differs from
   * `value` — e.g. a column whose cell pairs two formatted numbers
   * ("1.20 cores / 3.80 cores") while `value` returns just the raw usage
   * for sorting. Defaults to `String(value(row))`.
   */
  copyText?: (row: T) => string;
  /**
   * Sort key, if it needs finer granularity than `value` — e.g. pod age is
   * filtered in whole days (`value`) but sorted by exact seconds so that
   * two pods both under a day old don't tie. Defaults to `value`.
   */
  sortValue?: (row: T) => string | number;
  /**
   * For an "enum" column whose cell lists several values (a route's
   * Gateways): each one, for the dropdown to offer and the filter to match
   * exactly. A row passes when any of them is selected. Defaults to `value`.
   */
  values?: (row: T) => string[];
}

interface ColumnFilterState {
  text?: string;
  min?: number;
  max?: number;
  enumValues?: Set<string>;
}

/** Set when sorting moved to a column that may be scrolled out of sight, so the next render can bring it back. */
let pendingSortHeaderScroll = false;

/**
 * Moves sorting to the next or previous column.
 *
 * There is no separate "selected column" — the sorted one *is* the selection,
 * which is why this needs no mode to enter or escape and no new indicator: the
 * ▲▼ already in the header is the feedback. Sorting is cheap and reversible,
 * so stepping is also previewing.
 */
function stepSortColumn(delta: number): boolean {
  const tab = state.activeTab;
  const keys = tableSnapshots[tab]?.columnKeys ?? [];
  if (keys.length === 0) return false;

  const current = state.sortState[tab];
  const at = current ? keys.indexOf(current.column) : -1;
  // Unsorted, or sorted by a column this tab no longer draws: come in from the
  // end you are heading away from, so the first press lands somewhere sensible
  // rather than always on column one.
  const next = at < 0 ? (delta > 0 ? 0 : keys.length - 1) : (at + delta + keys.length) % keys.length;

  state.sortState[tab] = { column: keys[next], direction: current?.direction ?? "asc" };
  pendingSortHeaderScroll = true;
  render();
  return true;
}

/** Option+Up/Down set the direction outright rather than toggling, so the keys mean the same thing every time — and they match the ▲▼ they produce. */
function setSortDirection(direction: "asc" | "desc"): boolean {
  const tab = state.activeTab;
  const keys = tableSnapshots[tab]?.columnKeys ?? [];
  if (keys.length === 0) return false;

  // Nothing sorted yet, or sorted by a column this tab no longer draws — the
  // same case `stepSortColumn` handles, and just as reachable here: a column
  // set can change with the cluster selection, leaving a sort key with no
  // header to mark and no rows to order. Fall back to the first column so the
  // press does something rather than silently nothing.
  const current = state.sortState[tab];
  const column = current && keys.includes(current.column) ? current.column : keys[0];
  state.sortState[tab] = { column, direction };
  pendingSortHeaderScroll = true;
  render();
  return true;
}

function setSort(tab: TabId, column: string) {
  const current = state.sortState[tab];
  state.sortState[tab] =
    current && current.column === column
      ? { column, direction: current.direction === "asc" ? "desc" : "asc" }
      : { column, direction: "asc" };
  render();
}

/**
 * Sorts a table's rows, optionally floating unhealthy ones to the top.
 *
 * `unhealthy` outranks the chosen column rather than acting as a default,
 * which is the point: the status dot has no header, so there is otherwise no
 * way to sort by it at all, and a broken row lands wherever its name or age
 * happens to put it. On any table long enough to page, a not-ready row that
 * lands past page one is a row nobody sees.
 *
 * Reported that way twice, from tables that were *already* sorted by Age — so
 * ordering by health only when no column sort is active would not have helped
 * in either case.
 *
 * The chosen sort still applies in full, within each group. `Array.sort` is
 * stable, so returning 0 for the column comparison — which is what happens
 * when no column sort is active — leaves the rows in the order they arrived.
 */
function sortRows<T>(tab: TabId, rows: T[], columns: ColumnDef<T>[], unhealthy?: (row: T) => boolean): T[] {
  const spec = state.sortState[tab];
  const column = spec ? columns.find((c) => c.key === spec.column) : undefined;
  if (!unhealthy && !column) return rows;

  const sorted = [...rows];
  sorted.sort((a, b) => {
    if (unhealthy) {
      // Unhealthy first: `true` outranks `false`, so b-minus-a.
      const rank = Number(unhealthy(b)) - Number(unhealthy(a));
      if (rank !== 0) return rank;
    }
    if (!spec || !column) return 0;
    const va = (column.sortValue ?? column.value)(a);
    const vb = (column.sortValue ?? column.value)(b);
    const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
    return spec.direction === "asc" ? cmp : -cmp;
  });
  return sorted;
}

function sortableHeaderRow<T>(tab: TabId, columns: ColumnDef<T>[]): string {
  const spec = state.sortState[tab];
  return columns
    .map((c) => {
      const sorted = spec?.column === c.key;
      const indicator = sorted ? (spec.direction === "asc" ? " ▲" : " ▼") : "";
      return `
        <th ${sorted ? "data-sort-active" : ""} class="relative cursor-pointer select-none hover:text-ink-secondary" onclick="window.__app.setSort(${jsArg(tab)},${jsArg(c.key)})">
          <span class="block truncate pr-2">${esc(c.label)}${indicator}</span>
          <span
            onmousedown="event.stopPropagation(); window.__app.startColumnResize(event,${jsArg(tab)},${jsArg(c.key)})"
            onclick="event.stopPropagation()"
            title="Drag to resize"
            class="absolute right-0 top-0 h-full w-2 cursor-col-resize select-none hover:bg-series-blue/50"
          ></span>
        </th>`;
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Column widths
//
// Tables use `table-layout: fixed` with an explicit `<colgroup>` so a
// column's width holds steady across the header/filter/body rows and is
// user-resizable regardless of cell content. Columns without a stored width
// fall back to a per-kind default; the drag itself (`startColumnResize`)
// mutates the live `<col>` elements directly rather than going through
// state+render() on every mousemove, since a full re-render per pixel of
// drag would be visibly janky.
// ---------------------------------------------------------------------------

const MIN_COLUMN_WIDTH = 60;

function defaultColumnWidth<T>(col: ColumnDef<T>): number {
  if (col.key === "message") return 320;
  if (col.key === "name" || col.key === "object" || col.key === "cluster") return 200;
  // A number filter is two side-by-side inputs (min/max), each with a native
  // spinner control eating into its content box. This width (matching the
  // general fallback below) was previously overridden to a narrower value
  // for number-filter columns specifically, which clipped the "min"/"max"
  // placeholder text down to an unreadable sliver — confirmed by rendering
  // the actual filter-cell markup against the app's compiled CSS and
  // measuring it, not just eyeballed. See PR #5 for the numbers.
  return 150;
}

function columnWidth<T>(tab: TabId, col: ColumnDef<T>): number {
  return state.columnWidths[tab]?.[col.key] ?? defaultColumnWidth(col);
}

/**
 * `leadingWidths` covers any unlabeled columns before `columns` (e.g. the
 * status-dot column).
 *
 * Every status column is the dot-only 36px. Five tables used to pass 116,
 * measured to fit the dot, the gap and a row-level Diagnose button, until
 * that button moved into the detail panels: it made a failing row ~2px taller
 * than a healthy one, and `settleAutoPageSize` derives the whole page size
 * from the first rendered row — so the page size flipped between pages and
 * its re-anchor threw the reader back to page 1. See that function for the
 * rest.
 */
function renderColGroup<T>(tab: TabId, columns: ColumnDef<T>[], leadingWidths: number[] = []): string {
  const leading = leadingWidths.map((w) => `<col style="width:${w}px">`).join("");
  const cols = columns
    .map((c) => `<col data-col-width="${tab}:${esc(c.key)}" style="width:${columnWidth(tab, c)}px">`)
    .join("");
  return `<colgroup>${leading}${cols}</colgroup>`;
}

interface ColumnResizeDrag {
  tab: TabId;
  key: string;
  startX: number;
  startWidth: number;
  width: number;
}

let columnResizeDrag: ColumnResizeDrag | null = null;

function startColumnResize(e: MouseEvent, tab: TabId, key: string) {
  e.preventDefault();
  const th = (e.target as HTMLElement).closest("th");
  if (!th) return;
  columnResizeDrag = { tab, key, startX: e.clientX, startWidth: th.getBoundingClientRect().width, width: th.getBoundingClientRect().width };
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
}

document.addEventListener("mousemove", (e) => {
  if (!columnResizeDrag) return;
  const drag = columnResizeDrag;
  drag.width = Math.max(MIN_COLUMN_WIDTH, Math.round(drag.startWidth + (e.clientX - drag.startX)));
  document.querySelectorAll<HTMLElement>(`col[data-col-width="${drag.tab}:${drag.key}"]`).forEach((col) => {
    col.style.width = `${drag.width}px`;
  });
});

document.addEventListener("mouseup", () => {
  if (!columnResizeDrag) return;
  const { tab, key, width } = columnResizeDrag;
  (state.columnWidths[tab] ??= {})[key] = width;
  columnResizeDrag = null;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  render();
});

// ---------------------------------------------------------------------------
// Row selection & clipboard copy
//
// Each table's render pass calls `recordTableSnapshot` with the exact
// filtered+sorted rows it's about to display and a per-row key, so
// `copySelectedRows` can build clipboard text (tab-separated, so it pastes
// cleanly into a spreadsheet) purely from that snapshot — it never needs to
// recompute a table's columns/rows/filters itself.
// ---------------------------------------------------------------------------

interface TableSnapshot {
  headers: string[];
  /** Sort keys in the order the columns are drawn, so Option+Left/Right can step along them. Kept beside the headers rather than read back out of the DOM, which would tie the keyboard to the markup. */
  columnKeys: string[];
  rows: [key: string, cells: string[]][];
}

const tableSnapshots: Partial<Record<TabId, TableSnapshot>> = {};

/** `leading` covers a synthetic first column with no `ColumnDef` of its own (e.g. the status-dot column's text equivalent, "Ready"/"Not ready"). */
function recordTableSnapshot<T>(
  tab: TabId,
  columns: ColumnDef<T>[],
  rows: T[],
  keyOf: (row: T) => string,
  leading?: { header: string; text: (row: T) => string },
) {
  const headers = [...(leading ? [leading.header] : []), ...columns.map((c) => c.label)];
  const rows_: [string, string[]][] = rows.map((row) => [
    keyOf(row),
    [
      ...(leading ? [leading.text(row)] : []),
      ...columns.map((c) => (c.copyText ? c.copyText(row) : String(c.value(row)))),
    ],
  ]);
  tableSnapshots[tab] = { headers, columnKeys: columns.map((c) => c.key), rows: rows_ };
}

function rowSelection(tab: TabId): Set<string> {
  return state.selectedRows[tab] ?? (state.selectedRows[tab] = new Set());
}

function toggleRowSelected(tab: TabId, key: string, checked: boolean) {
  const sel = rowSelection(tab);
  if (checked) sel.add(key);
  else sel.delete(key);
  render();
}

function toggleAllRowsSelected(tab: TabId, checked: boolean) {
  const sel = rowSelection(tab);
  if (checked) {
    for (const [key] of tableSnapshots[tab]?.rows ?? []) sel.add(key);
  } else {
    sel.clear();
  }
  render();
}

function clearRowSelection(tab: TabId) {
  rowSelection(tab).clear();
  render();
}

function showCopyToast(message: string) {
  state.copyToast = message;
  render();
  window.setTimeout(() => {
    if (state.copyToast === message) {
      state.copyToast = null;
      render();
    }
  }, 1800);
}

/**
 * A plain, inline-styled `<table>` — rich-text editors (MS Teams, Outlook,
 * Word, Excel) render this as a real table on paste, since they read the
 * clipboard's `text/html` entry rather than its `text/plain` one. Styles are
 * inlined (no CSS classes/vars) because the pasted markup is copied out of
 * this document entirely, into a target that has no idea what `--gridline`
 * or `.data-table` mean.
 */
function buildClipboardHtmlTable(headers: string[], rows: string[][]): string {
  const cellStyle = "border:1px solid #999999;padding:4px 8px;text-align:left;";
  const thead = `<tr>${headers.map((h) => `<th style="${cellStyle}background:#f2f2f2;font-weight:600;">${esc(h)}</th>`).join("")}</tr>`;
  const tbody = rows
    .map((cells) => `<tr>${cells.map((c) => `<td style="${cellStyle}">${esc(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<table style="border-collapse:collapse;">${`<thead>${thead}</thead><tbody>${tbody}</tbody>`}</table>`;
}

/** Tab-separated plain text, for targets that only read `text/plain` (still pastes fine into a spreadsheet). */
function buildClipboardPlainText(headers: string[], rows: string[][]): string {
  return [headers.join("\t"), ...rows.map((r) => r.join("\t"))].join("\n");
}

/** Plain-text-only clipboard write, with a hidden-textarea fallback for webview contexts that don't grant the async Clipboard API by default. */
async function copyPlainTextToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return ok;
    } catch {
      return false;
    }
  }
}

/**
 * Writes both flavours, so each paste target takes the one it understands: a
 * rich editor (Teams, Outlook, Word) reads `text/html` and keeps the
 * formatting, while an editor or terminal reads `text/plain`.
 *
 * Falls back to plain text alone when the multi-type write is unavailable —
 * some WKWebView versions expose `clipboard.writeText` but not
 * `clipboard.write`, and a webview can deny it outright.
 */
async function copyRichTextToClipboard(text: string, html: string): Promise<boolean> {
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return true;
    } catch {
      // Fall through to the plain-text path below.
    }
  }
  return copyPlainTextToClipboard(text);
}

async function copyTableToClipboard(headers: string[], rows: string[][]): Promise<boolean> {
  return copyRichTextToClipboard(buildClipboardPlainText(headers, rows), buildClipboardHtmlTable(headers, rows));
}

/** Copies the current text of a YAML/Log `<pre>`, identified by its (already-unique) `data-scroll-id`, to the clipboard. Reads live DOM text rather than re-deriving it, so it always matches exactly what's on screen — highlighting spans and all, stripped back down to plain text. */
async function copyPreToClipboard(scrollId: string) {
  const el = document.querySelector(`[data-scroll-id="${scrollId}"]`);
  const text = el instanceof HTMLElement ? (el.textContent ?? "") : "";
  const ok = await copyPlainTextToClipboard(text);
  showCopyToast(ok ? "Copied to clipboard" : "Copy failed");
}

/** Small "Copy" button shared by every YAML/Log view, wired to the `<pre>` with a matching `data-scroll-id`. */
function renderCopyButton(scrollId: string): string {
  return `
    <button
      type="button"
      title="Copy to clipboard"
      onclick="window.__app.copyPreToClipboard(${jsArg(scrollId)})"
      class="rounded px-2 py-1 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
    >Copy</button>`;
}

async function copySelectedRows(tab: TabId) {
  const snap = tableSnapshots[tab];
  const sel = rowSelection(tab);
  if (!snap || sel.size === 0) return;
  const chosen = snap.rows.filter(([key]) => sel.has(key));
  const ok = await copyTableToClipboard(snap.headers, chosen.map(([, cells]) => cells));
  showCopyToast(ok ? `Copied ${chosen.length} row${chosen.length === 1 ? "" : "s"} to clipboard` : "Copy failed");
}

function toggleUnhealthyOnly(tab: TabId) {
  state.unhealthyOnly[tab] = !state.unhealthyOnly[tab];
  resetTablePage(tab);
  render();
}

/** A "red dot" toggle for the tables whose health is derived client-side (nodes/pods/workloads) rather than fetched separately like `eventsWarningsOnly`. */
function unhealthyOnlyToggle(tab: TabId): string {
  const checked = !!state.unhealthyOnly[tab];
  return `
    <label class="flex items-center gap-2 text-xs text-ink-secondary">
      <input type="checkbox" ${checked ? "checked" : ""} onchange="window.__app.toggleUnhealthyOnly(${jsArg(tab)})" />
      <span class="flex items-center gap-1.5">${statusDot(false)} Unhealthy only</span>
    </label>`;
}

function selectionToolbar(tab: TabId): string {
  const count = rowSelection(tab).size;
  if (count === 0) return "";
  return `
    <div class="mb-2 flex items-center justify-between rounded-md border border-gridline bg-surface-2 px-3 py-1.5 text-xs text-ink-secondary">
      <span>${count} row${count === 1 ? "" : "s"} selected</span>
      <span class="flex items-center gap-3">
        <button onclick="window.__app.copySelectedRows(${jsArg(tab)})" class="font-medium text-ink-primary hover:underline">Copy to clipboard</button>
        <button onclick="window.__app.clearRowSelection(${jsArg(tab)})" class="hover:text-ink-primary hover:underline">Clear</button>
      </span>
    </div>`;
}

function selectAllCheckboxHeader<T>(tab: TabId, rows: T[], keyOf: (row: T) => string): string {
  const sel = rowSelection(tab);
  const allSelected = rows.length > 0 && rows.every((r) => sel.has(keyOf(r)));
  return `
    <th>
      <input type="checkbox" class="accent-series-blue" title="Select all" ${allSelected ? "checked" : ""}
             onchange="window.__app.toggleAllRowsSelected(${jsArg(tab)}, this.checked)" />
    </th>`;
}

function rowCheckboxCell(tab: TabId, key: string): string {
  const checked = rowSelection(tab).has(key);
  // `data-row-key` is what the keyboard selection shortcuts read to identify a
  // row. Living on this one shared helper means all ten tables get it without
  // ten separate edits — and without the shortcuts having to map a cursor's
  // on-screen index back through pagination to a row identity.
  return `
    <td>
      <input type="checkbox" class="accent-series-blue" data-row-key="${esc(key)}" ${checked ? "checked" : ""}
             onchange="window.__app.toggleRowSelected(${jsArg(tab)},${jsArg(key)}, this.checked)" />
    </td>`;
}

function copyToastBanner(): string {
  if (!state.copyToast) return "";
  return `<div class="fixed bottom-5 right-5 z-30 rounded-md border border-gridline bg-surface-3 px-3 py-2 text-xs text-ink-primary shadow-lg">${esc(state.copyToast)}</div>`;
}

function tabFilters(tab: TabId): Partial<Record<string, ColumnFilterState>> {
  return state.filterState[tab] ?? (state.filterState[tab] = {});
}

function hasActiveFilters(tab: TabId): boolean {
  return Object.values(state.filterState[tab] ?? {}).some(
    (f) => f && (f.text || f.min !== undefined || f.max !== undefined || (f.enumValues && f.enumValues.size > 0)),
  );
}

function setStringFilter(tab: TabId, key: string, text: string) {
  tabFilters(tab)[key] = { ...tabFilters(tab)[key], text: text || undefined };
  resetTablePage(tab);
  render();
}

function setNumberFilter(tab: TabId, key: string, bound: "min" | "max", raw: string) {
  const parsed = Number(raw);
  // An in-progress value like "-" or "" parses to NaN/is empty; treat both as
  // "no bound yet" rather than storing NaN, which would otherwise round-trip
  // back into the input's rendered value as the literal text "NaN".
  const value = raw !== "" && Number.isFinite(parsed) ? parsed : undefined;
  tabFilters(tab)[key] = { ...tabFilters(tab)[key], [bound]: value };
  resetTablePage(tab);
  render();
}

function setEnumFilter(tab: TabId, key: string, values: string[]) {
  tabFilters(tab)[key] = { ...tabFilters(tab)[key], enumValues: values.length > 0 ? new Set(values) : undefined };
  resetTablePage(tab);
  render();
}

function toggleEnumFilterValue(tab: TabId, key: string, value: string, checked: boolean) {
  const next = new Set(tabFilters(tab)[key]?.enumValues ?? []);
  if (checked) next.add(value);
  else next.delete(value);
  setEnumFilter(tab, key, Array.from(next));
}

function toggleEnumDropdown(filterKey: string) {
  state.openEnumFilter = state.openEnumFilter === filterKey ? null : filterKey;
  render();
}

function closeEnumDropdown() {
  if (state.openEnumFilter === null) return;
  state.openEnumFilter = null;
  render();
}

function clearFilters(tab: TabId) {
  state.filterState[tab] = {};
  resetTablePage(tab);
  render();
}

function applyFilters<T>(tab: TabId, rows: T[], columns: ColumnDef<T>[]): T[] {
  const filters = state.filterState[tab];
  if (!filters) return rows;
  return rows.filter((row) =>
    columns.every((col) => {
      const f = filters[col.key];
      if (!f) return true;
      const v = col.value(row);
      switch (col.filter) {
        case "number": {
          const num = typeof v === "number" ? v : Number(v);
          if (f.min !== undefined && !(num >= f.min)) return false;
          if (f.max !== undefined && !(num <= f.max)) return false;
          return true;
        }
        case "enum": {
          if (!f.enumValues || f.enumValues.size === 0) return true;
          const selected = f.enumValues;
          return col.values ? col.values(row).some((x) => selected.has(x)) : selected.has(String(v));
        }
        case "string":
        default:
          return !f.text || String(v).toLowerCase().includes(f.text.toLowerCase());
      }
    }),
  );
}

const FILTER_INPUT_CLASS =
  "w-full min-w-0 rounded border border-gridline bg-surface-2 px-1.5 py-1 text-xs normal-case text-ink-primary outline-none focus:border-series-blue";

function filterRowCells<T>(tab: TabId, columns: ColumnDef<T>[], allRows: T[]): string {
  return columns
    .map((col) => {
      const current = tabFilters(tab)[col.key];
      const filterKey = `${tab}:${col.key}`;

      if (!col.filter) {
        return `<th></th>`;
      }

      if (col.filter === "number") {
        return `
          <th>
            <div class="flex gap-1">
              <input type="number" placeholder="min" value="${current?.min ?? ""}" data-filter-key="${filterKey}:min"
                     oninput="window.__app.setNumberFilter(${jsArg(tab)},${jsArg(col.key)},'min',this.value)" class="${FILTER_INPUT_CLASS}" />
              <input type="number" placeholder="max" value="${current?.max ?? ""}" data-filter-key="${filterKey}:max"
                     oninput="window.__app.setNumberFilter(${jsArg(tab)},${jsArg(col.key)},'max',this.value)" class="${FILTER_INPUT_CLASS}" />
            </div>
          </th>`;
      }

      if (col.filter === "enum") {
        const distinct = Array.from(new Set(allRows.flatMap((r) => (col.values ? col.values(r) : [String(col.value(r))])))).sort((a, b) =>
          a.localeCompare(b),
        );
        const selected = current?.enumValues;
        const isOpen = state.openEnumFilter === filterKey;
        const summary =
          !selected || selected.size === 0
            ? "All"
            : selected.size === 1
              ? Array.from(selected)[0] || "(none)"
              : `${selected.size} selected`;
        return `
          <th>
            <div class="relative" data-enum-dropdown="${filterKey}">
              <button
                type="button"
                data-filter-key="${filterKey}"
                title="Filter by ${esc(col.label)}; empty selection shows all"
                onclick="window.__app.toggleEnumDropdown(${jsArg(filterKey)})"
                class="${FILTER_INPUT_CLASS} flex items-center justify-between gap-1 text-left"
              >
                <span class="truncate">${esc(summary)}</span>
                <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" stroke-width="2" class="shrink-0"><polyline points="6 9 12 15 18 9"/></svg>
              </button>
              ${
                isOpen
                  ? `
                <div class="fixed z-20 max-h-56 w-48 overflow-auto rounded-md border border-gridline bg-surface-2 py-1 shadow-lg" data-scroll-id="enum-dropdown:${filterKey}" data-enum-dropdown-panel="${filterKey}">
                  <div class="flex items-center justify-end border-b border-gridline px-2 pb-1.5 mb-0.5 text-[11px] normal-case">
                    <button type="button" onclick="window.__app.setEnumFilter(${jsArg(tab)},${jsArg(col.key)}, [])" class="text-ink-secondary hover:text-ink-primary hover:underline">Clear</button>
                  </div>
                  ${distinct
                    .map(
                      (v) => `
                    <label class="flex cursor-pointer items-center gap-2 px-2 py-1 text-xs normal-case text-ink-primary hover:bg-surface-3">
                      <input
                        type="checkbox"
                        value="${esc(v)}"
                        class="accent-series-blue"
                        ${selected?.has(v) ? "checked" : ""}
                        onchange="window.__app.toggleEnumFilterValue(${jsArg(tab)},${jsArg(col.key)}, this.value, this.checked)"
                      />
                      <span class="truncate">${esc(v) || "(none)"}</span>
                    </label>`,
                    )
                    .join("")}
                </div>`
                  : ""
              }
            </div>
          </th>`;
      }

      return `
        <th>
          <input type="text" placeholder="Filter…" value="${esc(current?.text ?? "")}" data-filter-key="${filterKey}"
                 oninput="window.__app.setStringFilter(${jsArg(tab)},${jsArg(col.key)}, this.value)" class="${FILTER_INPUT_CLASS}" />
        </th>`;
    })
    .join("");
}

function filterSummary(tab: TabId, totalCount: number, filteredCount: number): string {
  if (!hasActiveFilters(tab)) return "";
  return `
    <div class="mb-2 flex items-center justify-between text-xs text-ink-muted">
      <span>Showing ${filteredCount} of ${totalCount}</span>
      <button onclick="window.__app.clearFilters(${jsArg(tab)})" class="text-ink-secondary hover:text-ink-primary hover:underline">Clear filters</button>
    </div>`;
}

/**
 * The tabs, in eight groups. Too many to fit one row at 125% — they ran off
 * the bar's edge — so the bar is two rows: the groups, then the active
 * group's tabs. The groups are also the tab order: Left/Right steps through
 * them group by group, and the switcher lists them in it.
 */
const TAB_GROUPS: { id: string; label: string; tabs: { id: TabId; label: string }[] }[] = [
  { id: "overview", label: "Overview", tabs: [{ id: "overview", label: "Overview" }] },
  {
    id: "cluster",
    label: "Cluster",
    tabs: [
      { id: "nodes", label: "Nodes" },
      { id: "namespaces", label: "Namespaces" },
      { id: "nap", label: "NAP" },
      { id: "webhooks", label: "Webhooks" },
      { id: "events", label: "Events" },
    ],
  },
  {
    id: "workloads",
    label: "Workloads",
    tabs: [
      { id: "workloads", label: "Workloads" },
      { id: "pods", label: "Pods" },
      { id: "jobs", label: "Jobs" },
      { id: "cronjobs", label: "CronJobs" },
      { id: "hpa", label: "HPA" },
      { id: "keda", label: "KEDA" },
      { id: "pdbs", label: "PDB" },
    ],
  },
  {
    id: "network",
    label: "Network",
    tabs: [
      { id: "services", label: "Services" },
      { id: "ingresses", label: "Ingress" },
      { id: "gateways", label: "Gateways" },
      { id: "routes", label: "Routes" },
    ],
  },
  {
    id: "storage",
    label: "Storage",
    tabs: [
      { id: "pvcs", label: "PVC" },
      { id: "pvs", label: "PV" },
    ],
  },
  {
    id: "config",
    label: "Config",
    tabs: [
      { id: "configmaps", label: "ConfigMaps" },
      { id: "secrets", label: "Secrets" },
      { id: "serviceaccounts", label: "ServiceAccounts" },
      { id: "externalsecrets", label: "ExternalSecrets" },
      { id: "secretstores", label: "SecretStores" },
    ],
  },
  {
    id: "delivery",
    label: "Delivery",
    tabs: [
      { id: "gitops", label: "GitOps" },
      { id: "helm", label: "Helm" },
    ],
  },
  {
    id: "insights",
    label: "Insights",
    tabs: [
      { id: "resources", label: "Resource Usage" },
      { id: "metrics", label: "Metrics" },
      { id: "cost", label: "Cost" },
    ],
  },
];

const TABS: { id: TabId; label: string }[] = TAB_GROUPS.flatMap((g) => g.tabs);

/** The group a tab sits in. Every tab is in exactly one. */
function tabGroupOf(tab: TabId): (typeof TAB_GROUPS)[number] {
  return TAB_GROUPS.find((g) => g.tabs.some((t) => t.id === tab)) ?? TAB_GROUPS[0];
}

/** The last tab used in each group, so going back to a group returns to it. */
const lastTabInGroup = new Map<string, TabId>();

/** A group's button: the tab last used in it, or its first. */
function selectTabGroup(groupId: string) {
  const group = TAB_GROUPS.find((g) => g.id === groupId);
  if (!group) return;
  selectTab(lastTabInGroup.get(group.id) ?? group.tabs[0].id);
}

function statusDot(healthy: boolean | undefined, unknown = false): string {
  const color = unknown ? "bg-ink-muted" : healthy ? "bg-status-good" : "bg-status-critical";
  return `<span class="inline-block h-2 w-2 rounded-full ${color}"></span>`;
}

function selectedContextsList(): string[] {
  return state.clusters.filter((c) => state.selectedContexts.has(c.context_name)).map((c) => c.context_name);
}

// ---------------------------------------------------------------------------
// Data loading
// ---------------------------------------------------------------------------

async function init() {
  render();
  try {
    state.kubeconfigPath = await api.kubeconfigPath();
    // Read rather than assume: the guard is the backend's, and this is only a
    // mirror of it.
    state.writeEnabled = await api.getWriteEnabled();
    state.clusters = await api.listClusters();
    state.loadingClusters = false;
    if (state.clusters.length > 0) {
      state.selectedContexts.add(state.clusters[0].context_name);
      refreshSidebarBadges();
      loadTabData();
    }
  } catch (e) {
    state.loadingClusters = false;
    state.clusterListError = String(e);
  }
  render();
  scheduleAutoRefresh();
  // The backend starts on its own defaults, so push the stored preference
  // before probing — otherwise the first status would describe Claude even
  // when the reader last chose Ollama. `applyAiSettings` reports the result,
  // which is the probe.
  applyAiSettings({});
}

/**
 * Refreshes the sidebar badges, counted as in-flight refresh traffic so the
 * auto-refresh timer can tell whether to defer its next tick. See
 * `loadTabData` for why the accounting lives at the wrapper.
 */
async function refreshSidebarBadges(): Promise<void> {
  refreshPassesInFlight++;
  try {
    await refreshSidebarBadgesInner();
  } finally {
    refreshPassesInFlight--;
  }
}

async function refreshSidebarBadgesInner() {
  // The badges render straight out of `state.overviews`, which the overview
  // tab's own load already fills — and every caller here pairs this with
  // `loadTabData()`. Fetching again on that tab would just double the API
  // calls (and the connections behind them) per cluster per refresh tick.
  if (state.activeTab === "overview") return;

  // Awaited as a whole rather than fired and forgotten, so `runRefreshPass`
  // can tell when this pass has finished. Each cluster still commits and
  // renders on its own as it arrives, so a slow cluster doesn't hold back the
  // badges of a fast one, and a rejection is absorbed here exactly as the
  // per-call `.catch()` used to absorb it: the badge stays "unknown".
  await Promise.allSettled(
    selectedContextsList().map((ctx) =>
      api.getOverview(ctx).then((ov) => {
        state.overviews.set(ctx, ov);
        render();
      }),
    ),
  );
}

/**
 * One read per list and cluster at a time, for the lists several tabs share:
 * Jobs and CronJobs read get_jobs (a CronJob's row is worked out from its
 * Jobs), Gateways and Routes read get_gateway_api. The tab, the background
 * prefetch and an object's panel all ask for the same list, so a read
 * already under way is joined rather than repeated. A failed read is dropped
 * like a finished one, so the next asks again.
 */
const readsInFlight = new Map<string, Promise<unknown>>();

function joinRead<T>(key: string, read: () => Promise<T>): Promise<T> {
  let pending = readsInFlight.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = read().finally(() => readsInFlight.delete(key));
    readsInFlight.set(key, pending);
  }
  return pending;
}

/** Fetches one tab's data for one cluster and stores it in the matching cache Map — the one place that knows which API call backs which tab, shared by the foreground loader and the background prefetcher below. */

async function fetchTabDataForContext(tab: TabId, ctx: string): Promise<void> {
  switch (tab) {
    case "overview":
      state.overviews.set(ctx, await api.getOverview(ctx));
      break;
    case "nodes":
      state.nodes.set(ctx, await api.getNodes(ctx));
      break;
    case "workloads":
      state.workloads.set(ctx, await api.getWorkloads(ctx));
      break;
    case "pods": {
      // Paged rather than one getPods() await: on a thousand-plus-pod
      // cluster, replacing the whole table only once everything has arrived
      // means the first row takes as long to appear as the last one does.
      //
      // Only shown page-by-page on a genuinely first load, though. "First
      // load" is tracked by podsLoadedComplete, NOT by whether state.pods
      // already has an entry — a first load that gets interrupted after
      // page one still leaves state.pods non-empty, and on a slow/flaky
      // cluster (one real fetch here took 82s against this app's own 15s
      // auto-refresh interval, so overlapping attempts are the norm, not
      // the exception) every later refresh attempt can keep failing
      // without ever re-completing. If "first load" were keyed off
      // state.pods.has(ctx), that single page-one write would permanently
      // pass every future attempt through the refresh path below — which
      // preserves stale data on failure by design — freezing that one
      // partial page forever with nothing to ever mark it incomplete again.
      // On a genuine refresh of confirmed-complete data, there's already a
      // complete table on screen, very possibly filtered down to a handful
      // of rows; replacing it with just page one and growing from there
      // means matching rows visibly vanish and reappear as later pages
      // land, which reads as pods flickering in and out rather than a
      // smoother load — so refreshes still stay atomic: accumulate locally
      // and commit once.
      const isFirstLoad = !state.podsLoadedComplete.has(ctx);
      // Streamed pages drive the first-load preview only. What finally gets
      // committed is streamPods' RESOLVED VALUE, the backend's own complete
      // list — see api.streamPods for why summing the pages here instead
      // would deterministically drop the last one.
      const preview: PodInfo[] = [];
      let pods: PodInfo[] = [];
      // Marks the cluster as mid-stream for the Pods header, so the first page
      // on screen is not read as the whole cluster. An object of its own, so a
      // slower overlapping attempt finishing later cannot clear the mark of a
      // newer one still running.
      const inFlight = { startedAt: Date.now() };
      if (isFirstLoad) {
        const attempts = state.podsFirstLoadInFlight.get(ctx) ?? new Set();
        attempts.add(inFlight);
        state.podsFirstLoadInFlight.set(ctx, attempts);
        startPodsArrivingTicker();
      }
      try {
        pods = await api.streamPods(ctx, undefined, (page) => {
          // The preview exists only to get rows on screen during a first
          // load. A refresh already has a full table up and commits the
          // return value atomically at the end, so there's nothing to
          // accumulate for — bail before doing the work at all.
          if (!isFirstLoad) return;
          // Appended in place rather than `preview = preview.concat(page)`:
          // concat copies the whole accumulated array per page, which is
          // quadratic across a many-page cluster. Pushed element-wise rather
          // than spread, so this stays correct if POD_PAGE_SIZE is ever
          // raised past the argument-count ceiling a spread would hit.
          for (const pod of page) preview.push(pod);
          state.pods.set(ctx, preview);
          // rAF-batched: render() rebuilds the whole app's innerHTML, and
          // on a multi-thousand-pod cluster each rebuild is already the
          // most expensive thing on the main thread. Pages can land within
          // a few hundred ms of each other, so coalesce to at most one
          // repaint per frame rather than one per page.
          schedulePodsStreamRender();
        });
      } catch (e) {
        // A failure partway through a first load can leave state.pods
        // holding whichever pages already arrived — indistinguishable from a
        // genuinely complete list, so a later refresh would treat it as
        // done and never retry the rest. Roll back to "no data" (the same
        // state a first-load failure left before pagination existed) so the
        // next attempt is a real first load again, not a refresh of a
        // partial cache.
        //
        // Only if this attempt is still the last writer, though: auto-refresh
        // doesn't wait for a slow context's previous attempt to finish before
        // starting another, so an older first-load attempt can still be
        // failing after a newer, faster one already completed and marked
        // podsLoadedComplete. Deleting unconditionally would then wipe out
        // that newer, already-confirmed-complete result out from under it.
        // preview !== state.pods.get(ctx) means someone else has already
        // written over this attempt's own progress.
        if (isFirstLoad && state.pods.get(ctx) === preview) state.pods.delete(ctx);
        throw e;
      } finally {
        // Only this attempt: any other still running keeps the cluster marked.
        const attempts = state.podsFirstLoadInFlight.get(ctx);
        attempts?.delete(inFlight);
        if (attempts?.size === 0) state.podsFirstLoadInFlight.delete(ctx);
      }
      // Committed unconditionally, first load or refresh: the preview written
      // during streaming is by definition missing at least the final page.
      state.pods.set(ctx, pods);
      // Only reached once every page has actually arrived without throwing
      // — this, not the presence of any data, is what "first load done"
      // means from here on.
      state.podsLoadedComplete.add(ctx);
      break;
    }
    case "resources":
      state.resourceUsage.set(ctx, await api.getResourceUsage(ctx));
      break;
    case "metrics":
      state.metricsOverTime.set(ctx, await api.getMetricsOverTime(ctx, state.metricsRangeMinutes, metricsBackendFor(ctx)));
      break;
    case "events":
      state.events.set(ctx, await api.getEvents(ctx, state.eventsWarningsOnly));
      break;
    case "nap":
      state.nap.set(ctx, await api.getNapNodePools(ctx));
      break;
    case "hpa":
      state.hpa.set(ctx, await api.getHpas(ctx));
      break;
    case "keda":
      state.keda.set(ctx, await api.getKedaScaledObjects(ctx));
      break;
    case "gitops":
      state.gitops.set(ctx, await api.getGitOpsApps(ctx));
      break;
    case "helm":
      state.helm.set(ctx, await api.getHelmReleases(ctx));
      break;
    case "secrets":
      state.secrets.set(ctx, await api.getSecrets(ctx));
      break;
    case "externalsecrets":
      state.externalSecrets.set(ctx, await api.getExternalSecrets(ctx));
      break;
    case "secretstores":
      state.secretStores.set(ctx, await api.getSecretStores(ctx));
      break;
    case "serviceaccounts":
      state.serviceAccounts.set(ctx, await api.getServiceAccounts(ctx));
      break;
    case "pdbs":
      state.pdbs.set(ctx, await api.getPdbs(ctx));
      break;
    case "webhooks":
      state.webhooks.set(ctx, await api.getWebhooks(ctx));
      break;
    case "jobs":
    case "cronjobs":
      state.jobs.set(ctx, await joinRead(`jobs:${ctx}`, () => api.getJobs(ctx)));
      break;
    case "namespaces":
      state.namespaces.set(ctx, await api.getNamespaces(ctx));
      break;
    case "services":
      state.services.set(ctx, await api.getServices(ctx));
      break;
    case "ingresses":
      state.ingresses.set(ctx, await api.getIngresses(ctx));
      break;
    case "gateways":
    case "routes":
      state.gatewayApi.set(ctx, await joinRead(`gateway-api:${ctx}`, () => api.getGatewayApi(ctx)));
      break;
    case "pvcs":
      state.pvcs.set(ctx, await api.getPvcs(ctx));
      break;
    case "pvs":
      state.pvs.set(ctx, await api.getPvs(ctx));
      break;
    case "configmaps":
      state.configmaps.set(ctx, await api.getConfigMaps(ctx));
      break;
    case "cost":
      break;
  }
}

function tabHasDataForContext(tab: TabId, ctx: string): boolean {
  switch (tab) {
    case "overview":
      return state.overviews.has(ctx);
    case "nodes":
      return state.nodes.has(ctx);
    case "workloads":
      return state.workloads.has(ctx);
    case "pods":
      return state.pods.has(ctx);
    case "resources":
      return state.resourceUsage.has(ctx);
    case "metrics":
      return state.metricsOverTime.has(ctx);
    case "events":
      return state.events.has(ctx);
    case "nap":
      return state.nap.has(ctx);
    case "hpa":
      return state.hpa.has(ctx);
    case "keda":
      return state.keda.has(ctx);
    case "gitops":
      return state.gitops.has(ctx);
    case "helm":
      return state.helm.has(ctx);
    case "secrets":
      return state.secrets.has(ctx);
    case "externalsecrets":
      return state.externalSecrets.has(ctx);
    case "secretstores":
      return state.secretStores.has(ctx);
    case "serviceaccounts":
      return state.serviceAccounts.has(ctx);
    case "pdbs":
      return state.pdbs.has(ctx);
    case "webhooks":
      return state.webhooks.has(ctx);
    case "jobs":
    case "cronjobs":
      return state.jobs.has(ctx);
    case "namespaces":
      return state.namespaces.has(ctx);
    case "services":
      return state.services.has(ctx);
    case "ingresses":
      return state.ingresses.has(ctx);
    case "gateways":
    case "routes":
      return state.gatewayApi.has(ctx);
    case "pvcs":
      return state.pvcs.has(ctx);
    case "pvs":
      return state.pvs.has(ctx);
    case "configmaps":
      return state.configmaps.has(ctx);
    case "cost":
      return true;
  }
}

/**
 * Rebuilds `state.tabError` (the string the error banner actually renders)
 * from `state.tabErrorsByContext`. A single failing cluster is shown bare
 * when it's the only one selected, since there's nothing to disambiguate;
 * with more than one selected, every line is prefixed with its context even
 * if only one of them currently has an error, so it's clear which cluster it
 * is without having to cross-reference the sidebar.
 */
function recomputeTabError() {
  if (state.tabErrorsByContext.size === 0) {
    state.tabError = null;
    return;
  }
  const multi = state.selectedContexts.size > 1;
  state.tabError = [...state.tabErrorsByContext.entries()].map(([ctx, msg]) => (multi ? `${ctx}: ${msg}` : msg)).join("\n");
}

/**
 * Retries one cluster's connection from the sidebar's Reconnect button,
 * without disturbing any other selected cluster's already-good data — unlike
 * `loadTabData()`, which re-fetches the whole current selection.
 *
 * Refreshes the overview (so the sidebar dot/badge updates) and, if some
 * other tab is active, that tab's data for this context too — reconnecting
 * should mean "this cluster's data comes back", not just "the dot turns
 * green while the table stays empty until the next auto-refresh".
 */
async function reconnectCluster(contextName: string) {
  if (state.reconnecting.has(contextName)) return;
  state.reconnecting.add(contextName);
  render();

  try {
    state.overviews.set(contextName, await api.getOverview(contextName));
  } catch {
    // get_cluster_overview reports a failure in-band (reachable: false)
    // rather than rejecting; a rejection here means the IPC call itself
    // failed, which leaves the previous overview in place — still better
    // than discarding a last-known-good status over a one-off glitch.
  }

  if (state.activeTab !== "overview") {
    try {
      await fetchTabDataForContext(state.activeTab, contextName);
      state.tabErrorsByContext.delete(contextName);
    } catch (e) {
      state.tabErrorsByContext.set(contextName, String(e));
    }
    recomputeTabError();
  }

  state.reconnecting.delete(contextName);
  render();
}

/**
 * Fetches the active tab's data for the whole selection, counted as in-flight
 * refresh traffic so the auto-refresh timer can tell whether to defer its
 * next tick.
 *
 * The accounting lives on this wrapper rather than in `runRefreshPass`
 * because most callers never go through that: `init`'s very first load, every
 * cluster-selection handler, and the various filter toggles all call this
 * directly. Counting here is what makes `scheduleAutoRefresh`'s guard
 * actually cover them — a first load that outlasts the interval would
 * otherwise leave the counter at zero and let a tick stack a second pass on
 * top of it, which is the overlap the guard exists to prevent.
 */
async function loadTabData(): Promise<void> {
  refreshPassesInFlight++;
  try {
    await loadTabDataInner();
  } finally {
    refreshPassesInFlight--;
  }
}

async function loadTabDataInner() {
  const ctxs = selectedContextsList();
  const gen = ++requestGeneration;
  if (ctxs.length === 0) {
    state.tabLoading = false;
    state.tabLoadProgress = null;
    stopLoadingTicker();
    render();
    return;
  }
  state.tabLoading = true;
  state.tabErrorsByContext.clear();
  state.tabError = null;
  state.tabLoadProgress = { total: ctxs.length, pending: new Set(ctxs) };
  state.tabLoadStartedAt = Date.now();
  startLoadingTicker();
  render();

  const fetchOne = async (ctx: string) => {
    try {
      await fetchTabDataForContext(state.activeTab, ctx);
      state.tabErrorsByContext.delete(ctx);
    } catch (e) {
      state.tabErrorsByContext.set(ctx, String(e));
    } finally {
      // Reflects real per-cluster completion (not a simulated/animated
      // fill), so it stays honest even when one cluster is much slower
      // than the rest — a fast cluster's fetch settling before a slow
      // one's doesn't just wait around silently.
      if (gen === requestGeneration && state.tabLoadProgress) {
        state.tabLoadProgress.pending.delete(ctx);
        render();
      }
    }
  };

  await Promise.all(ctxs.map(fetchOne));

  if (gen !== requestGeneration) return;
  recomputeTabError();
  state.lastUpdated = new Date();
  state.tabLoading = false;
  state.tabLoadProgress = null;
  state.tabLoadStartedAt = null;
  stopLoadingTicker();
  render();

  // Quietly warm the other tabs' caches for the current selection so
  // switching to one of them later doesn't hit an empty cache and show a
  // loading spinner — see `prefetchOtherTabsInBackground` for how this stays
  // cheap once everything is warm and backs off when the selection changes.
  prefetchOtherTabsInBackground();
}

/**
 * Fetches every *other* tab's data for the current cluster selection, one
 * (tab, cluster) pair at a time, skipping anything already cached — so a
 * first visit to a tab (or a fresh cluster selection) doesn't have to wait on
 * a cold cache. Deliberately sequential rather than fanned out: this is
 * low-priority background work competing with whatever the user is actually
 * looking at, not another thing to race against a flaky cluster connection.
 *
 * Safe to call after every `loadTabData()` completion (not just the first):
 * once a tab is warm, `tabHasDataForContext` short-circuits the whole loop
 * with no network calls, so the steady-state cost is just a cheap scan.
 * `backgroundPrefetchGeneration` is bumped on cluster-selection changes so a
 * loop targeting an old selection stops advancing (already-issued requests
 * still complete and populate the cache — cheap to let finish, not worth
 * cancelling).
 */
async function prefetchOtherTabsInBackground() {
  const myGeneration = ++backgroundPrefetchGeneration;
  const ctxs = selectedContextsList();
  if (ctxs.length === 0) return;

  // Never Secrets: its list downloads every Secret, values included, and only
  // drops them in Rust — something to do when the reader opens the tab, not on
  // every refresh of every cluster behind their back. It is also a guaranteed
  // 403 wherever the reader holds only the usual read-only role.
  const otherTabs = TABS.map((t) => t.id).filter((id) => id !== "cost" && id !== "secrets" && id !== state.activeTab);

  for (const tab of otherTabs) {
    for (const ctx of ctxs) {
      if (myGeneration !== backgroundPrefetchGeneration) return;
      if (tabHasDataForContext(tab, ctx)) continue;
      // A cluster already known unreachable would otherwise get hit with a
      // fresh ~60s-timeout attempt per tab, every auto-refresh tick, purely
      // in the background — skip it until its overview says otherwise.
      if (state.overviews.get(ctx)?.reachable === false) continue;
      try {
        await fetchTabDataForContext(tab, ctx);
      } catch {
        // Best-effort: the tab will just fetch normally (and show its own
        // error) if the user switches to it before this succeeds.
      }
      if (myGeneration === backgroundPrefetchGeneration) render();
    }
  }
}

/**
 * Runs one refresh pass (active tab + sidebar badges) and resolves only once
 * every request behind it has settled, so callers can tell when the pass is
 * genuinely over rather than merely started. Both halves do their own
 * in-flight accounting, so this only has to join them.
 */
function runRefreshPass(): Promise<unknown> {
  return Promise.allSettled([loadTabData(), refreshSidebarBadges()]);
}

function scheduleAutoRefresh() {
  if (refreshTimer) window.clearInterval(refreshTimer);
  if (state.autoRefreshSeconds <= 0) return;
  refreshTimer = window.setInterval(() => {
    // A tick that lands while the previous pass is still fetching is dropped,
    // not queued. setInterval fires on a fixed wall-clock cadence no matter
    // how long the work takes, and one pass can legitimately outlast the
    // interval by a wide margin: a command's deadline is SLOW_CLUSTER_TIMEOUT
    // (120s) and `with_retry` allows two further attempts, so one slow cluster
    // can hold a pass open for minutes against the 15s default interval.
    //
    // Without this guard those passes overlap rather than replace each other.
    // `requestGeneration` discards a superseded pass's *results*, but every
    // superseded request still runs to completion and still pays for its bytes
    // on the wire. Against a private-link cluster over a VPN that pile-up
    // sustains itself: more overlap saturates the tunnel, which makes each
    // fetch slower, which deepens the overlap.
    if (refreshPassesInFlight > 0) return;
    // An open shell covers the tab completely, so this pass would fetch data
    // nobody can see and then pay for it twice: once in the requests, and
    // again in the full-app rebuild that render() does on the main thread —
    // the same thread the terminal uses to process keystrokes and paint them.
    // That stall is felt as input lag in the one view where latency is most
    // noticeable.
    //
    // An individual tick is skipped rather than the timer being cancelled,
    // matching the guard above. So the cadence itself is untouched — nothing
    // is rescheduled — but recovery is not immediate: the first tick *after*
    // the shell closes runs the next pass, which leaves the tab underneath up
    // to one whole interval stale at the moment the overlay goes away.
    if (isExecOpen()) return;
    void runRefreshPass();
  }, state.autoRefreshSeconds * 1000);
}

// ---------------------------------------------------------------------------
// Event handlers (exposed on window for simple delegated onclick handlers)
// ---------------------------------------------------------------------------

function setClusterFilter(text: string) {
  state.clusterFilter = text;
  render();
}

function toggleCluster(contextName: string) {
  backgroundPrefetchGeneration++; // stop any prefetch loop still targeting the old selection
  if (state.selectedContexts.has(contextName)) {
    state.selectedContexts.delete(contextName);
  } else {
    state.selectedContexts.add(contextName);
  }
  render();
  loadTabData();
  refreshSidebarBadges();
}

function selectAllClusters() {
  backgroundPrefetchGeneration++;
  for (const c of state.clusters) state.selectedContexts.add(c.context_name);
  render();
  loadTabData();
  refreshSidebarBadges();
}

function clearClusterSelection() {
  backgroundPrefetchGeneration++;
  state.selectedContexts.clear();
  render();
  loadTabData();
}

// ---------------------------------------------------------------------------
// Tab switcher (⌘K)
// ---------------------------------------------------------------------------
//
// Its own palette rather than a section of ⌘S's: that one is a checklist —
// Enter toggles a cluster and it stays open to pick several — while this goes
// to a tab and closes. In one list Enter would mean two different things
// depending on which row it landed on.

/**
 * A line saying what each tab holds, and the words someone might type for it
 * that its label does not contain. A Record over every TabId, so adding a tab
 * without an entry here fails to compile rather than leaving it unfindable.
 */
const TAB_PALETTE_INFO: Record<TabId, { hint: string; aliases: string[] }> = {
  overview: { hint: "Per-cluster health at a glance", aliases: ["health", "summary", "home", "clusters"] },
  nodes: { hint: "Capacity, readiness, cordon and drain", aliases: ["vm", "machines", "cordon", "drain"] },
  namespaces: { hint: "Namespaces and their status", aliases: ["ns", "project", "tenant"] },
  services: { hint: "Types, ports and ready endpoints", aliases: ["svc", "endpoints", "loadbalancer", "clusterip", "nodeport"] },
  ingresses: { hint: "Hosts, paths and addresses", aliases: ["ingresses", "hosts", "tls", "nginx"] },
  gateways: { hint: "Gateway API Gateways and classes: listeners, addresses, attached routes", aliases: ["gateway", "gatewayclass", "gateway api", "listener", "envoy"] },
  routes: { hint: "Gateway API routes: HTTPRoutes, GRPCRoutes and the rest, their hostnames, Gateways and backends", aliases: ["httproute", "grpcroute", "tlsroute", "tcproute", "udproute", "gateway api"] },
  pvcs: { hint: "Persistent volume claims", aliases: ["persistentvolumeclaim", "claims", "storage", "disk"] },
  pvs: { hint: "Persistent volumes", aliases: ["persistentvolume", "volumes", "storage", "disk", "reclaim"] },
  configmaps: { hint: "Keys, sizes and values", aliases: ["cm", "config", "configuration", "settings", "env"] },
  workloads: { hint: "Deployments, StatefulSets and DaemonSets", aliases: ["deploy", "deployment", "statefulset", "daemonset", "replicas"] },
  pods: { hint: "Restarts, logs and shells", aliases: ["logs", "containers", "crashloop", "exec", "shell"] },
  resources: { hint: "CPU and memory against allocatable", aliases: ["cpu", "memory", "usage", "capacity"] },
  metrics: { hint: "Prometheus graphs over time", aliases: ["prometheus", "graphs", "victoriametrics", "grafana"] },
  events: { hint: "Recent cluster events", aliases: ["warnings", "errors"] },
  nap: { hint: "Karpenter node pools", aliases: ["karpenter", "nodepool", "autoprovision", "provisioning"] },
  hpa: { hint: "Horizontal pod autoscalers", aliases: ["autoscaler", "autoscaling", "scaling"] },
  keda: { hint: "Event-driven autoscaling", aliases: ["scaledobject", "scaledjob"] },
  gitops: { hint: "Argo CD applications", aliases: ["argo", "argocd", "sync", "applications"] },
  helm: { hint: "Releases and their revisions", aliases: ["chart", "release"] },
  secrets: { hint: "Keys and sizes, values masked", aliases: ["secret", "credentials", "password"] },
  externalsecrets: { hint: "External Secrets Operator syncs", aliases: ["eso", "external", "vault", "keyvault"] },
  secretstores: { hint: "Where ExternalSecrets read from", aliases: ["clustersecretstore", "store", "eso", "keyvault", "vault", "provider"] },
  serviceaccounts: { hint: "Workload identity and pull secrets", aliases: ["sa", "identity", "workload identity", "imagepullsecrets", "rbac"] },
  pdbs: { hint: "Pod disruption budgets, and what blocks a drain", aliases: ["poddisruptionbudget", "disruption", "drain", "eviction", "budget"] },
  webhooks: { hint: "Admission webhooks, and the ones the API server cannot reach", aliases: ["webhook", "admission", "mutating", "validating", "mutatingwebhookconfiguration", "validatingwebhookconfiguration"] },
  jobs: { hint: "Jobs: completions, failures, and the CronJob that made each", aliases: ["job", "batch", "run"] },
  cronjobs: { hint: "CronJobs: schedules, last runs and successes, suspended ones", aliases: ["cronjob", "cron", "schedule", "scheduled"] },
  cost: { hint: "Billing — not wired up yet", aliases: ["billing", "spend"] },
};

type TabPaletteEntry = { id: TabId; label: string; hint: string; via: string | null };

/**
 * The tabs matching the switcher's query, best first. With no query, every
 * tab in bar order, so the list is the same every time it opens.
 *
 * A match on the label beats one on an alias, and a prefix beats a substring:
 * label prefix, then a word in the label, then an alias prefix, then any
 * substring. `via` names the alias that matched, so a row reached by "argo"
 * can say why GitOps is there.
 */
function tabPaletteMatches(query: string): TabPaletteEntry[] {
  const q = query.trim().toLowerCase();
  return TABS.map((t, order) => {
    const label = t.label.toLowerCase();
    // Words split on camel case too, so "se" finds ExternalSecrets and "ops" GitOps.
    const words = t.label.split(/\s+|(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase());
    const { hint, aliases } = TAB_PALETTE_INFO[t.id];
    let score = 0;
    let via: string | null = null;
    if (!q) score = 1;
    else if (label.startsWith(q)) score = 5;
    else if (words.some((w) => w.startsWith(q))) score = 4;
    else if (aliases.some((a) => a.startsWith(q))) {
      score = 3;
      via = aliases.find((a) => a.startsWith(q)) ?? null;
    } else if (label.includes(q)) score = 2;
    else if (aliases.some((a) => a.includes(q))) {
      score = 1;
      via = aliases.find((a) => a.includes(q)) ?? null;
    }
    return { id: t.id, label: t.label, hint, via, score, order };
  })
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .map(({ id, label, hint, via }) => ({ id, label, hint, via }));
}

/**
 * How many things on a tab need attention, from data already loaded — the
 * switcher never fetches. Each count is exactly what that tab's own
 * unhealthy-only filter lists, through the same predicate.
 *
 * `loaded` is how many of the selected clusters that tab has answered for.
 * Fewer than all makes the number a floor, which the badge's tooltip says
 * rather than passing a partial count off as the whole.
 *
 * Pods is the one tab where an entry in its map does not mean an answer: a
 * first load streams in page by page and writes each page as it lands, so a
 * cluster only counts once `podsLoadedComplete` says every page arrived.
 */
function tabProblemCount(tab: TabId): { count: number; loaded: number; total: number; label: string; tone: "critical" | "warning" } | null {
  const ctxs = selectedContextsList();
  const across = <T>(map: Map<string, T>, bad: (v: T) => number, complete: (ctx: string) => boolean = () => true) => {
    let count = 0;
    let loaded = 0;
    for (const ctx of ctxs) {
      const v = map.get(ctx);
      if (v === undefined || !complete(ctx)) continue;
      loaded += 1;
      count += bad(v);
    }
    return { count, loaded };
  };
  const n = <T>(items: T[] | undefined, isBad: (i: T) => boolean) => (items ?? []).filter(isBad).length;
  let r: { count: number; loaded: number };
  let label: string;
  let tone: "critical" | "warning" = "critical";
  switch (tab) {
    case "overview":
      r = across(state.overviews, (o) => (!o.reachable || o.nodes_ready !== o.node_count ? 1 : 0));
      label = "not healthy";
      break;
    case "nodes":
      r = across(state.nodes, (list) => n(list, (x) => !x.ready));
      label = "not ready";
      break;
    case "workloads":
      r = across(state.workloads, (list) => n(list, (x) => !x.healthy));
      label = "unhealthy";
      break;
    case "pods":
      r = across(
        state.pods,
        (list) => n(list, (x) => !podIsHealthy(x)),
        (ctx) => state.podsLoadedComplete.has(ctx),
      );
      label = "unhealthy";
      break;
    case "events":
      r = across(state.events, (list) => n(list, (x) => x.event_type === "Warning"));
      label = "warning";
      tone = "warning";
      break;
    case "nap":
      r = across(state.nap, (res) => n(res.node_pools, (x) => !x.ready));
      label = "not ready";
      break;
    case "hpa":
      r = across(state.hpa, (list) => n(list, (x) => !hpaIsHealthy(x)));
      label = "not scaling";
      break;
    case "keda":
      r = across(state.keda, (res) => n(res.scaled_objects, (x) => !x.ready));
      label = "not ready";
      break;
    case "gitops":
      r = across(state.gitops, (res) => n(res.apps, (x) => !gitOpsAppHealthy(x)));
      label = "out of sync or degraded";
      break;
    case "helm":
      r = across(state.helm, (list) => n(list, (x) => !helmReleaseHealthy(x)));
      label = "not deployed";
      break;
    case "externalsecrets":
      r = across(state.externalSecrets, (res) => n(res.external_secrets, (x) => !x.ready));
      label = "not synced";
      break;
    case "secretstores":
      r = across(state.secretStores, (res) => n(res.stores, (x) => !x.ready));
      label = "not ready";
      break;
    case "pdbs":
      r = across(state.pdbs, (list) => n(list, (x) => !pdbIsHealthy(x)));
      label = "blocking evictions";
      break;
    case "webhooks":
      r = across(state.webhooks, (list) => n(list, (x) => !x.healthy));
      label = "failing";
      break;
    case "jobs":
      r = across(state.jobs, (list) => n(list, jobNeedsAttention));
      label = "failed outside a CronJob";
      break;
    case "cronjobs":
      r = across(state.jobs, (list) => n(list, cronJobNeedsAttention));
      label = "failing";
      break;
    case "namespaces":
      r = across(state.namespaces, (list) => n(list, (x) => !namespaceIsHealthy(x)));
      label = "terminating";
      break;
    case "services":
      r = across(state.services, (list) => n(list, (x) => !serviceIsHealthy(x)));
      label = "unhealthy";
      break;
    case "ingresses":
      r = across(state.ingresses, (list) => n(list, (x) => !ingressIsHealthy(x)));
      label = "without an address";
      break;
    case "gateways":
      r = across(state.gatewayApi, (res) => n(res.gateways, (x) => !x.healthy) + n(res.classes, (x) => !x.healthy));
      label = "not accepted or not programmed";
      break;
    case "routes":
      r = across(state.gatewayApi, (res) => n(res.routes, (x) => !x.healthy));
      label = "with a failing condition";
      break;
    case "pvcs":
      r = across(state.pvcs, (list) => n(list, (x) => !pvcIsHealthy(x)));
      label = "not bound";
      break;
    case "pvs":
      r = across(state.pvs, (list) => n(list, (x) => !pvIsHealthy(x)));
      label = "failed or pending";
      break;
    // No notion of health to count.
    case "resources":
    case "metrics":
    case "configmaps":
    case "secrets":
    case "serviceaccounts":
    case "cost":
      return null;
  }
  if (r.count === 0) return null;
  return { ...r, total: ctxs.length, label: tab === "events" && r.count !== 1 ? "warnings" : label, tone };
}

function openTabPalette() {
  // Not over a dialog, a diagnosis or the shortcuts list: jumping tabs behind
  // one of those would strand it over a view it no longer belongs to. The
  // cluster palette alone doesn't count — the two are alternatives, so ⌘K
  // from inside ⌘S swaps one for the other. It is set aside for the check
  // rather than skipping it: ⌘S opens unguarded, so it can itself be sitting
  // under one of those overlays, and a swap there would slip a tab palette in
  // behind it.
  const clusterPalette = state.clusterPalette;
  state.clusterPalette = null;
  const blocked = isNonPanelOverlayOpen();
  state.clusterPalette = clusterPalette;
  if (blocked) return;
  state.clusterPalette = null;
  state.tabPalette = { query: "", highlightedIndex: 0 };
  render();
}

function closeTabPalette() {
  state.tabPalette = null;
  render();
}

function setTabPaletteQuery(query: string) {
  if (!state.tabPalette) return;
  state.tabPalette.query = query;
  state.tabPalette.highlightedIndex = 0;
  render();
}

function moveTabPaletteHighlight(delta: number) {
  const palette = state.tabPalette;
  if (!palette) return;
  const count = tabPaletteMatches(palette.query).length;
  if (count === 0) return;
  palette.highlightedIndex = Math.max(0, Math.min(count - 1, palette.highlightedIndex + delta));
  pendingTabPaletteScroll = true;
  render();
}

/**
 * Mouse hover moves the one highlight. On `mousemove`, batched to a frame —
 * both for the reasons given at `setClusterPaletteHighlight`.
 */
function setTabPaletteHighlight(index: number) {
  const palette = state.tabPalette;
  if (!palette || palette.highlightedIndex === index) return;
  palette.highlightedIndex = index;
  if (tabPaletteHoverRenderScheduled) return;
  tabPaletteHoverRenderScheduled = true;
  requestAnimationFrame(() => {
    tabPaletteHoverRenderScheduled = false;
    render();
  });
}

/**
 * Goes to a tab and closes the switcher. An open detail panel is closed too:
 * it belongs to the tab being left, and would otherwise sit over the new one.
 */
function goToTabFromPalette(tab: TabId) {
  state.tabPalette = null;
  closeOpenDetailPanel();
  if (state.activeTab === tab) render();
  else selectTab(tab);
}

function chooseTabPaletteHighlighted() {
  const palette = state.tabPalette;
  if (!palette) return;
  const entry = tabPaletteMatches(palette.query)[palette.highlightedIndex];
  if (entry) goToTabFromPalette(entry.id);
}

/**
 * Clusters matching the palette's current query — shared by the render and the keyboard-nav bounds so they can't disagree on what's "visible".
 *
 * The selected clusters come first, so what you are looking at is at the top
 * rather than scattered through a list of sixteen. First by the selection as
 * it stood when the palette opened, not as it stands now: the palette stays
 * open while you toggle, and re-sorting live would move the row you just
 * pressed Enter on out from under the highlight, leaving a different cluster
 * under it for the next press.
 */
function clusterPaletteVisible(): ClusterEntry[] {
  const palette = state.clusterPalette;
  const query = palette?.query.trim().toLowerCase();
  const matches = query
    ? state.clusters.filter((c) => c.context_name.toLowerCase().includes(query) || c.cluster_name.toLowerCase().includes(query))
    : state.clusters;
  const first = palette?.selectedAtOpen;
  if (!first || first.size === 0) return matches;
  return [...matches.filter((c) => first.has(c.context_name)), ...matches.filter((c) => !first.has(c.context_name))];
}

function openClusterPalette() {
  // The two palettes are alternatives: ⌘S from inside ⌘K swaps one for the other.
  state.tabPalette = null;
  state.clusterPalette = { query: "", highlightedIndex: 0, selectedAtOpen: new Set(state.selectedContexts) };
  render();
}

function closeClusterPalette() {
  state.clusterPalette = null;
  render();
}

function setClusterPaletteQuery(query: string) {
  if (!state.clusterPalette) return;
  state.clusterPalette.query = query;
  // The old index may no longer correspond to anything, or even be in range,
  // once the query narrows the list — simplest correct behavior is to reset
  // to the top match, same as most quick-switchers do on every keystroke.
  state.clusterPalette.highlightedIndex = 0;
  render();
}

function moveClusterPaletteHighlight(delta: number) {
  const palette = state.clusterPalette;
  if (!palette) return;
  const visible = clusterPaletteVisible();
  if (visible.length === 0) return;
  palette.highlightedIndex = Math.max(0, Math.min(visible.length - 1, palette.highlightedIndex + delta));
  pendingClusterPaletteScroll = true;
  render();
}

/**
 * Mouse hover takes over the highlight rather than drawing its own separate
 * hover state, so there's only ever one highlighted row, whether it got there
 * by keyboard or mouse.
 *
 * Driven by `mousemove` on each row and deliberately not `mouseenter`. Every
 * arrow key runs `render()`, which replaces the whole app's innerHTML — so the
 * row under a resting pointer is destroyed and rebuilt on each keypress, and
 * the replacement node arriving beneath the cursor earns a fresh `mouseenter`
 * even though the mouse never moved. That fired this function with the hovered
 * row's index and snapped the highlight straight back, which made the arrow
 * keys look broken for as long as the pointer happened to rest over the list.
 * `mousemove` needs the pointer to actually move, so a rebuild underneath a
 * still mouse produces nothing.
 */
function setClusterPaletteHighlight(index: number) {
  const palette = state.clusterPalette;
  if (!palette || palette.highlightedIndex === index) return;
  palette.highlightedIndex = index;
  // render() rebuilds the whole app's innerHTML, not just the palette, and
  // `mousemove` fires continuously while the pointer travels — many times per
  // row crossed, not once. Batch those into at most one render per frame
  // rather than one full-app rebuild per event. highlightedIndex itself is
  // still updated synchronously above, so click/Enter always act on the
  // current row even before the next paint.
  if (clusterPaletteHoverRenderScheduled) return;
  clusterPaletteHoverRenderScheduled = true;
  requestAnimationFrame(() => {
    clusterPaletteHoverRenderScheduled = false;
    render();
  });
}

/** Toggles the highlighted cluster without closing the palette, so several can be picked in one session. */
function toggleClusterPaletteHighlighted() {
  const palette = state.clusterPalette;
  if (!palette) return;
  const c = clusterPaletteVisible()[palette.highlightedIndex];
  if (c) toggleCluster(c.context_name);
}

interface ViewSnapshot {
  tab: TabId;
  /** Every tab's filters and unhealthy-only switch, as a drill-down may set any of them. */
  filters: Partial<Record<TabId, Partial<Record<string, ColumnFilterState>>>>;
  unhealthyOnly: Partial<Record<TabId, boolean>>;
  /**
   * Tabs besides the one returned to whose filters Back puts back: those the
   * navigation away from this view overwrote — a drill-down's Pods or Nodes.
   * Empty for an ordinary move, so the reader's own edits elsewhere survive.
   */
  restoreTabs: TabId[];
  /** The detail panel open at the time, so Back can return into it. */
  panel: PanelSnapshot | null;
}

/**
 * An open detail panel, as much as it takes to put it back exactly: which
 * object, which of its views, and how far each of its scroll areas was
 * scrolled. The object is refetched on return — a panel shows live state,
 * and what it showed a minute ago may have changed.
 */
interface PanelSnapshot {
  /** Which object, for telling two snapshots of the same view apart. */
  key: string;
  reopen: () => void;
  view: string;
  setView: (view: string) => void;
  scroll: Map<string, { top: number; left: number }>;
}

/** Set while Back or Forward reopens a panel, so that reopening is not itself recorded. */
let restoringView = false;

/**
 * Scroll offsets waiting for a reopened panel's content to arrive: applied
 * by `render` once each area is tall enough to take its offset, and dropped
 * after a few seconds should the content never get that tall.
 */
let pendingPanelScroll: { positions: Map<string, { top: number; left: number }>; until: number } | null = null;

function currentPanelSnapshot(): PanelSnapshot | null {
  // Both axes: an unwrapped YAML or log pane scrolls sideways too.
  const scroll = new Map<string, { top: number; left: number }>();
  document.querySelectorAll<HTMLElement>("[data-detail-body], [data-detail-body] [data-scroll-id]").forEach((el) => {
    if (el.dataset.scrollId && (el.scrollTop > 0 || el.scrollLeft > 0)) scroll.set(el.dataset.scrollId, { top: el.scrollTop, left: el.scrollLeft });
  });
  const make = <V extends string>(key: string, reopen: () => void, view: V, setView: (v: V) => void): PanelSnapshot => ({
    key,
    reopen,
    view,
    setView: setView as (v: string) => void,
    scroll,
  });
  // Only scalar identity fields are captured, never the panel state itself:
  // a history entry must not keep a Secret panel's revealed values alive
  // after the panel is closed and claims to have forgotten them.
  const s = state;
  if (s.podDetail) {
    const { ctx, namespace, name, view } = s.podDetail;
    return make(`pod:${ctx}:${namespace}:${name}`, () => openPodDetail(ctx, namespace, name), view, setPodDetailView);
  }
  if (s.nodeDetail) {
    const { ctx, name, view } = s.nodeDetail;
    return make(`node:${ctx}:${name}`, () => openNodeDetail(ctx, name), view, setNodeDetailView);
  }
  if (s.workloadDetail) {
    const { ctx, kind, namespace, name, view } = s.workloadDetail;
    return make(`workload:${ctx}:${kind}:${namespace}:${name}`, () => openWorkloadDetail(ctx, kind, namespace, name), view, setWorkloadDetailView);
  }
  if (s.gitOpsDetail) {
    const { ctx, namespace, name, view } = s.gitOpsDetail;
    return make(`gitops:${ctx}:${namespace}:${name}`, () => openGitOpsDetail(ctx, namespace, name), view, setGitOpsDetailView);
  }
  if (s.helmDetail) {
    const { ctx, namespace, name, revision, view } = s.helmDetail;
    return make(`helm:${ctx}:${namespace}:${name}:${revision}`, () => openHelmDetail(ctx, namespace, name, revision), view, setHelmDetailView);
  }
  if (s.napDetail) {
    const { ctx, name, view } = s.napDetail;
    return make(`nap:${ctx}:${name}`, () => openNapDetail(ctx, name), view, setNapDetailView);
  }
  if (s.kedaDetail) {
    const { ctx, namespace, kind, name, view } = s.kedaDetail;
    return make(`keda:${ctx}:${namespace}:${kind}:${name}`, () => openKedaDetail(ctx, namespace, kind, name), view, setKedaDetailView);
  }
  if (s.hpaDetail) {
    const { ctx, namespace, name, view } = s.hpaDetail;
    return make(`hpa:${ctx}:${namespace}:${name}`, () => openHpaDetail(ctx, namespace, name), view, setHpaDetailView);
  }
  if (s.secretDetail) {
    const { ctx, namespace, name, secretType, view } = s.secretDetail;
    return make(`secret:${ctx}:${namespace}:${name}`, () => openSecretDetail(ctx, namespace, name, secretType), view, setSecretDetailView);
  }
  if (s.externalSecretDetail) {
    const { ctx, namespace, name, view } = s.externalSecretDetail;
    return make(`externalsecret:${ctx}:${namespace}:${name}`, () => openExternalSecretDetail(ctx, namespace, name), view, setExternalSecretDetailView);
  }
  if (s.resourceDetail) {
    const { ctx, kind, namespace, name, view } = s.resourceDetail;
    return make(`resource:${ctx}:${kind}:${namespace}:${name}`, () => openResourceDetail(ctx, kind, namespace, name), view, setResourceDetailView);
  }
  return null;
}

/** Two snapshots of the same place — Back skips over those rather than doing nothing visible. */
function snapshotKey(v: ViewSnapshot): string {
  return `${v.tab}|${v.panel?.key ?? ""}|${JSON.stringify([v.filters, v.unhealthyOnly], (_k, x) => (x instanceof Set ? [...x] : x))}`;
}

/** After a render, puts a reopened panel's scroll areas back where they were, as their content arrives. */
function applyPendingPanelScroll(app: HTMLElement) {
  const pending = pendingPanelScroll;
  if (!pending) return;
  for (const [id, pos] of [...pending.positions]) {
    const el = [...app.querySelectorAll<HTMLElement>("[data-scroll-id]")].find((e) => e.dataset.scrollId === id);
    if (el && el.scrollHeight - el.clientHeight >= pos.top && el.scrollWidth - el.clientWidth >= pos.left) {
      el.scrollTop = pos.top;
      el.scrollLeft = pos.left;
      pending.positions.delete(id);
    }
  }
  if (pending.positions.size === 0 || Date.now() > pending.until) pendingPanelScroll = null;
}

/**
 * Browser-style paired navigation stacks. `back` is pushed by every
 * navigation (`pushViewHistory`); stepping back moves the current view onto
 * `forward` and vice versa, so Cmd+Left / Cmd+Right can walk the same trail
 * in both directions. A fresh navigation discards `forward`, matching what a
 * browser does when you follow a new link after going back.
 */
const viewHistory: { back: ViewSnapshot[]; forward: ViewSnapshot[] } = { back: [], forward: [] };

function cloneColumnFilterRecord(
  rec: Partial<Record<string, ColumnFilterState>> | undefined,
): Partial<Record<string, ColumnFilterState>> | undefined {
  if (!rec) return undefined;
  const clone: Partial<Record<string, ColumnFilterState>> = {};
  for (const [key, value] of Object.entries(rec)) {
    if (!value) continue;
    clone[key] = { ...value, enumValues: value.enumValues ? new Set(value.enumValues) : undefined };
  }
  return clone;
}

/**
 * Where the reader is: the tab, its filters, and an open panel. Filters are
 * captured for every tab but restored only for the tab being returned to and
 * the two a drill-down overwrites — see `applyViewSnapshot`.
 */
function currentViewSnapshot(): ViewSnapshot {
  return {
    tab: state.activeTab,
    filters: Object.fromEntries(Object.entries(state.filterState).map(([tab, rec]) => [tab, cloneColumnFilterRecord(rec)])),
    unhealthyOnly: { ...state.unhealthyOnly },
    restoreTabs: [],
    panel: currentPanelSnapshot(),
  };
}

function applyViewSnapshot(snapshot: ViewSnapshot) {
  restoringView = true;
  // Before anything reopens: a restore still pending from an earlier step
  // must not land on a panel that happens to share a scroll ID.
  pendingPanelScroll = null;
  try {
    closeOpenDetailPanel();
    state.activeTab = snapshot.tab;
    // The tab returned to comes back exactly as it was, and so does any tab
    // the navigation away from it overwrote. Other tabs keep their filters:
    // edits made since are the reader's, not navigation's.
    for (const tab of new Set<TabId>([snapshot.tab, ...snapshot.restoreTabs])) {
      state.filterState[tab] = cloneColumnFilterRecord(snapshot.filters[tab]);
      state.unhealthyOnly[tab] = snapshot.unhealthyOnly[tab];
    }
    if (snapshot.panel) {
      snapshot.panel.reopen();
      snapshot.panel.setView(snapshot.panel.view);
      pendingPanelScroll = snapshot.panel.scroll.size ? { positions: new Map(snapshot.panel.scroll), until: Date.now() + 8000 } : null;
    }
  } finally {
    restoringView = false;
  }
  render();
  loadTabData();
}

/**
 * Called by every function that changes `state.activeTab` or opens a detail
 * panel, right before it does so — so following a link from one panel to
 * another can be undone, back into the panel it came from.
 */
function pushViewHistory(overwrites: TabId[] = []) {
  if (restoringView) return;
  viewHistory.back.push({ ...currentViewSnapshot(), restoreTabs: overwrites });
  // Navigating somewhere new abandons the forward trail, as in a browser.
  viewHistory.forward.length = 0;
}

/** Cmd+Left. Returns false at the start of history. */
function goBackView(): boolean {
  const here = currentViewSnapshot();
  let previous = viewHistory.back.pop();
  // A panel closed by hand left its opening entry behind, pointing at the
  // view already on screen; skip those rather than spend a keypress on them.
  while (previous && snapshotKey(previous) === snapshotKey(here)) previous = viewHistory.back.pop();
  if (!previous) return false;
  viewHistory.forward.push(here);
  applyViewSnapshot(previous);
  return true;
}

/** Cmd+Right. Returns false unless a `goBackView` has left something to return to. */
function goForwardView(): boolean {
  const next = viewHistory.forward.pop();
  if (!next) return false;
  viewHistory.back.push(currentViewSnapshot());
  applyViewSnapshot(next);
  return true;
}

/** Tabs that each show part of one list, read once for all of them. */
const SHARED_LIST_TABS: TabId[][] = [
  ["jobs", "cronjobs"],
  ["gateways", "routes"],
];

function sharesList(a: TabId, b: TabId): boolean {
  return SHARED_LIST_TABS.some((g) => g.includes(a) && g.includes(b));
}

function selectTab(tab: TabId) {
  if (state.activeTab === tab) return;
  const from = state.activeTab;
  pushViewHistory();
  state.activeTab = tab;
  render();
  // A sibling showing the same list: what was just loaded, or is loading, is
  // this tab's too. Auto-refresh and Refresh now still read it again, and a
  // cluster whose read failed is read again here.
  if (sharesList(from, tab) && (state.tabLoading || selectedContextsList().every((ctx) => tabHasDataForContext(tab, ctx)))) return;
  loadTabData();
}

/** Drill down from a Workloads row into its pods, pre-filtered to just that workload. */
function viewPodsForWorkload(ctx: string, kind: string, namespace: string, name: string) {
  pushViewHistory(["pods"]);
  state.filterState.pods = {
    cluster: { enumValues: new Set([ctx]) },
    namespace: { enumValues: new Set([namespace]) },
    owner: { enumValues: new Set([`${kind}/${name}`]) },
  };
  state.unhealthyOnly.pods = false;
  state.activeTab = "pods";
  render();
  loadTabData();
}

/** Drill down from a Nodes row into its pods, pre-filtered to just that node. */
function viewPodsForNode(ctx: string, nodeName: string) {
  pushViewHistory(["pods"]);
  state.filterState.pods = {
    cluster: { enumValues: new Set([ctx]) },
    node: { enumValues: new Set([nodeName]) },
  };
  state.unhealthyOnly.pods = false;
  state.activeTab = "pods";
  render();
  loadTabData();
}

/** Drill down from a NAP row into the nodes it actually provisioned. */
function viewNodesForNodePool(ctx: string, poolName: string) {
  // Recorded before the NAP panel it is followed from closes, so Back returns into that panel.
  pushViewHistory(["nodes"]);
  closeOpenDetailPanel();
  state.filterState.nodes = {
    cluster: { enumValues: new Set([ctx]) },
    node_pool: { enumValues: new Set([poolName]) },
  };
  state.unhealthyOnly.nodes = false;
  state.activeTab = "nodes";
  render();
  loadTabData();
}

// ---------------------------------------------------------------------------
// Node detail panel (YAML / Events)
// ---------------------------------------------------------------------------

function openNodeDetail(ctx: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
    closeHpaDetail();
  const token = ++nodeDetailToken;
  state.nodeDetail = {
    ctx,
    name,
    // Opens on why it is or is not healthy, rather than on raw YAML.
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    ...EMPTY_METRICS_VIEW_STATE,
  };
  render();

  api
    .getNodeManifest(ctx, name)
    .then((manifest) => {
      if (token !== nodeDetailToken || !state.nodeDetail) return;
      state.nodeDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== nodeDetailToken || !state.nodeDetail) return;
      state.nodeDetail.manifestError = String(e);
      render();
    });
}

function closeNodeDetail() {
  nodeDetailToken += 1;
  state.nodeDetail = null;
  state.yamlEdit = null;
  render();
}

function setNodeDetailView(view: NodeDetailState["view"]) {
  if (!state.nodeDetail) return;
  state.nodeDetail.view = view;
  render();
  if (view === "events" && !state.nodeDetail.events && !state.nodeDetail.eventsLoading) {
    fetchNodeEvents();
  }
  if (view === "graph" && !state.nodeDetail.metrics && !state.nodeDetail.metricsLoading) {
    fetchNodeMetrics();
  }
}

function setNodeMetricsRange(minutes: number) {
  if (!state.nodeDetail) return;
  state.nodeDetail.metricsRangeMinutes = minutes;
  render();
  fetchNodeMetrics();
}

async function fetchNodeMetrics() {
  const nd = state.nodeDetail;
  if (!nd) return;
  const token = nodeDetailToken;
  nd.metricsLoading = true;
  nd.metricsError = null;
  render();
  try {
    const result = await api.getNodeMetricsOverTime(nd.ctx, nd.name, nd.metricsRangeMinutes, metricsBackendFor(nd.ctx));
    if (token !== nodeDetailToken || !state.nodeDetail) return;
    state.nodeDetail.metrics = result;
  } catch (e) {
    if (token !== nodeDetailToken || !state.nodeDetail) return;
    state.nodeDetail.metricsError = String(e);
  } finally {
    if (token === nodeDetailToken && state.nodeDetail) state.nodeDetail.metricsLoading = false;
    render();
  }
}

function toggleNodeManagedFields() {
  if (!state.nodeDetail) return;
  state.nodeDetail.showManagedFields = !state.nodeDetail.showManagedFields;
  render();
}

async function fetchNodeEvents() {
  const nd = state.nodeDetail;
  if (!nd) return;
  const token = nodeDetailToken;
  nd.eventsLoading = true;
  nd.eventsError = null;
  render();
  try {
    const events = await api.getNodeEvents(nd.ctx, nd.name);
    if (token !== nodeDetailToken || !state.nodeDetail) return;
    state.nodeDetail.events = events;
  } catch (e) {
    if (token !== nodeDetailToken || !state.nodeDetail) return;
    state.nodeDetail.eventsError = String(e);
  } finally {
    if (token === nodeDetailToken && state.nodeDetail) state.nodeDetail.eventsLoading = false;
    render();
  }
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentNodeYamlText(nd: NodeDetailState): string {
  if (!nd.manifest) return "";
  return nd.showManagedFields ? nd.manifest.yaml_full : nd.manifest.yaml_without_managed_fields;
}

function setNodeSearch(_view: string, query: string) {
  if (!state.nodeDetail) return;
  state.nodeDetail.yamlSearch = query;
  state.nodeDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveNodeSearch(_view: string, delta: number) {
  const nd = state.nodeDetail;
  if (!nd || !nd.yamlSearch) return;
  const count = countSearchMatches(currentNodeYamlText(nd), nd.yamlSearch);
  if (count === 0) return;
  nd.yamlSearchIndex = (((nd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// Helm release detail panel (Overview / Values / Manifest / Notes)
// ---------------------------------------------------------------------------

function openHelmDetail(ctx: string, namespace: string, name: string, revision: number) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
    closeHpaDetail();
  const token = ++helmDetailToken;
  state.helmDetail = {
    ctx,
    namespace,
    name,
    revision,
    view: "overview",
    detail: null,
    detailError: null,
    showDefaultValues: false,
    search: "",
    searchIndex: 0,
  };
  render();

  // One fetch covers all four tabs: they're separate fields of the same
  // decoded release payload, so splitting them would mean re-fetching and
  // re-gunzipping the same Secret per tab.
  api
    .getHelmReleaseDetail(ctx, namespace, name, revision)
    .then((detail) => {
      if (token !== helmDetailToken || !state.helmDetail) return;
      state.helmDetail.detail = detail;
      render();
    })
    .catch((e) => {
      if (token !== helmDetailToken || !state.helmDetail) return;
      state.helmDetail.detailError = String(e);
      render();
    });
}

function closeHelmDetail() {
  helmDetailToken += 1;
  state.helmDetail = null;
  state.yamlEdit = null;
  render();
}

function setHelmDetailView(view: HelmDetailState["view"]) {
  if (!state.helmDetail) return;
  state.helmDetail.view = view;
  // Each tab is a different document, so a query carried over from the last
  // one would report match counts against text that is no longer on screen.
  state.helmDetail.search = "";
  state.helmDetail.searchIndex = 0;
  render();
}

function toggleHelmDefaultValues() {
  if (!state.helmDetail) return;
  state.helmDetail.showDefaultValues = !state.helmDetail.showDefaultValues;
  state.helmDetail.searchIndex = 0;
  render();
}

/** The text on screen for the active tab — what search and copy operate over. */
function currentHelmText(hd: HelmDetailState): string {
  if (!hd.detail) return "";
  switch (hd.view) {
    case "overview":
      return "";
    case "values":
      return hd.showDefaultValues ? hd.detail.default_values_yaml : hd.detail.values_yaml;
    case "manifest":
      return hd.detail.manifest;
    case "notes":
      return hd.detail.notes;
  }
}

function setHelmSearch(_view: string, query: string) {
  if (!state.helmDetail) return;
  state.helmDetail.search = query;
  state.helmDetail.searchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveHelmSearch(_view: string, delta: number) {
  const hd = state.helmDetail;
  if (!hd || !hd.search) return;
  const count = countSearchMatches(currentHelmText(hd), hd.search);
  if (count === 0) return;
  hd.searchIndex = (((hd.searchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// GitOps app detail panel (Overview / YAML / Diff / Events)
// ---------------------------------------------------------------------------

function openGitOpsDetail(ctx: string, namespace: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
    closeHpaDetail();
  const token = ++gitOpsDetailToken;
  state.gitOpsDetail = {
    ctx,
    namespace,
    name,
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    diff: null,
    diffError: null,
    diffLoading: false,
    diffResource: 0,
    showServerDefaults: false,
  };
  render();

  api
    .getGitOpsManifest(ctx, namespace, name)
    .then((manifest) => {
      if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
      state.gitOpsDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
      state.gitOpsDetail.manifestError = String(e);
      render();
    });
}

function closeGitOpsDetail() {
  gitOpsDetailToken += 1;
  state.gitOpsDetail = null;
  state.yamlEdit = null;
  render();
}

function setGitOpsDetailView(view: GitOpsDetailState["view"]) {
  if (!state.gitOpsDetail) return;
  state.gitOpsDetail.view = view;
  render();
  if (view === "events" && !state.gitOpsDetail.events && !state.gitOpsDetail.eventsLoading) {
    fetchGitOpsEvents();
  }
  if (view === "diff" && !state.gitOpsDetail.diff && !state.gitOpsDetail.diffLoading) {
    fetchGitOpsDiff();
  }
}

function toggleGitOpsManagedFields() {
  if (!state.gitOpsDetail) return;
  state.gitOpsDetail.showManagedFields = !state.gitOpsDetail.showManagedFields;
  render();
}

function toggleGitOpsServerDefaults() {
  if (!state.gitOpsDetail) return;
  state.gitOpsDetail.showServerDefaults = !state.gitOpsDetail.showServerDefaults;
  render();
}

function setGitOpsDiffResource(index: number) {
  if (!state.gitOpsDetail) return;
  state.gitOpsDetail.diffResource = index;
  render();
}

async function fetchGitOpsDiff() {
  const gd = state.gitOpsDetail;
  if (!gd) return;
  const token = gitOpsDetailToken;
  gd.diffLoading = true;
  gd.diffError = null;
  render();
  try {
    const diff = await api.getGitOpsDiff(gd.ctx, gd.namespace, gd.name);
    if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
    state.gitOpsDetail.diff = diff;
    // Open on the first resource that actually differs, rather than on
    // whichever one ArgoCD happened to list first. An app can report several
    // resources OutOfSync where only one of them has drift this view can show,
    // and defaulting to index 0 landed the reader on "No drift detected" and
    // read as the feature being broken.
    const firstWithDrift = diff.findIndex((r) => resourceHasDrift(r, false));
    state.gitOpsDetail.diffResource = firstWithDrift === -1 ? 0 : firstWithDrift;
  } catch (e) {
    if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
    state.gitOpsDetail.diffError = String(e);
  } finally {
    if (token === gitOpsDetailToken && state.gitOpsDetail) state.gitOpsDetail.diffLoading = false;
    render();
  }
}

async function fetchGitOpsEvents() {
  const gd = state.gitOpsDetail;
  if (!gd) return;
  const token = gitOpsDetailToken;
  gd.eventsLoading = true;
  gd.eventsError = null;
  render();
  try {
    const events = await api.getGitOpsEvents(gd.ctx, gd.namespace, gd.name);
    if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
    state.gitOpsDetail.events = events;
  } catch (e) {
    if (token !== gitOpsDetailToken || !state.gitOpsDetail) return;
    state.gitOpsDetail.eventsError = String(e);
  } finally {
    if (token === gitOpsDetailToken && state.gitOpsDetail) state.gitOpsDetail.eventsLoading = false;
    render();
  }
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentGitOpsYamlText(gd: GitOpsDetailState): string {
  if (!gd.manifest) return "";
  return gd.showManagedFields ? gd.manifest.yaml_full : gd.manifest.yaml_without_managed_fields;
}

function setGitOpsSearch(_view: string, query: string) {
  if (!state.gitOpsDetail) return;
  state.gitOpsDetail.yamlSearch = query;
  state.gitOpsDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveGitOpsSearch(_view: string, delta: number) {
  const gd = state.gitOpsDetail;
  if (!gd || !gd.yamlSearch) return;
  const count = countSearchMatches(currentGitOpsYamlText(gd), gd.yamlSearch);
  if (count === 0) return;
  gd.yamlSearchIndex = (((gd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// NAP node pool detail panel (Overview / YAML / Events / Graph)
// ---------------------------------------------------------------------------

function openNapDetail(ctx: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
    closeHpaDetail();
  const token = ++napDetailToken;
  state.napDetail = {
    ctx,
    name,
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    ...EMPTY_METRICS_VIEW_STATE,
  };
  render();

  api
    .getNapNodePoolManifest(ctx, name)
    .then((manifest) => {
      if (token !== napDetailToken || !state.napDetail) return;
      state.napDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== napDetailToken || !state.napDetail) return;
      state.napDetail.manifestError = String(e);
      render();
    });
}

function closeNapDetail() {
  napDetailToken += 1;
  state.napDetail = null;
  state.yamlEdit = null;
  render();
}

function setNapDetailView(view: NapDetailState["view"]) {
  if (!state.napDetail) return;
  state.napDetail.view = view;
  render();
  if (view === "events" && !state.napDetail.events && !state.napDetail.eventsLoading) {
    fetchNapEvents();
  }
  if (view === "graph" && !state.napDetail.metrics && !state.napDetail.metricsLoading) {
    fetchNapMetrics();
  }
}

function setNapMetricsRange(minutes: number) {
  if (!state.napDetail) return;
  state.napDetail.metricsRangeMinutes = minutes;
  render();
  fetchNapMetrics();
}

async function fetchNapEvents() {
  const nd = state.napDetail;
  if (!nd) return;
  const token = napDetailToken;
  nd.eventsLoading = true;
  nd.eventsError = null;
  render();
  try {
    const events = await api.getNapNodePoolEvents(nd.ctx, nd.name);
    if (token !== napDetailToken || !state.napDetail) return;
    state.napDetail.events = events;
  } catch (e) {
    if (token !== napDetailToken || !state.napDetail) return;
    state.napDetail.eventsError = String(e);
  } finally {
    if (token === napDetailToken && state.napDetail) state.napDetail.eventsLoading = false;
    render();
  }
}

async function fetchNapMetrics() {
  const nd = state.napDetail;
  if (!nd) return;
  const token = napDetailToken;
  nd.metricsLoading = true;
  nd.metricsError = null;
  render();
  try {
    const result = await api.getNapNodePoolMetricsOverTime(nd.ctx, nd.name, nd.metricsRangeMinutes, metricsBackendFor(nd.ctx));
    if (token !== napDetailToken || !state.napDetail) return;
    state.napDetail.metrics = result;
  } catch (e) {
    if (token !== napDetailToken || !state.napDetail) return;
    state.napDetail.metricsError = String(e);
  } finally {
    if (token === napDetailToken && state.napDetail) state.napDetail.metricsLoading = false;
    render();
  }
}

function toggleNapManagedFields() {
  if (!state.napDetail) return;
  state.napDetail.showManagedFields = !state.napDetail.showManagedFields;
  render();
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentNapYamlText(nd: NapDetailState): string {
  if (!nd.manifest) return "";
  return nd.showManagedFields ? nd.manifest.yaml_full : nd.manifest.yaml_without_managed_fields;
}

function setNapSearch(_view: string, query: string) {
  if (!state.napDetail) return;
  state.napDetail.yamlSearch = query;
  state.napDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveNapSearch(_view: string, delta: number) {
  const nd = state.napDetail;
  if (!nd || !nd.yamlSearch) return;
  const count = countSearchMatches(currentNapYamlText(nd), nd.yamlSearch);
  if (count === 0) return;
  nd.yamlSearchIndex = (((nd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// Write mode
//
// Everything the app does is a read except the handful of actions below. They
// are off by default and stay off until the reader arms them, because the
// clusters on the other side of this window are production.
// ---------------------------------------------------------------------------

/** The action a confirmation dialog is holding. A closure, so it can capture what is being changed; the dialog's buttons can only pass strings. */
let pendingConfirmAction: ((value: number) => Promise<string>) | null = null;
/** Bumped on every open and close, so a request still in flight can tell whether the dialog it belongs to is still the one on screen. Same guard the detail panels use for their fetches. */
let confirmToken = 0;

/** Moves write mode to an explicit state. Shared by the toggle and by Escape. */
async function setWriteMode(next: boolean) {
  try {
    // Trust the backend's answer rather than `next`: this flag decides what
    // the UI offers, and it should never claim a permission the guard doesn't
    // actually hold.
    state.writeEnabled = await api.setWriteEnabled(next);
    // An open shell is a live arbitrary-code-execution session, so leaving one
    // running after a switch back to read-only would make the toggle a lie.
    // The backend would refuse its keystrokes anyway — `send_pod_exec_stdin`
    // checks the same gate — so the alternative is a terminal that silently
    // stops accepting input rather than one that closes and says why.
    if (!state.writeEnabled && isExecOpen()) closeExec();
    showCopyToast(state.writeEnabled ? "Write mode on — changes are now allowed" : "Read-only mode");
  } catch (e) {
    state.writeEnabled = false;
    showCopyToast(`Could not change mode: ${String(e)}`);
  }
  render();
}

async function toggleWriteMode() {
  await setWriteMode(!state.writeEnabled);
}

/**
 * Escape's disarm. Guarded on already being read-only, which is not just an
 * optimisation: Escape is pressed constantly for ordinary navigation, and
 * without this every one of those presses would spend an IPC round trip, a
 * toast and a render saying nothing changed.
 */
function returnToReadOnly() {
  if (!state.writeEnabled) return;
  void setWriteMode(false);
}

function askConfirm(
  opts: {
    title: string;
    body: string;
    confirmLabel: string;
    danger?: boolean;
    numberInput?: { label: string; value: number };
    diff?: { before: string; after: string };
  },
  run: (value: number) => Promise<string>,
) {
  confirmToken += 1;
  pendingConfirmAction = run;
  state.confirm = {
    title: opts.title,
    body: opts.body,
    confirmLabel: opts.confirmLabel,
    danger: opts.danger ?? false,
    numberInput: opts.numberInput ?? null,
    diff: opts.diff ?? null,
    busy: false,
    error: null,
  };
  render();
}

function cancelConfirm() {
  confirmToken += 1;
  pendingConfirmAction = null;
  state.confirm = null;
  render();
}

/** The Rust command takes an `i32`, and this is the whole range it can hold. */
const I32_MAX = 2_147_483_647;

/**
 * Holds the replica count as an integer the backend can actually take.
 *
 * The field is `type="number"`, which does not stop `2.5`, an empty value, or
 * twenty digits: any of those would travel as far as Tauri and fail there on a
 * deserialization error naming i32, which explains nothing to the reader.
 * Clamped at both ends for that reason — the floor because the backend rejects
 * negatives, the ceiling because that is where the type stops.
 *
 * A cluster will refuse a count this large long before it matters; the point
 * is that it refuses it with something you can read.
 */
function setConfirmNumber(value: number) {
  if (!state.confirm?.numberInput) return;
  state.confirm.numberInput.value = Number.isFinite(value)
    ? Math.min(I32_MAX, Math.max(0, Math.trunc(value)))
    : 0;
}

/**
 * Normalises the field itself once the reader is done with it.
 *
 * `setConfirmNumber` keeps the value that will be *sent* correct on every
 * keystroke, but leaves the box showing whatever was typed — so `2.7` would
 * sit there while 2 was what got scaled to. Rewriting the box on each
 * keystroke would fight the reader mid-type (a lone `-` would jump to 0), so
 * this runs on change, i.e. blur or Enter, and reconciles the two.
 */
function commitConfirmNumber(el: HTMLInputElement) {
  setConfirmNumber(Number(el.value));
  const value = state.confirm?.numberInput?.value;
  if (value !== undefined) el.value = String(value);
}

async function runConfirm() {
  const c = state.confirm;
  const action = pendingConfirmAction;
  if (!c || !action || c.busy) return;
  // Captured before awaiting: cancelling, or opening another dialog, moves the
  // token on, and this continuation must not then close or overwrite whatever
  // is on screen by then. The request itself is already away either way —
  // there is nothing to call back — so all that's left is to say nothing.
  const token = confirmToken;
  c.busy = true;
  c.error = null;
  render();
  try {
    const message = await action(c.numberInput?.value ?? 0);
    // Cancelling the dialog doesn't un-delete a pod. Only the dialog-facing
    // half is suppressed when the token has moved on — closing a dialog the
    // reader has since replaced, and announcing an action they have stopped
    // watching for. The reload happens either way, or the table would sit on
    // pre-change data until the next refresh tick.
    if (token === confirmToken) {
      pendingConfirmAction = null;
      state.confirm = null;
      showCopyToast(message);
    }
    // The change is in flight, not done — reload so the table reflects
    // whatever the cluster now reports rather than what it reported before.
    loadTabData();
  } catch (e) {
    if (token !== confirmToken) return;
    // Kept open on failure: a PodDisruptionBudget refusing an eviction is
    // something to read, not something to dismiss.
    c.busy = false;
    c.error = String(e);
    render();
  }
}

/**
 * Opens a shell in a pod container.
 *
 * `/bin/sh` and not `/bin/bash`: sh exists in essentially every image that has
 * a shell at all (busybox ash on Alpine, dash on Debian, bash-as-sh
 * elsewhere), whereas bash is absent from most slim and distroless-adjacent
 * images. Anyone who wants bash can type it at the prompt, which is a better
 * failure mode than the session refusing to open. No fallback chain here for
 * the same reason `kubectl exec` has none — guessing a different program than
 * the one asked for is worse than a clear error.
 *
 * TERM is exported first because the exec API carries no environment and a
 * container's own env almost never sets one — verified against a real pod,
 * where a TTY exec sees `TERM=`. With it empty, every colour-aware program
 * disables colour, which is why the shell arrived monochrome no matter what
 * palette the terminal itself was given. COLORTERM alongside it is what the
 * newer generation of CLIs checks for truecolor.
 *
 * `exec` replaces the wrapper rather than leaving it as a parent, so signals
 * and the exit status belong to the shell the reader is actually talking to.
 *
 * The terminal lives outside `#app`, so it survives render(); see exec.ts.
 * `render()` is called after opening only so the pod panel can reflect that a
 * session is up.
 */
function openPodExec(ctx: string, namespace: string, pod: string, container: string) {
  void openExec(
    {
      ctx,
      namespace,
      pod,
      container,
      command: ["/bin/sh", "-c", "export TERM=xterm-256color COLORTERM=truecolor; exec /bin/sh"],
    },
    render,
  );
}

function confirmDeletePod(ctx: string, namespace: string, name: string) {
  askConfirm(
    {
      title: "Delete pod?",
      body: `${namespace}/${name} on ${ctx}.\n\nIf a controller owns it, a replacement starts immediately. If nothing owns it, it is gone for good.`,
      confirmLabel: "Delete pod",
      danger: true,
    },
    () => api.deletePod(ctx, namespace, name),
  );
}

function confirmRestartWorkload(ctx: string, kind: string, namespace: string, name: string) {
  askConfirm(
    {
      title: `Restart ${kind.toLowerCase()}?`,
      body: `${namespace}/${name} on ${ctx}.\n\nStamps the pod template so the controller replaces every pod through its normal rollout strategy — the same thing kubectl rollout restart does.`,
      confirmLabel: "Restart",
    },
    () => api.restartWorkload(ctx, kind, namespace, name),
  );
}

function confirmScaleWorkload(ctx: string, kind: string, namespace: string, name: string, current: number) {
  askConfirm(
    {
      title: `Scale ${kind.toLowerCase()}?`,
      body: `${namespace}/${name} on ${ctx} currently wants ${current} replica${current === 1 ? "" : "s"}.`,
      confirmLabel: "Scale",
      numberInput: { label: "Replicas", value: current },
    },
    (replicas) => api.scaleWorkload(ctx, kind, namespace, name, replicas),
  );
}

function confirmSetNodeSchedulable(ctx: string, name: string, schedulable: boolean) {
  askConfirm(
    {
      title: schedulable ? "Uncordon node?" : "Cordon node?",
      body: schedulable
        ? `${name} on ${ctx}.\n\nThe scheduler may place new pods here again.`
        : `${name} on ${ctx}.\n\nStops new pods being scheduled here. Pods already running are left alone — use Drain to move those.`,
      confirmLabel: schedulable ? "Uncordon" : "Cordon",
    },
    () => api.setNodeSchedulable(ctx, name, schedulable),
  );
}

function confirmDrainNode(ctx: string, name: string) {
  askConfirm(
    {
      title: "Drain node?",
      body: `${name} on ${ctx}.\n\nCordons the node, then asks the API server to evict every pod a controller can replace. DaemonSet, mirror and unmanaged pods are left alone.\n\nEvictions are requested, not waited for — a PodDisruptionBudget can refuse one, and you will see which.`,
      confirmLabel: "Drain",
      danger: true,
    },
    async () => {
      const r = await api.drainNode(ctx, name);
      const parts = [`Cordoned ${r.node}`, `evicting ${r.evicting.length}`];
      if (r.skipped.length > 0) parts.push(`${r.skipped.length} left in place`);
      if (r.failed.length > 0) parts.push(`${r.failed.length} refused`);
      // The refusals are the point of running a drain — surface them rather
      // than folding them into a count that scrolls away with the toast.
      if (r.failed.length > 0) console.warn("Drain refusals:", r.failed);
      return parts.join(" · ");
    },
  );
}

/** The node as the Nodes tab last saw it — the detail panel carries only an identity, and cordon/uncordon needs to know which way to offer. */
function nodeRowFor(ctx: string, name: string): NodeInfo | undefined {
  return state.nodes.get(ctx)?.find((n) => n.name === name);
}

/** Same, for the failing container a pod's diagnosis should target. */
function podRowFor(ctx: string, namespace: string, name: string): PodInfo | undefined {
  return state.pods.get(ctx)?.find((p) => p.namespace === namespace && p.name === name);
}

/** Same, for the replica count a scale dialog should open on. */
function workloadRowFor(ctx: string, kind: string, namespace: string, name: string): WorkloadInfo | undefined {
  return state.workloads.get(ctx)?.find((w) => w.kind === kind && w.namespace === namespace && w.name === name);
}

// ---------------------------------------------------------------------------
// Editing a resource's YAML
// ---------------------------------------------------------------------------

/**
 * Every property that decides where a glyph lands, shared by the editor's two
 * layers.
 *
 * The textarea is transparent and sits on top of a `<pre>` holding a
 * highlighted copy of the same text — the only way to colour something you can
 * still type into with a real caret, undo stack and IME. It works only while
 * the two layers wrap identically: one differing padding or line-height and
 * the colours slide off the characters. So the shared half lives here rather
 * than being written out twice and drifting.
 */
const YAML_EDITOR_TEXT_CLASS = `p-3 ${MONO_TEXT_CLASSES}`;

/**
 * The shell every slide-over panel shares — the detail panels, and the two
 * Claude panels that open over them.
 *
 * One string here and one helper below, because the width is not a per-panel
 * choice: these open on top of each other, and two different widths leave a
 * ledge down one edge where the panel underneath shows through. That is exactly what happened — the AI
 * panels had drifted to `max-w-2xl` while all eight detail panels were
 * `max-w-3xl`, which is visible the moment Diagnose opens over a pod's YAML.
 * Now that the width is draggable that rule has to hold for every pixel of the
 * drag too, which is why the move handler below resizes *every* open panel.
 *
 * `relative` is for the grip. It re-parents no existing absolute descendant:
 * all five in the app sit inside a nearer `relative` of their own.
 */
const SLIDE_OVER_SHELL = "relative flex h-full max-w-full flex-col border-l border-gridline bg-surface-1 shadow-2xl";

// ---------------------------------------------------------------------------
// Detail panel resizing
//
// The panels are anchored to the right edge, so the draggable border is their
// left one and dragging left widens them. As with the column-resize drag, the
// move handler writes to the live elements' `style.width` instead of going
// through state+render() per mousemove — a full #app rebuild per pixel of drag
// would be visibly janky.
// ---------------------------------------------------------------------------

interface DetailResizeDrag {
  startX: number;
  startWidth: number;
  width: number;
}

let detailResizeDrag: DetailResizeDrag | null = null;

/**
 * Clamped on every read rather than once on write, so a width stored on a wide
 * display still opens sensibly on a narrow one instead of running off screen.
 *
 * The upper bound is the whole viewport. A panel dragged that far covers the
 * backdrop and so can no longer be dismissed by clicking outside it — but ✕ and
 * Escape both still close it, and refusing the user the last inch of a drag
 * they explicitly asked for would be the stranger behaviour. Double-clicking
 * the grip resets the width, which is the way back if it was a mistake.
 */
function clampDetailWidth(px: number): number {
  return Math.round(Math.min(Math.max(px, MIN_DETAIL_WIDTH), Math.max(MIN_DETAIL_WIDTH, window.innerWidth)));
}

/**
 * An in-flight drag outranks the stored width, so a background refresh landing
 * mid-drag repaints the panel at the width under the cursor rather than
 * snapping it back to where the drag started.
 */
function detailPanelWidth(): number {
  return clampDetailWidth(detailResizeDrag?.width ?? state.detailPanelWidth);
}

/**
 * The opening tag *and* the grip, because those two must not drift apart
 * across the ten call sites — the same reason the shell itself is one string.
 * Callers supply the matching `</div>`.
 */
function slideOverShell(): string {
  return `
    <div data-detail-panel class="${SLIDE_OVER_SHELL}" style="width:${detailPanelWidth()}px" onclick="event.stopPropagation()">
      <span
        onmousedown="window.__app.startDetailResize(event)"
        ondblclick="window.__app.resetDetailWidth()"
        title="Drag to resize · double-click to reset"
        class="absolute left-0 top-0 z-20 h-full w-1.5 cursor-col-resize select-none hover:bg-series-blue/50"
      ></span>`;
}

function startDetailResize(e: MouseEvent) {
  e.preventDefault();
  const panel = (e.target as HTMLElement).closest<HTMLElement>("[data-detail-panel]");
  if (!panel) return;
  const startWidth = panel.getBoundingClientRect().width;
  detailResizeDrag = { startX: e.clientX, startWidth, width: startWidth };
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
}

function commitDetailWidth(width: number) {
  state.detailPanelWidth = width;
  localStorage.setItem(DETAIL_WIDTH_STORAGE_KEY, String(width));
}

function resetDetailWidth() {
  commitDetailWidth(DEFAULT_DETAIL_WIDTH);
  render();
}

document.addEventListener("mousemove", (e) => {
  if (!detailResizeDrag) return;
  const drag = detailResizeDrag;
  // Anchored right: a clientX smaller than the one we started at means the
  // pointer has moved left, which makes the panel wider.
  drag.width = clampDetailWidth(drag.startWidth - (e.clientX - drag.startX));
  // Every open panel, not only the one grabbed — a Claude panel sits on top of
  // a detail panel, and moving one of that pair alone is the ledge described
  // above, for the whole length of the drag.
  document.querySelectorAll<HTMLElement>("[data-detail-panel]").forEach((panel) => {
    panel.style.width = `${drag.width}px`;
  });
});

document.addEventListener("mouseup", () => {
  if (!detailResizeDrag) return;
  commitDetailWidth(detailResizeDrag.width);
  detailResizeDrag = null;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  render();
});

/**
 * How the YAML pane treats a line too long for it, for whichever mode is on
 * screen.
 *
 * Not wrapping is the default because the manifests worth reading are full of
 * single lines nobody reads — `last-applied-configuration` runs to hundreds of
 * characters — and wrapping them buries the structure around them. Off, they
 * are one line you skim past.
 */
function yamlWrapClass(): string {
  return state.yamlWrap ? "whitespace-pre-wrap break-words" : "whitespace-pre";
}

function toggleYamlWrap() {
  state.yamlWrap = !state.yamlWrap;
  render();
}

function yamlWrapButton(): string {
  return `
    <button
      type="button"
      onclick="window.__app.toggleYamlWrap()"
      aria-pressed="${state.yamlWrap}"
      title="${state.yamlWrap ? "Wrapping long lines — click for one line each" : "Long lines run off to the right — click to wrap them"}"
      class="shrink-0 rounded-md border px-2 py-1 text-xs font-medium ${
        state.yamlWrap
          ? "border-series-blue bg-surface-3 text-ink-primary"
          : "border-gridline bg-surface-2 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
      }"
    >Wrap</button>`;
}

/**
 * Keeps the highlighted layer under the caret lined up with the text above it.
 *
 * The width is the part that isn't obvious. The textarea scrolls, so its
 * scrollbar takes width out of its content box; the layer underneath never
 * scrolls on its own and would keep that width. Measured here at ten pixels —
 * enough to wrap one long line differently and slide every colour after it out
 * of place. Copied from the textarea rather than assumed, because how much a
 * scrollbar takes is the platform's business, and on a machine with overlay
 * scrollbars it takes none.
 */
function syncYamlHighlight(ta: HTMLTextAreaElement) {
  const pre = ta.parentElement?.querySelector<HTMLElement>("[data-yaml-highlight]");
  if (!pre) return;
  pre.style.width = `${ta.clientWidth}px`;
  pre.scrollTop = ta.scrollTop;
  pre.scrollLeft = ta.scrollLeft;
}

/**
 * Enters edit mode on whatever the open panel is showing.
 *
 * Always the managed-fields-stripped text, whatever the toggle says:
 * `managedFields` is the API server's own bookkeeping, editing it means
 * nothing, and sending it back is either ignored or rejected. The toggle is
 * disabled while editing for the same reason.
 */
function startYamlEdit(ctx: string, kind: string, namespace: string, name: string, yaml: string) {
  if (kind === "Secret") {
    // Only ever shown redacted, so what the editor would hold is placeholders.
    showCopyToast("Secrets can't be edited here — their values are redacted");
    return;
  }
  const apiVersion = yaml.match(/^apiVersion:\s*(\S+)/m)?.[1];
  if (!apiVersion) {
    // Every manifest the backend serialises carries one, so this means the
    // text is not what we think it is — better to decline than to edit
    // without the guard that keeps a save pointed at this object.
    showCopyToast("Can't edit: this manifest has no apiVersion");
    return;
  }
  state.yamlEdit = { ctx, kind, namespace, name, apiVersion, original: yaml, draft: yaml };
  render();
}

function cancelYamlEdit() {
  state.yamlEdit = null;
  render();
}

/**
 * Records a keystroke without re-rendering.
 *
 * A render would rebuild the textarea and put the caret back at the start on
 * every character. The draft is read back out of state when the edit is
 * reviewed, so nothing needs redrawing until then.
 */
function setYamlDraft(text: string, ta?: HTMLTextAreaElement) {
  if (!state.yamlEdit) return;
  state.yamlEdit.draft = text;
  if (!ta) return;
  const pre = ta.parentElement?.querySelector<HTMLElement>("[data-yaml-highlight]");
  if (!pre) return;
  // Repainted in place rather than through render(), for the same reason the
  // draft is kept out of it: rebuilding the textarea would drop the caret on
  // every keystroke. The trailing newline gives the layer the height a
  // textarea's own final empty line has, which a <pre> otherwise collapses.
  pre.innerHTML = `${highlightYaml(text)}\n`;
  syncYamlHighlight(ta);
}

/** Whether the draft still says what the cluster already has. */
function yamlEditIsUnchanged(e: YamlEditState): boolean {
  return e.draft.trim() === e.original.trim();
}

function reviewYamlEdit() {
  const e = state.yamlEdit;
  if (!e) return;
  if (yamlEditIsUnchanged(e)) {
    showCopyToast("No changes to save");
    return;
  }
  const where = e.namespace ? `${e.namespace}/${e.name}` : e.name;
  askConfirm(
    {
      title: `Save ${e.kind.toLowerCase()} ${e.name}?`,
      body: `${where} on ${e.ctx}.\n\nSaves exactly what is in the editor. If something else changed this object since you opened it, the save is refused rather than overwriting it.`,
      confirmLabel: "Save",
      diff: { before: e.original, after: e.draft },
    },
    async () => {
      const message = await api.applyManifest(e.ctx, e.apiVersion, e.kind, e.namespace, e.name, e.draft);
      // Leave edit mode only once it actually landed — a rejected save should
      // keep the draft, or the reader loses what they typed.
      state.yamlEdit = null;
      return message;
    },
  );
}

/** The on/off switch itself. Rendered in the topbar and in every detail panel header, so the app never changes a cluster from a view that didn't show you it was armed. */
function writeModeToggle(compact = false): string {
  const on = state.writeEnabled;
  const title = on
    ? "Write mode is ON — this app can change your clusters. Click for read-only."
    : "Read-only. Click to allow changes: delete pods, restart or scale workloads, cordon or drain nodes.";
  return `
    <button
      type="button"
      onclick="window.__app.toggleWriteMode()"
      aria-pressed="${on}"
      title="${esc(title)}"
      class="flex shrink-0 items-center gap-1.5 rounded-md border ${compact ? "px-1.5 py-1" : "px-2 py-1.5"} text-xs font-medium ${
        on
          ? "border-status-warning/60 bg-status-warning/10 text-status-warning"
          : "border-gridline bg-surface-2 text-ink-muted hover:bg-surface-3 hover:text-ink-secondary"
      }"
    >
      <span class="relative inline-flex h-3 w-6 shrink-0 items-center rounded-full ${on ? "bg-status-warning/70" : "bg-surface-3"}">
        <span class="absolute h-2 w-2 rounded-full bg-surface-1 ${on ? "left-3.5" : "left-1"}"></span>
      </span>
      ${on ? "Write" : "Read-only"}
    </button>`;
}

/** A button for one cluster-changing action, inert and visibly so while read-only. */
function writeActionButton(label: string, title: string, handler: string, danger = false): string {
  const on = state.writeEnabled;
  return `
    <button
      type="button"
      ${on ? `onclick="${handler}"` : "disabled"}
      title="${esc(on ? title : `${label} — turn on write mode to use this`)}"
      class="shrink-0 rounded-md border border-gridline px-2 py-1 text-xs font-medium ${
        on
          ? danger
            ? "bg-surface-2 text-status-critical hover:bg-surface-3"
            : "bg-surface-2 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
          : "cursor-not-allowed bg-surface-2 text-ink-muted opacity-50"
      }"
    >${esc(label)}</button>`;
}

/**
 * What the save will change, in the dialog that asks about it.
 *
 * A confirmation for a document is only worth reading if it shows the
 * document's diff — "are you sure" about six hundred lines of YAML is not a
 * question anyone can answer. Reuses the revision-diff machinery, collapsed to
 * three lines of context so a one-line change reads as a one-line change.
 */
/**
 * The +/- rows of a line diff.
 *
 * One copy, three consumers: the save-confirmation diff, the workload revision
 * diff, and the GitOps drift diff. It was duplicated verbatim in the first two
 * before the third arrived — the same trap `MONO_TEXT_CLASSES` in
 * typography.ts exists to prevent, and the same fix. What each diff compares,
 * and what it says about it, is all that legitimately differs.
 */
function renderDiffRows(ops: DiffOp[]): string {
  return collapseUnchanged(ops)
    .map((op) => {
      if (op.kind === "gap") {
        return `<div class="select-none px-3 py-1 text-center text-ink-muted">${esc(op.text)}</div>`;
      }
      const marker = op.kind === "add" ? "+" : op.kind === "del" ? "-" : " ";
      const tone =
        op.kind === "add"
          ? "bg-status-good/15 text-ink-primary"
          : op.kind === "del"
            ? "bg-status-critical/15 text-ink-primary"
            : "text-ink-secondary";
      return `<div class="flex ${tone}"><span class="w-5 shrink-0 select-none text-center text-ink-muted">${marker}</span><span class="whitespace-pre-wrap break-all">${esc(op.text)}</span></div>`;
    })
    .join("");
}

/**
 * The last confirmation diff rendered. The dialog is re-rendered by every
 * background refresh while it is open, and its two sides do not change.
 */
let confirmDiffMemo: { before: string; after: string; html: string } | null = null;

function renderConfirmDiff(before: string, after: string): string {
  if (confirmDiffMemo?.before !== before || confirmDiffMemo.after !== after) {
    confirmDiffMemo = { before, after, html: buildConfirmDiff(before, after) };
  }
  return confirmDiffMemo.html;
}

function buildConfirmDiff(before: string, after: string): string {
  const ops = diffLines(before, after);
  if (!ops) return `<div class="mx-4 mb-3 rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">${esc(diffTooLarge(before, after))}</div>`;
  const added = ops.filter((o) => o.kind === "add").length;
  const removed = ops.filter((o) => o.kind === "del").length;
  const rows = renderDiffRows(ops);

  return `
    <div class="mx-4 mb-3 flex flex-col gap-1">
      <div class="flex items-center gap-3 text-xs">
        <span class="text-status-good">+${added}</span>
        <span class="text-status-critical">-${removed}</span>
      </div>
      <div class="max-h-64 overflow-auto rounded-md border border-gridline bg-surface-2 py-2 ${MONO_TEXT_CLASSES}">${rows}</div>
    </div>`;
}

function renderConfirmDialog(): string {
  const c = state.confirm;
  if (!c) return "";
  return `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onclick="window.__app.cancelConfirm()">
      <div class="w-full ${c.diff ? "max-w-2xl" : "max-w-md"} rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="border-b border-gridline px-4 py-3 text-sm font-medium text-ink-primary">${esc(c.title)}</div>
        <div class="whitespace-pre-line px-4 py-3 text-xs text-ink-secondary">${esc(c.body)}</div>
        ${c.diff ? renderConfirmDiff(c.diff.before, c.diff.after) : ""}
        ${
          c.numberInput
            ? `<div class="flex items-center gap-2 px-4 pb-3">
                 <label class="text-xs text-ink-secondary">${esc(c.numberInput.label)}</label>
                 <input
                   type="number"
                   min="0"
                   value="${c.numberInput.value}"
                   data-filter-key="confirm-number"
                   oninput="window.__app.setConfirmNumber(Number(this.value))"
                   onchange="window.__app.commitConfirmNumber(this)"
                   class="w-24 rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none"
                 />
               </div>`
            : ""
        }
        ${c.error ? `<div class="mx-4 mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-2 text-xs text-status-critical">${esc(c.error)}</div>` : ""}
        <div class="flex justify-end gap-2 border-t border-gridline px-4 py-3">
          <button type="button" onclick="window.__app.cancelConfirm()" class="rounded-md border border-gridline bg-surface-2 px-3 py-1.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary">Cancel</button>
          <button
            type="button"
            onclick="window.__app.runConfirm()"
            ${c.busy ? "disabled" : ""}
            class="rounded-md px-3 py-1.5 text-xs font-medium ${
              c.danger ? "bg-status-critical/20 text-status-critical hover:bg-status-critical/30" : "bg-surface-3 text-ink-primary hover:bg-surface-2"
            } ${c.busy ? "opacity-50" : ""}"
          >${c.busy ? "Working…" : esc(c.confirmLabel)}</button>
        </div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// KEDA scaled object detail panel (YAML / Events / Graph)
// ---------------------------------------------------------------------------

/**
 * Target kinds whose pods the metrics backend can actually find.
 *
 * Mirrors `workload_pod_regex` on the Rust side, which derives each kind's
 * pod-naming pattern and errors on anything else. Checked here so the Graph
 * tab is simply not offered for a target it could never plot, rather than
 * offered and then failing — KEDA can scale any resource exposing a `/scale`
 * subresource, including CRDs whose pods follow no known naming rule.
 */
const GRAPHABLE_KEDA_TARGET_KINDS = ["Deployment", "StatefulSet", "DaemonSet"];

/**
 * Whether this autoscaler's target is one whose load can be graphed. A
 * ScaledJob templates Jobs rather than scaling an existing workload, so it has
 * no target to plot at all.
 *
 * Takes the target rather than the panel state so the table row can ask the
 * same question the panel does: the row's tooltip names the tabs the panel
 * will offer, and deciding that twice is how the two drift apart.
 */
function kedaTargetIsGraphable(targetKind: string, targetName: string): boolean {
  return targetName !== "" && GRAPHABLE_KEDA_TARGET_KINDS.includes(targetKind);
}

// ---------------------------------------------------------------------------
// HPA detail panel (YAML / Events)
// ---------------------------------------------------------------------------
//
// No Graph view, unlike the KEDA panel next door. KEDA's graph plots the
// *target workload's* CPU and memory, which is worth having there because a
// ScaledObject's triggers are usually external to the cluster and invisible
// otherwise. An HPA's own metrics are already summarised in its Targets
// column, and the workload's series is one click away on the Workloads tab, so
// a third view here would duplicate one of the two.

function openHpaDetail(ctx: string, namespace: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
  const token = ++hpaDetailToken;
  state.hpaDetail = {
    ctx,
    namespace,
    name,
    // Opens on whether it is scaling and why not, rather than on raw YAML.
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
  };
  render();

  api
    .getHpaManifest(ctx, namespace, name)
    .then((manifest) => {
      if (token !== hpaDetailToken || !state.hpaDetail) return;
      state.hpaDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== hpaDetailToken || !state.hpaDetail) return;
      state.hpaDetail.manifestError = String(e);
      render();
    });
}

function closeHpaDetail() {
  hpaDetailToken += 1;
  state.hpaDetail = null;
  render();
}

function setHpaDetailView(view: HpaDetailState["view"]) {
  if (!state.hpaDetail) return;
  state.hpaDetail.view = view;
  render();
  if (view === "events" && !state.hpaDetail.events && !state.hpaDetail.eventsLoading) {
    fetchHpaEvents();
  }
}

function toggleHpaManagedFields() {
  if (!state.hpaDetail) return;
  state.hpaDetail.showManagedFields = !state.hpaDetail.showManagedFields;
  render();
}

async function fetchHpaEvents() {
  const hd = state.hpaDetail;
  if (!hd) return;
  const token = hpaDetailToken;
  hd.eventsLoading = true;
  hd.eventsError = null;
  render();
  try {
    const events = await api.getHpaEvents(hd.ctx, hd.namespace, hd.name);
    if (token !== hpaDetailToken || !state.hpaDetail) return;
    state.hpaDetail.events = events;
  } catch (e) {
    if (token !== hpaDetailToken || !state.hpaDetail) return;
    state.hpaDetail.eventsError = String(e);
  } finally {
    if (token === hpaDetailToken && state.hpaDetail) state.hpaDetail.eventsLoading = false;
    render();
  }
}

function currentHpaYamlText(hd: HpaDetailState): string {
  if (!hd.manifest) return "";
  return hd.showManagedFields ? hd.manifest.yaml_full : hd.manifest.yaml_without_managed_fields;
}

function setHpaSearch(_view: string, query: string) {
  if (!state.hpaDetail) return;
  state.hpaDetail.yamlSearch = query;
  state.hpaDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveHpaSearch(_view: string, delta: number) {
  const hd = state.hpaDetail;
  if (!hd || !hd.yamlSearch) return;
  const count = countSearchMatches(currentHpaYamlText(hd), hd.yamlSearch);
  if (count === 0) return;
  hd.yamlSearchIndex = (((hd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// Secret detail panel (Keys / YAML)
// ---------------------------------------------------------------------------
//
// No Events tab: Kubernetes emits almost none for a Secret, and the events
// helper lists the whole cluster's events to filter them, so the tab would
// cost that call to show an empty list. No Diagnose either — it would send the
// Secret to an AI provider.

function openSecretDetail(ctx: string, namespace: string, name: string, secretType: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeHpaDetail();
  closeExternalSecretDetail();
  const token = ++secretDetailToken;
  state.secretDetail = {
    ctx,
    namespace,
    name,
    secretType,
    view: "overview",
    detail: null,
    detailError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    keySearch: "",
    keyCursor: null,
    revealed: new Map(),
    edit: null,
  };
  render();

  api
    .getSecretDetail(ctx, namespace, name)
    .then((detail) => {
      if (token !== secretDetailToken || !state.secretDetail) return;
      state.secretDetail.detail = detail;
      // The fetched type is authoritative; a caller without a list row passes "".
      state.secretDetail.secretType = detail.overview.secret_type;
      render();
    })
    .catch((e) => {
      if (token !== secretDetailToken || !state.secretDetail) return;
      state.secretDetail.detailError = String(e);
      render();
    });
}

/** Drops the panel's state — and with it every revealed value. */
function closeSecretDetail() {
  secretDetailToken += 1;
  state.secretDetail = null;
  render();
}

function setSecretDetailView(view: SecretDetailState["view"]) {
  if (!state.secretDetail) return;
  state.secretDetail.view = view;
  render();
}

function toggleSecretManagedFields() {
  if (!state.secretDetail) return;
  state.secretDetail.showManagedFields = !state.secretDetail.showManagedFields;
  render();
}

function currentSecretYamlText(sd: SecretDetailState): string {
  if (!sd.detail) return "";
  return sd.showManagedFields ? sd.detail.manifest.yaml_full : sd.detail.manifest.yaml_without_managed_fields;
}

function setSecretSearch(_view: string, query: string) {
  if (!state.secretDetail) return;
  state.secretDetail.yamlSearch = query;
  state.secretDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveSecretSearch(_view: string, delta: number) {
  const sd = state.secretDetail;
  if (!sd || !sd.yamlSearch) return;
  const count = countSearchMatches(currentSecretYamlText(sd), sd.yamlSearch);
  if (count === 0) return;
  sd.yamlSearchIndex = (((sd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

function setSecretKeySearch(query: string) {
  if (!state.secretDetail) return;
  state.secretDetail.keySearch = query;
  render();
}

/** The keys the Keys view is currently showing, in order — the filter applied. */
function visibleSecretKeys(sd: SecretDetailState): string[] {
  const query = sd.keySearch.trim().toLowerCase();
  return (sd.detail?.keys ?? []).map((k) => k.name).filter((n) => !query || n.toLowerCase().includes(query));
}

/**
 * Up/Down in the Keys view. Returns false when there is nothing to move to, so
 * the key falls through to scrolling the panel.
 *
 * A first press lands on the near end — Down on the first key, Up on the last
 * — the same convention as the table's row cursor. So does a cursor whose key
 * the filter has since hidden: stepping from a position the reader can no
 * longer see would land somewhere arbitrary.
 */
function moveSecretKeyCursor(delta: 1 | -1): boolean {
  const sd = state.secretDetail;
  if (!sd) return false;
  const keys = visibleSecretKeys(sd);
  if (keys.length === 0) return false;
  const at = sd.keyCursor === null ? -1 : keys.indexOf(sd.keyCursor);
  const next = at === -1 ? (delta > 0 ? 0 : keys.length - 1) : Math.min(keys.length - 1, Math.max(0, at + delta));
  sd.keyCursor = keys[next];
  render();
  document.querySelector<HTMLElement>("[data-secret-key-focused]")?.scrollIntoView({ block: "nearest" });
  return true;
}

/** Enter in the Keys view: reveals the key under the cursor, or hides it if it is showing. */
function toggleSecretKeyAtCursor(): boolean {
  const sd = state.secretDetail;
  if (!sd || sd.keyCursor === null || !visibleSecretKeys(sd).includes(sd.keyCursor)) return false;
  const r = sd.revealed.get(sd.keyCursor);
  if (r?.status === "loading") return true;
  if (r?.status === "shown") hideSecretKey(sd.keyCursor);
  else void revealSecretKey(sd.keyCursor);
  return true;
}

/** Fetches one key's value, fresh — the only way a value reaches the page. */
async function revealSecretKey(key: string) {
  const sd = state.secretDetail;
  if (!sd) return;
  const token = secretDetailToken;
  // This request's own entry. A response is applied only while this exact
  // object is still the key's state — "still loading" is not enough, since
  // Cancel then Reveal again leaves the key loading under a *newer* request,
  // which a late answer from this one must not overwrite with a stale value
  // or an error.
  const pending: SecretReveal = { status: "loading" };
  sd.revealed.set(key, pending);
  render();
  try {
    const value = await api.getSecretValue(sd.ctx, sd.namespace, sd.name, key);
    // Hidden again, superseded, or the panel closed while in flight: do not
    // bring the value back.
    if (token !== secretDetailToken || state.secretDetail?.revealed.get(key) !== pending) return;
    state.secretDetail.revealed.set(key, { status: "shown", value });
  } catch (e) {
    if (token !== secretDetailToken || state.secretDetail?.revealed.get(key) !== pending) return;
    state.secretDetail.revealed.set(key, { status: "error", error: String(e) });
  }
  render();
}

function hideSecretKey(key: string) {
  if (!state.secretDetail) return;
  state.secretDetail.revealed.delete(key);
  render();
}

/** Re-reads the panel's key list and version after a change, keeping its view and anything revealed. */
async function reloadSecretDetail() {
  const sd = state.secretDetail;
  if (!sd) return;
  const token = secretDetailToken;
  try {
    const detail = await api.getSecretDetail(sd.ctx, sd.namespace, sd.name);
    if (token !== secretDetailToken || !state.secretDetail) return;
    state.secretDetail.detail = detail;
    state.secretDetail.detailError = null;
  } catch (e) {
    if (token !== secretDetailToken || !state.secretDetail) return;
    state.secretDetail.detailError = String(e);
  }
  render();
}

/** Why this Secret's keys cannot be changed here, or null when they can. */
function secretNotEditable(sd: SecretDetailState): string | null {
  if (!sd.detail) return "Loading…";
  if (sd.detail.overview.secret_type === "helm.sh/release.v1") return "A Helm release record: changing it would corrupt the release. Use helm.";
  if (sd.detail.overview.immutable) return "Immutable: its keys can't be changed. Create a new Secret and point its consumers at it.";
  const es = sd.detail.overview.external_secrets;
  if (es.length) {
    return `Written by ExternalSecret ${es.join(", ")}: its keys can't be changed here, since ESO puts the store's values back at its next refresh. Change the value in the store.`;
  }
  if (sd.detail.overview.external_secrets_error) {
    return `Its keys can't be changed here: whether an ExternalSecret writes it couldn't be checked (${sd.detail.overview.external_secrets_error}).`;
  }
  return null;
}

/**
 * Opens the editor on a key, filled with its value as it is now — fetched
 * fresh, with the version it was read at, which the save is then held to.
 */
async function editSecretKey(key: string) {
  const sd = state.secretDetail;
  if (!sd || !state.writeEnabled || secretNotEditable(sd)) return;
  const token = secretDetailToken;
  const edit: SecretKeyEdit = { key, isNew: false, original: null, draft: "", base64: false, resourceVersion: "", status: "loading", error: null };
  sd.edit = edit;
  render();
  try {
    const value = await api.getSecretValue(sd.ctx, sd.namespace, sd.name, key);
    if (token !== secretDetailToken || state.secretDetail?.edit !== edit) return;
    edit.original = value.text;
    edit.draft = value.text ?? value.base64 ?? "";
    edit.base64 = value.text === null;
    edit.resourceVersion = value.resource_version;
    edit.status = "ready";
  } catch (e) {
    if (token !== secretDetailToken || state.secretDetail?.edit !== edit) return;
    edit.status = "error";
    edit.error = String(e);
  }
  render();
  document.querySelector<HTMLTextAreaElement>("[data-secret-edit-value]")?.focus();
}

/** Opens the editor on a new key, held to the Secret's version as re-read now. */
async function addSecretKey() {
  const sd = state.secretDetail;
  if (!sd || !state.writeEnabled || secretNotEditable(sd)) return;
  sd.view = "keys";
  const edit: SecretKeyEdit = { key: "", isNew: true, original: null, draft: "", base64: false, resourceVersion: "", status: "loading", error: null };
  sd.edit = edit;
  render();
  await reloadSecretDetail();
  if (state.secretDetail?.edit !== edit) return;
  if (state.secretDetail.detailError || !state.secretDetail.detail) {
    edit.status = "error";
    edit.error = state.secretDetail.detailError ?? "The Secret could not be read.";
  } else {
    edit.resourceVersion = state.secretDetail.detail.resource_version;
    edit.status = "ready";
  }
  render();
  document.querySelector<HTMLInputElement>("[data-secret-edit-key]")?.focus();
}

/** Keystrokes are recorded without a render, which would rebuild the field and drop the caret. */
function setSecretEditKey(key: string) {
  if (state.secretDetail?.edit) state.secretDetail.edit.key = key;
}

function setSecretEditDraft(text: string) {
  if (state.secretDetail?.edit) state.secretDetail.edit.draft = text;
}

function setSecretEditBase64(on: boolean) {
  if (state.secretDetail?.edit) state.secretDetail.edit.base64 = on;
}

function cancelSecretKeyEdit() {
  if (!state.secretDetail) return;
  state.secretDetail.edit = null;
  render();
}

/** UTF-8 bytes of a text value, or the decoded size of a base64 one. */
function secretDraftBytes(e: SecretKeyEdit): number {
  if (!e.base64) return new TextEncoder().encode(e.draft).length;
  const compact = e.draft.replace(/\s/g, "");
  return Math.max(0, Math.floor((compact.length * 3) / 4) - (compact.endsWith("==") ? 2 : compact.endsWith("=") ? 1 : 0));
}

/**
 * What a change to this Secret will not reach, or will not keep: the writers
 * that put their own value back, and the pods that read it only at start.
 */
function secretChangeCaveats(sd: SecretDetailState): string[] {
  const o = sd.detail?.overview;
  const out: string[] = [];
  for (const owner of o?.owners ?? []) {
    out.push(`It is owned by ${owner.kind} ${owner.name}, which writes it: the change will be overwritten at its next sync. Change it at the source.`);
  }
  if (o?.helm_release) out.push(`Helm release ${o.helm_release} manages it: its next upgrade puts the chart's value back.`);
  if (o?.cert_manager_certificate) out.push(`cert-manager Certificate ${o.cert_manager_certificate} writes it: its next renewal overwrites the change.`);
  if (o?.managed_by && !o.helm_release) out.push(`It is labelled app.kubernetes.io/managed-by: ${o.managed_by}, which may write it back.`);
  out.push("Pods that read it as env vars, or through a subPath mount, keep the old value until they restart; a mounted volume picks up the change within about a minute.");
  return out;
}

/**
 * The Secret panel, if it still shows this Secret. A save can finish after
 * its dialog was dismissed and another Secret opened, and must not then clear
 * that panel's draft or revealed value of a key with the same name.
 */
function secretPanelOf(ctx: string, namespace: string, name: string): SecretDetailState | null {
  const sd = state.secretDetail;
  return sd && sd.ctx === ctx && sd.namespace === namespace && sd.name === name ? sd : null;
}

function reviewSecretKeyEdit() {
  const sd = state.secretDetail;
  const e = sd?.edit;
  if (!sd || !e || e.status !== "ready") return;
  const key = e.key.trim();
  if (!/^[-._a-zA-Z0-9]+$/.test(key) || key === "." || key === ".." || key.length > 253) {
    showCopyToast("A key is letters, digits, '-', '_' and '.' — at most 253 characters");
    return;
  }
  if (e.isNew && sd.detail?.keys.some((k) => k.name === key)) {
    showCopyToast(`This Secret already has a key ${key} — edit that one instead`);
    return;
  }
  if (!e.isNew && !e.base64 && e.original === e.draft) {
    showCopyToast("No changes to save");
    return;
  }
  const where = `${sd.namespace}/${sd.name}`;
  const bytes = secretDraftBytes(e);
  const { ctx, namespace, name } = sd;
  const { draft, base64, isNew, resourceVersion } = e;
  askConfirm(
    {
      title: `${isNew ? "Add" : "Change"} key ${key}?`,
      body: [
        `${isNew ? "Adds" : "Sets"} key ${key} of Secret ${where} on ${ctx} to ${base64 ? "a binary value" : "a value"} of ${formatBytes(bytes)}. Only this key is written.`,
        "If the Secret changed in the cluster since it was read here, the save is refused rather than overwriting it.",
        ...secretChangeCaveats(sd),
      ].join("\n\n"),
      confirmLabel: isNew ? "Add" : "Save",
      // A multi-line text value's change — a config file, a certificate —
      // which the editor already shows. A one-line value (a password) gets
      // none: its diff would only put the old and new values on screen again.
      diff: !isNew && !base64 && e.original !== null && (e.original.includes("\n") || draft.includes("\n")) ? { before: e.original, after: draft } : undefined,
    },
    async () => {
      const message = await api.setSecretKey(ctx, namespace, name, key, draft, base64, isNew, resourceVersion);
      // Leave the editor only once the change landed: a refused save keeps
      // the draft. A revealed copy of the old value is stale now.
      const panel = secretPanelOf(ctx, namespace, name);
      if (panel) {
        if (panel.edit === e) panel.edit = null;
        panel.revealed.delete(key);
        void reloadSecretDetail();
      }
      return message;
    },
  );
}

function removeSecretKey(key: string) {
  const sd = state.secretDetail;
  if (!sd?.detail || !state.writeEnabled || secretNotEditable(sd)) return;
  const { ctx, namespace, name } = sd;
  const resourceVersion = sd.detail.resource_version;
  askConfirm(
    {
      title: `Remove key ${key}?`,
      body: [
        `Removes key ${key} from Secret ${namespace}/${name} on ${ctx}. There is no undo: reveal and copy it first if you may need it back.`,
        "A pod that asks for it as a required env var then fails to start (CreateContainerConfigError), and one that mounts it by name fails to mount.",
        "If the Secret changed in the cluster since this panel read it, the removal is refused.",
        ...secretChangeCaveats(sd).slice(0, -1),
      ].join("\n\n"),
      confirmLabel: "Remove",
      danger: true,
    },
    async () => {
      const message = await api.removeSecretKey(ctx, namespace, name, key, resourceVersion);
      const panel = secretPanelOf(ctx, namespace, name);
      if (panel) {
        panel.revealed.delete(key);
        if (panel.edit?.key === key && !panel.edit.isNew) panel.edit = null;
        void reloadSecretDetail();
      }
      return message;
    },
  );
}

/** Plain text on purpose: the rich-text copy path would put the value into an HTML flavour too. */
async function copySecretKey(key: string) {
  const r = state.secretDetail?.revealed.get(key);
  if (!r || r.status !== "shown") return;
  const binary = r.value.text === null;
  const ok = await copyPlainTextToClipboard(r.value.text ?? r.value.base64 ?? "");
  showCopyToast(ok ? `Copied ${key}${binary ? " (as base64)" : ""}` : "Copy failed");
}

// ---------------------------------------------------------------------------
// ExternalSecret detail panel (Keys / YAML / Events)
// ---------------------------------------------------------------------------
//
// An ExternalSecret holds references — a store, a remote key, a property —
// never values, so none of the Secret panel's masking applies. Events are
// worth their cluster-wide list here, unlike for a Secret: ESO reports every
// failed sync as a Warning on the object, and the history shows how long it
// has been failing, which the Ready condition alone cannot.

function openExternalSecretDetail(ctx: string, namespace: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeHpaDetail();
  closeSecretDetail();
  const token = ++externalSecretDetailToken;
  state.externalSecretDetail = {
    ctx,
    namespace,
    name,
    view: "overview",
    detail: null,
    detailError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    keySearch: "",
    listsLoading: [],
    listErrors: {},
  };

  // The Overview pairs the sync with its store's health and its target
  // Secret, from those tabs' lists — fetched here if they never loaded.
  for (const tab of ["secretstores", "secrets"] as const) {
    if (tabHasDataForContext(tab, ctx)) continue;
    state.externalSecretDetail.listsLoading.push(tab);
    fetchTabDataForContext(tab, ctx)
      .catch((e) => {
        if (token === externalSecretDetailToken && state.externalSecretDetail) state.externalSecretDetail.listErrors[tab] = String(e);
      })
      .finally(() => {
        if (token !== externalSecretDetailToken || !state.externalSecretDetail) return;
        state.externalSecretDetail.listsLoading = state.externalSecretDetail.listsLoading.filter((t) => t !== tab);
        render();
      });
  }
  render();

  api
    .getExternalSecretDetail(ctx, namespace, name)
    .then((detail) => {
      if (token !== externalSecretDetailToken || !state.externalSecretDetail) return;
      state.externalSecretDetail.detail = detail;
      render();
    })
    .catch((e) => {
      if (token !== externalSecretDetailToken || !state.externalSecretDetail) return;
      state.externalSecretDetail.detailError = String(e);
      render();
    });
}

function closeExternalSecretDetail() {
  externalSecretDetailToken += 1;
  state.externalSecretDetail = null;
  render();
}

function setExternalSecretDetailView(view: ExternalSecretDetailState["view"]) {
  const ed = state.externalSecretDetail;
  if (!ed) return;
  ed.view = view;
  render();
  if (view === "events" && !ed.events && !ed.eventsLoading) void fetchExternalSecretEvents();
}

function setExternalSecretKeySearch(query: string) {
  if (!state.externalSecretDetail) return;
  state.externalSecretDetail.keySearch = query;
  render();
}

function toggleExternalSecretManagedFields() {
  if (!state.externalSecretDetail) return;
  state.externalSecretDetail.showManagedFields = !state.externalSecretDetail.showManagedFields;
  render();
}

async function fetchExternalSecretEvents() {
  const ed = state.externalSecretDetail;
  if (!ed) return;
  const token = externalSecretDetailToken;
  ed.eventsLoading = true;
  ed.eventsError = null;
  render();
  try {
    const events = await api.getExternalSecretEvents(ed.ctx, ed.namespace, ed.name);
    if (token !== externalSecretDetailToken || !state.externalSecretDetail) return;
    state.externalSecretDetail.events = events;
  } catch (e) {
    if (token !== externalSecretDetailToken || !state.externalSecretDetail) return;
    state.externalSecretDetail.eventsError = String(e);
  } finally {
    if (token === externalSecretDetailToken && state.externalSecretDetail) state.externalSecretDetail.eventsLoading = false;
    render();
  }
}

function currentExternalSecretYamlText(ed: ExternalSecretDetailState): string {
  if (!ed.detail) return "";
  return ed.showManagedFields ? ed.detail.manifest.yaml_full : ed.detail.manifest.yaml_without_managed_fields;
}

function setExternalSecretSearch(_view: string, query: string) {
  if (!state.externalSecretDetail) return;
  state.externalSecretDetail.yamlSearch = query;
  state.externalSecretDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveExternalSecretSearch(_view: string, delta: number) {
  const ed = state.externalSecretDetail;
  if (!ed || !ed.yamlSearch) return;
  const count = countSearchMatches(currentExternalSecretYamlText(ed), ed.yamlSearch);
  if (count === 0) return;
  ed.yamlSearchIndex = (((ed.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

function openKedaDetail(ctx: string, namespace: string, kind: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
    closeHpaDetail();
    closeSecretDetail();
    closeExternalSecretDetail();
  const token = ++kedaDetailToken;
  // The row already carries the resolved target — KEDA defaults an omitted
  // `scaleTargetRef.kind` to Deployment and the backend applies that on the
  // way in — so read it from there rather than waiting for the manifest.
  const row = state.keda
    .get(ctx)
    ?.scaled_objects.find((s) => s.namespace === namespace && s.kind === kind && s.name === name);
  state.kedaDetail = {
    ctx,
    namespace,
    kind,
    name,
    targetKind: row?.target_kind ?? "",
    targetName: row?.target_name ?? "",
    // Opens on whether it is scaling and on what, rather than on raw YAML.
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    ...EMPTY_METRICS_VIEW_STATE,
  };
  render();

  api
    .getKedaManifest(ctx, namespace, kind, name)
    .then((manifest) => {
      if (token !== kedaDetailToken || !state.kedaDetail) return;
      state.kedaDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== kedaDetailToken || !state.kedaDetail) return;
      state.kedaDetail.manifestError = String(e);
      render();
    });
}

function closeKedaDetail() {
  kedaDetailToken += 1;
  state.kedaDetail = null;
  state.yamlEdit = null;
  render();
}

function setKedaDetailView(view: KedaDetailState["view"]) {
  if (!state.kedaDetail) return;
  state.kedaDetail.view = view;
  render();
  if (view === "events" && !state.kedaDetail.events && !state.kedaDetail.eventsLoading) {
    fetchKedaEvents();
  }
  if (view === "graph" && !state.kedaDetail.metrics && !state.kedaDetail.metricsLoading) {
    fetchKedaMetrics();
  }
}

function setKedaMetricsRange(minutes: number) {
  if (!state.kedaDetail) return;
  state.kedaDetail.metricsRangeMinutes = minutes;
  render();
  fetchKedaMetrics();
}

async function fetchKedaEvents() {
  const kd = state.kedaDetail;
  if (!kd) return;
  const token = kedaDetailToken;
  kd.eventsLoading = true;
  kd.eventsError = null;
  render();
  try {
    const events = await api.getKedaEvents(kd.ctx, kd.namespace, kd.kind, kd.name);
    if (token !== kedaDetailToken || !state.kedaDetail) return;
    state.kedaDetail.events = events;
  } catch (e) {
    if (token !== kedaDetailToken || !state.kedaDetail) return;
    state.kedaDetail.eventsError = String(e);
  } finally {
    if (token === kedaDetailToken && state.kedaDetail) state.kedaDetail.eventsLoading = false;
    render();
  }
}

/** Graphs the *target's* series, since a ScaledObject has no resource usage of its own — what's interesting is the load the autoscaler is reacting to. */
async function fetchKedaMetrics() {
  const kd = state.kedaDetail;
  if (!kd || !kedaTargetIsGraphable(kd.targetKind, kd.targetName)) return;
  const token = kedaDetailToken;
  kd.metricsLoading = true;
  kd.metricsError = null;
  render();
  try {
    const result = await api.getWorkloadMetricsOverTime(
      kd.ctx,
      kd.targetKind,
      kd.namespace,
      kd.targetName,
      kd.metricsRangeMinutes,
      metricsBackendFor(kd.ctx),
    );
    if (token !== kedaDetailToken || !state.kedaDetail) return;
    state.kedaDetail.metrics = result;
  } catch (e) {
    if (token !== kedaDetailToken || !state.kedaDetail) return;
    state.kedaDetail.metricsError = String(e);
  } finally {
    if (token === kedaDetailToken && state.kedaDetail) state.kedaDetail.metricsLoading = false;
    render();
  }
}

function toggleKedaManagedFields() {
  if (!state.kedaDetail) return;
  state.kedaDetail.showManagedFields = !state.kedaDetail.showManagedFields;
  render();
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentKedaYamlText(kd: KedaDetailState): string {
  if (!kd.manifest) return "";
  return kd.showManagedFields ? kd.manifest.yaml_full : kd.manifest.yaml_without_managed_fields;
}

function setKedaSearch(_view: string, query: string) {
  if (!state.kedaDetail) return;
  state.kedaDetail.yamlSearch = query;
  state.kedaDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveKedaSearch(_view: string, delta: number) {
  const kd = state.kedaDetail;
  if (!kd || !kd.yamlSearch) return;
  const count = countSearchMatches(currentKedaYamlText(kd), kd.yamlSearch);
  if (count === 0) return;
  kd.yamlSearchIndex = (((kd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

// ---------------------------------------------------------------------------
// Workload detail panel (YAML / Events)
// ---------------------------------------------------------------------------

function openWorkloadDetail(ctx: string, kind: string, namespace: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closePodDetail();
  closeNodeDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
  stopWorkloadLogFollow();
    closeHpaDetail();
  const token = ++workloadDetailToken;
  state.workloadDetail = {
    ctx,
    kind,
    namespace,
    name,
    // Opens on how it is doing and what it runs, rather than on raw YAML.
    view: "overview",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    pods: null,
    podsError: null,
    revisions: null,
    revisionsError: null,
    revisionsLoading: false,
    revisionCompare: [],
    podsLoading: false,
    activePod: "",
    activeContainer: "",
    logMode: "tail",
    logLines: 100,
    logText: "",
    logWrap: true,
    logSearch: "",
    logSearchIndex: 0,
    logLoading: false,
    logError: null,
    following: false,
    logStreamId: null,
    ...EMPTY_METRICS_VIEW_STATE,
  };
  render();

  api
    .getWorkloadManifest(ctx, kind, namespace, name)
    .then((manifest) => {
      if (token !== workloadDetailToken || !state.workloadDetail) return;
      state.workloadDetail.manifest = manifest;
      state.workloadDetail.activeContainer = manifest.containers[0] ?? "";
      render();
      maybeStartWorkloadLogs();
    })
    .catch((e) => {
      if (token !== workloadDetailToken || !state.workloadDetail) return;
      state.workloadDetail.manifestError = String(e);
      render();
    });
}

function closeWorkloadDetail() {
  stopWorkloadLogFollow();
  workloadDetailToken += 1;
  state.workloadDetail = null;
  state.yamlEdit = null;
  render();
}

function setWorkloadDetailView(view: WorkloadDetailState["view"]) {
  if (!state.workloadDetail) return;
  state.workloadDetail.view = view;
  render();
  if (view === "events" && !state.workloadDetail.events && !state.workloadDetail.eventsLoading) {
    fetchWorkloadEvents();
  }
  if (view === "logs") {
    if (state.workloadDetail.pods === null && !state.workloadDetail.podsLoading) fetchWorkloadPods();
    else maybeStartWorkloadLogs();
  }
  if (view === "graph" && !state.workloadDetail.metrics && !state.workloadDetail.metricsLoading) {
    fetchWorkloadMetrics();
  }
  if (view === "revisions" && !state.workloadDetail.revisions && !state.workloadDetail.revisionsLoading) {
    fetchWorkloadRevisions();
  }
}

/**
 * Toggles a revision into or out of the comparison. Adding a third drops the
 * oldest selection rather than refusing, so switching what you're comparing
 * never needs an unchecking step first.
 */
function toggleWorkloadRevisionCompare(revision: number) {
  const wd = state.workloadDetail;
  if (!wd) return;
  const picked = wd.revisionCompare.filter((r) => r !== revision);
  if (picked.length === wd.revisionCompare.length) {
    picked.push(revision);
    if (picked.length > 2) picked.shift();
  }
  wd.revisionCompare = picked;
  render();
}

async function fetchWorkloadRevisions() {
  const wd = state.workloadDetail;
  if (!wd) return;
  const token = workloadDetailToken;
  wd.revisionsLoading = true;
  wd.revisionsError = null;
  render();
  try {
    const revisions = await api.getWorkloadRevisions(wd.ctx, wd.kind, wd.namespace, wd.name);
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.revisions = revisions;
    // Preselect the two newest so "what changed in the last rollout?" — the
    // question a revision list is usually opened to answer — is already shown.
    // `revisions` arrives newest-first, so [1] is the previous revision.
    state.workloadDetail.revisionCompare = revisions.slice(0, 2).map((r) => r.revision).reverse();
  } catch (e) {
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.revisionsError = String(e);
  } finally {
    if (token === workloadDetailToken && state.workloadDetail) state.workloadDetail.revisionsLoading = false;
    render();
  }
}

function setWorkloadMetricsRange(minutes: number) {
  if (!state.workloadDetail) return;
  state.workloadDetail.metricsRangeMinutes = minutes;
  render();
  fetchWorkloadMetrics();
}

async function fetchWorkloadMetrics() {
  const wd = state.workloadDetail;
  if (!wd) return;
  const token = workloadDetailToken;
  wd.metricsLoading = true;
  wd.metricsError = null;
  render();
  try {
    const result = await api.getWorkloadMetricsOverTime(wd.ctx, wd.kind, wd.namespace, wd.name, wd.metricsRangeMinutes, metricsBackendFor(wd.ctx));
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.metrics = result;
  } catch (e) {
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.metricsError = String(e);
  } finally {
    if (token === workloadDetailToken && state.workloadDetail) state.workloadDetail.metricsLoading = false;
    render();
  }
}

function toggleWorkloadManagedFields() {
  if (!state.workloadDetail) return;
  state.workloadDetail.showManagedFields = !state.workloadDetail.showManagedFields;
  render();
}

async function fetchWorkloadEvents() {
  const wd = state.workloadDetail;
  if (!wd) return;
  const token = workloadDetailToken;
  wd.eventsLoading = true;
  wd.eventsError = null;
  render();
  try {
    const events = await api.getWorkloadEvents(wd.ctx, wd.kind, wd.namespace, wd.name);
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.events = events;
  } catch (e) {
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.eventsError = String(e);
  } finally {
    if (token === workloadDetailToken && state.workloadDetail) state.workloadDetail.eventsLoading = false;
    render();
  }
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentWorkloadYamlText(wd: WorkloadDetailState): string {
  if (!wd.manifest) return "";
  return wd.showManagedFields ? wd.manifest.yaml_full : wd.manifest.yaml_without_managed_fields;
}

function setWorkloadSearch(view: "yaml" | "logs", query: string) {
  if (!state.workloadDetail) return;
  if (view === "yaml") {
    state.workloadDetail.yamlSearch = query;
    state.workloadDetail.yamlSearchIndex = 0;
  } else {
    state.workloadDetail.logSearch = query;
    state.workloadDetail.logSearchIndex = 0;
  }
  pendingSearchScroll = true;
  render();
}

function moveWorkloadSearch(view: "yaml" | "logs", delta: number) {
  const wd = state.workloadDetail;
  if (!wd) return;
  const query = view === "yaml" ? wd.yamlSearch : wd.logSearch;
  if (!query) return;
  const text = view === "yaml" ? currentWorkloadYamlText(wd) : wd.logText;
  const count = countSearchMatches(text, query);
  if (count === 0) return;
  const current = view === "yaml" ? wd.yamlSearchIndex : wd.logSearchIndex;
  const next = (((current + delta) % count) + count) % count;
  if (view === "yaml") wd.yamlSearchIndex = next;
  else wd.logSearchIndex = next;
  pendingSearchScroll = true;
  render();
}

/** Pods owned by this workload (via `PodInfo.owner_kind`/`owner_name`, already resolved server-side) — scoped to the workload's own namespace rather than a full cluster-wide pod list. */
/** Sentinel `activePod` value meaning "merge logs from every pod this workload owns", rather than one specific pod. Default, since that's the more useful view for a workload (a single pod's logs are already one click away via the Pods tab). */
const ALL_WORKLOAD_PODS = "__all__";

async function fetchWorkloadPods() {
  const wd = state.workloadDetail;
  if (!wd) return;
  const token = workloadDetailToken;
  wd.podsLoading = true;
  wd.podsError = null;
  render();
  try {
    const allPods = await api.getPods(wd.ctx, wd.namespace);
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    const owned = allPods
      .filter((p) => p.owner_kind === wd.kind && p.owner_name === wd.name)
      .map((p) => p.name)
      .sort();
    state.workloadDetail.pods = owned;
    if (owned.length > 0 && !state.workloadDetail.activePod) {
      state.workloadDetail.activePod = ALL_WORKLOAD_PODS;
    }
  } catch (e) {
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.podsError = String(e);
  } finally {
    if (token === workloadDetailToken && state.workloadDetail) state.workloadDetail.podsLoading = false;
    render();
  }
  maybeStartWorkloadLogs();
}

/** The pod list and the manifest (for container names) load independently and can settle in either order — called from both, it only actually fetches once both are ready. */
function maybeStartWorkloadLogs() {
  const wd = state.workloadDetail;
  if (!wd || wd.view !== "logs") return;
  if (!wd.activePod || !wd.activeContainer) return;
  if (wd.logText || wd.logLoading || wd.following) return;
  fetchWorkloadLogs();
}

function setWorkloadDetailPod(podName: string) {
  const wd = state.workloadDetail;
  if (!wd || wd.activePod === podName) return;
  const wasFollowing = wd.following;
  stopWorkloadLogFollow();
  wd.activePod = podName;
  wd.logText = "";
  render();
  if (wasFollowing) startWorkloadLogFollow();
  else fetchWorkloadLogs();
}

function setWorkloadDetailContainer(container: string) {
  const wd = state.workloadDetail;
  if (!wd || wd.activeContainer === container) return;
  const wasFollowing = wd.following;
  stopWorkloadLogFollow();
  wd.activeContainer = container;
  wd.logText = "";
  render();
  if (wasFollowing) startWorkloadLogFollow();
  else fetchWorkloadLogs();
}

function setWorkloadLogMode(mode: "head" | "tail") {
  const wd = state.workloadDetail;
  if (!wd || wd.following || wd.logMode === mode) return;
  wd.logMode = mode;
  render();
  fetchWorkloadLogs();
}

function toggleWorkloadLogWrap() {
  const wd = state.workloadDetail;
  if (!wd) return;
  wd.logWrap = !wd.logWrap;
  render();
}

function setWorkloadLogLines(lines: number) {
  const wd = state.workloadDetail;
  if (!wd || wd.following) return;
  wd.logLines = Math.max(1, Math.min(5000, Math.round(lines) || 100));
  render();
  fetchWorkloadLogs();
}

function refreshWorkloadLogs() {
  const wd = state.workloadDetail;
  if (!wd || wd.following) return;
  fetchWorkloadLogs();
}

async function fetchWorkloadLogs() {
  const wd = state.workloadDetail;
  if (!wd || !wd.activePod || !wd.activeContainer) return;
  const token = workloadDetailToken;
  wd.logLoading = true;
  wd.logError = null;
  render();
  try {
    const text =
      wd.activePod === ALL_WORKLOAD_PODS
        ? await api.getWorkloadLogs(wd.ctx, wd.namespace, wd.pods ?? [], wd.activeContainer, wd.logMode === "tail", wd.logLines)
        : await api.getPodLogs(wd.ctx, wd.namespace, wd.activePod, wd.activeContainer, wd.logMode === "tail", wd.logLines);
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.logText = text;
    pendingLogScroll.set("workload-log", wd.logMode === "tail" ? "bottom" : "top");
  } catch (e) {
    if (token !== workloadDetailToken || !state.workloadDetail) return;
    state.workloadDetail.logError = String(e);
  } finally {
    if (token === workloadDetailToken && state.workloadDetail) state.workloadDetail.logLoading = false;
    render();
  }
}

function toggleWorkloadFollow() {
  const wd = state.workloadDetail;
  if (!wd) return;
  if (wd.following) stopWorkloadLogFollow();
  else startWorkloadLogFollow();
}

function startWorkloadLogFollow() {
  const wd = state.workloadDetail;
  if (!wd || !wd.activePod || !wd.activeContainer) return;
  wd.following = true;
  wd.logText = "";
  wd.logError = null;
  render();

  const onLine = (line: string) => {
    if (!state.workloadDetail?.following) return;
    state.workloadDetail.logText += (state.workloadDetail.logText ? "\n" : "") + line;
    scheduleLogRender();
  };
  const streamPromise =
    wd.activePod === ALL_WORKLOAD_PODS
      ? api.startWorkloadLogStream(wd.ctx, wd.namespace, wd.pods ?? [], wd.activeContainer, onLine)
      : api.startPodLogStream(wd.ctx, wd.namespace, wd.activePod, wd.activeContainer, onLine);

  streamPromise
    .then((streamId) => {
      if (!state.workloadDetail?.following) {
        // Follow was toggled off again before the stream finished starting up.
        api.stopPodLogStream(streamId).catch(() => {});
        return;
      }
      state.workloadDetail.logStreamId = streamId;
    })
    .catch((e) => {
      if (!state.workloadDetail) return;
      state.workloadDetail.following = false;
      state.workloadDetail.logError = String(e);
      render();
    });
}

function stopWorkloadLogFollow() {
  if (!state.workloadDetail?.following) return;
  state.workloadDetail.following = false;
  const streamId = state.workloadDetail.logStreamId;
  state.workloadDetail.logStreamId = null;
  if (streamId !== null) api.stopPodLogStream(streamId).catch(() => {});
}

function manualRefresh() {
  // Always runs — an explicit click is the user asking for it now, even mid-pass
  // — but goes through `runRefreshPass` so the auto-refresh timer counts it and
  // defers its own tick instead of doubling up on it.
  void runRefreshPass();
}

// ---------------------------------------------------------------------------
// Pod detail panel (YAML / Logs / Graph)
// ---------------------------------------------------------------------------

function openPodDetail(ctx: string, namespace: string, name: string) {
  pushViewHistory();
  closeResourceDetail();
  closeNodeDetail();
  closeWorkloadDetail();
  closeGitOpsDetail();
  closeHelmDetail();
  closeNapDetail();
  closeKedaDetail();
  closeSecretDetail();
  closeExternalSecretDetail();
  stopPodLogFollow();
    closeHpaDetail();
  const token = ++podDetailToken;
  state.podDetail = {
    ctx,
    namespace,
    name,
    // Opens on what is wrong and where, rather than on raw YAML.
    view: "overview",
    containers: [],
    activeContainer: "",
    failureContainer: podRowFor(ctx, namespace, name)?.failure_container ?? "",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    logMode: "tail",
    logLines: 100,
    logText: "",
    logWrap: true,
    logSearch: "",
    logSearchIndex: 0,
    logLoading: false,
    logError: null,
    following: false,
    logStreamId: null,
    ...EMPTY_METRICS_VIEW_STATE,
  };
  render();

  api
    .getPodManifest(ctx, namespace, name)
    .then((manifest) => {
      if (token !== podDetailToken || !state.podDetail) return;
      state.podDetail.manifest = manifest;
      state.podDetail.containers = manifest.containers;
      // The failing container, when the manifest still lists it — not
      // whichever happens to be first. A sidecar is routinely declared ahead
      // of the app container, so defaulting to [0] pointed both the log view
      // and Diagnose at a container with nothing wrong with it.
      const failing = state.podDetail.failureContainer;
      state.podDetail.activeContainer =
        (failing && manifest.containers.includes(failing) ? failing : manifest.containers[0]) ?? "";
      render();
      if (state.podDetail.activeContainer) fetchPodLogs();
    })
    .catch((e) => {
      if (token !== podDetailToken || !state.podDetail) return;
      state.podDetail.manifestError = String(e);
      render();
    });
}

function closePodDetail() {
  stopPodLogFollow();
  podDetailToken += 1;
  state.podDetail = null;
  state.yamlEdit = null;
  render();
}

function setPodDetailView(view: PodDetailState["view"]) {
  if (!state.podDetail) return;
  state.podDetail.view = view;
  render();
  if (view === "events" && !state.podDetail.events && !state.podDetail.eventsLoading) {
    fetchPodEvents();
  }
  if (view === "graph" && !state.podDetail.metrics && !state.podDetail.metricsLoading) {
    fetchPodMetrics();
  }
}

/**
 * Fetched on first visit to the tab rather than alongside the manifest,
 * because the backend reads the namespace's whole event list to find one
 * pod's, and most pods are opened to read YAML or tail logs.
 */
async function fetchPodEvents() {
  const pd = state.podDetail;
  if (!pd) return;
  const token = podDetailToken;
  pd.eventsLoading = true;
  pd.eventsError = null;
  render();
  try {
    const events = await api.getPodEvents(pd.ctx, pd.namespace, pd.name);
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.events = events;
  } catch (e) {
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.eventsError = String(e);
  } finally {
    if (token === podDetailToken && state.podDetail) state.podDetail.eventsLoading = false;
    render();
  }
}

function toggleManagedFields() {
  if (!state.podDetail) return;
  state.podDetail.showManagedFields = !state.podDetail.showManagedFields;
  render();
}

/** The YAML text currently on screen — whichever of the two cached variants the toggle selects. */
function currentYamlText(pd: PodDetailState): string {
  if (!pd.manifest) return "";
  return pd.showManagedFields ? pd.manifest.yaml_full : pd.manifest.yaml_without_managed_fields;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countSearchMatches(text: string, query: string): number {
  if (!query) return 0;
  return (text.match(new RegExp(escapeRegExp(query), "gi")) || []).length;
}

function setPodSearch(view: "yaml" | "logs", query: string) {
  if (!state.podDetail) return;
  if (view === "yaml") {
    state.podDetail.yamlSearch = query;
    state.podDetail.yamlSearchIndex = 0;
  } else {
    state.podDetail.logSearch = query;
    state.podDetail.logSearchIndex = 0;
  }
  pendingSearchScroll = true;
  render();
}

function movePodSearch(view: "yaml" | "logs", delta: number) {
  const pd = state.podDetail;
  if (!pd) return;
  const query = view === "yaml" ? pd.yamlSearch : pd.logSearch;
  if (!query) return;
  const text = view === "yaml" ? currentYamlText(pd) : pd.logText;
  const count = countSearchMatches(text, query);
  if (count === 0) return;
  const current = view === "yaml" ? pd.yamlSearchIndex : pd.logSearchIndex;
  const next = (((current + delta) % count) + count) % count;
  if (view === "yaml") pd.yamlSearchIndex = next;
  else pd.logSearchIndex = next;
  pendingSearchScroll = true;
  render();
}

/** A container card's "Logs": picks that container and switches to the Logs view. */
function showPodContainerLogs(container: string) {
  if (!state.podDetail) return;
  setPodDetailContainer(container);
  setPodDetailView("logs");
}

function setPodDetailContainer(container: string) {
  if (!state.podDetail || state.podDetail.activeContainer === container) return;
  const wasFollowing = state.podDetail.following;
  stopPodLogFollow();
  state.podDetail.activeContainer = container;
  state.podDetail.logText = "";
  render();
  if (wasFollowing) startPodLogFollow();
  else fetchPodLogs();
}

function setPodLogMode(mode: "head" | "tail") {
  if (!state.podDetail || state.podDetail.following || state.podDetail.logMode === mode) return;
  state.podDetail.logMode = mode;
  render();
  fetchPodLogs();
}

function togglePodLogWrap() {
  if (!state.podDetail) return;
  state.podDetail.logWrap = !state.podDetail.logWrap;
  render();
}

function setPodLogLines(lines: number) {
  if (!state.podDetail || state.podDetail.following) return;
  state.podDetail.logLines = Math.max(1, Math.min(5000, Math.round(lines) || 100));
  render();
  fetchPodLogs();
}

function refreshPodLogs() {
  if (!state.podDetail || state.podDetail.following) return;
  fetchPodLogs();
}

async function fetchPodLogs() {
  const pd = state.podDetail;
  if (!pd || !pd.activeContainer) return;
  const token = podDetailToken;
  pd.logLoading = true;
  pd.logError = null;
  render();
  try {
    const text = await api.getPodLogs(pd.ctx, pd.namespace, pd.name, pd.activeContainer, pd.logMode === "tail", pd.logLines);
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.logText = text;
    pendingLogScroll.set("pod-log", pd.logMode === "tail" ? "bottom" : "top");
  } catch (e) {
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.logError = String(e);
  } finally {
    if (token === podDetailToken && state.podDetail) state.podDetail.logLoading = false;
    render();
  }
}

function toggleFollow() {
  if (!state.podDetail) return;
  if (state.podDetail.following) stopPodLogFollow();
  else startPodLogFollow();
}

function startPodLogFollow() {
  const pd = state.podDetail;
  if (!pd || !pd.activeContainer) return;
  pd.following = true;
  pd.logText = "";
  pd.logError = null;
  render();

  api
    .startPodLogStream(pd.ctx, pd.namespace, pd.name, pd.activeContainer, (line) => {
      if (!state.podDetail?.following) return;
      state.podDetail.logText += (state.podDetail.logText ? "\n" : "") + line;
      scheduleLogRender();
    })
    .then((streamId) => {
      if (!state.podDetail?.following) {
        // Follow was toggled off again before the stream finished starting up.
        api.stopPodLogStream(streamId).catch(() => {});
        return;
      }
      state.podDetail.logStreamId = streamId;
    })
    .catch((e) => {
      if (!state.podDetail) return;
      state.podDetail.following = false;
      state.podDetail.logError = String(e);
      render();
    });
}

function stopPodLogFollow() {
  if (!state.podDetail?.following) return;
  state.podDetail.following = false;
  const streamId = state.podDetail.logStreamId;
  state.podDetail.logStreamId = null;
  if (streamId !== null) api.stopPodLogStream(streamId).catch(() => {});
}

/** Coalesces rapid log lines (potentially many per second) into one render per animation frame. */
function scheduleLogRender() {
  if (logRenderScheduled) return;
  logRenderScheduled = true;
  requestAnimationFrame(() => {
    logRenderScheduled = false;
    render();
  });
}

/** Coalesces the repaints driven by arriving pod pages — see the call site for why one-per-page is too many on a large cluster. */
function schedulePodsStreamRender() {
  if (podsStreamRenderScheduled) return;
  podsStreamRenderScheduled = true;
  requestAnimationFrame(() => {
    podsStreamRenderScheduled = false;
    render();
  });
}

function setPodMetricsRange(minutes: number) {
  if (!state.podDetail) return;
  state.podDetail.metricsRangeMinutes = minutes;
  render();
  fetchPodMetrics();
}

async function fetchPodMetrics() {
  const pd = state.podDetail;
  if (!pd) return;
  const token = podDetailToken;
  pd.metricsLoading = true;
  pd.metricsError = null;
  render();
  try {
    const result = await api.getPodMetricsOverTime(pd.ctx, pd.namespace, pd.name, pd.metricsRangeMinutes, metricsBackendFor(pd.ctx));
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.metrics = result;
  } catch (e) {
    if (token !== podDetailToken || !state.podDetail) return;
    state.podDetail.metricsError = String(e);
  } finally {
    if (token === podDetailToken && state.podDetail) state.podDetail.metricsLoading = false;
    render();
  }
}

function setAutoRefresh(seconds: number) {
  state.autoRefreshSeconds = seconds;
  scheduleAutoRefresh();
  render();
}

function toggleEventsFilter() {
  state.eventsWarningsOnly = !state.eventsWarningsOnly;
  loadTabData();
}

function setMetricsRange(minutes: number) {
  state.metricsRangeMinutes = minutes;
  loadTabData();
}

(window as any).__app = {
  setTablePage,
  setClusterFilter,
  toggleCluster,
  reconnectCluster,
  selectAllClusters,
  clearClusterSelection,
  openClusterPalette,
  closeClusterPalette,
  setClusterPaletteQuery,
  moveClusterPaletteHighlight,
  setClusterPaletteHighlight,
  openTabPalette,
  closeTabPalette,
  setTabPaletteQuery,
  moveTabPaletteHighlight,
  setTabPaletteHighlight,
  chooseTabPaletteHighlighted,
  goToTabFromPalette,
  toggleClusterPaletteHighlighted,
  selectTab,
  selectTabGroup,
  viewPodsForWorkload,
  viewPodsForCronJob,
  viewRoutesForGateway,
  viewPodsForJob,
  viewPodsForNode,
  openPodDetail,
  closePodDetail,
  setPodDetailView,
  toggleManagedFields,
  setPodSearch,
  movePodSearch,
  setPodDetailContainer,
  setPodLogMode,
  togglePodLogWrap,
  setPodLogLines,
  refreshPodLogs,
  toggleFollow,
  setPodMetricsRange,
  openNodeDetail,
  closeNodeDetail,
  setNodeDetailView,
  toggleNodeManagedFields,
  setNodeSearch,
  moveNodeSearch,
  setNodeMetricsRange,
  openWorkloadDetail,
  closeWorkloadDetail,
  setWorkloadDetailView,
  toggleWorkloadManagedFields,
  setWorkloadSearch,
  moveWorkloadSearch,
  setWorkloadDetailPod,
  setWorkloadDetailContainer,
  setWorkloadLogMode,
  toggleWorkloadLogWrap,
  setWorkloadLogLines,
  refreshWorkloadLogs,
  toggleWorkloadFollow,
  setWorkloadMetricsRange,
  toggleWorkloadRevisionCompare,
  openGitOpsDetail,
  closeGitOpsDetail,
  setGitOpsDetailView,
  toggleGitOpsManagedFields,
  toggleGitOpsServerDefaults,
  setGitOpsDiffResource,
  setGitOpsSearch,
  moveGitOpsSearch,
  openNapDetail,
  closeNapDetail,
  setNapDetailView,
  setNapMetricsRange,
  toggleNapManagedFields,
  setNapSearch,
  moveNapSearch,
  toggleWriteMode,
  cancelConfirm,
  runConfirm,
  setConfirmNumber,
  commitConfirmNumber,
  startYamlEdit,
  cancelYamlEdit,
  setYamlDraft,
  syncYamlHighlight,
  toggleYamlWrap,
  toggleShortcuts,
  reviewYamlEdit,
  confirmDeletePod,
  openPodExec,
  confirmRestartWorkload,
  confirmScaleWorkload,
  confirmSetNodeSchedulable,
  confirmDrainNode,
  openHpaDetail,
  closeHpaDetail,
  setHpaDetailView,
  toggleHpaManagedFields,
  setHpaSearch,
  moveHpaSearch,
  openSecretDetail,
  closeSecretDetail,
  setSecretDetailView,
  toggleSecretManagedFields,
  setSecretSearch,
  moveSecretSearch,
  setSecretKeySearch,
  revealSecretKey,
  hideSecretKey,
  copySecretKey,
  editSecretKey,
  addSecretKey,
  setSecretEditKey,
  setSecretEditDraft,
  setSecretEditBase64,
  cancelSecretKeyEdit,
  reviewSecretKeyEdit,
  removeSecretKey,
  openExternalSecretDetail,
  openResourceDetail,
  showPodContainerLogs,
  closeResourceDetail,
  setResourceDetailView,
  toggleResourceManagedFields,
  setResourceSearch,
  moveResourceSearch,
  setConfigMapDataSearch,
  copyConfigMapValue,
  closeExternalSecretDetail,
  setExternalSecretDetailView,
  toggleExternalSecretManagedFields,
  setExternalSecretKeySearch,
  setExternalSecretSearch,
  moveExternalSecretSearch,
  openKedaDetail,
  closeKedaDetail,
  setKedaDetailView,
  setKedaMetricsRange,
  toggleKedaManagedFields,
  setKedaSearch,
  moveKedaSearch,
  viewNodesForNodePool,
  openHelmDetail,
  closeHelmDetail,
  setHelmDetailView,
  toggleHelmDefaultValues,
  setHelmSearch,
  moveHelmSearch,
  manualRefresh,
  setAutoRefresh,
  toggleEventsFilter,
  toggleUnhealthyOnly,
  setMetricsRange,
  refreshClaudeAuth,
  toggleClaudePanel,
  saveClaudeApiKey,
  setAiProvider,
  setAiModel,
  setAiBaseUrl,
  clearClaudeApiKey,
  diagnosePod,
  diagnoseWorkload,
  diagnoseGitOpsApp,
  diagnoseHelmRelease,
  diagnoseNode,
  diagnoseNapNodePool,
  diagnoseHpa,
  diagnoseService,
  diagnoseIngress,
  diagnoseGateway,
  diagnoseRoute,
  diagnoseNamespace,
  diagnosePvc,
  diagnoseJob,
  diagnoseExternalSecret,
  diagnosePdb,
  diagnoseKeda,
  diagnoseSubject,
  diagnoseSecretStore,
  diagnoseServiceAccount,
  diagnoseConfig,
  diagnosePv,
  diagnoseWebhook,
  diagnoseCluster,
  confirmDiagnose,
  closeClaudeDiagnose,
  toggleDiagnosePayload,
  copyDiagnosis,
  openMetricsBackendEditor,
  closeMetricsBackendEditor,
  setMetricsBackendField,
  pickMetricsBackendCandidate,
  testMetricsBackendDraft,
  saveMetricsBackendOverride,
  clearMetricsBackendOverride,
  setSort,
  setStringFilter,
  setNumberFilter,
  setEnumFilter,
  toggleEnumFilterValue,
  toggleEnumDropdown,
  clearFilters,
  toggleTheme,
  resetUiScale,
  toggleSidebar,
  startColumnResize,
  startDetailResize,
  resetDetailWidth,
  toggleRowSelected,
  toggleAllRowsSelected,
  clearRowSelection,
  copySelectedRows,
  copyPreToClipboard,
  handleChartHover,
  handleChartHoverEnd,
};

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

interface SelectionSnapshot {
  scrollId: string;
  start: number;
  end: number;
}

/**
 * A user's text selection (e.g. mid-copy from the YAML or Log view) lives on
 * DOM nodes that render() is about to discard and recreate — the browser
 * clears a Selection the instant its underlying nodes leave the document, so
 * without this, a selection made just before an auto-refresh tick (or, on
 * the Logs view, the next batch of streamed-in lines) would vanish out from
 * under the user's cursor before they finish copying. Captured as a plain
 * character offset within the `data-scroll-id`-tagged container's text,
 * which restoreSelectionSnapshot re-locates in the freshly rendered version
 * of that same container.
 */
function captureSelectionSnapshot(app: HTMLElement): SelectionSnapshot | null {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);
  const anchor =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as Element)
      : range.commonAncestorContainer.parentElement;
  const container = anchor?.closest<HTMLElement>("[data-scroll-id]");
  if (!container || !app.contains(container)) return null;

  const startRange = document.createRange();
  startRange.selectNodeContents(container);
  startRange.setEnd(range.startContainer, range.startOffset);
  const start = startRange.toString().length;
  return { scrollId: container.dataset.scrollId!, start, end: start + range.toString().length };
}

function restoreSelectionSnapshot(app: HTMLElement, snapshot: SelectionSnapshot | null) {
  if (!snapshot) return;
  const container = app.querySelector<HTMLElement>(`[data-scroll-id="${snapshot.scrollId}"]`);
  if (!container) return;

  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let charsBefore = 0;
  let startNode: Node | null = null;
  let startOffset = 0;
  let endNode: Node | null = null;
  let endOffset = 0;
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const len = node.textContent?.length ?? 0;
    if (startNode === null && charsBefore + len >= snapshot.start) {
      startNode = node;
      startOffset = snapshot.start - charsBefore;
    }
    if (charsBefore + len >= snapshot.end) {
      endNode = node;
      endOffset = snapshot.end - charsBefore;
      break;
    }
    charsBefore += len;
  }
  if (!startNode || !endNode) return;

  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** The two element types that carry a text caret. `HTMLInputElement` alone would miss the YAML editor, whose textarea loses its cursor on every background re-render without this. */
type TextEntry = HTMLInputElement | HTMLTextAreaElement;

function asTextEntry(el: unknown): TextEntry | null {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el : null;
}

/** Where the reader was, gathered into one value so a corrective re-render can be handed the original instead of re-reading a DOM that has already been replaced. */
interface PreRenderState {
  activeKey: string | undefined;
  selStart: number | null;
  selEnd: number | null;
  scrollPositions: Map<string, { top: number; left: number }>;
  selectionSnapshot: SelectionSnapshot | null;
}

// Every render() replaces the whole #app subtree, which would normally steal
// focus/cursor position out from under a filter `<input>` on each keystroke.
// `data-filter-key` tags each filter control with an identity that's stable
// across re-renders (same tab+column always renders to the same key), so we
// can find "the same" input in the new DOM and restore focus + selection.
//
// Replacing that subtree also silently resets scrollTop to 0 on every
// scrollable pane — `data-scroll-id` tags each one with an identity that's
// stable across re-renders (same id always refers to "the same" pane, e.g.
// "table:pods"), so we can restore its scroll position afterwards.
function capturePreRenderState(app: HTMLElement): PreRenderState {
  const active = document.activeElement;
  const scrollPositions = new Map<string, { top: number; left: number }>();
  app.querySelectorAll<HTMLElement>("[data-scroll-id]").forEach((el) => {
    scrollPositions.set(el.dataset.scrollId!, { top: el.scrollTop, left: el.scrollLeft });
  });
  return {
    activeKey: active instanceof HTMLElement ? active.dataset.filterKey : undefined,
    selStart: asTextEntry(active)?.selectionStart ?? null,
    selEnd: asTextEntry(active)?.selectionEnd ?? null,
    scrollPositions,
    selectionSnapshot: captureSelectionSnapshot(app),
  };
}

/**
 * @param carried where the reader was before the render that triggered this
 *   one, when `settleAutoPageSize` is re-rendering at a corrected page size.
 *   #app has already been replaced by the time it calls back in, so capturing
 *   afresh here would read that blank slate — no focused input, every pane at
 *   scrollTop 0, the text selection already dropped by the browser as its
 *   nodes left the document — and would then faithfully restore it, throwing
 *   away the reading position, the filter box's cursor and the selection on
 *   every settle. Every window resize settles, and so does the first
 *   keystroke into a filter box, which is where losing the cursor shows most.
 */
function render(carried?: PreRenderState) {
  const app = document.getElementById("app");
  if (!app) return;

  const pre = carried ?? capturePreRenderState(app);
  const { activeKey, selStart, selEnd, scrollPositions, selectionSnapshot } = pre;

  app.innerHTML = `
    ${renderSidebar()}
    <div class="flex min-w-0 flex-1 flex-col">
      ${renderTopbar()}
      ${renderTabs()}
      <div class="min-h-0 flex-1 overflow-auto p-5" data-scroll-id="main">
        ${state.selectedContexts.size > 0 ? renderTabContent() : renderEmptyState()}
      </div>
    </div>
    ${copyToastBanner()}
    ${renderPodDetailPanel()}
    ${renderNodeDetailPanel()}
    ${renderWorkloadDetailPanel()}
    ${renderNapDetailPanel()}
    ${renderHpaDetailPanel()}
    ${renderSecretDetailPanel()}
    ${renderExternalSecretDetailPanel()}
    ${renderResourceDetailPanel()}
    ${renderKedaDetailPanel()}
    ${renderGitOpsDetailPanel()}
    ${renderHelmDetailPanel()}
    ${renderMetricsBackendEditor()}
    ${renderClaudePanel()}
    ${renderClaudeDiagnosePanel()}
    ${renderClusterPalette()}
    ${renderTabPalette()}
    ${renderConfirmDialog()}
    ${renderShortcutsPanel()}
  `;

  // Before the scroll restore below, not after: innerHTML hands back a table
  // box with no inline height, so until this runs the box is unbounded and
  // therefore not vertically scrollable — and assigning scrollTop to a box
  // that cannot scroll is silently clamped to 0. Restoring first would throw
  // the position away every render, which is what made scrolling a long table
  // feel like it kept jumping back to the top. Safe to measure this early:
  // the sizing reads geometry via rect deltas, which don't depend on scroll
  // offsets or on anything the later passes do.
  const tableAvailable = sizeTableScrollBox(app);
  // Abandon this pass if the page size changed: the nested render has already
  // redrawn everything at the corrected size, and carries `pre` so that it,
  // not this abandoned pass, does the restoring below.
  if (settleAutoPageSize(app, tableAvailable, pre)) return;

  app.querySelectorAll<HTMLElement>("[data-scroll-id]").forEach((el) => {
    const pos = scrollPositions.get(el.dataset.scrollId!);
    if (pos) {
      el.scrollTop = pos.top;
      el.scrollLeft = pos.left;
    }
  });
  // After the ordinary restore, which knows nothing of a panel just reopened by Back.
  applyPendingPanelScroll(app);
  restoreSelectionSnapshot(app, selectionSnapshot);

  // After the scroll restore, which would otherwise put the bar back where it
  // was: a tab reached by the keyboard, a drill-down or Back can be off the
  // visible end of it. Only on a change, so reading along the bar is never
  // yanked back to the active tab.
  // Recorded here rather than in selectTab: a drill-down, Back and the
  // switcher all set the tab directly, and every one of them renders.
  lastTabInGroup.set(tabGroupOf(state.activeTab).id, state.activeTab);
  if (state.activeTab !== lastRenderedActiveTab) {
    lastRenderedActiveTab = state.activeTab;
    app.querySelector<HTMLElement>("[data-tab-active]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // After the scroll restore above, so the layer is aligned to the position
  // the textarea actually ended up at rather than the one it was rebuilt with.
  const yamlEditor = app.querySelector<HTMLTextAreaElement>('[data-filter-key="yaml-editor"]');
  if (yamlEditor) syncYamlHighlight(yamlEditor);

  // While following, new lines keep arriving — pin to the bottom instead of
  // the scroll-restore above (which would otherwise hold it at whatever
  // position it was at the first render, in a growing view of the log where
  // the reader actually wants to track the tail).
  if (state.podDetail?.following) {
    const logEl = app.querySelector<HTMLElement>('[data-scroll-id="pod-log"]');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }
  if (state.workloadDetail?.following) {
    const logEl = app.querySelector<HTMLElement>('[data-scroll-id="workload-log"]');
    if (logEl) logEl.scrollTop = logEl.scrollHeight;
  }
  // Not cleared unconditionally: the panel can open on the YAML tab while
  // logs prefetch silently in the background, so the log `<pre>` may not
  // exist in the DOM yet when its content first arrives. Left pending, it
  // gets applied (and only then cleared) whenever the Logs tab actually
  // becomes visible, however many renders later that is.
  pendingLogScroll.forEach((edge, scrollId) => {
    const logEl = app.querySelector<HTMLElement>(`[data-scroll-id="${scrollId}"]`);
    if (logEl) {
      logEl.scrollTop = edge === "top" ? 0 : logEl.scrollHeight;
      pendingLogScroll.delete(scrollId);
    }
  });

  // The enum-filter dropdown is `position: fixed` (so it can't be clipped by
  // the table's `overflow-auto` scroll container, which happens whenever the
  // table is shorter than the dropdown — e.g. a filtered-down single row) and
  // so needs its position computed from the trigger button's rect by hand.
  const enumPanel = app.querySelector<HTMLElement>("[data-enum-dropdown-panel]");
  const enumTrigger = enumPanel?.parentElement?.querySelector<HTMLElement>("button[data-filter-key]");
  if (enumPanel && enumTrigger) {
    const rect = enumTrigger.getBoundingClientRect();
    const viewportW = document.documentElement.clientWidth;
    const viewportH = document.documentElement.clientHeight;
    enumPanel.style.left = `${Math.max(8, Math.min(rect.left, viewportW - enumPanel.offsetWidth - 8))}px`;
    const fitsBelow = rect.bottom + 4 + enumPanel.offsetHeight <= viewportH - 8;
    enumPanel.style.top = fitsBelow
      ? `${rect.bottom + 4}px`
      : `${Math.max(8, rect.top - enumPanel.offsetHeight - 4)}px`;
  }

  restoreChartHovers(app);

  if (pendingSearchScroll) {
    pendingSearchScroll = false;
    app.querySelector<HTMLElement>("[data-search-current]")?.scrollIntoView({ block: "center" });
  }

  if (pendingClusterPaletteScroll) {
    pendingClusterPaletteScroll = false;
    app.querySelector<HTMLElement>("[data-cluster-palette-current]")?.scrollIntoView({ block: "nearest" });
  }
  if (pendingTabPaletteScroll) {
    pendingTabPaletteScroll = false;
    app.querySelector<HTMLElement>("[data-tab-palette-current]")?.scrollIntoView({ block: "nearest" });
  }

  // The row cursor is marked here rather than inside each table's row
  // template: one insertion point instead of ten, and it survives the
  // re-render an auto-refresh triggers. Clamped against the rows actually
  // present, so a cursor left pointing past the end — a filter narrowed the
  // table under it, say — lands on the last row instead of disappearing.
  if (pendingSortHeaderScroll) {
    pendingSortHeaderScroll = false;
    // `inline: "nearest"` does the work — bring the header in from whichever
    // side it went off. `block: "nearest"` is the companion that keeps it from
    // also moving vertically: the header is sticky, so it is already where it
    // belongs, and "nearest" resolves to no vertical movement for an element
    // already in view.
    app.querySelector<HTMLElement>("[data-sort-active]")?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  const focusedRow = focusedRowElement();
  if (focusedRow) {
    focusedRow.setAttribute("data-row-focused", "");
    // Runs after the scroll-position restore above, so it wins over it.
    if (pendingRowFocusScroll) focusedRow.scrollIntoView({ block: "nearest" });
  }
  pendingRowFocusScroll = false;


  if (activeKey) {
    // `preventScroll` matters here: without it, re-focusing an input that's
    // currently scrolled out of view (e.g. a filter box for a column
    // scrolled off-screen) snaps every scrollable ancestor back to make it
    // visible — silently undoing the scroll-position restore just above.
    const restored = app.querySelector<HTMLElement>(`[data-filter-key="${activeKey}"]`);
    const entry = asTextEntry(restored);
    if (entry) {
      entry.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null) entry.setSelectionRange(selStart, selEnd);
    } else {
      restored?.focus({ preventScroll: true });
    }
  }

  // `autofocus` alone isn't reliable across engines for markup inserted via
  // `innerHTML` (as opposed to initial parse), so back it with an explicit
  // focus call for the palette's freshly-opened first render — a no-op once
  // it's already focused, since the `activeKey` restore above then takes
  // over on every render after that.
  if (state.clusterPalette) {
    const query = app.querySelector<HTMLInputElement>('[data-filter-key="cluster-palette-query"]');
    if (query && document.activeElement !== query) query.focus({ preventScroll: true });
  }
  // Same reason, for the tab switcher.
  if (state.tabPalette) {
    const query = app.querySelector<HTMLInputElement>('[data-filter-key="tab-palette-query"]');
    if (query && document.activeElement !== query) query.focus({ preventScroll: true });
  }
}

const collapseIcon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`;
const expandIcon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;

function renderCollapsedSidebar(): string {
  const dots = state.clusters
    .filter((c) => state.selectedContexts.has(c.context_name))
    .map((c) => {
      const ov = state.overviews.get(c.context_name);
      const dot = ov ? statusDot(ov.reachable && ov.nodes_ready === ov.node_count) : statusDot(false, true);
      return `<div class="flex justify-center py-1" title="${esc(c.context_name)}">${dot}</div>`;
    })
    .join("");
  return `
    <aside class="flex w-10 shrink-0 flex-col items-center border-r border-gridline bg-surface-1 py-3">
      <button
        onclick="window.__app.toggleSidebar()"
        title="Expand cluster list"
        class="flex items-center justify-center rounded-md p-1.5 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
      >${expandIcon}</button>
      <div class="mt-3 flex flex-col gap-1">${dots}</div>
    </aside>`;
}

function renderSidebar(): string {
  if (state.sidebarCollapsed) return renderCollapsedSidebar();

  const filterText = state.clusterFilter.trim().toLowerCase();
  const visibleClusters = filterText
    ? state.clusters.filter(
        (c) => c.context_name.toLowerCase().includes(filterText) || c.cluster_name.toLowerCase().includes(filterText),
      )
    : state.clusters;

  const rows = visibleClusters
    .map((c) => {
      const checked = state.selectedContexts.has(c.context_name);
      const ov = checked ? state.overviews.get(c.context_name) : undefined;
      const reconnecting = state.reconnecting.has(c.context_name);
      const dot = ov ? statusDot(ov.reachable && ov.nodes_ready === ov.node_count) : statusDot(false, true);
      const statusText = !checked
        ? "not connected"
        : reconnecting
          ? "reconnecting…"
          : ov
            ? ov.reachable
              ? `${ov.nodes_ready}/${ov.node_count} nodes ready`
              : "unreachable"
            : "checking…";
      // Only once a fetch has actually come back unreachable — not while
      // still "checking…" on a first load, which looks the same as
      // "unreachable" for an instant but isn't something to retry yet.
      const showReconnect = checked && !reconnecting && ov && !ov.reachable;
      return `
        <label
          class="flex w-full cursor-pointer items-start gap-2 rounded-md px-3 py-2 text-left transition-colors ${
            checked ? "bg-surface-3" : "hover:bg-surface-2"
          }"
        >
          <input
            type="checkbox"
            class="mt-0.5 shrink-0 accent-series-blue"
            ${checked ? "checked" : ""}
            onchange="window.__app.toggleCluster(${jsArg(c.context_name)})"
          />
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="flex items-center gap-2 text-sm font-medium text-ink-primary">
              ${dot}
              <span class="truncate">${esc(c.context_name)}</span>
            </span>
            <span class="ml-4 flex min-w-0 items-center gap-1.5 text-xs text-ink-muted">
              <span class="min-w-0 truncate">${statusText}</span>
              ${
                showReconnect
                  ? `<button
                       type="button"
                       onclick="event.stopPropagation(); window.__app.reconnectCluster(${jsArg(c.context_name)})"
                       class="shrink-0 font-medium text-series-blue hover:underline"
                       title="Retry connecting to this cluster"
                     >Reconnect</button>`
                  : ""
              }
            </span>
          </span>
        </label>`;
    })
    .join("");

  return `
    <aside class="flex w-64 shrink-0 flex-col border-r border-gridline bg-surface-1">
      <div class="border-b border-gridline px-4 py-4">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold text-ink-primary">AKS Fleet Dashboard</div>
          <button
            onclick="window.__app.toggleSidebar()"
            title="Collapse cluster list"
            class="flex items-center justify-center rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary"
          >${collapseIcon}</button>
        </div>
        <div class="mt-0.5 flex items-center justify-between text-xs text-ink-muted">
          <span>${filterText ? `${visibleClusters.length} of ${state.clusters.length}` : state.clusters.length} cluster${state.clusters.length === 1 ? "" : "s"} · ${state.selectedContexts.size} selected</span>
          <span class="flex items-center gap-2">
            <button onclick="window.__app.selectAllClusters()" class="text-ink-secondary hover:text-ink-primary hover:underline">All</button>
            <button onclick="window.__app.clearClusterSelection()" class="text-ink-secondary hover:text-ink-primary hover:underline">None</button>
          </span>
        </div>
        <input
          type="text"
          placeholder="Filter clusters…"
          value="${esc(state.clusterFilter)}"
          data-filter-key="cluster-filter"
          oninput="window.__app.setClusterFilter(this.value)"
          class="mt-2 w-full rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
        />
      </div>
      <div class="flex-1 overflow-auto p-2" data-scroll-id="sidebar">
        ${
          state.loadingClusters
            ? `<div class="px-3 py-2 text-xs text-ink-muted">Loading contexts…</div>`
            : rows ||
              (filterText
                ? `<div class="px-3 py-2 text-xs text-ink-muted">No clusters match "${esc(state.clusterFilter)}".</div>`
                : `<div class="px-3 py-2 text-xs text-ink-muted">No clusters found.</div>`)
        }
      </div>
      <div class="truncate border-t border-gridline px-4 py-3 text-[11px] text-ink-muted" title="${esc(state.kubeconfigPath)}">
        ${esc(state.kubeconfigPath) || "no kubeconfig"}
      </div>
    </aside>`;
}

/**
 * Every global binding, grouped the way they're reached.
 *
 * A list rather than scattered tooltips because the bindings only make sense
 * together — that Enter opens a row is only useful once you know arrows put a
 * cursor on one.
 */
const SHORTCUT_GROUPS: { title: string; items: [keys: string, what: string][] }[] = [
  {
    title: "Rows",
    items: [
      ["↑ ↓", "Move the row cursor"],
      ["Enter", "Open the focused row's details"],
      [withMod("X"), "Same as clicking the focused row's name"],
      [withMod("D"), "Diagnose the focused row with Claude"],
      ["Space", "Select or deselect the focused row"],
      ["⇧↑ ⇧↓", "Extend the selection"],
      [withMod("A"), "Select every matching row"],
      ["PgUp PgDn", "Move a page at a time"],
      ["Home End", "First or last row"],
    ],
  },
  {
    title: "Sorting",
    items: [
      [`${withAlt("←")} ${withAlt("→")}`, "Sort by the previous or next column"],
      [`${withAlt("↑")} ${withAlt("↓")}`, "Sort ascending or descending"],
    ],
  },
  {
    title: "Getting around",
    items: [
      ["← →", "Previous or next tab"],
      ["↑ ↓ PgUp PgDn Home End", "Scroll a tab with no table, like Metrics or Cost"],
      [`${withMod("←")} ${withMod("→")}`, "Back and forward through views — panels included, at the tab and scroll you left"],
      [withMod("B"), "Show or hide the cluster list"],
      [withMod("S"), "Switch cluster"],
      [withMod("R"), "Refresh now"],
    ],
  },
  {
    title: "Detail panels",
    items: [
      ["← →", "Switch between the panel's tabs"],
      ["↑ ↓", "Scroll the panel — or, in a Secret's Keys, pick a key"],
      ["Enter", "Reveal or hide the picked Secret key"],
      [withMod("D"), "Diagnose what the panel is showing"],
    ],
  },
  {
    title: "Everywhere",
    items: [
      [withMod("K"), "Go to a tab"],
      [`${withMod("1")}–${withMod(String(TAB_GROUPS.length))}`, "Switch tab group"],
      [withMod("F"), "Search — the panel's box, or this table's filter"],
      ["?", "This list"],
      ["Esc", "Back out a layer: the field, then what's open, then filters, then write mode"],
      [`${withMod("+")} ${withMod("−")}`, "Zoom in or out"],
      [withMod("0"), "Reset the zoom"],
    ],
  },
];

function toggleShortcuts() {
  state.shortcutsOpen = !state.shortcutsOpen;
  render();
}

function renderShortcutsPanel(): string {
  if (!state.shortcutsOpen) return "";
  const group = (g: (typeof SHORTCUT_GROUPS)[number]) => `
    <div class="flex flex-col gap-1">
      <div class="text-xs font-medium text-ink-primary">${esc(g.title)}</div>
      ${g.items
        .map(
          ([keys, what]) => `
        <div class="flex items-baseline justify-between gap-4 text-xs">
          <span class="text-ink-secondary">${esc(what)}</span>
          <kbd class="shrink-0 rounded border border-gridline bg-surface-2 px-1.5 py-0.5 font-mono text-ink-primary">${esc(keys)}</kbd>
        </div>`,
        )
        .join("")}
    </div>`;

  return `
    <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" onclick="window.__app.toggleShortcuts()">
      <div class="flex max-h-full w-full max-w-2xl flex-col rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="text-sm font-medium text-ink-primary">Keyboard shortcuts</div>
          <button type="button" onclick="window.__app.toggleShortcuts()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
        </div>
        <div class="grid gap-x-8 gap-y-5 overflow-auto p-4 sm:grid-cols-2">
          ${SHORTCUT_GROUPS.map(group).join("")}
        </div>
      </div>
    </div>`;
}

function renderTabPalette(): string {
  const palette = state.tabPalette;
  if (!palette) return "";
  const entries = tabPaletteMatches(palette.query);
  const q = palette.query.trim().toLowerCase();

  const rows = entries
    .map((e, i) => {
      const highlighted = i === palette.highlightedIndex;
      const problems = tabProblemCount(e.id);
      const badge = problems
        ? `<span
            title="${esc(
              problems.loaded < problems.total
                ? `Counted across ${problems.loaded} of ${problems.total} selected clusters — the rest have no data for this tab yet`
                : `Across ${problems.total === 1 ? "the selected cluster" : `all ${problems.total} selected clusters`}`,
            )}"
            class="shrink-0 rounded px-1.5 py-0.5 text-xs ${problems.tone === "critical" ? "bg-status-critical/15 text-status-critical" : "bg-status-warning/15 text-status-warning"}"
          >${problems.count}${problems.loaded < problems.total ? "+" : ""} ${esc(problems.label)}</span>`
        : "";
      return `
        <div
          ${highlighted ? "data-tab-palette-current" : ""}
          onclick="window.__app.goToTabFromPalette(${jsArg(e.id)})"
          onmousemove="window.__app.setTabPaletteHighlight(${i})"
          class="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 ${highlighted ? "bg-surface-3" : ""}"
        >
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm text-ink-primary">${highlightSearchMatches(esc(e.label), q, -1)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(e.hint)}</div>
          </div>
          ${e.via ? `<span class="shrink-0 text-xs text-ink-muted">matches “${esc(e.via)}”</span>` : ""}
          ${badge}
          ${state.activeTab === e.id ? '<span class="shrink-0 text-xs text-ink-muted">current</span>' : ""}
        </div>`;
    })
    .join("");

  return `
    <div class="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-6 pt-[12vh]" onclick="window.__app.closeTabPalette()">
      <div class="flex max-h-[70vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="border-b border-gridline p-2">
          <input
            type="text"
            autofocus
            placeholder="Go to tab…"
            value="${esc(palette.query)}"
            data-filter-key="tab-palette-query"
            oninput="window.__app.setTabPaletteQuery(this.value)"
            onkeydown="
              if (event.key === 'ArrowDown') { event.preventDefault(); window.__app.moveTabPaletteHighlight(1); }
              else if (event.key === 'ArrowUp') { event.preventDefault(); window.__app.moveTabPaletteHighlight(-1); }
              else if (event.key === 'Enter') { event.preventDefault(); window.__app.chooseTabPaletteHighlighted(); }
            "
            class="w-full rounded-md border-none bg-transparent px-2 py-1.5 text-sm text-ink-primary outline-none"
          />
        </div>
        <div class="flex items-center justify-between border-b border-gridline px-3 py-1.5 text-xs text-ink-muted">
          <span>${q ? `${entries.length} of ${TABS.length} tabs` : `${TABS.length} tabs`}</span>
          <span>↑↓ move · ↵ open · esc ${q ? "clear" : "close"}</span>
        </div>
        <div class="flex-1 overflow-auto p-1.5" data-scroll-id="tab-palette:${encodeURIComponent(palette.query)}">
          ${rows || `<div class="p-3 text-center text-xs text-ink-muted">No tab matches “${esc(palette.query.trim())}”.</div>`}
        </div>
      </div>
    </div>`;
}

function renderClusterPalette(): string {
  const palette = state.clusterPalette;
  if (!palette) return "";

  const visible = clusterPaletteVisible();
  const rows = visible
    .map((c, i) => {
      const checked = state.selectedContexts.has(c.context_name);
      const ov = checked ? state.overviews.get(c.context_name) : undefined;
      const dot = ov ? statusDot(ov.reachable && ov.nodes_ready === ov.node_count) : statusDot(false, true);
      const statusText = !checked
        ? "not connected"
        : ov
          ? ov.reachable
            ? `${ov.nodes_ready}/${ov.node_count} nodes ready`
            : "unreachable"
          : "checking…";
      const highlighted = i === palette.highlightedIndex;
      return `
        <div
          ${highlighted ? "data-cluster-palette-current" : ""}
          onclick="window.__app.toggleCluster(${jsArg(c.context_name)})"
          onmousemove="window.__app.setClusterPaletteHighlight(${i})"
          class="flex cursor-pointer items-center gap-2.5 rounded-md px-3 py-2 text-left ${highlighted ? "bg-surface-3" : ""}"
        >
          <input type="checkbox" class="pointer-events-none shrink-0 accent-series-blue" ${checked ? "checked" : ""} />
          ${dot}
          <span class="min-w-0 flex-1 truncate text-sm text-ink-primary">${esc(c.context_name)}</span>
          <span class="shrink-0 truncate text-xs text-ink-muted">${esc(statusText)}</span>
        </div>`;
    })
    .join("");

  return `
    <div class="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-6 pt-[12vh]" onclick="window.__app.closeClusterPalette()">
      <div class="flex max-h-[60vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="border-b border-gridline p-2">
          <input
            type="text"
            autofocus
            placeholder="Go to cluster…"
            value="${esc(palette.query)}"
            data-filter-key="cluster-palette-query"
            oninput="window.__app.setClusterPaletteQuery(this.value)"
            onkeydown="
              if (event.key === 'ArrowDown') { event.preventDefault(); window.__app.moveClusterPaletteHighlight(1); }
              else if (event.key === 'ArrowUp') { event.preventDefault(); window.__app.moveClusterPaletteHighlight(-1); }
              else if (event.key === 'Enter') { event.preventDefault(); window.__app.toggleClusterPaletteHighlighted(); }
            "
            class="w-full rounded-md border-none bg-transparent px-2 py-1.5 text-sm text-ink-primary outline-none"
          />
        </div>
        <div class="flex items-center justify-between border-b border-gridline px-3 py-1.5 text-xs text-ink-muted">
          <span>${state.selectedContexts.size} selected</span>
          <span>↑↓ navigate · ↵ toggle · esc close</span>
        </div>
        <div class="flex-1 overflow-auto p-1.5" data-scroll-id="cluster-palette:${encodeURIComponent(palette.query)}">
          ${rows || `<div class="p-3 text-center text-xs text-ink-muted">No clusters match.</div>`}
        </div>
      </div>
    </div>`;
}

function themeToggleButton(): string {
  const isLight = state.theme === "light";
  const moonIcon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`;
  const sunIcon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>`;
  return `
    <button
      onclick="window.__app.toggleTheme()"
      title="Switch to ${isLight ? "dark" : "light"} mode"
      class="flex items-center justify-center rounded-md border border-gridline bg-surface-2 p-1.5 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
    >${isLight ? moonIcon : sunIcon}</button>`;
}

function uiScaleButton(): string {
  const atDefault = state.uiScale === DEFAULT_UI_SCALE;
  // `125%` is wider than `75%`, and the button sits in a row that would jog
  // sideways as the number changes — a min width holds its place.
  return `
    <button
      onclick="window.__app.resetUiScale()"
      ${atDefault ? "disabled" : ""}
      title="${atDefault ? `Zoom: 100% (${withMod("+")} / ${withMod("−")} to change)` : `Zoom: ${state.uiScale}% — click to reset to ${DEFAULT_UI_SCALE}% (${withMod("+")} / ${withMod("−")} to step)`}"
      class="flex min-w-[3.25rem] items-center justify-center rounded-md border border-gridline bg-surface-2 px-2 py-1.5 text-xs font-semibold leading-none tabular ${
        atDefault ? "text-ink-muted" : "text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
      }"
    >${state.uiScale}%</button>`;
}


// ---------------------------------------------------------------------------
// Claude UI
// ---------------------------------------------------------------------------

/**
 * The "Diagnose" affordance, in a detail panel's header.
 *
 * It replaced an Explain button that sent only the error string — one line of
 * status text, enough for the model to restate what `ImagePullBackOff` means
 * and no more. Diagnose sends the status, events, manifest and logs behind the
 * object, which is the difference between naming the failure and explaining
 * it.
 *
 * `onclick` is passed in rather than built here: a pod and a workload reach
 * different entry points, and the two need different arguments.
 *
 * Rendered disabled rather than omitted when signed out, and that matters
 * beyond appearance. `diagnoseFromKeyboard` finds its subject by looking for
 * `data-diagnose` inside the open panel first: omitting the button there left
 * nothing to find, so Cmd+D fell through to the row cursor behind the panel
 * and resolved against a row the reader could not see.
 *
 * Panel-only. The tables used to render a smaller variant on failing rows;
 * none does now. It made a failing row a couple of pixels taller than a
 * healthy one, which was enough to break table paging — see
 * `settleAutoPageSize` — and the panel button is a superset anyway, since it
 * is not gated on the object being unhealthy. Cmd+D still reaches the rows,
 * which carry the diagnosis in data attributes. See `diagnoseFocusedRow`.
 */
function claudeDiagnoseButton(onclick: string, what: string): string {
  const signedIn = state.claudeAuth?.signed_in === true;
  const title = signedIn
    ? `Diagnose this ${what} with Claude — you'll review exactly what is sent first`
    : "Sign in to Claude first — see the AI button in the top bar";
  return `
    <button
      type="button"
      title="${esc(title)}"
      ${signedIn ? "" : "disabled"}
      data-diagnose
      onclick="${onclick}"
      class="shrink-0 rounded border border-gridline px-2 py-1 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
    >Diagnose</button>`;
}

/** Two inputs feeding a node — a model, rather than the sparkle that reads as one vendor's mark. */
const aiIcon = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.2"/><circle cx="6" cy="18" r="2.2"/><circle cx="17" cy="12" r="2.6"/><line x1="8" y1="7.1" x2="14.6" y2="10.9"/><line x1="8" y1="16.9" x2="14.6" y2="13.1"/><line x1="6" y1="8.2" x2="6" y2="15.8"/></svg>`;

/** Top-bar Claude status/auth control. Click cycles: re-probe, or open the setup panel. */
function claudeAuthButton(): string {
  const auth = state.claudeAuth;
  const signedIn = auth?.signed_in === true;
  const label = signedIn
    ? `Claude connected${auth?.source ? ` (${auth.source})` : ""}`
    : "No Claude API key — click to add one";
  return `
    <button
      type="button"
      onclick="window.__app.toggleClaudePanel()"
      title="${esc(label)}"
      class="flex items-center justify-center rounded-md border border-gridline bg-surface-2 px-2.5 py-1.5 hover:bg-surface-3 ${
        signedIn ? "text-status-good" : "text-ink-muted"
      }"
    >${aiIcon}</button>`;
}

/**
 * Setup/sign-in panel. The install commands live here rather than only in the
 * README so a teammate who installs the app via Homebrew isn't left guessing —
 * including the `xattr` step, which the CLI needs for the same Gatekeeper
 * reason this app does.
 */
function renderClaudePanel(): string {
  if (!state.claudePanelOpen) return "";
  const auth = state.claudeAuth;
  const signedIn = auth?.signed_in === true;
  const provider = auth?.provider ?? aiProvider();
  const meta = AI_PROVIDERS.find((p) => p.id === provider);
  const needsKey = auth?.needs_api_key ?? aiProviderNeedsKey(provider);
  const usingKeychainKey = auth?.source === "API key (Keychain)";

  const providerPicker = `
    <div class="flex flex-col gap-2">
      <div class="text-xs font-medium text-ink-primary">Provider</div>
      <div class="flex gap-1">
        ${AI_PROVIDERS.map(
          (p) => `
          <button
            type="button"
            onclick="window.__app.setAiProvider(${jsArg(p.id)})"
            class="flex-1 rounded-md border px-2 py-1.5 text-xs font-medium ${
              p.id === provider
                ? "border-series-blue bg-surface-3 text-ink-primary"
                : "border-gridline bg-surface-2 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
            }"
          >${esc(p.label)}</button>`,
        ).join("")}
      </div>
      <div class="text-xs text-ink-muted">${esc(meta?.note ?? "")}</div>
    </div>`;

  // Committed on blur or Enter rather than per keystroke: each change is a
  // round trip to the backend, and half a model name is never a valid one.
  const textSetting = (label: string, value: string, placeholder: string, setter: string, key: string) => `
    <div class="flex flex-col gap-1">
      <label class="text-xs font-medium text-ink-primary">${esc(label)}</label>
      <input
        type="text"
        spellcheck="false"
        value="${esc(value)}"
        placeholder="${esc(placeholder)}"
        data-filter-key="${esc(key)}"
        onchange="window.__app.${setter}(this.value)"
        onkeydown="if (event.key === 'Enter') { event.preventDefault(); this.blur(); }"
        class="rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
      />
    </div>`;

  // Never rendered with a `value` — the key is read from the DOM on save and
  // never round-trips through app state, which matters because render()
  // rebuilds the whole #app subtree and would re-emit it every time.
  const keyField = `
    <div class="flex flex-col gap-2">
      <div class="text-xs font-medium text-ink-primary">Paste an API key</div>
      <div class="flex items-center gap-2">
        <input
          type="password"
          autocomplete="off"
          spellcheck="false"
          placeholder="${provider === "gemini" ? "AIza..." : "sk-ant-..."}"
          data-claude-key-input
          data-filter-key="claude-api-key"
          onkeydown="if (event.key === 'Enter') { event.preventDefault(); window.__app.saveClaudeApiKey(); }"
          class="min-w-0 flex-1 rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
        />
        <button type="button" onclick="window.__app.saveClaudeApiKey()" class="shrink-0 rounded-md bg-series-blue px-3 py-1.5 text-xs font-medium text-white">Save</button>
      </div>
      <div class="text-xs text-ink-muted">
        Stored in your macOS Keychain, not in the app. Create one at
        <span class="text-ink-secondary">${esc(meta?.note ?? "")}</span>.
      </div>
    </div>`;

  const status = signedIn
    ? `<div class="flex flex-col gap-2">
        <div class="text-sm text-status-good">Ready${auth?.source ? ` via ${esc(auth.source)}` : ""}.</div>
        ${auth?.detail ? `<div class="text-xs text-ink-secondary">${esc(auth.detail)}</div>` : ""}
        ${
          needsKey
            ? usingKeychainKey
              ? `<button type="button" onclick="window.__app.clearClaudeApiKey()" class="self-start rounded-md border border-gridline px-3 py-1.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary">Remove key</button>`
              : `<div class="text-xs text-ink-muted">Unset the environment variable to use a Keychain key instead.</div>`
            : ""
        }
      </div>`
    : needsKey
      ? `<div class="flex flex-col gap-3">
          ${keyField}
          ${auth?.detail ? `<div class="text-xs text-status-critical">${esc(auth.detail)}</div>` : ""}
        </div>`
      : // A provider that takes no key can only be un-ready while the probe is
        // still out — showing it the paste-a-key form would be asking for
        // something that does not exist.
        `<div class="flex flex-col gap-2">
          <div class="text-xs text-ink-secondary">Checking ${esc(meta?.label ?? "provider")}…</div>
          ${auth?.detail ? `<div class="text-xs text-status-critical">${esc(auth.detail)}</div>` : ""}
        </div>`;

  return `
    <div class="fixed inset-0 z-40 flex items-start justify-end bg-black/40 p-6" onclick="window.__app.toggleClaudePanel()">
      <div class="mt-12 flex w-full max-w-md flex-col rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="text-sm font-medium text-ink-primary">AI assistant</div>
          <button type="button" onclick="window.__app.toggleClaudePanel()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
        </div>
        <div class="flex flex-col gap-4 p-4">
          ${providerPicker}
          ${textSetting("Model", auth?.model ?? "", "provider default", "setAiModel", "ai-model")}
          ${
            // Only worth showing where you can actually point it somewhere
            // else; Claude's endpoint is fixed.
            provider === "ollama"
              ? textSetting("Server URL", auth?.base_url ?? "", "http://localhost:11434", "setAiBaseUrl", "ai-base-url")
              : ""
          }
          <div class="border-t border-gridline pt-3">${status}</div>
        </div>
      </div>
    </div>`;
}

/**
 * Inline Markdown — bold, emphasis and code spans.
 *
 * SAFETY: the text is escaped *first*, and the only tags in the result are the
 * ones added here. This renders model output, which can contain anything at
 * all including HTML, so letting any of it through unescaped would inject into
 * the app's own chrome. Escaping afterwards is not an option either — it would
 * destroy the tags this just added. `esc` leaves backticks and asterisks
 * alone, so the patterns below still match once it has run.
 */
/**
 * Which flavour of HTML the markdown renderers emit.
 *
 * `panel` styles with the app's Tailwind classes. `clipboard` emits
 * self-contained HTML for `text/html` on the clipboard, where those classes
 * mean nothing: it leans on semantic tags, which is what a paste target
 * actually honours — Teams keeps headings, lists, `strong` and `pre`, and
 * discards most CSS — plus modest inline styles for the targets that do keep
 * them, such as Outlook and Word.
 *
 * One parser with two emitters rather than a second renderer, so the copied
 * text cannot drift from what is on screen.
 */
type MarkdownTarget = "panel" | "clipboard";

/**
 * Stated on every clipboard block, because leaving it unset does not mean
 * "inherit the paste target's colour" — it means WebKit supplies whatever the
 * app's theme computed.
 *
 * WKWebView re-serialises the `text/html` flavour with computed styles folded
 * in. Copying from the app in dark mode put `color: rgb(255, 255, 255)` on 24
 * elements of one real diagnosis: every block that carried a `style`
 * attribute (`h2`, `h4`, `p`, `ol`, `ul`), with `li`, `code` and `strong`
 * inheriting it. Nothing in this file asked for that.
 *
 * It collides with `background:#f4f4f4` below, which is hard-coded light on
 * the sound assumption that paste targets are light: a pasted code span came
 * out white on light grey. Teams discards `color`, which is why it looked
 * right there and went unnoticed — Outlook and Word honour more of it, and
 * the Copy tooltip promises them both.
 *
 * So the foreground now agrees with the background this file already chose,
 * rather than being whatever the window happened to be showing.
 */
const CLIPBOARD_TEXT_COLOR = "color:#1a1a1a;";

const CLIPBOARD_CODE_STYLE =
  `font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#f4f4f4;${CLIPBOARD_TEXT_COLOR}`;

/**
 * Every clipboard block carries its own layout inline, rather than leaning on
 * the paste target's defaults.
 *
 * Not belt-and-braces: a rich editor usually applies its own reset to pasted
 * markup, and `list-style:none` on `ol`/`ul` is the most common one — which
 * silently strips the numbers off a numbered list of remediation steps and
 * leaves an unordered wall of sentences. Tailwind's own preflight does exactly
 * this, which is how it was caught: rendering the copied HTML inside the app
 * produced a diagnosis with no step numbers at all.
 */
const CLIPBOARD_LIST_STYLE = `margin:0 0 8px;padding-left:24px;${CLIPBOARD_TEXT_COLOR}`;
const CLIPBOARD_HEADING_STYLE = `font-weight:600;margin:12px 0 4px;${CLIPBOARD_TEXT_COLOR}`;

function renderInlineMarkdown(text: string, target: MarkdownTarget = "panel"): string {
  const codeOpen =
    target === "panel"
      ? '<code class="rounded bg-surface-3 px-1 py-0.5 text-[0.92em]">'
      : `<code style="${CLIPBOARD_CODE_STYLE}padding:1px 4px;border-radius:3px;">`;
  const strong = target === "panel" ? '<strong class="font-semibold text-ink-primary">$1</strong>' : "<strong>$1</strong>";

  // Code spans are lifted out before the emphasis passes and put back after.
  //
  // Running the code pass first does not protect them, though this used to
  // claim it did: the bold and italic regexes then scan the HTML that pass
  // generated, code span contents included. `a * b * c` in backticks came out
  // as `a <em> b </em> c` — the asterisks deleted from a command meant to be
  // copied and run — and `**-A**` inside backticks came out bolded.
  //
  // NUL is the placeholder delimiter because it cannot survive `esc` from any
  // real answer; stripping it first makes that guarantee hold rather than
  // assuming it. Emphasis may still span a placeholder, which is correct:
  // `*see `x` here*` should emphasise across the code span, and restoring
  // afterwards puts the span back inside the `<em>`.
  const spans: string[] = [];
  let out = esc(text)
    .replace(/\u0000/g, "")
    .replace(/`([^`\n]+)`/g, (_m, inner: string) => `\u0000${spans.push(inner) - 1}\u0000`);

  out = out.replace(/\*\*([^*\n]+)\*\*/g, strong);
  // Single asterisks, but not the leftovers of an unmatched bold marker.
  out = out.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");

  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `${codeOpen}${spans[Number(i)]}</code>`);
}

/**
 * A deliberately small Markdown renderer for the Claude panels.
 *
 * Small on purpose rather than a dependency: what a model actually emits here
 * is headings, bold, numbered and bulleted lists, code spans and fenced
 * blocks. That is a short list, it is stable, and the alternative is shipping
 * a parser several times larger than the need — the same reasoning `diffLines`
 * carries for not taking a diff dependency.
 *
 * It has to tolerate *partial* input: the answer streams in, so this runs
 * against a prefix of the text on every chunk. Blocks flush as they close and
 * an unterminated fence renders what has arrived, so a half-written answer
 * looks half-written rather than vanishing.
 */
function renderMarkdown(source: string, target: MarkdownTarget = "panel"): string {
  const panel = target === "panel";
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let paragraph: string[] = [];
  let items: string[] = [];
  let ordered = false;
  /**
   * The number the author gave the first item of the list being built.
   *
   * A code block or a paragraph between two numbered items closes the `<ol>`
   * and opens another, and a fresh `<ol>` counts from 1 — so a three-step
   * answer with a command under each step rendered as "1. 1. 1.". Carrying the
   * author's own number onto `start` restores the sequence without this
   * renderer having to track list nesting.
   *
   * Kept as the matched digits rather than a number: `\d+` accepts more than
   * a JS number represents, and round-tripping through `Number` would emit
   * something other than what the author wrote — 9007199254740993 comes back
   * one lower, and a long enough run of digits stringifies as `1e+24` or
   * `Infinity`, neither of which is a valid HTML integer. Passing the digits
   * through untouched cannot misrepresent them.
   */
  let listStart = "1";
  let code: string[] | null = null;

  // Wrapped, not scrolled. These blocks hold the evidence a diagnosis rests on
  // — a JSON log line, a kubectl command — and the panel is narrow, so a
  // horizontal scrollbar hides the end of exactly the line you opened this to
  // read. `break-words` rather than `break-all` so it breaks only where it has
  // to, which for an unbroken JSON line is the only option anyway.
  //
  // Safe to express as utilities here: `styles.css` scopes all of its
  // `white-space` rules to `table.data-table` cells, so nothing unlayered
  // outranks these. That is worth checking rather than assuming — an unlayered
  // rule in that file beats any Tailwind utility on the same property.
  const codeBlock = (body: string[]) =>
    panel
      ? `<pre class="mb-2 select-text overflow-auto whitespace-pre-wrap break-words rounded-md border border-gridline bg-surface-2 p-2 ${MONO_TEXT_CLASSES} last:mb-0">${esc(body.join("\n"))}</pre>`
      : `<pre style="${CLIPBOARD_CODE_STYLE}padding:8px;border-radius:4px;white-space:pre-wrap;word-break:break-word;">${esc(body.join("\n"))}</pre>`;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const open = panel ? '<p class="mb-2 last:mb-0">' : `<p style="margin:0 0 8px;${CLIPBOARD_TEXT_COLOR}">`;
    out.push(`${open}${renderInlineMarkdown(paragraph.join(" "), target)}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!items.length) return;
    const tag = ordered ? "ol" : "ul";
    const start = ordered && listStart !== "1" ? ` start="${esc(listStart)}"` : "";
    const attrs = panel
      ? ` class="mb-2 ml-5 space-y-1 ${ordered ? "list-decimal" : "list-disc"} last:mb-0"`
      : ` style="list-style:${ordered ? "decimal" : "disc"};${CLIPBOARD_LIST_STYLE}"`;
    out.push(`<${tag}${start}${attrs}>${items.join("")}</${tag}>`);
    items = [];
    listStart = "1";
  };
  const flush = () => {
    flushParagraph();
    flushList();
  };

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (code === null) {
        flush();
        code = [];
      } else {
        out.push(codeBlock(code));
        code = null;
      }
      continue;
    }
    if (code) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      // One level below the panel's own title, which is the heading this
      // content sits under, and clamped to the deepest level ARIA defines.
      const level = Math.min(heading[1].length + 1, 6);
      // A real <h*> for the clipboard: `role="heading"` is an accessibility
      // annotation, not a tag a paste target recognises, so Teams would render
      // it as an ordinary line.
      out.push(
        panel
          ? `<div role="heading" aria-level="${level}" class="mb-1 mt-3 font-semibold ${heading[1].length <= 2 ? "text-sm" : "text-xs"} text-ink-primary first:mt-0">${renderInlineMarkdown(heading[2])}</div>`
          : `<h${level} style="${CLIPBOARD_HEADING_STYLE}font-size:${heading[1].length <= 2 ? "1.15em" : "1em"};">${renderInlineMarkdown(heading[2], target)}</h${level}>`,
      );
      continue;
    }

    const numbered = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (numbered || bullet) {
      flushParagraph();
      const isOrdered = numbered !== null;
      // Switching marker style closes the previous list rather than mixing
      // bullets and numbers under one marker.
      if (items.length && isOrdered !== ordered) flushList();
      ordered = isOrdered;
      // Only the first item of a run sets the start: the rest are counted by
      // the browser, so an author numbering every item "1." still renders
      // 1, 2, 3 within one unbroken list, as markdown specifies.
      if (!items.length && numbered) listStart = numbered[1];
      items.push(`<li>${renderInlineMarkdown(numbered ? numbered[2] : bullet![1], target)}</li>`);
      continue;
    }

    flushList();
    paragraph.push(line.trim());
  }

  // A fence still open means the stream stopped inside it. Show the partial
  // block; dropping it would make text vanish as it arrived.
  if (code) out.push(codeBlock(code));
  flush();
  return out.join("");
}

function renderClaudeDiagnosePanel(): string {
  const d = state.claudeDiagnose;
  if (!d) return "";

  const review = d.payload
    ? `
      <div class="flex flex-col gap-2 rounded-md border border-gridline bg-surface-2 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs font-medium text-ink-primary">What will be sent</div>
          <button type="button" onclick="window.__app.toggleDiagnosePayload()" class="text-xs text-ink-secondary hover:text-ink-primary hover:underline">
            ${d.showPayload ? "Hide" : "Review"}
          </button>
        </div>
        <div class="flex flex-col gap-1 text-xs text-ink-muted">
          <div>${
            d.kind === "Pod"
              ? "Status, events, manifest and the recent logs of this container."
              : d.kind === "Application"
                ? "Sync and health status, where it syncs from, its events and manifest, and the drift between what was last applied and what is live."
                : d.kind === "Node"
                  ? "Capacity and kubelet details, every condition the cluster reports on it, its taints and events, the pods it is holding, and its manifest without the image cache."
                  : d.kind === "Release"
                  ? "Chart and status, the user-supplied values, a list of the resources it renders, and the revision history with Helm's description of each failure."
                  : d.kind === "Namespace"
                  ? "Its phase, finalizers and conditions, its ResourceQuotas with what each has used, its LimitRanges, its recent Warning events, and its manifest; while it is terminating, what is still in it — every namespaced kind listed, with the objects holding finalizers — and the APIServices that are not available."
                  : d.kind === "ScaledObject" || d.kind === "ScaledJob"
                  ? "Settings, conditions and triggers, where each credential comes from (checked by key name, never value), the KEDA operator's log lines about it, its events, the HPA it generated or the Jobs it ran, KEDA's own health, and its manifest."
                  : d.kind === "PersistentVolumeClaim"
                  ? "Phase, size and conditions, its storage class or why it has none, the volume bound to it and its CSI driver, the pods that mount it and the events of those not ready, its volume attachments, how full it is, the events of the claim and volume, and its manifest."
                  : d.kind === "PodDisruptionBudget"
                  ? "Its budget, counts, eviction policy and conditions, the pods it covers with their readiness and nodes, the controllers behind them and the replicas each asks for, any other budget over the same pods, its events, and its manifest."
                  : d.kind === "Ingress"
                  ? "Its routes, TLS and address, whether its class exists and its controller is up, the controller's log lines about it, each backend Service with its port and ready endpoints, each TLS Secret (checked by key name and the certificate's public fields, never the key), cert-manager's view of them, other Ingresses on its hosts, its events, and its manifest."
                  : d.kind === "Gateway"
                  ? "Its conditions, listeners and addresses, its GatewayClass, each listener's certificate (checked by key name and the certificate's public fields, never the key) and any ReferenceGrant it needs, the proxies and Service its controller created for it, the routes attached to it, the controller's log lines about it, its events, and its manifest."
                  : isRouteKind(d.kind)
                  ? "Its hostnames and rules, each parent's verdict on it with every listener of its Gateways checked against it, each backend Service with its port and ready endpoints and any ReferenceGrant it needs, other routes on the same listener claiming an overlapping hostname and the same match, the controller's log lines about it, its events, and its manifest."
                  : d.kind === "Service"
                  ? "Its spec and endpoints, the pods its selector matches with their readiness and probes — or, when it matches none, the pods and workloads that nearly match — whether its target ports exist on them, the events of an unready pod, the Ingresses routing to it, its events, and its manifest."
                  : d.kind === "HorizontalPodAutoscaler"
                  ? "Replica bounds, conditions, each metric against its target, behavior and events, the object it scales and any other HPA on it, the requests and usage of every container in its pods, whether its metrics APIs are available, and its manifest."
                  : d.kind === "NodePool"
                  ? "Policy, limits and conditions, every NodeClaim with the state of its node, the events on them, the pods Karpenter could not place on this pool and why, its node class, and its manifest."
                  : d.kind === "ExternalSecret"
                  ? "Its store, target, policies, refresh and conditions, what it maps from the provider, its store with how it signs in and whether it is ready, the Secrets and ServiceAccount the store signs in with (checked by key name, never value), the target Secret's type, key names and owner (never its values), ESO's controller and its log lines about it, its events, and its manifest."
                  : isWebhookKind(d.kind)
                  ? "Each webhook's target, failurePolicy, timeout, rules, selectors and caBundle (its certificates' count and expiry), and whether it is called for its own pods or kube-system's; each Service it calls with its port, ready endpoints, the pods behind it and their readiness, the events of those not ready and error lines from their logs; the cert-manager Certificate its caBundle is injected from; Warning events anywhere that name its webhooks; and its manifest with caBundles summarised."
                  : d.kind === "Cluster"
                  ? "What is failing across the cluster, read from the lists its tabs show: nodes not Ready, cordoned, reporting a fault or near full, and the kubelet versions; failing pods grouped by what they fail with, and pods restarting often; workloads short of replicas; the last hour's Warning events grouped by reason, with how many objects each hit and how long it has been going on; APIServices not available; admission webhooks failing the checks made on them; PodDisruptionBudgets allowing no disruption, with whether an unready pod can still be evicted; ResourceQuotas nearly used up; namespaces stuck terminating; volume claims not bound; and NodePools not ready. Objects are named, a few per group, but nothing is read from inside them — each has its own Diagnose for that."
                  : d.kind === "PersistentVolume"
                  ? "Its phase and how long it has been in it, size, access modes, reclaim policy, source and node affinity; the claim it is bound to and whether that claim still exists and names it back; its StorageClass and CSI driver; how many nodes can use it; its VolumeAttachments; the pods that mount its claim; its events; and its manifest."
                  : d.kind === "ConfigMap" || d.kind === "Secret"
                  ? "Its key names and sizes (never a value), whether it is immutable, the last recorded write to its contents (they changed at or before then) and what writes it, a TLS certificate's public fields; who uses it and how — env vars, envFrom, volume mounts and subPath — the keys they ask for that are not there, and the pods with a container that reads it only at start and began before that write; for a Secret, the volumes that read it as their credentials and the PersistentVolumes, StorageClasses, Ingresses, Gateway listeners and ServiceAccounts that name it; the Warning events of failing consumer pods, its events, and its manifest with values replaced by sizes."
                  : d.kind === "ServiceAccount"
                  ? "The Azure identity it names and the federated credential that identity needs for this cluster, the pods that run as it with whether each got its Workload Identity token, the workloads whose pod template runs as it, the Workload Identity webhook, excerpts of its pods' log lines about signing in to Azure or RBAC refusals, the roles bound to it, its image pull secrets (by type, never value), the Warning events of its pods that are not ready, its events, and its manifest."
                  : d.kind === "SecretStore" || d.kind === "ClusterSecretStore"
                  ? "Its provider, how it signs in and whether it is ready (and for a ClusterSecretStore, which namespaces it admits), the Secrets and ServiceAccount it signs in with (checked by key name, never value), the ExternalSecrets that use it with the failing ones grouped by error, ESO's controller and its log lines about it, its events, and its manifest with literal values masked."
                  : d.kind === "CronJob"
                  ? "Its schedule, policies and recent runs, its newest failed run (or newest run) with its limits, status and conditions, that run's attempts with each container's exit code and node, the events of the CronJob, the run and its worst attempt, that attempt's logs (and its previous instance's when it restarted), and its manifest."
                  : d.kind === "Job"
                  ? "Its limits, status and conditions, its CronJob if it has one, its attempts with each container's exit code and node, the events of the Job and its worst attempt, that attempt's logs (and its previous instance's when it restarted), and its manifest."
                  : d.kind === "StatefulSet"
                  ? "Status, revisions and update strategy, each ordinal's pod with its revision and the state of the node under one that is stuck, each ordinal's volume claim against its template, the governing Service, the PodDisruptionBudgets over its pods, its events and manifest, a table of its pods, and the events and recent logs of its least healthy pod."
                  : d.kind === "Deployment"
                  ? "Status, strategy and conditions, its ReplicaSets newest first with the pods each holds and the events of the newest, the HPAs that target it, the PodDisruptionBudgets over its pods, its events and manifest, a table of its pods, and the events and recent logs of its least healthy pod."
                  : d.kind === "DaemonSet"
                  ? "Status, latest revision and update strategy, which nodes should run its pod and why the others are left out, the nodes missing one, its pods that are not ready with their node and revision, its events and manifest, a table of its pods, and the events and recent logs of its least healthy pod."
                  : "Status, events and manifest, a table of every pod this controls, and the events and recent logs of its least healthy pod."
          }</div>
          <div class="${d.payload.redaction_summary.startsWith("Redacted") ? "text-status-warning" : ""}">${esc(d.payload.redaction_summary)}</div>
          ${d.payload.log_note ? `<div>Logs: ${esc(d.payload.log_note)}.</div>` : ""}
          <div>Roughly ${d.payload.approx_tokens.toLocaleString()} tokens.</div>
        </div>
        ${
          d.showPayload
            ? `<pre data-scroll-id="claude-diagnose-payload" class="max-h-64 select-text overflow-auto whitespace-pre-wrap rounded border border-gridline bg-surface-1 p-2 text-xs text-ink-secondary">${esc(d.payload.prompt)}</pre>`
            : ""
        }
      </div>`
    : d.error
      ? ""
      : `<div class="text-sm text-ink-muted">Gathering status, events, manifest and logs…</div>`;

  const action = d.payload && !d.sent
    ? `
      <div class="flex items-center gap-2">
        <button type="button" onclick="window.__app.confirmDiagnose()" class="rounded-md bg-series-blue px-3 py-1.5 text-xs font-medium text-white">Send to Claude</button>
        <button type="button" onclick="window.__app.closeClaudeDiagnose()" class="rounded-md border border-gridline px-3 py-1.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary">Cancel</button>
      </div>`
    : "";

  // The error does not replace the answer when tokens arrived before it. A
  // provider that streams half a diagnosis and then fails has still produced
  // the half — often the root cause, since that comes first — and discarding
  // it along with the Copy button loses work the user already paid for and
  // cannot get back without re-running.
  const answer = d.error && !d.answer
    ? `<div class="text-sm text-status-critical">${esc(d.error)}</div>`
    : d.sent
      ? `<div class="border-t border-gridline pt-3">
          ${d.error ? `<div class="mb-2 text-sm text-status-critical">${esc(d.error)}</div>` : ""}
          <div class="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-ink-secondary">
            <div class="flex items-center gap-2">
              Diagnosis ${d.streaming ? '<span class="text-ink-muted">streaming…</span>' : ""}${
                d.error ? '<span class="text-status-warning">incomplete</span>' : ""
              }
            </div>
            ${
              d.answer
                ? `<button
                    type="button"
                    title="Copy the diagnosis — pastes with formatting into Teams, Outlook or a ticket"
                    onclick="window.__app.copyDiagnosis()"
                    class="rounded px-2 py-1 text-xs font-normal text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
                  >Copy</button>`
                : ""
            }
          </div>
          ${
            d.answer
              ? `<div class="text-sm leading-relaxed text-ink-secondary">${renderMarkdown(d.answer)}</div>`
              : `<div class="text-sm text-ink-muted">Thinking…</div>`
          }
        </div>`
      : "";

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeClaudeDiagnose()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">Diagnose ${esc(d.name)}</div>
            <div class="truncate text-xs text-ink-muted">${[d.ctx, d.namespace, d.kind === "Pod" ? d.container : d.kind]
              .filter(Boolean)
              .map(esc)
              .join(" · ")}</div>
          </div>
          <button type="button" onclick="window.__app.closeClaudeDiagnose()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
        </div>
        <div class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4" data-detail-body data-scroll-id="claude-diagnose">
          ${review}
          ${action}
          ${answer}
        </div>
      </div>
    </div>`;
}

/**
 * A top-bar button that opens one of the palettes, drawn like the search box
 * it opens.
 *
 * The name is set outright with aria-label: once the container query hides the
 * label, the text left inside is just the shortcut, and `title` does not
 * override text content — a screen reader would announce "⌘S" and nothing
 * about what it does.
 */
function paletteButton(label: string, what: string, key: string, onclick: string): string {
  return `
    <button
      type="button"
      onclick="${onclick}"
      title="${esc(what)} (${withMod(key)})"
      aria-label="${esc(what)}"
      aria-keyshortcuts="${IS_MAC ? "Meta" : "Control"}+${key}"
      class="flex shrink-0 items-center gap-1.5 rounded-md border border-gridline bg-surface-2 px-2.5 py-1 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
    >
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="16.5" y1="16.5" x2="21" y2="21"/></svg>
      <span class="@max-[66rem]:hidden">${esc(label)}</span>
      <span class="text-ink-muted">${withMod(key)}</span>
    </button>`;
}

function renderTopbar(): string {
  const refreshOptions = [
    [0, "Off"],
    [15, "15s"],
    [30, "30s"],
    [60, "60s"],
    [300, "5m"],
  ] as const;

  const ctxs = selectedContextsList();
  const title =
    ctxs.length === 0 ? "Select a cluster" : ctxs.length === 1 ? ctxs[0] : `${ctxs.length} clusters selected`;

  // The two "Go to" buttons drop their labels below the width at which the
  // whole bar fits on one line, keeping the icon and the shortcut. A container
  // query, in rem, so that point moves with the UI scale and not with the
  // window alone.
  return `
    <header class="@container flex items-center justify-between border-b border-gridline bg-surface-1 px-5 py-3">
      <div class="flex items-center gap-3">
        <div class="text-sm font-medium text-ink-primary" title="${esc(ctxs.join(", "))}">${esc(title)}</div>
        ${paletteButton("Go to cluster…", "Go to a cluster", "S", "window.__app.openClusterPalette()")}
        ${paletteButton("Go to tab…", "Go to a tab", "K", "window.__app.openTabPalette()")}
      </div>
      <div class="flex items-center gap-3 text-xs text-ink-muted">
        <span class="tabular" title="${esc(state.lastUpdated ? timeTitle("Updated", state.lastUpdated.toISOString()) : "")}">${state.lastUpdated ? `Updated ${relativeTime(state.lastUpdated.toISOString())}` : ""}</span>
        <select
          class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
          onchange="window.__app.setAutoRefresh(Number(this.value))"
        >
          ${refreshOptions
            .map(
              ([v, label]) =>
                `<option value="${v}" ${state.autoRefreshSeconds === v ? "selected" : ""}>Auto-refresh: ${label}</option>`,
            )
            .join("")}
        </select>
        <button
          onclick="window.__app.manualRefresh()"
          class="rounded-md border border-gridline bg-surface-2 px-3 py-1 text-xs font-medium text-ink-primary hover:bg-surface-3"
        >
          Refresh now
        </button>
        ${writeModeToggle()}
        ${claudeAuthButton()}
        ${uiScaleButton()}
        ${themeToggleButton()}
      </div>
    </header>`;
}

/**
 * The tab bar: a row of groups, then the active group's tabs. Each row
 * still scrolls sideways rather than wrapping should a narrow window need
 * it, and `render` brings the active tab into view when it changes — see
 * `lastRenderedActiveTab`.
 *
 * A group's badge adds up its tabs' problem counts, so something wrong in a
 * tab that isn't showing is still visible from the top row.
 */
function renderTabs(): string {
  const activeGroup = tabGroupOf(state.activeTab);
  const badge = (count: number, partial: boolean, critical: boolean, title: string) =>
    count > 0
      ? `<span title="${esc(title)}" class="rounded px-1 text-xs tabular ${critical ? "bg-status-critical/15 text-status-critical" : "bg-status-warning/15 text-status-warning"}">${count}${partial ? "+" : ""}</span>`
      : "";
  const groupButtons = TAB_GROUPS.map((g, i) => {
    const problems = g.tabs.map((t) => ({ t, p: tabProblemCount(t.id) })).filter((x) => x.p && x.p.count > 0);
    const count = problems.reduce((n, x) => n + x.p!.count, 0);
    const title = problems.map((x) => `${x.t.label}: ${x.p!.count}${x.p!.loaded < x.p!.total ? "+" : ""} ${x.p!.label}`).join("\n");
    const active = g.id === activeGroup.id;
    return `
        <button
          type="button"
          onclick="window.__app.selectTabGroup(${jsArg(g.id)})"
          title="${esc(i < 9 ? `${g.label} (${withMod(String(i + 1))})` : g.label)}"
          ${active ? 'data-tab-group-active aria-current="true"' : ""}
          class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2.5 py-1 text-sm font-medium transition-colors ${
            active ? "bg-surface-3 text-ink-primary" : "text-ink-muted hover:bg-surface-2 hover:text-ink-secondary"
          }"
        >${esc(g.label)}${badge(
          count,
          problems.some((x) => x.p!.loaded < x.p!.total),
          problems.some((x) => x.p!.tone === "critical"),
          title,
        )}</button>`;
  }).join("");
  // A group of one — Overview — has no second row to choose from.
  const tabButtons =
    activeGroup.tabs.length > 1
      ? activeGroup.tabs
          .map((t) => {
            const p = tabProblemCount(t.id);
            const active = state.activeTab === t.id;
            return `
        <button
          type="button"
          onclick="window.__app.selectTab(${jsArg(t.id)})"
          ${active ? 'data-tab-active aria-current="page"' : ""}
          class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
            active ? "border-series-blue text-ink-primary" : "border-transparent text-ink-muted hover:text-ink-secondary"
          }"
        >${esc(t.label)}${p ? badge(p.count, p.loaded < p.total, p.tone === "critical", `${p.count}${p.loaded < p.total ? "+" : ""} ${p.label}`) : ""}</button>`;
          })
          .join("")
      : `<span data-tab-active class="sr-only">${esc(activeGroup.tabs[0].label)}</span>`;
  return `
    <nav aria-label="Tab groups" data-scroll-id="tab-groups" class="tab-bar flex gap-1 overflow-x-auto border-b border-gridline bg-surface-1 px-4 py-1.5">${groupButtons}</nav>
    ${
      activeGroup.tabs.length > 1
        ? `<nav aria-label="${esc(activeGroup.label)} tabs" data-scroll-id="tab-bar" class="tab-bar flex gap-1 overflow-x-auto border-b border-gridline bg-surface-1 px-5">${tabButtons}</nav>`
        : tabButtons
    }`;
}

function renderEmptyState(): string {
  if (state.clusters.length > 0) {
    return `
      <div class="flex h-full flex-col items-center justify-center gap-2 text-center text-ink-muted">
        <div class="text-sm">No clusters selected.</div>
        <div class="max-w-md text-xs">Check one or more clusters in the sidebar to see their data.</div>
      </div>`;
  }
  return `
    <div class="flex h-full flex-col items-center justify-center gap-2 text-center text-ink-muted">
      <div class="text-sm">No AKS clusters found in your kubeconfig.</div>
      <div class="max-w-md text-xs">
        Run <code class="rounded bg-surface-2 px-1 py-0.5">az login --use-device-code</code> and
        <code class="rounded bg-surface-2 px-1 py-0.5">az aks get-credentials --resource-group &lt;rg&gt; --name &lt;cluster&gt;</code>
        for each cluster, then reopen this app. See README.md for details.
      </div>
    </div>`;
}

/**
 * A single cluster's fetch is one opaque Tauri round-trip with no
 * sub-progress to report, so its bar is indeterminate (a sliding highlight)
 * rather than a fake animated fill. Multiple clusters fetch concurrently, so
 * that case gets a real percentage — "done" reflects clusters whose fetch
 * has actually settled, not elapsed time — plus the names of any stragglers
 * once the list is short enough to be useful rather than overwhelming.
 */
function renderLoadingState(): string {
  const progress = state.tabLoadProgress;
  const elapsedSec = state.tabLoadStartedAt ? Math.max(0, Math.floor((Date.now() - state.tabLoadStartedAt) / 1000)) : 0;
  const total = progress?.total ?? 1;
  const multi = total > 1;
  const done = progress ? total - progress.pending.size : 0;
  const pct = multi ? Math.round((done / total) * 100) : 0;

  const label = multi ? `Loading ${total} clusters… (${done}/${total})` : "Loading…";
  const pending = progress && multi && progress.pending.size > 0 && progress.pending.size <= 4
    ? `<div class="mt-1.5 truncate text-xs text-ink-muted">Waiting on: ${Array.from(progress.pending).map(esc).join(", ")}</div>`
    : "";

  return `
    <div class="flex flex-col gap-2 py-10">
      <div class="flex items-center justify-between text-sm text-ink-secondary">
        <span>${esc(label)}</span>
        <span class="tabular text-xs text-ink-muted">${elapsedSec}s</span>
      </div>
      <div class="relative h-1.5 w-full overflow-hidden rounded-full bg-surface-3">
        ${
          multi
            ? `<div class="h-full rounded-full bg-series-blue transition-all duration-300" style="width: ${pct}%"></div>`
            : `<div class="progress-indeterminate"></div>`
        }
      </div>
      ${pending}
    </div>`;
}

function renderTabContent(): string {
  const errorBanner = state.tabError
    ? `<div class="mb-4 whitespace-pre-line rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(state.tabError)}</div>`
    : "";
  if (state.tabLoading && !hasAnyDataForTab()) {
    return renderLoadingState();
  }
  if (state.tabError && !hasAnyDataForTab()) {
    return errorBanner;
  }
  return errorBanner + renderTabContentBody();
}

function renderTabContentBody(): string {
  switch (state.activeTab) {
    case "overview":
      return renderOverview();
    case "nodes":
      return renderNodes();
    case "workloads":
      return renderWorkloads();
    case "pods":
      return renderPods();
    case "resources":
      return renderResources();
    case "metrics":
      return renderMetrics();
    case "events":
      return renderEvents();
    case "nap":
      return renderNap();
    case "hpa":
      return renderHpa();
    case "keda":
      return renderKeda();
    case "gitops":
      return renderGitOps();
    case "helm":
      return renderHelm();
    case "secrets":
      return renderSecrets();
    case "externalsecrets":
      return renderExternalSecrets();
    case "secretstores":
      return renderSecretStores();
    case "serviceaccounts":
      return renderServiceAccounts();
    case "pdbs":
      return renderPdbs();
    case "webhooks":
      return renderWebhooks();
    case "jobs":
      return renderJobs();
    case "cronjobs":
      return renderCronJobs();
    case "namespaces":
      return renderNamespaces();
    case "services":
      return renderServices();
    case "ingresses":
      return renderIngresses();
    case "gateways":
      return renderGateways();
    case "routes":
      return renderRoutes();
    case "pvcs":
      return renderPvcs();
    case "pvs":
      return renderPvs();
    case "configmaps":
      return renderConfigMaps();
    case "cost":
      return renderCost();
  }
}

function hasAnyDataForTab(): boolean {
  return selectedContextsList().some((c) => tabHasDataForContext(state.activeTab, c));
}

function statTile(label: string, value: string, sub?: string, tone?: "good" | "warning" | "critical"): string {
  const toneClass = tone === "good" ? "text-status-good" : tone === "warning" ? "text-status-warning" : tone === "critical" ? "text-status-critical" : "text-ink-primary";
  return `
    <div class="rounded-lg border border-gridline bg-surface-1 p-4">
      <div class="text-xs text-ink-muted">${esc(label)}</div>
      <div class="mt-1 text-2xl font-semibold tabular ${toneClass}">${value}</div>
      ${sub ? `<div class="mt-0.5 text-xs text-ink-muted">${esc(sub)}</div>` : ""}
    </div>`;
}

function renderOverview(): string {
  const ctxs = selectedContextsList();

  if (ctxs.length === 1) {
    const ov = state.overviews.get(ctxs[0]);
    if (!ov) return `<div class="text-sm text-ink-muted">Loading…</div>`;
    // The cluster's own Diagnose, marked so Cmd+D on this tab — which has no
    // table, so no row to focus — clicks it. See `diagnoseFromKeyboard`.
    // Offered when the Overview could not be read too: that is one failed
    // list (nodes, often a 403), and the triage reads each list on its own.
    const diagnose = `
      <div class="mb-3 flex items-center justify-end" data-overview-diagnose>
        ${claudeDiagnoseButton(`window.__app.diagnoseCluster(${jsArg(ctxs[0])})`, "cluster")}
      </div>`;
    if (!ov.reachable) {
      return `${diagnose}<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-4 text-sm text-status-critical">Cluster unreachable: ${esc(ov.error) || "unknown error"}</div>`;
    }
    return `
      ${diagnose}
      <div class="grid grid-cols-2 gap-4 lg:grid-cols-4">
        ${statTile("Kubernetes version", ov.kubernetes_version || "—")}
        ${statTile("Nodes ready", `${ov.nodes_ready}/${ov.node_count}`, undefined, ov.nodes_ready === ov.node_count ? "good" : "critical")}
        ${statTile("Namespaces", String(ov.namespace_count))}
        ${statTile("Pods running", `${ov.pods_running}/${ov.pod_count}`, ov.pods_not_ready > 0 ? `${ov.pods_not_ready} not ready` : undefined, ov.pods_not_ready === 0 ? "good" : "warning")}
        ${statTile("Warning events", String(ov.warning_event_count), undefined, ov.warning_event_count === 0 ? "good" : "warning")}
      </div>`;
  }

  type OverviewRow = { ctx: string; ov: ClusterOverview | undefined };
  const rows: OverviewRow[] = ctxs.map((ctx) => ({ ctx, ov: state.overviews.get(ctx) }));
  const keyOf = (r: OverviewRow) => r.ctx;
  const columns: ColumnDef<OverviewRow>[] = [
    { key: "cluster", label: "Cluster", value: (r) => r.ctx, filter: "enum" },
    { key: "version", label: "K8s version", value: (r) => r.ov?.kubernetes_version ?? "", filter: "enum" },
    {
      key: "nodes_ready",
      label: "Nodes ready",
      value: (r) => r.ov?.nodes_ready ?? -1,
      filter: "number",
      copyText: (r) => (r.ov ? `${r.ov.nodes_ready}/${r.ov.node_count}` : ""),
    },
    { key: "namespaces", label: "Namespaces", value: (r) => r.ov?.namespace_count ?? -1, filter: "number" },
    {
      key: "pods_running",
      label: "Pods running",
      value: (r) => r.ov?.pods_running ?? -1,
      filter: "number",
      copyText: (r) => (r.ov ? `${r.ov.pods_running}/${r.ov.pod_count}` : ""),
    },
    { key: "warning_events", label: "Warning events", value: (r) => r.ov?.warning_event_count ?? -1, filter: "number" },
  ];
  const filtered = applyFilters("overview", rows, columns);
  const sorted = sortRows("overview", filtered, columns, (r) => !!r.ov && (!r.ov.reachable || r.ov.nodes_ready !== r.ov.node_count));
  recordTableSnapshot("overview", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (!r.ov ? "checking" : !r.ov.reachable ? "unreachable" : r.ov.nodes_ready === r.ov.node_count ? "healthy" : "degraded"),
  });

  return `
    ${filterSummary("overview", rows.length, filtered.length)}
    ${selectionToolbar("overview")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:overview">
      <table class="data-table">
        ${renderColGroup("overview", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("overview", sorted, keyOf)}<th></th>${sortableHeaderRow("overview", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("overview", columns, rows)}</tr>
        </thead>
        <tbody>
          ${sorted
            .map(({ ctx, ov }) => {
              if (!ov) {
                return `<tr>${rowCheckboxCell("overview", ctx)}<td>${statusDot(false, true)}</td><td class="text-ink-primary">${esc(ctx)}</td><td colspan="5" class="text-ink-muted">checking…</td></tr>`;
              }
              if (!ov.reachable) {
                return `<tr${diagnoseAttrs({ what: "cluster", ctx, kind: "Cluster", namespace: "", name: ctx, container: "" })}>${rowCheckboxCell("overview", ctx)}<td>${statusDot(false)}</td><td class="text-ink-primary">${esc(ctx)}</td><td colspan="5" class="text-status-critical">unreachable: ${esc(ov.error) || "unknown error"}</td></tr>`;
              }
              return `
            <tr${diagnoseAttrs({ what: "cluster", ctx, kind: "Cluster", namespace: "", name: ctx, container: "" })}>
              ${rowCheckboxCell("overview", ctx)}
              <td>${statusDot(ov.nodes_ready === ov.node_count)}</td>
              <td class="text-ink-primary">${esc(ctx)}</td>
              <td>${esc(ov.kubernetes_version) || "—"}</td>
              <td class="tabular">${ov.nodes_ready}/${ov.node_count}</td>
              <td class="tabular">${ov.namespace_count}</td>
              <td class="tabular">${ov.pods_running}/${ov.pod_count}${ov.pods_not_ready > 0 ? ` <span class="text-status-warning">(${ov.pods_not_ready} not ready)</span>` : ""}</td>
              <td class="tabular ${ov.warning_event_count === 0 ? "" : "text-status-warning"}">${ov.warning_event_count}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderNodes(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type NodeRow = { ctx: string; n: NodeInfo };
  const allRows: NodeRow[] = ctxs.flatMap((ctx) => (state.nodes.get(ctx) || []).map((n) => ({ ctx, n })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No nodes found.</div>`;
  const rows = state.unhealthyOnly.nodes ? allRows.filter((r) => !r.n.ready) : allRows;
  const keyOf = (r: NodeRow) => `${r.ctx}:${r.n.name}`;

  const columns: ColumnDef<NodeRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: NodeRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "name", label: "Name", value: (r) => r.n.name, filter: "string" },
    { key: "roles", label: "Roles", value: (r) => r.n.roles.join(", "), filter: "string" },
    {
      key: "cpu",
      label: "CPU (used/alloc)",
      value: (r) => r.n.cpu_usage_millicores ?? -1,
      filter: "number",
      copyText: (r) => `${formatMillicores(r.n.cpu_usage_millicores)} / ${r.n.cpu_allocatable}`,
    },
    {
      key: "memory",
      label: "Memory (used/alloc)",
      value: (r) => r.n.memory_usage_ki ?? -1,
      filter: "number",
      copyText: (r) => `${formatKi(r.n.memory_usage_ki)} / ${formatKi(r.n.memory_allocatable_ki)}`,
    },
    { key: "zone", label: "Zone", value: (r) => r.n.zone ?? "", filter: "enum" },
    { key: "instance_type", label: "Instance type", value: (r) => r.n.instance_type ?? "", filter: "enum" },
    { key: "node_pool", label: "Node Pool", value: (r) => r.n.node_pool ?? "", filter: "enum" },
    { key: "kubelet", label: "Kubelet", value: (r) => r.n.kubelet_version, filter: "enum" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.n.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.n.age_days, r.n.age_seconds),
      sortValue: (r) => r.n.age_seconds,
    },
  ];
  const filtered = applyFilters("nodes", rows, columns);
  const sorted = sortRows("nodes", filtered, columns, (r) => !r.n.ready);
  recordTableSnapshot("nodes", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (r.n.ready ? "Ready" : "Not ready"),
  });
  const paged = pageSlice("nodes", sorted);

  return `
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.nodes ? `${rows.length} of ${allRows.length} unhealthy` : ""}</div>
      ${unhealthyOnlyToggle("nodes")}
    </div>
    ${filterSummary("nodes", rows.length, filtered.length)}
    ${selectionToolbar("nodes")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:nodes">
      <table class="data-table">
        ${renderColGroup("nodes", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("nodes", sorted, keyOf)}<th></th>${sortableHeaderRow("nodes", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("nodes", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map(
              (row) => {
                const { ctx, n } = row;
                return `
            <tr data-diagnose-what="node" data-diagnose-ctx="${esc(ctx)}" data-diagnose-name="${esc(n.name)}">
              ${rowCheckboxCell("nodes", keyOf(row))}
              <td title="${esc(nodeConcern(n) ?? "")}">${statusDot(n.ready)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter nodes by this cluster" onclick="window.__app.setEnumFilter('nodes','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td>
                <span class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    title="View node details (YAML, Events, Graph)"
                    data-row-open onclick="window.__app.openNodeDetail(${jsArg(ctx)},${jsArg(n.name)})"
                    class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                  </button>
                  <button
                    type="button"
                    title="View pods on this node"
                    data-row-name onclick="window.__app.viewPodsForNode(${jsArg(ctx)},${jsArg(n.name)})"
                    class="text-ink-primary hover:text-series-blue hover:underline"
                  >${esc(n.name)}</button>${n.unschedulable ? ' <span class="text-status-warning">(cordoned)</span>' : ""}
                </span>
              </td>
              <td>${n.roles.map(esc).join(", ")}</td>
              <td class="tabular">${formatMillicores(n.cpu_usage_millicores)} / ${esc(n.cpu_allocatable)}</td>
              <td class="tabular">${formatKi(n.memory_usage_ki)} / ${formatKi(n.memory_allocatable_ki)}</td>
              <td>${esc(n.zone) || "—"}</td>
              <td>
                ${
                  n.instance_type
                    ? `<button
                        type="button"
                        title="Filter nodes by this instance type"
                        onclick="window.__app.setEnumFilter('nodes','instance_type',[${jsArg(n.instance_type)}])"
                        class="hover:text-series-blue hover:underline"
                      >${esc(n.instance_type)}</button>`
                    : "—"
                }
              </td>
              <td>
                ${
                  n.node_pool
                    ? `<button
                        type="button"
                        title="Filter nodes by this node pool"
                        onclick="window.__app.setEnumFilter('nodes','node_pool',[${jsArg(n.node_pool)}])"
                        class="hover:text-series-blue hover:underline"
                      >${esc(n.node_pool)}</button>`
                    : "—"
                }
              </td>
              <td>${esc(n.kubelet_version)}</td>
              <td class="tabular" title="${esc(timeTitle("Created", n.created_at))}">${formatAgeDetailed(n.age_days, n.age_seconds)}</td>
            </tr>`;
              },
            )
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching nodes.</div>' : ""}
    </div>
    ${renderPagination("nodes", sorted.length)}`;
}

function renderWorkloads(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type WorkloadRow = { ctx: string; w: WorkloadInfo };
  const allRows: WorkloadRow[] = ctxs.flatMap((ctx) => (state.workloads.get(ctx) || []).map((w) => ({ ctx, w })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No workloads found.</div>`;
  const rows = state.unhealthyOnly.workloads ? allRows.filter((r) => !r.w.healthy) : allRows;
  const keyOf = (r: WorkloadRow) => `${r.ctx}:${r.w.namespace}:${r.w.kind}:${r.w.name}`;

  // The status dot and the unhealthy-only filter key off `healthy`, not
  // `failure_message`; the message is only the dot's tooltip.
  //
  // A workload's `healthy` is `desired == ready` and is computed for every
  // kind, whereas `failure_message` comes from `status.conditions` — and
  // measured against a real fleet, 0 of 30 StatefulSets and DaemonSets carry
  // any conditions at all. Keying on the message would hide failures on two
  // of the three kinds entirely.
  const columns: ColumnDef<WorkloadRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: WorkloadRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "kind", label: "Kind", value: (r) => r.w.kind, filter: "enum" },
    { key: "namespace", label: "Namespace", value: (r) => r.w.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.w.name, filter: "string" },
    { key: "version", label: "Version", value: (r) => r.w.version, filter: "string" },
    {
      key: "image",
      label: "Image",
      value: (r) => r.w.images.join(", "),
      filter: "string",
      copyText: (r) => r.w.images.join(", "),
    },
    { key: "desired", label: "Desired", value: (r) => r.w.desired, filter: "number" },
    { key: "ready", label: "Ready", value: (r) => r.w.ready, filter: "number" },
    { key: "updated", label: "Updated", value: (r) => r.w.updated, filter: "number" },
    { key: "available", label: "Available", value: (r) => r.w.available, filter: "number" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.w.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.w.age_days, r.w.age_seconds),
      sortValue: (r) => r.w.age_seconds,
    },
  ];
  const filtered = applyFilters("workloads", rows, columns);
  const sorted = sortRows("workloads", filtered, columns, (r) => !r.w.healthy);
  recordTableSnapshot("workloads", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (r.w.healthy ? "Healthy" : "Unhealthy"),
  });
  const paged = pageSlice("workloads", sorted);

  return `
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.workloads ? `${rows.length} of ${allRows.length} unhealthy` : ""}</div>
      ${unhealthyOnlyToggle("workloads")}
    </div>
    ${filterSummary("workloads", rows.length, filtered.length)}
    ${selectionToolbar("workloads")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:workloads">
      <table class="data-table">
        ${renderColGroup("workloads", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("workloads", sorted, keyOf)}<th></th>${sortableHeaderRow("workloads", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("workloads", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map(
              (row) => {
                const { ctx, w } = row;
                return `
            <tr data-diagnose-what="workload" data-diagnose-ctx="${esc(ctx)}" data-diagnose-kind="${esc(w.kind)}" data-diagnose-ns="${esc(w.namespace)}" data-diagnose-name="${esc(w.name)}">
              ${rowCheckboxCell("workloads", keyOf(row))}
              <td title="${esc(w.failure_message ?? (w.healthy ? "" : "Not ready"))}">${statusDot(w.healthy)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter workloads by this cluster" onclick="window.__app.setEnumFilter('workloads','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter workloads by this kind" onclick="window.__app.setEnumFilter('workloads','kind',[${jsArg(w.kind)}])" class="hover:text-series-blue hover:underline">${esc(w.kind)}</button></td>
              <td><button type="button" title="Filter workloads by this namespace" onclick="window.__app.setEnumFilter('workloads','namespace',[${jsArg(w.namespace)}])" class="hover:text-series-blue hover:underline">${esc(w.namespace)}</button></td>
              <td>
                <span class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    title="View workload details (YAML, Events)"
                    data-row-open onclick="window.__app.openWorkloadDetail(${jsArg(ctx)},${jsArg(w.kind)},${jsArg(w.namespace)},${jsArg(w.name)})"
                    class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                  </button>
                  <button
                    type="button"
                    title="View pods for this workload"
                    data-row-name onclick="window.__app.viewPodsForWorkload(${jsArg(ctx)},${jsArg(w.kind)},${jsArg(w.namespace)},${jsArg(w.name)})"
                    class="text-ink-primary hover:text-series-blue hover:underline"
                  >${esc(w.name)}</button>
                </span>
              </td>
              <td class="tabular" title="${esc(
                w.version
                  ? `${w.version_from_label ? "From the app.kubernetes.io/version label" : "Derived from the image tag"}${
                      w.chart ? ` · Helm chart ${w.chart}` : ""
                    }`
                  : "No version label and no image tag",
              )}">${esc(w.version) || "—"}${
                w.version && !w.version_from_label
                  ? ' <span class="text-ink-muted" title="Derived from the image tag, not a version label">~</span>'
                  : ""
              }</td>
              <td class="max-w-xs truncate" title="${esc(w.images.join(", "))}">${
                w.images.length > 0 ? esc(w.images.map(shortImageRef).join(", ")) : "—"
              }</td>
              <td class="tabular">${w.desired}</td>
              <td class="tabular">${w.ready}</td>
              <td class="tabular">${w.updated}</td>
              <td class="tabular">${w.available}</td>
              <td class="tabular" title="${esc(timeTitle("Created", w.created_at))}">${formatAgeDetailed(w.age_days, w.age_seconds)}</td>
            </tr>`;
              },
            )
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching workloads.</div>' : ""}
    </div>
    ${renderPagination("workloads", sorted.length)}`;
}

/**
 * Drops the registry/org prefix from an image reference so the part that
 * actually varies between revisions — name and tag — is what's visible in a
 * narrow column. The full reference stays in the cell's tooltip.
 */
function shortImageRef(image: string): string {
  const lastSlash = image.lastIndexOf("/");
  return lastSlash === -1 ? image : image.slice(lastSlash + 1);
}

/** `"Deployment/foo"`, or "" for a pod with no resolved controller (e.g. a bare Pod). */
function ownerLabel(p: PodInfo): string {
  return p.owner_kind && p.owner_name ? `${p.owner_kind}/${p.owner_name}` : "";
}

/**
 * Phase alone is not enough: a crashlooping pod sits in phase Running, so a
 * phase-only check painted it green and hid it from the unhealthy-only
 * filter and the unhealthy-first sort. `failure_message` is the backend's
 * own verdict on the containers — a not-ready container whose state or last
 * state is a failure — and already excludes the two things that must not
 * count: the transient `ContainerCreating` / `PodInitializing` of a normal
 * rollout, and a clean exit such as a finished CronJob.
 *
 * Shared with the tab switcher's problem count, so the number it shows is
 * exactly what the Pods tab's unhealthy-only filter would list.
 */
function podIsHealthy(p: PodInfo): boolean {
  return (p.phase === "Running" || p.phase === "Succeeded") && !p.failure_message;
}

/** Shared with the tab switcher's problem count, for the same reason as `podIsHealthy`. */
function hpaIsHealthy(h: HpaInfo): boolean {
  return h.able_to_scale && h.scaling_active;
}

/**
 * Says so when the Pods table is showing only part of a cluster.
 *
 * A first load streams in page by page, 500 pods to a page, and the table
 * shows each page as it lands. Once there is any data the loading screen
 * gives way to the table, so nothing else marks the rows as partial: on a
 * slow connection the first page sat on screen as "1–16 of 500" for as long as
 * the second took, reading as a cluster of exactly 500 pods.
 */
function podsStillArrivingNote(ctxs: string[]): string {
  // Not `podsLoadedComplete`: overlapping attempts are normal here, and once
  // any one of them finishes the table holds the whole cluster, even while a
  // slower one is still streaming.
  const arriving = ctxs.filter(
    (ctx) => state.podsFirstLoadInFlight.has(ctx) && state.pods.has(ctx) && !state.podsLoadedComplete.has(ctx),
  );
  if (arriving.length === 0) return "";
  const startedAt = Math.min(...arriving.flatMap((ctx) => [...state.podsFirstLoadInFlight.get(ctx)!].map((a) => a.startedAt)));
  const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  const soFar = arriving.reduce((n, ctx) => n + (state.pods.get(ctx)?.length ?? 0), 0);
  const who = arriving.length === 1 ? esc(arriving[0]) : `${arriving.length} clusters`;
  return `<span class="text-status-warning" title="The first load streams in 500 pods at a time; the table fills in as each page arrives.">Still loading pods from ${who} — ${soFar} so far (${elapsed}s)</span>`;
}

function renderPods(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type PodRow = { ctx: string; p: PodInfo };
  const allRows: PodRow[] = ctxs.flatMap((ctx) => (state.pods.get(ctx) || []).map((p) => ({ ctx, p })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No pods found.</div>`;
  const podHealthy = (r: PodRow) => podIsHealthy(r.p);
  const rows = state.unhealthyOnly.pods ? allRows.filter((r) => !podHealthy(r)) : allRows;
  const keyOf = (r: PodRow) => `${r.ctx}:${r.p.namespace}:${r.p.name}`;

  const readyCount = (r: PodRow) => parseInt(r.p.ready.split("/")[0] ?? "0", 10) || 0;
  const columns: ColumnDef<PodRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: PodRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.p.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.p.name, filter: "string" },
    { key: "ready", label: "Ready", value: readyCount, filter: "number", copyText: (r) => r.p.ready },
    { key: "restarts", label: "Restarts", value: (r) => r.p.restarts, filter: "number" },
    {
      key: "cpu",
      label: "CPU",
      value: (r) => r.p.cpu_usage_millicores ?? -1,
      filter: "number",
      copyText: (r) => formatMillicores(r.p.cpu_usage_millicores),
    },
    {
      key: "memory",
      label: "Memory",
      value: (r) => r.p.memory_usage_ki ?? -1,
      filter: "number",
      copyText: (r) => formatKi(r.p.memory_usage_ki),
    },
    { key: "node", label: "Node", value: (r) => r.p.node ?? "", filter: "enum" },
    { key: "owner", label: "Owner", value: (r) => ownerLabel(r.p), filter: "enum" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.p.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.p.age_days, r.p.age_seconds),
      sortValue: (r) => r.p.age_seconds,
    },
  ];
  const filtered = applyFilters("pods", rows, columns);
  const sorted = sortRows("pods", filtered, columns, (r) => !podHealthy(r));
  recordTableSnapshot("pods", columns, sorted, keyOf, {
    header: "Phase",
    text: (r) => r.p.phase,
  });
  const paged = pageSlice("pods", sorted);

  return `
    <div class="mb-2 flex items-center justify-between">
      <div class="flex items-center gap-3 text-xs text-ink-muted">
        ${podsStillArrivingNote(ctxs)}
        <span>${state.unhealthyOnly.pods ? `${rows.length} of ${allRows.length} unhealthy` : ""}</span>
      </div>
      ${unhealthyOnlyToggle("pods")}
    </div>
    ${filterSummary("pods", rows.length, filtered.length)}
    ${selectionToolbar("pods")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:pods">
      <table class="data-table">
        ${renderColGroup("pods", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("pods", sorted, keyOf)}<th></th>${sortableHeaderRow("pods", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("pods", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map((row) => {
              const { ctx, p } = row;
              return `
            <tr data-diagnose-what="pod" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(p.namespace)}" data-diagnose-name="${esc(p.name)}" data-diagnose-container="${esc(p.failure_container ?? "")}">
              ${rowCheckboxCell("pods", keyOf(row))}
              <td title="${esc(p.failure_message ?? (podHealthy(row) ? "" : "Not ready"))}">${statusDot(podHealthy(row))}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter pods by this cluster" onclick="window.__app.setEnumFilter('pods','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter pods by this namespace" onclick="window.__app.setEnumFilter('pods','namespace',[${jsArg(p.namespace)}])" class="hover:text-series-blue hover:underline">${esc(p.namespace)}</button></td>
              <td>
                <span class="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  title="View pod details"
                  data-row-open onclick="window.__app.openPodDetail(${jsArg(ctx)},${jsArg(p.namespace)},${jsArg(p.name)})"
                  class="text-ink-primary hover:text-series-blue hover:underline"
                >${esc(p.name)}</button>
                </span>
              </td>
              <td class="tabular">${esc(p.ready)}</td>
              <td class="tabular ${p.restarts > 0 ? "text-status-warning" : ""}">${p.restarts}</td>
              <td class="tabular">${formatMillicores(p.cpu_usage_millicores)}</td>
              <td class="tabular">${formatKi(p.memory_usage_ki)}</td>
              <td>
                ${
                  p.node
                    ? `<span class="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          title="View node details (YAML, Events, Graph)"
                          onclick="window.__app.openNodeDetail(${jsArg(ctx)},${jsArg(p.node)})"
                          class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                        >
                          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                        </button>
                        <button
                          type="button"
                          title="View pods on this node"
                          onclick="window.__app.viewPodsForNode(${jsArg(ctx)},${jsArg(p.node)})"
                          class="text-ink-primary hover:text-series-blue hover:underline"
                        >${esc(p.node)}</button>
                      </span>`
                    : "—"
                }
              </td>
              <td class="text-ink-muted">
                ${
                  ownerLabel(p)
                    ? `<button
                        type="button"
                        title="Filter pods by this owner"
                        onclick="window.__app.setEnumFilter('pods','owner',[${jsArg(ownerLabel(p))}])"
                        class="hover:text-series-blue hover:underline"
                      >${esc(ownerLabel(p))}</button>`
                    : "—"
                }
              </td>
              <td class="tabular" title="${esc(timeTitle("Created", p.created_at))}">${formatAgeDetailed(p.age_days, p.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching pods.</div>' : ""}
    </div>
    ${renderPagination("pods", sorted.length)}`;
}

function usageBar(pct: number): string {
  const tone = pct >= 90 ? "bg-status-critical" : pct >= 75 ? "bg-status-warning" : "bg-series-blue";
  return `
    <div class="h-2 w-full overflow-hidden rounded-full bg-surface-3">
      <div class="h-full ${tone}" style="width: ${pct}%"></div>
    </div>`;
}

function renderResources(): string {
  const ctxs = selectedContextsList();

  if (ctxs.length === 1) {
    const ru = state.resourceUsage.get(ctxs[0]);
    if (!ru) return `<div class="text-sm text-ink-muted">Loading…</div>`;
    if (!ru.metrics_available) {
      return `
        <div class="rounded-md border border-gridline bg-surface-1 p-4 text-sm text-ink-secondary">
          metrics-server does not appear to be reporting on this cluster, so live CPU/memory usage isn't available.
          Allocatable capacity below still reflects real node specs.
        </div>
        <div class="mt-4 grid grid-cols-2 gap-4">
          ${statTile("CPU allocatable", formatMillicores(ru.cpu_allocatable_millicores))}
          ${statTile("Memory allocatable", formatKi(ru.memory_allocatable_ki))}
        </div>`;
    }
    const cpuPct = formatPct(ru.cpu_used_millicores, ru.cpu_allocatable_millicores);
    const memPct = formatPct(ru.memory_used_ki, ru.memory_allocatable_ki);
    return `
      <div class="grid gap-4 lg:grid-cols-2">
        <div class="rounded-lg border border-gridline bg-surface-1 p-4">
          <div class="flex items-baseline justify-between">
            <div class="text-xs text-ink-muted">CPU usage</div>
            <div class="text-xs tabular text-ink-secondary">${formatMillicores(ru.cpu_used_millicores)} / ${formatMillicores(ru.cpu_allocatable_millicores)}</div>
          </div>
          <div class="mt-2 text-2xl font-semibold tabular">${cpuPct}%</div>
          <div class="mt-2">${usageBar(cpuPct)}</div>
        </div>
        <div class="rounded-lg border border-gridline bg-surface-1 p-4">
          <div class="flex items-baseline justify-between">
            <div class="text-xs text-ink-muted">Memory usage</div>
            <div class="text-xs tabular text-ink-secondary">${formatKi(ru.memory_used_ki)} / ${formatKi(ru.memory_allocatable_ki)}</div>
          </div>
          <div class="mt-2 text-2xl font-semibold tabular">${memPct}%</div>
          <div class="mt-2">${usageBar(memPct)}</div>
        </div>
      </div>`;
  }

  type ResourceRow = { ctx: string; ru: ResourceUsageSummary | undefined };
  const rows: ResourceRow[] = ctxs.map((ctx) => ({ ctx, ru: state.resourceUsage.get(ctx) }));
  const keyOf = (r: ResourceRow) => r.ctx;
  const cpuPctOf = (ru: ResourceUsageSummary) => formatPct(ru.cpu_used_millicores, ru.cpu_allocatable_millicores);
  const memPctOf = (ru: ResourceUsageSummary) => formatPct(ru.memory_used_ki, ru.memory_allocatable_ki);
  const columns: ColumnDef<ResourceRow>[] = [
    { key: "cluster", label: "Cluster", value: (r) => r.ctx, filter: "enum" },
    {
      key: "cpu_used",
      label: "CPU used/alloc",
      value: (r) => r.ru?.cpu_used_millicores ?? -1,
      filter: "number",
      copyText: (r) => (r.ru ? `${formatMillicores(r.ru.cpu_used_millicores)} / ${formatMillicores(r.ru.cpu_allocatable_millicores)}` : ""),
    },
    {
      key: "cpu_pct",
      label: "CPU %",
      value: (r) => (r.ru?.metrics_available ? cpuPctOf(r.ru) : -1),
      filter: "number",
      copyText: (r) => (r.ru?.metrics_available ? `${cpuPctOf(r.ru)}%` : "no metrics"),
    },
    {
      key: "mem_used",
      label: "Memory used/alloc",
      value: (r) => r.ru?.memory_used_ki ?? -1,
      filter: "number",
      copyText: (r) => (r.ru ? `${formatKi(r.ru.memory_used_ki)} / ${formatKi(r.ru.memory_allocatable_ki)}` : ""),
    },
    {
      key: "mem_pct",
      label: "Memory %",
      value: (r) => (r.ru?.metrics_available ? memPctOf(r.ru) : -1),
      filter: "number",
      copyText: (r) => (r.ru?.metrics_available ? `${memPctOf(r.ru)}%` : "no metrics"),
    },
  ];
  const filtered = applyFilters("resources", rows, columns);
  const sorted = sortRows("resources", filtered, columns);
  recordTableSnapshot("resources", columns, sorted, keyOf);

  return `
    ${filterSummary("resources", rows.length, filtered.length)}
    ${selectionToolbar("resources")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:resources">
      <table class="data-table">
        ${renderColGroup("resources", columns, [32])}
        <thead>
          <tr>${selectAllCheckboxHeader("resources", sorted, keyOf)}${sortableHeaderRow("resources", columns)}</tr>
          <tr class="filter-row"><th></th>${filterRowCells("resources", columns, rows)}</tr>
        </thead>
        <tbody>
          ${sorted
            .map((row) => {
              const { ctx, ru } = row;
              const checkbox = rowCheckboxCell("resources", keyOf(row));
              if (!ru) return `<tr>${checkbox}<td class="text-ink-primary">${esc(ctx)}</td><td colspan="4" class="text-ink-muted">checking…</td></tr>`;
              if (!ru.metrics_available) {
                return `
              <tr>
                ${checkbox}
                <td class="text-ink-primary">${esc(ctx)}</td>
                <td colspan="2" class="text-ink-muted">no metrics · ${formatMillicores(ru.cpu_allocatable_millicores)} allocatable</td>
                <td colspan="2" class="text-ink-muted">no metrics · ${formatKi(ru.memory_allocatable_ki)} allocatable</td>
              </tr>`;
              }
              const cpuPct = cpuPctOf(ru);
              const memPct = memPctOf(ru);
              return `
            <tr>
              ${checkbox}
              <td class="text-ink-primary">${esc(ctx)}</td>
              <td class="tabular">${formatMillicores(ru.cpu_used_millicores)} / ${formatMillicores(ru.cpu_allocatable_millicores)}</td>
              <td class="tabular">${cpuPct}%</td>
              <td class="tabular">${formatKi(ru.memory_used_ki)} / ${formatKi(ru.memory_allocatable_ki)}</td>
              <td class="tabular">${memPct}%</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    </div>`;
}

const METRICS_RANGE_OPTIONS: [number, string][] = [
  [15, "15m"],
  [30, "30m"],
  [60, "1h"],
  [180, "3h"],
  [360, "6h"],
  [1440, "24h"],
];

// ---------------------------------------------------------------------------
// Time-series charts (Metrics tab)
//
// Axis labels and the legend swatch are plain HTML/CSS around the SVG rather
// than SVG <text>, since the SVG itself uses `preserveAspectRatio="none"` to
// fill its container — text set in viewBox units would stretch unevenly
// under that non-uniform scaling, but a stretched line has no such
// readability problem. Hover tracking mutates the crosshair/dot/tooltip
// elements directly (via a per-chart registry, keyed by chartId) rather than
// going through the app's normal state+render() cycle: re-rendering the
// whole #app subtree on every mousemove would be far too janky for a
// tooltip that needs to track the cursor smoothly.
// ---------------------------------------------------------------------------

interface ChartInfo {
  samples: { timestamp: number; value: number }[];
  format: (v: number) => string;
  width: number;
  height: number;
}

const chartRegistry = new Map<string, ChartInfo>();

/**
 * Y-axis range used to *plot* a chart's line/area/crosshair — padded a bit
 * past the data's actual min/max so a metric that's nearly flat right at
 * its window's ceiling or floor (e.g. memory usage pinned near its limit)
 * doesn't render its line directly on top of the chart's own top/bottom
 * border gridline. Without the padding, tiny real fluctuations cause the
 * data line and the border line to interleave pixel-for-pixel — a
 * moiré-style flicker, far more visible against light theme's lower-contrast
 * gridline than dark theme's. Axis labels still show the true (unpadded)
 * min/max — only the plotted position gets this headroom.
 */
function chartPlotRange(samples: { value: number }[]): { min: number; max: number; range: number } {
  const values = samples.map((s) => s.value);
  const rawMax = Math.max(...values, 0);
  const rawMin = Math.min(...values, 0);
  const rawRange = rawMax - rawMin || 1;
  const padding = rawRange * 0.08;
  return { min: rawMin - padding, max: rawMax + padding, range: rawRange + padding * 2 };
}

// A background auto-refresh tick calls render(), which replaces the whole
// #app subtree — including whichever chart is mid-hover — with a freshly
// templated (and thus freshly hidden) tooltip/crosshair/dot. Nothing dispatches
// a mouseleave just because the old DOM node was discarded, so without this
// the tooltip would simply vanish out from under a cursor that never moved.
// Tracking the last hover position per chart (independent of the DOM) lets
// render() replay it against the new elements afterwards.
const hoveredCharts = new Map<string, { clientX: number; clientY: number }>();

function formatClockTime(epochSeconds: number): string {
  const d = new Date(epochSeconds * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function positionChartHover(container: HTMLElement, chartId: string, clientX: number, clientY: number) {
  const info = chartRegistry.get(chartId);
  if (!info || info.samples.length === 0) return;
  const svg = container.querySelector<SVGSVGElement>("[data-chart-svg]");
  const tooltip = container.querySelector<HTMLElement>("[data-chart-tooltip]");
  const crosshair = container.querySelector<SVGLineElement>("[data-chart-crosshair]");
  const dot = container.querySelector<SVGCircleElement>("[data-chart-dot]");
  if (!svg || !tooltip || !crosshair || !dot) return;

  const { samples, format, width, height } = info;
  const svgRect = svg.getBoundingClientRect();
  if (svgRect.width === 0) return;
  const frac = Math.min(1, Math.max(0, (clientX - svgRect.left) / svgRect.width));
  const idx = Math.min(samples.length - 1, Math.max(0, Math.round(frac * (samples.length - 1))));
  const sample = samples[idx];

  const { min: plotMin, range: plotRange } = chartPlotRange(samples);
  const xVb = samples.length > 1 ? (idx / (samples.length - 1)) * width : width / 2;
  const yVb = height - ((sample.value - plotMin) / plotRange) * height;

  crosshair.setAttribute("x1", String(xVb));
  crosshair.setAttribute("x2", String(xVb));
  crosshair.style.display = "";
  dot.setAttribute("cx", String(xVb));
  dot.setAttribute("cy", String(yVb));
  dot.style.display = "";

  tooltip.textContent = `${formatClockTime(sample.timestamp)} · ${format(sample.value)}`;
  tooltip.classList.remove("hidden");

  // Positioned beside the cursor rather than on the data point: anchoring it
  // to the point put it under the pointer whenever the cursor was near the
  // line. Sits to the cursor's right by default and flips to the left when
  // that would overflow the container, so the gap is preserved on both edges.
  const containerRect = container.getBoundingClientRect();
  const cursorX = clientX - containerRect.left;
  const cursorY = clientY - containerRect.top;
  const gap = 14;
  const tipWidth = tooltip.offsetWidth;
  const tipHeight = tooltip.offsetHeight;

  const left = cursorX + gap + tipWidth <= container.clientWidth ? cursorX + gap : cursorX - gap - tipWidth;
  const top = cursorY - tipHeight - gap >= 0 ? cursorY - tipHeight - gap : cursorY + gap;

  tooltip.style.left = `${Math.min(Math.max(left, 0), Math.max(0, container.clientWidth - tipWidth))}px`;
  tooltip.style.top = `${Math.max(top, 0)}px`;
}

function handleChartHover(e: MouseEvent, chartId: string) {
  hoveredCharts.set(chartId, { clientX: e.clientX, clientY: e.clientY });
  positionChartHover(e.currentTarget as HTMLElement, chartId, e.clientX, e.clientY);
}

function handleChartHoverEnd(chartId: string) {
  hoveredCharts.delete(chartId);
  const container = document.querySelector<HTMLElement>(`[data-chart-id="${chartId}"]`);
  container?.querySelector<HTMLElement>("[data-chart-tooltip]")?.classList.add("hidden");
  const crosshair = container?.querySelector<SVGLineElement>("[data-chart-crosshair]");
  if (crosshair) crosshair.style.display = "none";
  const dot = container?.querySelector<SVGCircleElement>("[data-chart-dot]");
  if (dot) dot.style.display = "none";
}

/** Re-applies any still-active chart hover(s) after render() has rebuilt the DOM from scratch. */
function restoreChartHovers(app: HTMLElement) {
  hoveredCharts.forEach((pos, chartId) => {
    const container = app.querySelector<HTMLElement>(`[data-chart-id="${chartId}"]`);
    if (container) {
      positionChartHover(container, chartId, pos.clientX, pos.clientY);
    } else {
      hoveredCharts.delete(chartId);
    }
  });
}

function renderTimeSeriesChart(
  chartId: string,
  samples: { timestamp: number; value: number }[],
  color: string,
  format: (v: number) => string,
): string {
  if (samples.length === 0) {
    chartRegistry.delete(chartId);
    return `<div class="flex h-[140px] items-center justify-center text-xs text-ink-muted">No data returned for this range.</div>`;
  }
  const width = 600;
  const height = 140;
  chartRegistry.set(chartId, { samples, format, width, height });

  const values = samples.map((s) => s.value);
  const maxV = Math.max(...values, 0);
  const minV = Math.min(...values, 0);
  const midV = (maxV + minV) / 2;
  const { min: plotMin, range: plotRange } = chartPlotRange(samples);
  const xStep = samples.length > 1 ? width / (samples.length - 1) : 0;
  const points = samples.map((s, i) => {
    const x = i * xStep;
    const y = height - ((s.value - plotMin) / plotRange) * height;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const linePath = `M${points.join(" L")}`;
  const lastX = (samples.length > 1 ? (samples.length - 1) * xStep : width).toFixed(1);
  const areaPath = `${linePath} L${lastX},${height} L0,${height} Z`;

  const startLabel = formatClockTime(samples[0].timestamp);
  const endLabel = formatClockTime(samples[samples.length - 1].timestamp);
  const midLabel = formatClockTime(samples[Math.floor((samples.length - 1) / 2)].timestamp);

  return `
    <div class="flex gap-2">
      <div class="flex h-[140px] w-10 shrink-0 flex-col justify-between text-right text-[10px] tabular text-ink-muted">
        <span>${esc(format(maxV))}</span>
        <span>${esc(format(midV))}</span>
        <span>${esc(format(minV))}</span>
      </div>
      <div class="min-w-0 flex-1">
        <div
          class="relative"
          data-chart-id="${chartId}"
          onmousemove="window.__app.handleChartHover(event,${jsArg(chartId)})"
          onmouseleave="window.__app.handleChartHoverEnd(${jsArg(chartId)})"
        >
          <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" class="h-[140px] w-full cursor-crosshair" data-chart-svg>
            <line x1="0" y1="0" x2="${width}" y2="0" stroke="var(--gridline)" stroke-width="1" />
            <line x1="0" y1="${height / 2}" x2="${width}" y2="${height / 2}" stroke="var(--gridline)" stroke-width="1" stroke-dasharray="2,3" />
            <line x1="0" y1="${height}" x2="${width}" y2="${height}" stroke="var(--gridline)" stroke-width="1" />
            <path d="${areaPath}" fill="${color}" fill-opacity="0.12" stroke="none" />
            <path d="${linePath}" fill="none" stroke="${color}" stroke-width="1.5" />
            <line data-chart-crosshair x1="0" y1="0" x2="0" y2="${height}" stroke="var(--text-muted)" stroke-width="1" stroke-dasharray="2,2" style="display:none" />
            <circle data-chart-dot r="3" fill="${color}" stroke="var(--surface-1)" stroke-width="1.5" style="display:none" />
          </svg>
          <div data-chart-tooltip class="pointer-events-none absolute z-10 hidden whitespace-nowrap rounded-md border border-gridline bg-surface-3 px-2 py-1 text-xs text-ink-primary shadow-lg"></div>
        </div>
        <div class="mt-1 flex justify-between text-[10px] tabular text-ink-muted">
          <span>${esc(startLabel)}</span>
          <span>${esc(midLabel)}</span>
          <span>${esc(endLabel)}</span>
        </div>
      </div>
    </div>`;
}

function chartLegendLabel(color: string, label: string): string {
  return `<span class="inline-flex items-center gap-1.5"><span class="inline-block h-2 w-2 shrink-0 rounded-full" style="background:${color}"></span>${esc(label)}</span>`;
}

// ---------------------------------------------------------------------------
// Claude: auth + diagnosis
// ---------------------------------------------------------------------------

function toggleClaudePanel() {
  state.claudePanelOpen = !state.claudePanelOpen;
  render();
  // Re-probe on open so a sign-in completed in a terminal is reflected without
  // restarting the app.
  if (state.claudePanelOpen) refreshClaudeAuth();
}

const AI_PROVIDERS: { id: AiProvider; label: string; note: string; needsApiKey: boolean }[] = [
  { id: "claude", label: "Claude", note: "console.anthropic.com → API keys", needsApiKey: true },
  { id: "gemini", label: "Gemini", note: "aistudio.google.com → Get API key", needsApiKey: true },
  { id: "ollama", label: "Ollama", note: "Runs on your machine — no API key", needsApiKey: false },
];

/**
 * What this provider needs, known without asking the backend.
 *
 * The panel renders before the first probe resolves, and again if the probe
 * fails. Defaulting to "needs a key" in those moments prompts for one on
 * Ollama, which never takes one — so the answer comes from the provider
 * itself, and the probe only confirms it.
 */
function aiProviderNeedsKey(provider: AiProvider): boolean {
  return AI_PROVIDERS.find((p) => p.id === provider)?.needsApiKey !== false;
}

const AI_SETTINGS_STORAGE_KEY = "aks-dashboard-ai-settings";

/** The chosen provider and its two knobs. Kept here rather than in the backend because it is a preference, not a credential — the keys stay in the OS keychain. */
function storedAiSettings(): { provider: AiProvider; model: string; baseUrl: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(AI_SETTINGS_STORAGE_KEY) ?? "{}");
    const provider = AI_PROVIDERS.some((p) => p.id === raw.provider) ? (raw.provider as AiProvider) : "claude";
    return { provider, model: typeof raw.model === "string" ? raw.model : "", baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "" };
  } catch {
    return { provider: "claude", model: "", baseUrl: "" };
  }
}

function aiProvider(): AiProvider {
  return storedAiSettings().provider;
}

/**
 * Pushes the preference to the backend and adopts what it reports.
 *
 * Blank model or URL means "use this provider's default", which the backend
 * fills in — so the panel shows the value that will actually be used rather
 * than an empty box.
 */
async function applyAiSettings(next: Partial<{ provider: AiProvider; model: string; baseUrl: string }>) {
  const merged = { ...storedAiSettings(), ...next };
  // Switching provider drops the previous one's model and URL: a Claude model
  // name means nothing to Ollama, and carrying it over would fail confusingly.
  if (next.provider && next.provider !== storedAiSettings().provider) {
    merged.model = "";
    merged.baseUrl = "";
  }
  localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(merged));
  try {
    state.claudeAuth = await api.aiSetSettings(merged.provider, merged.model, merged.baseUrl);
  } catch (e) {
    if (state.claudeAuth) state.claudeAuth.detail = String(e);
  }
  render();
}

function setAiProvider(provider: string) {
  applyAiSettings({ provider: provider as AiProvider });
}

function setAiModel(model: string) {
  applyAiSettings({ model });
}

function setAiBaseUrl(baseUrl: string) {
  applyAiSettings({ baseUrl });
}

async function refreshClaudeAuth() {
  try {
    state.claudeAuth = await api.aiAuthStatus();
  } catch {
    // Treated as "unavailable" rather than an error banner — the AI features
    // are an optional add-on, and a failure here shouldn't disrupt cluster work.
    const stored = storedAiSettings();
    const meta = AI_PROVIDERS.find((p) => p.id === stored.provider);
    state.claudeAuth = {
      provider: stored.provider,
      label: meta?.label ?? "AI",
      // The stored values, not blanks: the panel's fields render from this, and
      // an empty box reads as "unset" when the setting is simply unconfirmed.
      model: stored.model,
      base_url: stored.baseUrl,
      needs_api_key: aiProviderNeedsKey(stored.provider),
      signed_in: false,
      source: null,
      detail: null,
    };
  }
  render();
}

async function saveClaudeApiKey() {
  const input = document.querySelector<HTMLInputElement>("[data-claude-key-input]");
  const key = input?.value?.trim();
  if (!key) return;
  try {
    state.claudeAuth = await api.aiSetApiKey(aiProvider(), key);
    // Clear the field immediately — the key lives in the Keychain now, and
    // leaving it in the DOM serves no purpose.
    if (input) input.value = "";
  } catch (e) {
    if (state.claudeAuth) state.claudeAuth.detail = String(e);
  }
  render();
}

async function clearClaudeApiKey() {
  try {
    state.claudeAuth = await api.aiClearApiKey(aiProvider());
  } catch (e) {
    if (state.claudeAuth) state.claudeAuth.detail = String(e);
  }
  render();
}

function closeClaudeDiagnose() {
  claudeDiagnoseToken += 1;
  state.claudeDiagnose = null;
  render();
}

/**
 * Copies a Claude answer for pasting elsewhere — Teams, a ticket, a postmortem.
 *
 * Shared by both panels because they want the same thing: the answer, framed
 * so it still makes sense to someone who cannot see the panel it came from.
 *
 * Plain text is the markdown as the model wrote it, which stays readable
 * anywhere. The HTML flavour is the same content through the same renderer, so
 * the two can never disagree about what the answer said.
 *
 * `incomplete` travels with the text rather than sitting only in the panel: an
 * answer that stopped mid-stream reads as a finished one once pasted, and the
 * reader has no way to tell. The provider's error goes with it, because
 * "incomplete" alone invites the question of why.
 *
 * Copies whatever has arrived, streaming or not, matching what is on screen.
 */
async function copyClaudeAnswer(opts: {
  heading: string;
  /** One line under the heading — where the subject lives. */
  subtitle?: string;
  answer: string;
  error: string | null;
  incompleteLabel: string;
  toast: string;
}): Promise<void> {
  const incomplete = opts.error ? `${opts.incompleteLabel}: ${opts.error}` : "";

  const lines = [opts.heading];
  if (opts.subtitle) lines.push(opts.subtitle);
  if (incomplete) lines.push(incomplete);
  lines.push("");
  lines.push(opts.answer);

  const html =
    `<h2 style="${CLIPBOARD_HEADING_STYLE}font-size:1.3em;">${esc(opts.heading)}</h2>` +
    (opts.subtitle ? `<p style="margin:0 0 12px;${CLIPBOARD_TEXT_COLOR}"><em>${esc(opts.subtitle)}</em></p>` : "") +
    (incomplete ? `<p style="margin:0 0 12px;color:#b45309;"><strong>${esc(incomplete)}</strong></p>` : "") +
    renderMarkdown(opts.answer, "clipboard");

  const ok = await copyRichTextToClipboard(lines.join("\n"), html);
  showCopyToast(ok ? opts.toast : "Copy failed");
}

/**
 * An ArgoCD Application. `kind` is "Application", which also selects the
 * GitOps system prompt on the Rust side.
 *
 * Worth its own entry point rather than reusing the workload one: the
 * interesting evidence is the drift between what was last applied and what is
 * live, which no other subject has.
 */
function diagnoseGitOpsApp(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "Application", namespace, name, "", () =>
    api.aiBuildGitOpsDiagnosis(ctx, namespace, name),
  );
}

/**
 * A Helm release. `kind` is "Release", which also selects the Helm system
 * prompt on the Rust side.
 */
function diagnoseHelmRelease(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "Release", namespace, name, "", () =>
    api.aiBuildHelmDiagnosis(ctx, namespace, name),
  );
}

/**
 * A node. `kind` is "Node", which also selects the node system prompt on the
 * Rust side. Nodes are cluster-scoped, so the namespace travels empty.
 */
function diagnoseNode(ctx: string, name: string) {
  startDiagnosis(ctx, "Node", "", name, "", () => api.aiBuildNodeDiagnosis(ctx, name));
}

/**
 * A Karpenter NodePool. `kind` is "NodePool", which also selects the NAP
 * system prompt on the Rust side. Cluster-scoped, like a node.
 */
function diagnoseNapNodePool(ctx: string, name: string) {
  startDiagnosis(ctx, "NodePool", "", name, "", () => api.aiBuildNapDiagnosis(ctx, name));
}

/**
 * A HorizontalPodAutoscaler. `kind` selects the HPA system prompt on the Rust
 * side.
 */
function diagnoseHpa(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "HorizontalPodAutoscaler", namespace, name, "", () => api.aiBuildHpaDiagnosis(ctx, namespace, name));
}

/**
 * A Service. `kind` selects the Service system prompt on the Rust side.
 */
function diagnoseService(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "Service", namespace, name, "", () => api.aiBuildServiceDiagnosis(ctx, namespace, name));
}

/**
 * An Ingress. `kind` selects the Ingress system prompt on the Rust side.
 */
function diagnoseIngress(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "Ingress", namespace, name, "", () => api.aiBuildIngressDiagnosis(ctx, namespace, name));
}

function diagnoseGateway(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "Gateway", namespace, name, "", () => api.aiBuildGatewayDiagnosis(ctx, namespace, name));
}

function diagnoseRoute(ctx: string, kind: string, namespace: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () => api.aiBuildRouteDiagnosis(ctx, kind, namespace, name));
}

function diagnoseNamespace(ctx: string, name: string) {
  startDiagnosis(ctx, "Namespace", "", name, "", () => api.aiBuildNamespaceDiagnosis(ctx, name));
}

/**
 * A PersistentVolumeClaim. `kind` selects the PVC system prompt on the Rust side.
 */
function diagnosePvc(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "PersistentVolumeClaim", namespace, name, "", () => api.aiBuildPvcDiagnosis(ctx, namespace, name));
}

function diagnoseExternalSecret(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "ExternalSecret", namespace, name, "", () => api.aiBuildExternalSecretDiagnosis(ctx, namespace, name));
}

function diagnosePv(ctx: string, name: string) {
  startDiagnosis(ctx, "PersistentVolume", "", name, "", () => api.aiBuildPvDiagnosis(ctx, name));
}

function diagnoseWebhook(ctx: string, kind: string, name: string) {
  startDiagnosis(ctx, kind, "", name, "", () => api.aiBuildWebhookDiagnosis(ctx, kind, name));
}

/**
 * A whole cluster's triage, from the Overview. The subject's name is the
 * context, so the panel reads "Diagnose <cluster>".
 */
function diagnoseCluster(ctx: string) {
  startDiagnosis(ctx, "Cluster", "", ctx, "", () => api.aiBuildClusterDiagnosis(ctx));
}

function diagnoseConfig(ctx: string, kind: string, namespace: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () => api.aiBuildConfigDiagnosis(ctx, kind, namespace, name));
}

function diagnoseServiceAccount(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "ServiceAccount", namespace, name, "", () => api.aiBuildServiceAccountDiagnosis(ctx, namespace, name));
}

function diagnoseSecretStore(ctx: string, kind: string, namespace: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () => api.aiBuildSecretStoreDiagnosis(ctx, kind, namespace, name));
}

function diagnoseJob(ctx: string, kind: string, namespace: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () => api.aiBuildJobDiagnosis(ctx, kind, namespace, name));
}

function diagnosePdb(ctx: string, namespace: string, name: string) {
  startDiagnosis(ctx, "PodDisruptionBudget", namespace, name, "", () => api.aiBuildPdbDiagnosis(ctx, namespace, name));
}

/**
 * A KEDA ScaledObject or ScaledJob. `kind` is passed through as is, and
 * selects the KEDA system prompt on the Rust side.
 */
function diagnoseKeda(ctx: string, namespace: string, kind: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () => api.aiBuildKedaDiagnosis(ctx, namespace, kind, name));
}

/**
 * The subject and cluster travel with the diagnosis.
 *
 * Pasted into a channel without them it is a wall of findings about an
 * unnamed workload, with no indication of which cluster produced it — and a
 * fleet this size has the same workload names in several.
 */
async function copyDiagnosis() {
  const d = state.claudeDiagnose;
  if (!d || !d.answer) return;
  await copyClaudeAnswer({
    // Nodes are cluster-scoped and travel with an empty namespace, which
    // spelled unconditionally reads "Node /aks-example-node".
    heading: `Diagnosis — ${d.kind} ${d.namespace ? `${d.namespace}/` : ""}${d.name}`,
    subtitle: d.kind === "Pod" && d.container ? `${d.ctx} · container ${d.container}` : d.ctx,
    answer: d.answer,
    error: d.error,
    incompleteLabel: "Incomplete — the diagnosis stopped early",
    toast: "Diagnosis copied to clipboard",
  });
}

function toggleDiagnosePayload() {
  if (!state.claudeDiagnose) return;
  state.claudeDiagnose.showPayload = !state.claudeDiagnose.showPayload;
  render();
}

/**
 * Step 1: assemble and show the payload. Nothing is sent yet — this exists so
 * the log data leaving the machine is reviewable rather than implied.
 */
function diagnosePod(ctx: string, namespace: string, podName: string, container: string) {
  startDiagnosis(ctx, "Pod", namespace, podName, container, () =>
    api.aiBuildDiagnosis(ctx, namespace, podName, container),
  );
}

/**
 * A controller rather than one of its pods. The payload is assembled on the
 * Rust side from the workload's own status, events and manifest plus a table
 * of every pod it owns — the spread across those pods being the thing a
 * pod-level diagnosis cannot show.
 */
function diagnoseWorkload(ctx: string, kind: string, namespace: string, name: string) {
  startDiagnosis(ctx, kind, namespace, name, "", () =>
    api.aiBuildWorkloadDiagnosis(ctx, kind, namespace, name),
  );
}

/** Step 1: build the payload and show it, without sending anything. */
async function startDiagnosis(
  ctx: string,
  kind: string,
  namespace: string,
  name: string,
  container: string,
  build: () => Promise<ClaudeDiagnosisPayload>,
) {
  const token = ++claudeDiagnoseToken;
  state.claudeDiagnose = {
    ctx,
    kind,
    namespace,
    name,
    container,
    payload: null,
    sent: false,
    showPayload: false,
    answer: "",
    streaming: false,
    error: null,
  };
  render();

  try {
    const payload = await build();
    if (token !== claudeDiagnoseToken || !state.claudeDiagnose) return;
    state.claudeDiagnose.payload = payload;
  } catch (e) {
    if (token !== claudeDiagnoseToken || !state.claudeDiagnose) return;
    state.claudeDiagnose.error = String(e);
  }
  render();
}

/** Step 2: send the previewed payload verbatim. */
async function confirmDiagnose() {
  const d = state.claudeDiagnose;
  if (!d?.payload || d.sent) return;
  const token = claudeDiagnoseToken;
  d.sent = true;
  d.streaming = true;
  d.answer = "";
  render();

  try {
    // Sends the previewed prompt rather than re-gathering, so what goes out is
    // exactly what was shown.
    await api.aiDiagnose(d.payload.prompt, d.kind, (chunk) => {
      if (token !== claudeDiagnoseToken || !state.claudeDiagnose) return;
      state.claudeDiagnose.answer += chunk;
      if (!claudeRenderScheduled) {
        claudeRenderScheduled = true;
        requestAnimationFrame(() => {
          claudeRenderScheduled = false;
          render();
        });
      }
    });
    if (token !== claudeDiagnoseToken || !state.claudeDiagnose) return;
    state.claudeDiagnose.streaming = false;
  } catch (e) {
    if (token !== claudeDiagnoseToken || !state.claudeDiagnose) return;
    state.claudeDiagnose.streaming = false;
    state.claudeDiagnose.error = String(e);
  }
  render();
}

// ---------------------------------------------------------------------------
// Datasource editor (Metrics tab)
// ---------------------------------------------------------------------------

function openMetricsBackendEditor(ctx: string) {
  state.metricsBackendEditor = ctx;
  state.metricsBackendCandidates = null;
  state.metricsBackendTest = null;
  state.metricsBackendTesting = false;
  // Seed the form from the active override, or from whatever the last
  // discovery reported, so editing starts from the real current value rather
  // than an empty form.
  const active = metricsBackendFor(ctx) ?? state.metricsOverTime.get(ctx)?.backend ?? null;
  state.metricsBackendDraft = active
    ? { ...active }
    : { kind: "VictoriaMetrics", namespace: "", service_name: "", port: 8428, api_path_prefix: "" };
  render();

  api
    .listMetricsBackends(ctx)
    .then((candidates) => {
      if (state.metricsBackendEditor !== ctx) return;
      state.metricsBackendCandidates = candidates;
      render();
    })
    .catch(() => {
      if (state.metricsBackendEditor !== ctx) return;
      // Discovery failing doesn't block a manual override — that's arguably
      // the case where overriding matters most.
      state.metricsBackendCandidates = [];
      render();
    });
}

function closeMetricsBackendEditor() {
  state.metricsBackendEditor = null;
  state.metricsBackendCandidates = null;
  state.metricsBackendDraft = null;
  state.metricsBackendTest = null;
  render();
}

function setMetricsBackendField(field: keyof MetricsBackendInfo, value: string) {
  const draft = state.metricsBackendDraft;
  if (!draft) return;
  if (field === "port") draft.port = Math.max(1, Math.min(65535, Number(value) || 0));
  else if (field === "kind") draft.kind = value === "Prometheus" ? "Prometheus" : "VictoriaMetrics";
  else if (field === "namespace") draft.namespace = value.trim();
  else if (field === "service_name") draft.service_name = value.trim();
  else if (field === "api_path_prefix") draft.api_path_prefix = value.trim();
  // A previous verdict no longer describes the edited draft.
  state.metricsBackendTest = null;
  render();
}

/** Load one of the discovered candidates into the form. */
function pickMetricsBackendCandidate(index: number) {
  const candidate = state.metricsBackendCandidates?.[index];
  if (!candidate) return;
  state.metricsBackendDraft = { ...candidate };
  state.metricsBackendTest = null;
  render();
}

async function testMetricsBackendDraft() {
  const ctx = state.metricsBackendEditor;
  const draft = state.metricsBackendDraft;
  if (!ctx || !draft) return;
  state.metricsBackendTesting = true;
  state.metricsBackendTest = null;
  render();
  try {
    const result = await api.testMetricsBackend(ctx, draft);
    if (state.metricsBackendEditor !== ctx) return;
    state.metricsBackendTest = result;
  } catch (e) {
    if (state.metricsBackendEditor !== ctx) return;
    state.metricsBackendTest = { ok: false, message: String(e), container_series: null };
  } finally {
    if (state.metricsBackendEditor === ctx) state.metricsBackendTesting = false;
    render();
  }
}

function saveMetricsBackendOverride() {
  const ctx = state.metricsBackendEditor;
  const draft = state.metricsBackendDraft;
  if (!ctx || !draft || !draft.namespace || !draft.service_name) return;
  state.metricsBackendOverrides.set(ctx, { ...draft });
  saveMetricsBackendOverrides();
  closeMetricsBackendEditor();
  // Drop the cached series so the tab refetches through the new datasource
  // instead of showing the old backend's data until the next refresh tick.
  state.metricsOverTime.delete(ctx);
  loadTabData();
}

function clearMetricsBackendOverride() {
  const ctx = state.metricsBackendEditor;
  if (!ctx) return;
  state.metricsBackendOverrides.delete(ctx);
  saveMetricsBackendOverrides();
  closeMetricsBackendEditor();
  state.metricsOverTime.delete(ctx);
  loadTabData();
}

function datasourceEditButton(ctx: string, label: string): string {
  return `
    <button
      type="button"
      onclick="window.__app.openMetricsBackendEditor(${jsArg(ctx)})"
      class="rounded border border-gridline px-2 py-0.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
    >${esc(label)}</button>`;
}

/** The "which datasource am I looking at" line above each cluster's charts. */
function renderDatasourceRow(ctx: string, backend: MetricsBackendInfo): string {
  const overridden = metricsBackendFor(ctx) !== null;
  const target = `${backend.namespace}/${backend.service_name}:${backend.port}${backend.api_path_prefix}`;
  return `
    <div class="mb-3 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
      <span>${esc(backend.kind)} · ${esc(target)}</span>
      ${
        overridden
          ? '<span class="rounded bg-surface-3 px-1.5 py-0.5 text-ink-secondary" title="Set manually — auto-discovery is bypassed for this cluster">manual</span>'
          : '<span class="text-ink-muted" title="Chosen by scoring Service names in this cluster">auto-discovered</span>'
      }
      ${datasourceEditButton(ctx, "Change")}
    </div>`;
}

function renderMetricsBackendEditor(): string {
  const ctx = state.metricsBackendEditor;
  const draft = state.metricsBackendDraft;
  if (!ctx || !draft) return "";

  const candidates = state.metricsBackendCandidates;
  const overridden = metricsBackendFor(ctx) !== null;
  const test = state.metricsBackendTest;

  const candidateList =
    candidates === null
      ? `<div class="text-xs text-ink-muted">Scanning services…</div>`
      : candidates.length === 0
        ? `<div class="text-xs text-ink-muted">No candidates auto-detected — enter one below.</div>`
        : candidates
            .map((c, i) => {
              const same =
                c.namespace === draft.namespace &&
                c.service_name === draft.service_name &&
                c.port === draft.port &&
                c.api_path_prefix === draft.api_path_prefix;
              return `
        <button
          type="button"
          onclick="window.__app.pickMetricsBackendCandidate(${i})"
          class="flex w-full items-center justify-between gap-2 rounded border px-2 py-1.5 text-left text-xs ${
            same ? "border-series-blue bg-surface-3 text-ink-primary" : "border-gridline text-ink-secondary hover:bg-surface-3"
          }"
        >
          <span class="truncate">${esc(c.namespace)}/${esc(c.service_name)}:${c.port}${esc(c.api_path_prefix)}</span>
          <span class="shrink-0 text-ink-muted">${esc(c.kind)}${i === 0 ? " · best guess" : ""}</span>
        </button>`;
            })
            .join("");

  const field = (label: string, key: string, value: string, placeholder: string, type = "text") => `
    <label class="flex flex-col gap-1 text-xs text-ink-secondary">
      ${esc(label)}
      <input
        type="${type}"
        value="${esc(value)}"
        placeholder="${esc(placeholder)}"
        data-filter-key="metrics-backend:${key}"
        oninput="window.__app.setMetricsBackendField(${jsArg(key)}, this.value)"
        class="rounded border border-gridline bg-surface-2 px-2 py-1 text-ink-primary outline-none focus:border-series-blue"
      />
    </label>`;

  const verdict = test
    ? `<div class="rounded-md border p-2 text-xs ${
        test.ok
          ? "border-status-good/40 bg-status-good/10 text-status-good"
          : "border-status-critical/40 bg-status-critical/10 text-status-critical"
      }">${esc(test.message)}</div>`
    : "";

  const canSave = draft.namespace.length > 0 && draft.service_name.length > 0;

  return `
    <div class="fixed inset-0 z-40 flex items-center justify-center bg-black/40 p-6" onclick="window.__app.closeMetricsBackendEditor()">
      <div class="flex max-h-full w-full max-w-xl flex-col overflow-auto rounded-lg border border-gridline bg-surface-1 shadow-2xl" onclick="event.stopPropagation()">
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">Time-series data source</div>
            <div class="truncate text-xs text-ink-muted">${esc(ctx)}</div>
          </div>
          <button type="button" onclick="window.__app.closeMetricsBackendEditor()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
        </div>

        <div class="flex flex-col gap-4 p-4">
          <div class="flex flex-col gap-1.5">
            <div class="text-xs font-medium text-ink-primary">Detected candidates</div>
            ${candidateList}
          </div>

          <div class="flex flex-col gap-2 border-t border-gridline pt-3">
            <div class="text-xs font-medium text-ink-primary">Connection</div>
            <div class="grid grid-cols-2 gap-2">
              ${field("Namespace", "namespace", draft.namespace, "monitoring")}
              ${field("Service", "service_name", draft.service_name, "prometheus-server")}
              ${field("Port", "port", String(draft.port), "8428", "number")}
              <label class="flex flex-col gap-1 text-xs text-ink-secondary">
                Kind
                <select
                  onchange="window.__app.setMetricsBackendField('kind', this.value)"
                  class="rounded border border-gridline bg-surface-2 px-2 py-1 text-ink-primary outline-none"
                >
                  <option value="VictoriaMetrics" ${draft.kind === "VictoriaMetrics" ? "selected" : ""}>VictoriaMetrics</option>
                  <option value="Prometheus" ${draft.kind === "Prometheus" ? "selected" : ""}>Prometheus</option>
                </select>
              </label>
            </div>
            ${field("API path prefix", "api_path_prefix", draft.api_path_prefix, "empty, or /select/0/prometheus for vmselect")}
            <div class="text-xs text-ink-muted">
              Queried through the API server proxy:
              <code class="rounded bg-surface-2 px-1 py-0.5">/api/v1/namespaces/${esc(draft.namespace || "&lt;ns&gt;")}/services/${esc(draft.service_name || "&lt;svc&gt;")}:${draft.port}/proxy${esc(draft.api_path_prefix)}/api/v1/query_range</code>
            </div>
          </div>

          ${verdict}

          <div class="flex flex-wrap items-center justify-between gap-2 border-t border-gridline pt-3">
            <div class="flex items-center gap-2">
              <button
                type="button"
                onclick="window.__app.testMetricsBackendDraft()"
                ${!canSave || state.metricsBackendTesting ? "disabled" : ""}
                class="rounded-md border border-gridline px-3 py-1.5 text-xs text-ink-primary hover:bg-surface-3 disabled:cursor-not-allowed disabled:opacity-50"
              >${state.metricsBackendTesting ? "Testing…" : "Test connection"}</button>
              ${
                overridden
                  ? `<button
                      type="button"
                      onclick="window.__app.clearMetricsBackendOverride()"
                      class="rounded-md px-3 py-1.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary"
                      title="Go back to auto-discovery for this cluster"
                    >Reset to auto</button>`
                  : ""
              }
            </div>
            <button
              type="button"
              onclick="window.__app.saveMetricsBackendOverride()"
              ${!canSave ? "disabled" : ""}
              class="rounded-md bg-series-blue px-3 py-1.5 text-xs font-medium text-white disabled:cursor-not-allowed disabled:opacity-50"
            >Save</button>
          </div>
        </div>
      </div>
    </div>`;
}

function renderMetrics(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;

  const header = `
    <div class="mb-3 flex items-center justify-end">
      <select
        class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
        onchange="window.__app.setMetricsRange(Number(this.value))"
      >
        ${METRICS_RANGE_OPTIONS.map(
          ([v, label]) =>
            `<option value="${v}" ${state.metricsRangeMinutes === v ? "selected" : ""}>Last ${label}</option>`,
        ).join("")}
      </select>
    </div>`;

  const cards = ctxs
    .map((ctx) => {
      const heading = multi ? `<div class="mb-2 text-sm font-medium text-ink-primary">${esc(ctx)}</div>` : "";
      const result = state.metricsOverTime.get(ctx);

      if (!result) {
        return `<div class="rounded-lg border border-gridline bg-surface-1 p-4">${heading}<div class="text-sm text-ink-muted">Loading…</div></div>`;
      }
      if (!result.backend) {
        return `
          <div class="rounded-lg border border-gridline bg-surface-1 p-4">
            ${heading}
            <div class="text-sm text-ink-secondary">
              No Prometheus or VictoriaMetrics found in this cluster. Metrics-over-time needs a Prometheus-API-compatible
              time-series database reachable as a Service (commonly in a <code class="rounded bg-surface-2 px-1 py-0.5">monitoring</code> namespace).
            </div>
            <div class="mt-3">${datasourceEditButton(ctx, "Set data source manually")}</div>
          </div>`;
      }

      const backendLabel = renderDatasourceRow(ctx, result.backend);
      const errorNote = result.error
        ? `<div class="mb-3 rounded-md border border-status-warning/40 bg-status-warning/10 p-2 text-xs text-status-warning">${esc(result.error)}</div>`
        : "";
      const latestCpu = result.cpu_cores.length > 0 ? result.cpu_cores[result.cpu_cores.length - 1].value : null;
      const latestMem = result.memory_bytes.length > 0 ? result.memory_bytes[result.memory_bytes.length - 1].value : null;
      const latestStorage =
        result.ephemeral_storage_bytes.length > 0
          ? result.ephemeral_storage_bytes[result.ephemeral_storage_bytes.length - 1].value
          : null;

      const cpuColor = "var(--series-blue)";
      const memColor = "var(--series-orange)";
      const storageColor = "var(--series-aqua)";
      const formatCpu = (cores: number) => formatMillicores(Math.round(cores * 1000));
      const formatMem = (bytes: number) => formatKi(Math.round(bytes / 1024));

      return `
        <div class="rounded-lg border border-gridline bg-surface-1 p-4">
          ${heading}
          ${backendLabel}
          ${errorNote}
          <div class="flex flex-col gap-4">
            <div>
              <div class="flex items-baseline justify-between text-xs text-ink-muted">
                ${chartLegendLabel(cpuColor, "CPU usage")}
                <span class="tabular text-ink-secondary">${latestCpu !== null ? formatCpu(latestCpu) : "—"}</span>
              </div>
              <div class="mt-1">${renderTimeSeriesChart(`${ctx}:cpu`, result.cpu_cores, cpuColor, formatCpu)}</div>
            </div>
            <div>
              <div class="flex items-baseline justify-between text-xs text-ink-muted">
                ${chartLegendLabel(memColor, "Memory usage")}
                <span class="tabular text-ink-secondary">${latestMem !== null ? formatMem(latestMem) : "—"}</span>
              </div>
              <div class="mt-1">${renderTimeSeriesChart(`${ctx}:mem`, result.memory_bytes, memColor, formatMem)}</div>
            </div>
            <div>
              <div class="flex items-baseline justify-between text-xs text-ink-muted">
                ${chartLegendLabel(storageColor, "Ephemeral storage usage")}
                <span class="tabular text-ink-secondary">${latestStorage !== null ? formatMem(latestStorage) : "—"}</span>
              </div>
              <div class="mt-1">${renderTimeSeriesChart(`${ctx}:storage`, result.ephemeral_storage_bytes, storageColor, formatMem)}</div>
            </div>
          </div>
        </div>`;
    })
    .join("");

  return header + `<div class="flex flex-col gap-4">${cards}</div>`;
}

// ---------------------------------------------------------------------------
// Minimal YAML syntax highlighting for the pod manifest view. A line-based
// heuristic rather than a real parser — matches this codebase's existing
// preference for small hand-rolled logic over pulling in a dependency for a
// narrow, fixed-shape input (here, serde_yaml's own output). Doesn't handle
// every valid YAML shape (e.g. a '#' inside an unquoted bare value would be
// misread as a comment), which is an acceptable tradeoff for display only.
// ---------------------------------------------------------------------------

/** Index of a comment-starting `#` in `s` (preceded by start-of-string or a space, and not inside a quoted string), or -1. */
function findYamlCommentIndex(s: string): number {
  let inQuote: string | null = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuote) {
      if (c === inQuote) inQuote = null;
    } else if (c === '"' || c === "'") {
      inQuote = c;
    } else if (c === "#" && (i === 0 || s[i - 1] === " ")) {
      return i;
    }
  }
  return -1;
}

function highlightYamlValue(rest: string): string {
  const commentIdx = findYamlCommentIndex(rest);
  const valuePart = commentIdx >= 0 ? rest.slice(0, commentIdx) : rest;
  const commentPart = commentIdx >= 0 ? rest.slice(commentIdx) : "";

  const leadingWs = valuePart.match(/^\s*/)![0];
  const trailingWs = valuePart.slice(leadingWs.length).match(/\s*$/)![0];
  const token = valuePart.slice(leadingWs.length, valuePart.length - trailingWs.length);

  let coloredToken = esc(token);
  if (/^(['"]).*\1$/.test(token)) {
    coloredToken = `<span style="color:var(--series-aqua)">${esc(token)}</span>`;
  } else if (/^(true|false|null|~)$/i.test(token)) {
    coloredToken = `<span style="color:var(--status-warning)">${esc(token)}</span>`;
  } else if (/^-?\d+(\.\d+)?$/.test(token)) {
    coloredToken = `<span style="color:var(--series-orange)">${esc(token)}</span>`;
  } else if (/^[|>][+-]?$/.test(token)) {
    coloredToken = `<span style="color:var(--text-muted)">${esc(token)}</span>`;
  }

  const coloredComment = commentPart
    ? `<span style="color:var(--text-muted);font-style:italic">${esc(commentPart)}</span>`
    : "";
  return esc(leadingWs) + coloredToken + esc(trailingWs) + coloredComment;
}

function highlightYamlLine(rawLine: string): string {
  const indent = rawLine.match(/^\s*/)![0];
  let rest = rawLine.slice(indent.length);
  let prefix = esc(indent);

  const dashMatch = rest.match(/^-(\s+|$)/);
  if (dashMatch) {
    prefix += `<span style="color:var(--text-muted)">-</span>${esc(dashMatch[1])}`;
    rest = rest.slice(dashMatch[0].length);
  }

  const keyMatch = rest.match(/^([A-Za-z0-9_.\-/]+)(:)(\s|$)/);
  if (keyMatch) {
    const key = keyMatch[1];
    prefix += `<span style="color:var(--series-blue)">${esc(key)}</span><span style="color:var(--text-muted)">:</span>`;
    rest = rest.slice(key.length + 1);
  }

  return prefix + highlightYamlValue(rest);
}

function highlightYaml(yaml: string): string {
  return yaml.split("\n").map(highlightYamlLine).join("\n");
}

// 16-color ANSI base palette (standard 0-7, bright 8-15), reused both for
// plain SGR color codes (30-37/90-97) and as the low end of the 256-color
// cube below — so `\x1b[32m` and `\x1b[38;5;2m` render as the same green.

/**
 * Converts ANSI SGR (color/style) escape codes in log output — common from
 * container runtimes whose loggers colorize stdout (Nest.js, pino, chalk,
 * etc., as seen in the pod logs this dashboard displays) — into inline-
 * styled `<span>`s, so logs render as they would in a real terminal instead
 * of showing the literal escape bytes as garbage. Supports the standard
 * 16-color codes, the 256-color (`38;5;n`/`48;5;n`) and truecolor
 * (`38;2;r;g;b`/`48;2;r;g;b`) extended forms, and bold/dim/italic/underline.
 * Any other ANSI control sequence (cursor movement, OSC window-title sets)
 * is stripped rather than rendered, since a static log view has no cursor to
 * move. Output composes with `highlightSearchMatches` below, which already
 * skips over `<...>` tags when matching.
 */
function ansiToHtml(text: string): string {
  let fg: string | null = null;
  let bg: string | null = null;
  let bold = false;
  let dim = false;
  let italic = false;
  let underline = false;
  let openSpan = false;
  let out = "";

  const styleAttr = () => {
    const styles: string[] = [];
    if (fg) styles.push(`color:${fg}`);
    if (bg) styles.push(`background-color:${bg}`);
    if (bold) styles.push("font-weight:bold");
    if (dim) styles.push("opacity:0.65");
    if (italic) styles.push("font-style:italic");
    if (underline) styles.push("text-decoration:underline");
    return styles.join(";");
  };

  const applyCodes = (codes: number[]) => {
    if (codes.length === 0) codes = [0];
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 0) {
        fg = bg = null;
        bold = dim = italic = underline = false;
      } else if (code === 1) bold = true;
      else if (code === 2) dim = true;
      else if (code === 3) italic = true;
      else if (code === 4) underline = true;
      else if (code === 22) {
        bold = false;
        dim = false;
      } else if (code === 23) italic = false;
      else if (code === 24) underline = false;
      else if (code === 39) fg = null;
      else if (code === 49) bg = null;
      else if (code === 38 || code === 48) {
        const mode = codes[i + 1];
        let color: string | null = null;
        if (mode === 5) {
          color = xterm256ToHex(codes[i + 2] ?? 0);
          i += 2;
        } else if (mode === 2) {
          const r = codes[i + 2] ?? 0;
          const g = codes[i + 3] ?? 0;
          const b = codes[i + 4] ?? 0;
          color = `#${[r, g, b].map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, "0")).join("")}`;
          i += 4;
        }
        if (color) {
          if (code === 38) fg = color;
          else bg = color;
        }
      } else if (code >= 30 && code <= 37) fg = ANSI_BASE16[code - 30];
      else if (code >= 90 && code <= 97) fg = ANSI_BASE16[code - 90 + 8];
      else if (code >= 40 && code <= 47) bg = ANSI_BASE16[code - 40];
      else if (code >= 100 && code <= 107) bg = ANSI_BASE16[code - 100 + 8];
      // Anything else (blink, strikethrough, reverse video, ...) is ignored.
    }
  };

  // OSC sequences (e.g. terminal window-title escapes) don't affect styling.
  const withoutOsc = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "");

  const re = /\x1b\[([0-9;]*)([a-zA-Z])/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(withoutOsc))) {
    const chunk = withoutOsc.slice(lastIndex, match.index);
    if (chunk) out += esc(chunk);
    lastIndex = re.lastIndex;

    const [, paramStr, finalChar] = match;
    if (finalChar !== "m") continue; // drop non-SGR control sequences (cursor moves, etc.)
    if (openSpan) {
      out += "</span>";
      openSpan = false;
    }
    applyCodes(paramStr.length ? paramStr.split(";").map((n) => parseInt(n, 10) || 0) : [0]);
    const style = styleAttr();
    if (style) {
      out += `<span style="${style}">`;
      openSpan = true;
    }
  }
  const rest = withoutOsc.slice(lastIndex);
  if (rest) out += esc(rest);
  if (openSpan) out += "</span>";
  return out;
}

/**
 * Wraps case-insensitive matches of `query` in `<mark>`, skipping over any
 * HTML tags already in `html` — splitting on `<[^>]+>` and only touching the
 * text runs in between — so it composes with the YAML syntax-color spans
 * without corrupting them. Shared by both the YAML and Logs views (Logs has
 * no markup at all, so it's unaffected by the tag-skipping).
 *
 * One accepted gap: a match split across two adjacent tags (e.g. searching
 * "name:" where the key and colon are colored separately) won't be found.
 * Plain-text values, bare keys, and log lines are each a single untagged run
 * and highlight correctly — this only misses a key immediately followed by
 * its own colon, judged not worth restructuring the tokenizer to fix.
 */
function highlightSearchMatches(html: string, query: string, currentIndex: number): string {
  if (!query) return html;
  const re = new RegExp(escapeRegExp(query), "gi");
  let matchCounter = 0;
  return html
    .split(/(<[^>]+>)/g)
    .map((part) => {
      if (part.startsWith("<")) return part;
      return part.replace(re, (m) => {
        const isCurrent = matchCounter === currentIndex;
        matchCounter++;
        return `<mark ${isCurrent ? "data-search-current" : ""} class="rounded-sm text-ink-primary ${isCurrent ? "bg-series-orange" : "bg-series-blue/50"}">${m}</mark>`;
      });
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Pod detail panel (YAML / Logs / Graph)
// ---------------------------------------------------------------------------

/**
 * Every detail panel with a searchable YAML tab. The search box calls
 * `set<Kind>Search` / `move<Kind>Search` by this name, so a new panel adds
 * itself here once rather than to each place that lists them.
 */
type SearchKind = "Pod" | "Node" | "Workload" | "GitOps" | "Helm" | "Nap" | "Keda" | "Hpa" | "Secret" | "ExternalSecret" | "Resource";

/**
 * Search box shared by every YAML/Logs-style view (pod YAML, pod Logs, node
 * YAML): a query input plus a match counter and prev/next buttons. `kind`
 * selects which detail panel's search/move functions it wires up to
 * (`window.__app.set${Kind}Search` / `move${Kind}Search`), `view` just needs
 * to be unique within that panel for the `data-filter-key` focus-restore tag.
 */
function renderSearchBox(
  kind: SearchKind,
  view: string,
  query: string,
  matchCount: number,
  currentIndex: number,
): string {
  const status = query ? `${matchCount > 0 ? currentIndex + 1 : 0}/${matchCount}` : "";
  return `
    <div class="flex items-center gap-1.5">
      <input
        type="text"
        placeholder="Search…"
        value="${esc(query)}"
        data-detail-search
        data-filter-key="${kind.toLowerCase()}-detail-search:${view}"
        oninput="window.__app.set${kind}Search('${view}', this.value)"
        onkeydown="if (event.key === 'Enter') { event.preventDefault(); window.__app.move${kind}Search('${view}', event.shiftKey ? -1 : 1); }"
        class="w-36 rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
      />
      <span class="w-10 tabular text-ink-muted">${status}</span>
      <button
        type="button"
        title="Previous match"
        onclick="window.__app.move${kind}Search('${view}', -1)"
        ${matchCount === 0 ? "disabled" : ""}
        class="rounded px-1.5 py-1 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
      >▲</button>
      <button
        type="button"
        title="Next match"
        onclick="window.__app.move${kind}Search('${view}', 1)"
        ${matchCount === 0 ? "disabled" : ""}
        class="rounded px-1.5 py-1 text-ink-secondary hover:bg-surface-3 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40"
      >▼</button>
    </div>`;
}

/**
 * The YAML tab, shared by every detail panel.
 *
 * The six panels differed only in where their text came from and what their
 * toggle was called, so they were six copies of the same twenty lines. One
 * copy means the editor below arrives in all of them at once, rather than in
 * whichever five someone remembers.
 */
function renderYamlPane(o: {
  error: string | null;
  loaded: boolean;
  /** The text as the toggle currently selects it — what a reader sees. */
  yaml: string;
  /** Always without managedFields: the only thing worth editing, and the only thing the server will take. */
  editableYaml: string;
  showManagedFields: boolean;
  toggleHandler: string;
  searchKind: SearchKind;
  search: string;
  searchIndex: number;
  scrollId: string;
  target: { ctx: string; kind: string; namespace: string; name: string };
  /**
   * No Edit button. For a Secret, whose YAML is shown with its values
   * redacted: saving that text would overwrite every value with its
   * placeholder. `startYamlEdit` and the backend both refuse it as well.
   */
  readOnly?: boolean;
}): string {
  if (o.error) return `<div class="text-sm text-status-critical">${esc(o.error)}</div>`;
  if (!o.loaded) return `<div class="text-sm text-ink-muted">Loading…</div>`;

  const edit = state.yamlEdit;
  const editing =
    !!edit &&
    edit.ctx === o.target.ctx &&
    edit.kind === o.target.kind &&
    edit.namespace === o.target.namespace &&
    edit.name === o.target.name;

  if (editing && edit) {
    return `
      <div class="flex h-full min-h-0 flex-col gap-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="text-xs text-ink-secondary">
            Editing ${esc(o.target.kind)} <span class="text-ink-primary">${esc(o.target.name)}</span>
            <span class="text-ink-muted">— managed fields and status are left to the server</span>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${yamlWrapButton()}
            <button type="button" onclick="window.__app.cancelYamlEdit()" class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary">Cancel</button>
            <button type="button" onclick="window.__app.reviewYamlEdit()" class="rounded-md bg-series-blue px-3 py-1 text-xs font-medium text-white">Review &amp; save…</button>
          </div>
        </div>
        <div class="relative min-h-0 flex-1 overflow-hidden rounded-md border border-series-blue bg-surface-2">
          <pre
            data-yaml-highlight
            aria-hidden="true"
            class="${YAML_EDITOR_TEXT_CLASS} ${yamlWrapClass()} pointer-events-none absolute inset-0 overflow-hidden text-ink-primary"
          >${highlightYaml(edit.draft)}\n</pre>
          <textarea
            spellcheck="false"
            wrap="${state.yamlWrap ? "soft" : "off"}"
            data-filter-key="yaml-editor"
            data-scroll-id="yaml-editor:${esc(o.target.ctx)}:${esc(o.target.kind)}:${esc(o.target.namespace)}:${esc(o.target.name)}"
            oninput="window.__app.setYamlDraft(this.value, this)"
            onscroll="window.__app.syncYamlHighlight(this)"
            class="${YAML_EDITOR_TEXT_CLASS} ${yamlWrapClass()} absolute inset-0 h-full w-full resize-none overflow-auto bg-transparent text-transparent caret-ink-primary outline-none"
          >${esc(edit.draft)}</textarea>
        </div>
      </div>`;
  }

  const matchCount = countSearchMatches(o.yaml, o.search);
  return `
    <div class="flex h-full min-h-0 flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-2 text-xs text-ink-secondary">
            <input type="checkbox" ${o.showManagedFields ? "checked" : ""} onchange="window.__app.${o.toggleHandler}()" />
            Show managed fields
          </label>
          ${renderCopyButton(o.scrollId)}
          ${yamlWrapButton()}
          ${
            o.readOnly
              ? ""
              : writeActionButton(
                  "Edit",
                  `Edit this ${o.target.kind.toLowerCase()}'s YAML`,
                  `window.__app.startYamlEdit(${jsArg(o.target.ctx)},${jsArg(o.target.kind)},${jsArg(o.target.namespace)},${jsArg(o.target.name)},${jsArg(o.editableYaml)})`,
                )
          }
        </div>
        ${renderSearchBox(o.searchKind, "yaml", o.search, matchCount, o.searchIndex)}
      </div>
      <pre data-scroll-id="${o.scrollId}" class="${yamlWrapClass()} min-h-0 flex-1 select-text overflow-auto rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-primary">${highlightSearchMatches(highlightYaml(o.yaml), o.search, o.searchIndex)}</pre>
    </div>`;
}

function renderPodYamlView(pd: PodDetailState): string {
  return renderYamlPane({
    error: pd.manifestError,
    loaded: !!pd.manifest,
    yaml: currentYamlText(pd),
    editableYaml: pd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: pd.showManagedFields,
    toggleHandler: "toggleManagedFields",
    searchKind: "Pod",
    search: pd.yamlSearch,
    searchIndex: pd.yamlSearchIndex,
    scrollId: `pod-yaml:${esc(pd.ctx)}:${esc(pd.namespace)}:${esc(pd.name)}`,
    target: { ctx: pd.ctx, kind: "Pod", namespace: pd.namespace, name: pd.name },
  });
}

function renderPodLogsView(pd: PodDetailState): string {
  const controls = `
    <div class="flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
      <div class="flex overflow-hidden rounded-md border border-gridline">
        <button
          type="button"
          onclick="window.__app.setPodLogMode('head')"
          ${pd.following ? "disabled" : ""}
          class="px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${pd.logMode === "head" ? "bg-surface-3 text-ink-primary" : ""}"
        >Head</button>
        <button
          type="button"
          onclick="window.__app.setPodLogMode('tail')"
          ${pd.following ? "disabled" : ""}
          class="px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${pd.logMode === "tail" ? "bg-surface-3 text-ink-primary" : ""}"
        >Tail</button>
      </div>
      <label class="flex items-center gap-1.5">
        Lines
        <input
          type="number"
          min="1"
          max="5000"
          value="${pd.logLines}"
          ${pd.following ? "disabled" : ""}
          onchange="window.__app.setPodLogLines(Number(this.value))"
          class="w-20 rounded border border-gridline bg-surface-2 px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50"
        />
      </label>
      <label class="flex items-center gap-1.5">
        <input type="checkbox" ${pd.following ? "checked" : ""} onchange="window.__app.toggleFollow()" />
        Follow
      </label>
      <label class="flex items-center gap-1.5">
        <input type="checkbox" ${pd.logWrap ? "checked" : ""} onchange="window.__app.togglePodLogWrap()" />
        Wrap
      </label>
      ${!pd.following ? `<button type="button" onclick="window.__app.refreshPodLogs()" class="text-ink-secondary hover:text-ink-primary hover:underline">Refresh</button>` : ""}
      ${pd.logLoading ? `<span class="text-ink-muted">Loading…</span>` : ""}
      ${renderCopyButton("pod-log")}
    </div>`;

  const matchCount = countSearchMatches(pd.logText, pd.logSearch);
  const body = pd.logError
    ? `<div class="text-sm text-status-critical">${esc(pd.logError)}</div>`
    : `<pre data-scroll-id="pod-log" class="h-full select-text overflow-auto ${pd.logWrap ? "whitespace-pre-wrap" : "whitespace-pre"} rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-primary">${
        pd.logText
          ? highlightSearchMatches(ansiToHtml(pd.logText), pd.logSearch, pd.logSearchIndex)
          : '<span class="text-ink-muted">No log output.</span>'
      }</pre>`;

  return `
    <div class="flex h-full min-h-0 flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        ${controls}
        ${renderSearchBox("Pod", "logs", pd.logSearch, matchCount, pd.logSearchIndex)}
      </div>
      <div class="min-h-0 flex-1">${body}</div>
    </div>`;
}

/**
 * The Graph tab, shared by the Pod, Node and Workload detail panels — they
 * differ only in which `window.__app` setter the range dropdown calls, the
 * `chartKey` that keeps each panel's hover state distinct, and an optional
 * note explaining what the series covers. `m` is any state carrying the
 * `MetricsViewState` slice.
 */
function renderMetricsGraphView(m: MetricsViewState, rangeSetter: string, chartKey: string, scopeNote = ""): string {
  const header = `
    <div class="mb-3 flex items-center justify-end">
      <select
        class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
        onchange="window.__app.${rangeSetter}(Number(this.value))"
      >
        ${METRICS_RANGE_OPTIONS.map(
          ([v, label]) => `<option value="${v}" ${m.metricsRangeMinutes === v ? "selected" : ""}>Last ${label}</option>`,
        ).join("")}
      </select>
    </div>`;

  if (m.metricsError) {
    return header + `<div class="text-sm text-status-critical">${esc(m.metricsError)}</div>`;
  }
  if (!m.metrics) {
    return header + `<div class="text-sm text-ink-muted">${m.metricsLoading ? "Loading…" : ""}</div>`;
  }
  if (!m.metrics.backend) {
    return (
      header +
      `<div class="text-sm text-ink-secondary">
        No Prometheus or VictoriaMetrics found in this cluster. Metrics-over-time needs a Prometheus-API-compatible
        time-series database reachable as a Service (commonly in a <code class="rounded bg-surface-2 px-1 py-0.5">monitoring</code> namespace).
      </div>`
    );
  }

  const errorNote = m.metrics.error
    ? `<div class="mb-3 rounded-md border border-status-warning/40 bg-status-warning/10 p-2 text-xs text-status-warning">${esc(m.metrics.error)}</div>`
    : "";
  const latest = (samples: MetricSample[]) => (samples.length > 0 ? samples[samples.length - 1].value : null);
  const formatCpu = (cores: number) => formatMillicores(Math.round(cores * 1000));
  const formatMem = (bytes: number) => formatKi(Math.round(bytes / 1024));

  const formatPercent = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;

  const series: { key: string; label: string; color: string; samples: MetricSample[]; format: (v: number) => string }[] = [
    { key: "cpu", label: "CPU usage", color: "var(--series-blue)", samples: m.metrics.cpu_cores, format: formatCpu },
    { key: "mem", label: "Memory usage", color: "var(--series-orange)", samples: m.metrics.memory_bytes, format: formatMem },
    {
      key: "storage",
      label: "Ephemeral storage usage",
      color: "var(--series-aqua)",
      samples: m.metrics.ephemeral_storage_bytes,
      format: formatMem,
    },
    // Drawn only where there is a GPU to draw. The backend returns nothing for
    // a scope that never touches one, which is most of them — so an empty
    // series is the "no GPU here" answer and needs no separate lookup.
    ...(m.metrics.gpu_util_percent.length > 0
      ? [
          {
            key: "gpu",
            label: "GPU utilisation",
            color: "var(--series-violet)",
            samples: m.metrics.gpu_util_percent,
            format: formatPercent,
          },
          {
            key: "gpumem",
            label: "GPU memory used",
            color: "var(--series-pink)",
            samples: m.metrics.gpu_memory_bytes,
            format: formatMem,
          },
          {
            // Utilisation reads 100% while any kernel runs, so it cannot tell
            // a saturated card from a starved one. This can.
            key: "gputensor",
            label: "GPU tensor core activity",
            color: "var(--series-cyan)",
            samples: m.metrics.gpu_tensor_percent,
            format: formatPercent,
          },
        ]
      : []),
  ];

  return `
    ${header}
    ${errorNote}
    ${scopeNote}
    <div class="flex flex-col gap-4">
      ${series
        .map((s) => {
          const value = latest(s.samples);
          return `
        <div>
          <div class="flex items-baseline justify-between text-xs text-ink-muted">
            ${chartLegendLabel(s.color, s.label)}
            <span class="tabular text-ink-secondary">${value !== null ? s.format(value) : "—"}</span>
          </div>
          <div class="mt-1">${renderTimeSeriesChart(`${chartKey}:${s.key}`, s.samples, s.color, s.format)}</div>
        </div>`;
        })
        .join("")}
    </div>`;
}

function renderPodGraphView(pd: PodDetailState): string {
  return renderMetricsGraphView(pd, "setPodMetricsRange", `pod:${pd.ctx}:${pd.namespace}:${pd.name}`);
}

function renderNodeGraphView(nd: NodeDetailState): string {
  // Worth stating outright: this sums the containers scheduled on the node, so
  // it reads lower than `kubectl top node`, which also counts kubelet, the
  // container runtime and OS overhead living outside any container's cgroup.
  const note = `
    <div class="mb-3 text-xs text-ink-muted">
      Summed across containers running on this node — excludes kubelet, runtime and OS overhead.
    </div>`;
  return renderMetricsGraphView(nd, "setNodeMetricsRange", `node:${nd.ctx}:${nd.name}`, note);
}

function renderWorkloadGraphView(wd: WorkloadDetailState): string {
  const note = `
    <div class="mb-3 text-xs text-ink-muted">
      Summed across all pods of this ${esc(wd.kind.toLowerCase())}, including any replaced by an earlier rollout.
    </div>`;
  return renderMetricsGraphView(wd, "setWorkloadMetricsRange", `workload:${wd.ctx}:${wd.kind}:${wd.namespace}:${wd.name}`, note);
}

/**
 * The attributes every detail panel's scrolling body needs.
 *
 * The `data-scroll-id` is what stops the panel jumping to the top on every
 * background refresh: render() replaces the whole subtree, and only elements
 * carrying an id get their scroll offset put back. The YAML and Logs tabs
 * escaped this because their `<pre>` has an id of its own — the Graph tab's
 * scroller *is* this div, since a column of charts has no inner scroller.
 *
 * The view belongs in the key. Without it, switching tabs would hand the new
 * tab the offset captured from the old one, scrolling a fresh document to
 * wherever the previous one happened to sit. With it, a switch starts at the
 * top. (It does not restore a tab's own position when you come back: the
 * offsets are captured from the live DOM each render, so they survive one
 * render, not a round trip through another tab.)
 */
function detailBodyAttrs(scrollId: string): string {
  return `data-detail-body data-scroll-id="detail-body:${esc(scrollId)}"`;
}

/** The states that mean "this container is in trouble", as opposed to merely starting. */
const BAD_CONTAINER_REASONS = new Set([
  "CrashLoopBackOff",
  "ImagePullBackOff",
  "ErrImagePull",
  "InvalidImageName",
  "CreateContainerConfigError",
  "CreateContainerError",
  "RunContainerError",
  "OOMKilled",
  "Error",
  "ContainerCannotRun",
  "DeadlineExceeded",
]);

function containerStateBadge(c: ContainerDetail): string {
  const label = c.state_reason || c.state || "unknown";
  const tone =
    c.state === "running"
      ? c.ready
        ? "bg-status-good/15 text-status-good"
        : "bg-status-warning/15 text-status-warning"
      : BAD_CONTAINER_REASONS.has(c.state_reason) || (c.state === "terminated" && c.exit_code !== 0)
        ? "bg-status-critical/15 text-status-critical"
        : c.state === "terminated"
          ? "bg-surface-3 text-ink-secondary"
          : "bg-status-warning/15 text-status-warning";
  const shown = c.state === "running" && !c.ready ? "running · not ready" : label;
  return `<span class="rounded px-1.5 py-0.5 text-xs ${tone}">${esc(shown)}</span>`;
}

/** "request / limit", or a dash for each side that is not set. */
function requestLimit(request: string, limit: string): string {
  if (!request && !limit) return '<span class="text-ink-muted">not set</span>';
  return `<span class="tabular">${esc(request || "—")}</span> <span class="text-ink-muted">/</span> <span class="tabular">${esc(limit || "—")}</span>`;
}

function renderContainerCard(c: ContainerDetail, init: boolean): string {
  const since = c.state_since ? ` <span class="text-ink-muted" title="${esc(timeTitle(c.state === "running" ? "Started" : "Finished", c.state_since))}">· ${relativeTime(c.state_since)}</span>` : "";
  const exit = c.state === "terminated" && c.exit_code !== null ? ` <span class="text-ink-muted">exit ${c.exit_code}</span>` : "";
  const last = c.last_reason
    ? `<div class="mt-1.5 text-xs">
        <span class="text-ink-muted">Last exit:</span>
        <span class="${BAD_CONTAINER_REASONS.has(c.last_reason) ? "text-status-critical" : "text-ink-secondary"}">${esc(c.last_reason)}${c.last_exit_code !== null ? ` (${c.last_exit_code})` : ""}</span>
        ${c.last_finished ? `<span class="text-ink-muted" title="${esc(timeTitle("Finished", c.last_finished))}">· ${relativeTime(c.last_finished)}</span>` : ""}
        ${c.last_message ? `<div class="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-ink-secondary">${esc(c.last_message)}</div>` : ""}
      </div>`
    : "";
  return `
    <div class="rounded-md border border-gridline bg-surface-1 p-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex min-w-0 items-center gap-2">
          <span class="truncate font-mono text-sm text-ink-primary">${esc(c.name)}</span>
          ${init ? '<span class="text-xs text-ink-muted">init</span>' : ""}
          ${containerStateBadge(c)}
        </div>
        <div class="flex shrink-0 items-center gap-3 text-xs">
          <span class="${c.restart_count > 0 ? "text-status-warning" : "text-ink-muted"}">${c.restart_count} restart${c.restart_count === 1 ? "" : "s"}</span>
          <button type="button" onclick="window.__app.showPodContainerLogs(${jsArg(c.name)})" class="text-series-blue hover:underline">Logs</button>
        </div>
      </div>
      ${c.state_reason || since || exit ? `<div class="mt-1 text-xs text-ink-secondary">${esc(c.state)}${exit}${since}</div>` : ""}
      ${c.state_message ? `<div class="mt-1 whitespace-pre-wrap break-words font-mono text-[11px] text-ink-secondary">${esc(c.state_message)}</div>` : ""}
      ${last}
      <div class="mt-2 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
        <span class="text-ink-muted">Image</span><span class="break-all font-mono text-[11px] text-ink-primary">${esc(c.image) || "—"}</span>
        <span class="text-ink-muted">CPU</span><span>${requestLimit(c.cpu_request, c.cpu_limit)}</span>
        <span class="text-ink-muted">Memory</span><span>${requestLimit(c.memory_request, c.memory_limit)}</span>
        ${c.ports.length ? `<span class="text-ink-muted">Ports</span><span>${overviewChips(c.ports)}</span>` : ""}
      </div>
    </div>`;
}

/**
 * The Pod panel's Overview: what is wrong and where, before the raw YAML.
 * Read from `detail`, which arrives with the manifest, plus the row the table
 * already holds — so it needs no request of its own.
 */
function renderPodOverviewView(pd: PodDetailState): string {
  if (pd.manifestError) return `<div class="text-sm text-status-critical">${esc(pd.manifestError)}</div>`;
  if (!pd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = pd.manifest.detail;
  const row = podRowFor(pd.ctx, pd.namespace, pd.name);
  const { ctx, namespace } = pd;

  // A pod-level failure first. Some — UnexpectedAdmissionError, Evicted —
  // leave no conditions and no container status at all, so this line is the
  // only explanation there is.
  const failure = d.reason || d.message
    ? `${d.phase}${d.reason ? ` · ${d.reason}` : ""}${d.message ? `: ${d.message}` : ""}`
    : row?.failure_message ?? "";
  const banner = failure
    ? `<div class="mb-3 whitespace-pre-wrap break-words rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(failure)}</div>`
    : "";

  const workloadKinds = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
  const ownerKind = row?.owner_kind ?? d.controller_kind;
  const ownerName = row?.owner_name ?? d.controller_name;
  const owner = ownerKind
    ? workloadKinds.has(ownerKind)
      ? `<button type="button" onclick="window.__app.openWorkloadDetail(${jsArg(ctx)},${jsArg(ownerKind)},${jsArg(namespace)},${jsArg(ownerName)})" class="text-series-blue hover:underline">${esc(ownerKind)}/${esc(ownerName)}</button>`
      : ownerKind === "Job"
        ? `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Job',${jsArg(namespace)},${jsArg(ownerName)})" class="text-series-blue hover:underline">${esc(ownerKind)}/${esc(ownerName)}</button>`
        : `${esc(ownerKind)}/${esc(ownerName)}`
    : '<span class="text-ink-muted">none</span>';

  const facts = [
    overviewRow("Phase", esc(d.phase) || "—"),
    overviewRow(
      "Node",
      d.node
        ? `<button type="button" onclick="window.__app.openNodeDetail(${jsArg(ctx)},${jsArg(d.node)})" class="text-series-blue hover:underline">${esc(d.node)}</button>`
        : '<span class="text-status-warning">not scheduled</span>',
    ),
    overviewRow("Owner", owner),
    overviewRow("Pod IP", `<span class="tabular">${esc(d.pod_ip) || "—"}</span>${d.host_ip ? ` <span class="text-xs text-ink-muted">on host ${esc(d.host_ip)}</span>` : ""}`),
    overviewRow("QoS class", esc(d.qos_class) || "—"),
    overviewRow(
      "Service account",
      d.service_account
        ? `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'ServiceAccount',${jsArg(namespace)},${jsArg(d.service_account)})" class="text-series-blue hover:underline">${esc(d.service_account)}</button>`
        : "—",
    ),
    ...(d.priority_class ? [overviewRow("Priority class", esc(d.priority_class))] : []),
    overviewRow("Restart policy", esc(d.restart_policy) || "—"),
    overviewRow("Started", d.start_time ? esc(exactTime(d.start_time).replace("\n", " · ")) : "—"),
  ].join("");

  const containers = overviewSection("Containers", d.containers.map((c) => renderContainerCard(c, false)).join(""));
  const inits = d.init_containers.length
    ? overviewSection("Init containers", d.init_containers.map((c) => renderContainerCard(c, true)).join(""))
    : "";

  return `${banner}<div>${facts}</div>${inits}${containers}${renderConditionsSection(d.conditions)}${renderUsesSection(ctx, namespace, d.references)}`;
}

/** Why an Overview has no pod list yet: never loaded, or a first load still streaming in. */
function podsNotLoadedNote(ctx: string): string {
  const why = state.podsFirstLoadInFlight.has(ctx)
    ? "This cluster's pods are still loading — the list appears once every page has arrived."
    : "This cluster's pods have not been loaded yet — open the Pods tab once.";
  return `<div class="text-xs text-ink-muted">${why}</div>`;
}

function conditionTone(healthy: boolean | null): string {
  return healthy === null ? "text-ink-secondary" : healthy ? "text-status-good" : "text-status-critical";
}

/** A titled block of an Overview, below its facts. */
function overviewSection(title: string, body: string): string {
  return `<div class="mt-4 text-xs font-medium uppercase tracking-wide text-ink-muted">${esc(title)}</div><div class="mt-2 flex flex-col gap-2">${body}</div>`;
}

/**
 * Conditions as the Overviews show them: healthy in green, unhealthy in red,
 * and neutral in the ordinary text colour. Healthy usually means True;
 * `isHealthy` overrides that — for a node, MemoryPressure=True is the bad
 * case — and returns null for a state that is neither, such as an HPA's
 * ScalingLimited=True, which is a bound being reached rather than a fault.
 */
function renderConditionsSection(
  conditions: PodConditionInfo[],
  isHealthy: (c: PodConditionInfo) => boolean | null = (c) => c.status === "True",
): string {
  if (conditions.length === 0) return "";
  return overviewSection(
    "Conditions",
    `<table class="w-full text-left text-sm">
      <tbody>${conditions
        .map(
          (c) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3">${esc(c.condition_type)}</td>
          <td class="py-1.5 pr-3 ${conditionTone(isHealthy(c))}">${esc(c.status)}</td>
          <td class="py-1.5 text-xs text-ink-secondary" title="${esc(timeTitle("Changed", c.last_transition))}">${esc([c.reason, c.message].filter(Boolean).join(": "))}</td>
        </tr>`,
        )
        .join("")}</tbody>
    </table>`,
  );
}

/**
 * Every ConfigMap, Secret and PVC a pod (or a workload's pod template) reads,
 * each a link to its panel, with how it is used. `extra` adds rows that are
 * not references as such — a StatefulSet's claim templates.
 */
function renderUsesSection(ctx: string, namespace: string, refs: PodReference[], extra: string[] = []): string {
  if (refs.length === 0 && extra.length === 0) return "";
  const secretType = (name: string) => state.secrets.get(ctx)?.find((s) => s.namespace === namespace && s.name === name)?.secret_type ?? "";
  const refLink = (r: PodReference) =>
    r.kind === "Secret"
      ? `<button type="button" onclick="window.__app.openSecretDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(r.name)},${jsArg(secretType(r.name))})" class="text-series-blue hover:underline">${esc(r.name)}</button>`
      : `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},${jsArg(r.kind)},${jsArg(namespace)},${jsArg(r.name)})" class="text-series-blue hover:underline">${esc(r.name)}</button>`;
  const kindLabel: Record<PodReference["kind"], string> = { ConfigMap: "ConfigMap", Secret: "Secret", PersistentVolumeClaim: "PVC" };
  return overviewSection(
    "Uses",
    `<table class="w-full text-left text-sm">
      <tbody>${refs
        .map(
          (r) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="w-20 py-1.5 pr-3 text-xs text-ink-muted">${kindLabel[r.kind]}</td>
          <td class="py-1.5 pr-3">${refLink(r)}</td>
          <td class="py-1.5 text-right text-xs text-ink-muted">${esc(r.via.join(", "))}</td>
        </tr>`,
        )
        .join("")}${extra.join("")}</tbody>
    </table>`,
  );
}

function renderPodDetailPanel(): string {
  const pd = state.podDetail;
  if (!pd) return "";

  const tabs: { id: PodDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "logs", label: "Logs" },
    { id: "events", label: "Events" },
    { id: "graph", label: "Graph" },
  ];

  // An init container picked from the Overview's "Logs" is not among the
  // manifest's `containers`; listed here too, or the picker would show the
  // first app container while the logs beneath it are the init container's.
  const pickable =
    pd.activeContainer && !pd.containers.includes(pd.activeContainer) ? [...pd.containers, pd.activeContainer] : pd.containers;
  const containerSelector =
    pickable.length > 1
      ? `
      <select
        class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
        onchange="window.__app.setPodDetailContainer(this.value)"
      >
        ${pickable
          .map((c) => `<option value="${esc(c)}" ${c === pd.activeContainer ? "selected" : ""}>${esc(c)}</option>`)
          .join("")}
      </select>`
      : "";

  const body =
    pd.view === "overview"
      ? renderPodOverviewView(pd)
      : pd.view === "yaml"
        ? renderPodYamlView(pd)
        : pd.view === "logs"
          ? renderPodLogsView(pd)
          : pd.view === "events"
            ? renderPodEventsView(pd)
            : renderPodGraphView(pd);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closePodDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(pd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(pd.ctx)} · ${esc(pd.namespace)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(
              // Falls back to the failing container so the button is still
              // aimed correctly in the window before the manifest lands, when
              // `activeContainer` is still empty. Once it is set the reader's
              // own pick wins, which is the point of the picker.
              `window.__app.diagnosePod(${jsArg(pd.ctx)},${jsArg(pd.namespace)},${jsArg(pd.name)},${jsArg(pd.activeContainer || pd.failureContainer)})`,
              "pod",
            )}
            ${writeActionButton(
              "Shell",
              "Open an interactive shell in this container",
              `window.__app.openPodExec(${jsArg(pd.ctx)},${jsArg(pd.namespace)},${jsArg(pd.name)},${jsArg(pd.activeContainer)})`,
            )}
            ${writeActionButton(
              "Delete",
              "Delete this pod",
              `window.__app.confirmDeletePod(${jsArg(pd.ctx)},${jsArg(pd.namespace)},${jsArg(pd.name)})`,
              true,
            )}
            ${writeModeToggle(true)}
          <button type="button" onclick="window.__app.closePodDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center justify-between gap-3 border-b border-gridline px-4 py-2">
          <div class="flex gap-1">
            ${tabs
              .map(
                (t) => `
              <button
                type="button"
                onclick="window.__app.setPodDetailView(${jsArg(t.id)})"
                data-detail-tab ${pd.view === t.id ? "data-detail-tab-active" : ""}
                class="rounded-md px-3 py-1.5 text-xs font-medium ${pd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
              >${t.label}</button>`,
              )
              .join("")}
          </div>
          ${pd.view === "graph" || pd.view === "events" ? "" : containerSelector}
        </div>
        <div ${detailBodyAttrs(`pod:${pd.ctx}:${pd.namespace}:${pd.name}:${pd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Node detail panel (YAML / Events)
// ---------------------------------------------------------------------------

function renderNodeYamlView(nd: NodeDetailState): string {
  return renderYamlPane({
    error: nd.manifestError,
    loaded: !!nd.manifest,
    yaml: currentNodeYamlText(nd),
    editableYaml: nd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: nd.showManagedFields,
    toggleHandler: "toggleNodeManagedFields",
    searchKind: "Node",
    search: nd.yamlSearch,
    searchIndex: nd.yamlSearchIndex,
    scrollId: `node-yaml:${esc(nd.ctx)}:${esc(nd.name)}`,
    target: { ctx: nd.ctx, kind: "Node", namespace: "", name: nd.name },
  });
}

/**
 * Plain (non-sortable/filterable) events table shared by every detail panel — a
 * small, already-scoped set doesn't need the full grid machinery the main Events
 * tab has.
 *
 * The `<colgroup>` is not optional decoration: `.data-table` is
 * `table-layout: fixed`, so without one the browser splits the width evenly and
 * `Count` — a one- or two-digit number — is handed exactly as much room as the
 * message. Four columns hold a short token, so they are sized to that and
 * `Message` is left to absorb everything else, growing as the panel is dragged
 * wider. The `min-width` is the floor under that: at the panel's narrowest the
 * remainder would otherwise collapse toward zero and wrap the message one
 * character per line, so past that point the wrapper scrolls horizontally
 * instead — the same trade the main tables already make.
 *
 * Every width here is in `rem`, not `px`, because `UI_SCALE_STEPS` runs from
 * 75% to 175% by scaling the root font-size: a px column does not grow with the
 * text it has to hold, and the inherited `nowrap`/`ellipsis` then eats the
 * value. The binding case is the *smallest* step rather than the largest, since
 * the cells' 12px side padding is fixed and so takes a proportionally bigger
 * bite the further down the ladder you go; these are sized to clear 75%, which
 * leaves them slack everywhere above it.
 *
 * `Reason` is sized for the long-but-real names — `FailedCreatePodSandBox` and
 * the like — rather than for the short ones the happy path shows, and carries a
 * `title` because Kubernetes can always emit a longer one
 * (`FailedToRetrieveImagePullSecret`) and this table, unlike the main Events
 * tab, has no other way to recover a clipped value.
 */
function renderEventsList(scrollId: string, events: EventInfo[] | null, error: string | null): string {
  if (error) {
    return `<div class="text-sm text-status-critical">${esc(error)}</div>`;
  }
  if (!events) {
    return `<div class="text-sm text-ink-muted">Loading…</div>`;
  }
  if (events.length === 0) {
    return `<div class="text-sm text-ink-muted">No events found.</div>`;
  }
  return `
    <div class="h-full min-h-0 select-text overflow-auto rounded-md border border-gridline" data-scroll-id="${esc(scrollId)}">
      <table class="data-table" style="min-width:39rem">
        <colgroup>
          <col style="width:5.5rem">
          <col style="width:12rem">
          <col>
          <col style="width:4.75rem">
          <col style="width:7rem">
        </colgroup>
        <thead>
          <tr>
            <th>Type</th>
            <th>Reason</th>
            <th>Message</th>
            <th>Count</th>
            <th>Last seen</th>
          </tr>
        </thead>
        <tbody>
          ${events
            .map(
              (e) => `
            <tr>
              <td class="${e.event_type === "Warning" ? "text-status-warning" : ""}">${esc(e.event_type)}</td>
              <td title="${esc(e.reason)}">${esc(e.reason)}</td>
              <td class="whitespace-normal break-words">${esc(e.message)}</td>
              <td class="tabular">${e.count}</td>
              <td class="tabular" title="${esc(timeTitle("Last seen", e.last_seen))}">${esc(relativeTime(e.last_seen))}</td>
            </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderPodEventsView(pd: PodDetailState): string {
  return renderEventsList(`pod-events:${pd.ctx}:${pd.namespace}:${pd.name}`, pd.events, pd.eventsError);
}

function renderNodeEventsView(nd: NodeDetailState): string {
  return renderEventsList(`node-events:${nd.ctx}:${nd.name}`, nd.events, nd.eventsError);
}

/**
 * A node resource's quantity for a reader: memory and storage in GiB/MiB,
 * everything else (cpu, pods, GPUs) as the API spells it.
 */
function nodeQuantity(resource: string, q: string | undefined): string {
  if (!q) return "—";
  if (resource === "memory" || resource === "ephemeral-storage" || resource.startsWith("hugepages-")) {
    const bytes = quantityBytes(q);
    return Number.isFinite(bytes) ? formatKi(bytes / 1024) : q;
  }
  return q;
}

/**
 * The Node panel's Overview: whether it is Ready and if not why, what is
 * pressuring it, what keeps pods off it, what it has against what it is using,
 * and the pods on it. Usage and pods come from the Nodes and Pods tabs' loaded
 * lists — nothing is fetched for this view.
 */
function renderNodeOverviewView(nd: NodeDetailState): string {
  if (nd.manifestError) return `<div class="text-sm text-status-critical">${esc(nd.manifestError)}</div>`;
  if (!nd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = nd.manifest.detail;
  const { ctx, name } = nd;
  // Only live usage comes from the Nodes tab's row; every other fact is the
  // node's own, so a panel opened before that tab loads is still right.
  const row = state.nodes.get(ctx)?.find((n) => n.name === name);

  // The backend supplies an Unknown Ready when the node has reported none, so
  // there is always one to read.
  const ready = d.conditions.find((c) => c.condition_type === "Ready");
  const readyText = !ready || ready.status === "Unknown" ? "Unknown" : ready.status === "True" ? "Ready" : "Not Ready";
  // Ready is healthy when True; a pressure condition only when False — Unknown
  // means the kubelet has not established that the pressure is absent.
  const isHealthy = (c: PodConditionInfo) => (c.condition_type === "Ready" ? c.status === "True" : c.status === "False");
  const pressured = d.conditions.filter((c) => c.condition_type !== "Ready" && c.status === "True");
  const banners = [
    ...(ready && ready.status !== "True"
      ? [`<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${readyText === "Unknown" ? "Ready is Unknown" : "Not Ready"}${ready.reason ? ` · ${esc(ready.reason)}` : ""}${ready.message ? `: ${esc(ready.message)}` : ""}</div>`]
      : []),
    ...pressured.map(
      (c) => `<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(c.condition_type)}${c.reason ? ` · ${esc(c.reason)}` : ""}${c.message ? `: ${esc(c.message)}` : ""}</div>`,
    ),
    ...(d.unschedulable
      ? [`<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">Cordoned — no new pods will be scheduled here; the ones already on it keep running.</div>`]
      : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  // The NAP label alone is enough to link: the NAP panel fetches its own data,
  // so this does not wait on the NAP tab having loaded.
  const pool = d.nap_pool
    ? `<button type="button" onclick="window.__app.openNapDetail(${jsArg(ctx)},${jsArg(d.nap_pool)})" class="text-series-blue hover:underline">${esc(d.nap_pool)}</button> <span class="text-xs text-ink-muted">NAP</span>`
    : esc(d.agent_pool) || "—";

  const facts = [
    overviewRow("Status", `<span class="${readyText === "Ready" ? "text-status-good" : "text-status-critical"}">${readyText}</span>`),
    overviewRow("Schedulable", d.unschedulable ? '<span class="text-status-warning">no — cordoned</span>' : "yes"),
    overviewRow("Roles", esc(d.roles.join(", ")) || "—"),
    overviewRow("Node pool", pool),
    overviewRow("Instance type", esc(d.instance_type) || "—"),
    overviewRow("Zone", esc(d.zone) || "—"),
    overviewRow("Internal IP", `<span class="tabular">${esc(d.internal_ip) || "—"}</span>${d.external_ip ? ` <span class="text-xs text-ink-muted">external ${esc(d.external_ip)}</span>` : ""}`),
    ...(d.pod_cidrs.length ? [overviewRow("Pod CIDR", overviewChips(d.pod_cidrs))] : []),
    overviewRow("Kubelet", `<span class="font-mono text-xs">${esc(d.kubelet_version) || "—"}</span>`),
    overviewRow("OS", esc([d.os_image, d.architecture].filter(Boolean).join(" · ")) || "—"),
    overviewRow("Kernel", `<span class="font-mono text-xs">${esc(d.kernel_version) || "—"}</span>`),
    overviewRow("Runtime", `<span class="font-mono text-xs">${esc(d.container_runtime) || "—"}</span>`),
    ...(d.provider_id ? [overviewRow("Provider ID", `<span class="block break-all font-mono text-[11px] leading-snug">${esc(d.provider_id)}</span>`)] : []),
    overviewRow("Created", d.created_at ? esc(exactTime(d.created_at).replace("\n", " · ")) : "—"),
  ].join("");

  // Capacity, what the kubelet leaves for pods (allocatable), and use — live
  // usage from metrics-server for CPU and memory, the pod count for pods.
  // Pods only once every page of the cluster's list has arrived: a first load
  // streaming in holds a partial list, which would undercount and could leave
  // out the very pod the failing-first ordering is there to keep.
  const podsHere = state.podsLoadedComplete.has(ctx) ? state.pods.get(ctx)?.filter((p) => p.node === name) : undefined;
  const used: Record<string, string> = {
    cpu: row?.cpu_usage_millicores != null ? formatMillicores(row.cpu_usage_millicores) : "",
    memory: row?.memory_usage_ki != null ? formatKi(row.memory_usage_ki) : "",
    pods: podsHere ? String(podsHere.length) : "",
  };
  const standard = ["cpu", "memory", "pods", "ephemeral-storage"];
  const extended = Object.keys(d.capacity).filter((k) => !standard.includes(k) && !k.startsWith("hugepages-") && d.capacity[k] !== "0");
  const resources = overviewSection(
    "Resources",
    `<table class="w-full text-left text-sm">
      <thead class="text-xs text-ink-muted"><tr><th class="py-1 pr-3 font-normal"></th><th class="py-1 pr-3 font-normal">Capacity</th><th class="py-1 pr-3 font-normal">Allocatable</th><th class="py-1 font-normal">In use</th></tr></thead>
      <tbody>${[...standard, ...extended]
        .map(
          (r) => `
        <tr class="border-t border-gridline/60">
          <td class="py-1.5 pr-3 font-mono text-xs">${esc(r)}</td>
          <td class="py-1.5 pr-3 tabular">${nodeQuantity(r, d.capacity[r])}</td>
          <td class="py-1.5 pr-3 tabular">${nodeQuantity(r, d.allocatable[r])}</td>
          <td class="py-1.5 tabular ${used[r] ? "" : "text-ink-muted"}">${esc(used[r] || "—")}</td>
        </tr>`,
        )
        .join("")}</tbody>
    </table>`,
  );

  const taints = overviewSection(
    "Taints",
    d.taints.length ? overviewChips(d.taints) : `<div class="text-xs text-ink-muted">No taints.</div>`,
  );

  const POD_CAP = 50;
  const pods = !podsHere
    ? overviewSection("Pods", podsNotLoadedNote(ctx))
    : overviewSection(
        `Pods (${podsHere.length})`,
        podsHere.length === 0
          ? `<div class="text-xs text-ink-muted">None.</div>`
          : `<table class="w-full text-left text-sm">
              <tbody>${[...podsHere]
                // The ones in trouble first, so a node full of healthy pods
                // does not push the crashing one past the cap.
                .sort((a, b) => Number(podIsHealthy(a)) - Number(podIsHealthy(b)))
                .slice(0, POD_CAP)
                .map(
                  (p) => `
                <tr class="border-t border-gridline/60 first:border-t-0">
                  <td class="w-5 py-1.5" title="${esc(p.failure_message || p.phase)}">${statusDot(podIsHealthy(p))}</td>
                  <td class="py-1.5 pr-3"><span class="text-xs text-ink-muted">${esc(p.namespace)}/</span><button type="button" onclick="window.__app.openPodDetail(${jsArg(ctx)},${jsArg(p.namespace)},${jsArg(p.name)})" class="text-series-blue hover:underline">${esc(p.name)}</button></td>
                  <td class="py-1.5 pr-3 tabular text-xs">${esc(p.ready)}</td>
                  <td class="py-1.5 tabular text-xs ${p.restarts > 0 ? "text-status-warning" : "text-ink-muted"}">${p.restarts} restart${p.restarts === 1 ? "" : "s"}</td>
                </tr>`,
                )
                .join("")}</tbody>
            </table>${podsHere.length > POD_CAP ? `<div class="text-xs text-ink-muted">and ${podsHere.length - POD_CAP} more — filter the Pods tab by node to see them all.</div>` : ""}`,
      );

  const labels = overviewSection("Labels", overviewChips(d.labels));

  return `${banner}<div>${facts}</div>${resources}${renderConditionsSection(d.conditions, isHealthy)}${taints}${pods}${labels}`;
}

function renderNodeDetailPanel(): string {
  const nd = state.nodeDetail;
  if (!nd) return "";

  const tabs: { id: NodeDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "events", label: "Events" },
    { id: "graph", label: "Graph" },
  ];

  const body =
    nd.view === "overview"
      ? renderNodeOverviewView(nd)
      : nd.view === "yaml"
        ? renderNodeYamlView(nd)
        : nd.view === "events"
          ? renderNodeEventsView(nd)
          : renderNodeGraphView(nd);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeNodeDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(nd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(nd.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(`window.__app.diagnoseNode(${jsArg(nd.ctx)},${jsArg(nd.name)})`, "node")}
            ${(() => {
              // The state the button would move the node *to*, not the one it
              // is in: offer the direction it isn't already in. Unknown (the
              // Nodes tab hasn't loaded this cluster) falls back to cordoning,
              // which the backend will simply re-apply harmlessly.
              const makeSchedulable = nodeRowFor(nd.ctx, nd.name)?.unschedulable === true;
              return writeActionButton(
                makeSchedulable ? "Uncordon" : "Cordon",
                makeSchedulable
                  ? "Allow new pods to schedule here again"
                  : "Stop new pods scheduling here; running pods stay",
                `window.__app.confirmSetNodeSchedulable(${jsArg(nd.ctx)},${jsArg(nd.name)},${makeSchedulable})`,
              );
            })()}
            ${writeActionButton(
              "Drain",
              "Cordon, then evict every pod a controller can replace",
              `window.__app.confirmDrainNode(${jsArg(nd.ctx)},${jsArg(nd.name)})`,
              true,
            )}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeNodeDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setNodeDetailView(${jsArg(t.id)})"
              data-detail-tab ${nd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${nd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`node:${nd.ctx}:${nd.name}:${nd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Workload detail panel (YAML / Events)
// ---------------------------------------------------------------------------

function renderWorkloadYamlView(wd: WorkloadDetailState): string {
  return renderYamlPane({
    error: wd.manifestError,
    loaded: !!wd.manifest,
    yaml: currentWorkloadYamlText(wd),
    editableYaml: wd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: wd.showManagedFields,
    toggleHandler: "toggleWorkloadManagedFields",
    searchKind: "Workload",
    search: wd.yamlSearch,
    searchIndex: wd.yamlSearchIndex,
    scrollId: `workload-yaml:${esc(wd.ctx)}:${esc(wd.kind)}:${esc(wd.namespace)}:${esc(wd.name)}`,
    target: { ctx: wd.ctx, kind: wd.kind, namespace: wd.namespace, name: wd.name },
  });
}

function renderWorkloadEventsView(wd: WorkloadDetailState): string {
  return renderEventsList(`workload-events:${wd.ctx}:${wd.kind}:${wd.namespace}:${wd.name}`, wd.events, wd.eventsError);
}

/**
 * Line diff via a longest-common-subsequence table, so unchanged regions stay
 * aligned instead of a first difference cascading into "everything after this
 * changed". O(n*m) in lines, which for pod templates (hundreds of lines) is a
 * table of a few hundred KB at worst — well within budget, and it avoids a
 * diffing dependency for what is a small, stable algorithm.
 *
 * The lines both sides start and end with are matched first, so the table
 * covers only the region between — a one-line change in a long file is a
 * one-cell table. Null when that region would still need more than
 * `DIFF_MAX_CELLS`: a Secret value or a manifest can run to tens of thousands
 * of lines, and their table would take gigabytes and hang the window.
 */
type DiffOp = { kind: "same" | "add" | "del" | "gap"; text: string };

/** About 16 MB of table: a 2,000-line region against another. */
const DIFF_MAX_CELLS = 4_000_000;

function diffLines(before: string, after: string): DiffOp[] | null {
  const allA = before.length > 0 ? before.split("\n") : [];
  const allB = after.length > 0 ? after.split("\n") : [];
  let head = 0;
  while (head < allA.length && head < allB.length && allA[head] === allB[head]) head++;
  let tail = 0;
  while (tail < allA.length - head && tail < allB.length - head && allA[allA.length - 1 - tail] === allB[allB.length - 1 - tail]) tail++;
  const a = allA.slice(head, allA.length - tail);
  const b = allB.slice(head, allB.length - tail);
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > DIFF_MAX_CELLS) return null;
  const same = (lines: string[]): DiffOp[] => lines.map((text) => ({ kind: "same", text }));

  const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "same", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      ops.push({ kind: "del", text: a[i] });
      i++;
    } else {
      ops.push({ kind: "add", text: b[j] });
      j++;
    }
  }
  while (i < n) ops.push({ kind: "del", text: a[i++] });
  while (j < m) ops.push({ kind: "add", text: b[j++] });
  return [...same(allA.slice(0, head)), ...ops, ...same(allA.slice(allA.length - tail))];
}

/** Said in place of a diff `diffLines` declined: how big the two sides are. */
function diffTooLarge(before: string, after: string): string {
  const lines = (t: string) => (t.length > 0 ? t.split("\n").length : 0).toLocaleString();
  return `Too large to compare line by line here: ${lines(before)} lines before, ${lines(after)} after.`;
}

/** Replaces long unchanged stretches with a marker, keeping `context` lines around each change. */
function collapseUnchanged(ops: DiffOp[], context = 3): DiffOp[] {
  const keep = new Array(ops.length).fill(false);
  ops.forEach((op, idx) => {
    if (op.kind === "same") return;
    for (let k = Math.max(0, idx - context); k <= Math.min(ops.length - 1, idx + context); k++) keep[k] = true;
  });

  const out: DiffOp[] = [];
  let skipped = 0;
  const flush = () => {
    if (skipped > 0) {
      out.push({ kind: "gap", text: `\u22ef ${skipped} unchanged line${skipped === 1 ? "" : "s"}` });
      skipped = 0;
    }
  };
  ops.forEach((op, idx) => {
    if (keep[idx]) {
      flush();
      out.push(op);
    } else {
      skipped++;
    }
  });
  flush();
  return out;
}

function renderRevisionDiff(wd: WorkloadDetailState, revisions: WorkloadRevisionInfo[]): string {
  if (wd.revisionCompare.length !== 2) {
    return `
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-muted">
        Select two revisions above to compare their pod templates.
      </div>`;
  }

  const [olderNum, newerNum] = [...wd.revisionCompare].sort((x, y) => x - y);
  const older = revisions.find((r) => r.revision === olderNum);
  const newer = revisions.find((r) => r.revision === newerNum);
  if (!older || !newer) {
    return `<div class="text-sm text-ink-muted">Those revisions are no longer in the list.</div>`;
  }

  const ops = diffLines(older.template_yaml, newer.template_yaml);
  if (!ops) return `<div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">${esc(diffTooLarge(older.template_yaml, newer.template_yaml))}</div>`;
  const added = ops.filter((o) => o.kind === "add").length;
  const removed = ops.filter((o) => o.kind === "del").length;
  const scrollId = `workload-revision-diff:${wd.ctx}:${wd.kind}:${wd.namespace}:${wd.name}`;

  if (added === 0 && removed === 0) {
    return `
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">
        Revisions ${olderNum} and ${newerNum} have identical pod templates.
        <span class="text-ink-muted">(Template-hash labels are excluded, since they change on every revision by construction.)</span>
      </div>`;
  }

  const rows = renderDiffRows(ops);

  return `
    <div class="flex min-h-0 flex-1 flex-col gap-1.5">
      <div class="flex items-center justify-between text-xs">
        <div class="text-ink-secondary">
          Comparing <span class="font-medium text-ink-primary">rev ${olderNum}</span>
          &rarr; <span class="font-medium text-ink-primary">rev ${newerNum}</span>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-status-good">+${added}</span>
          <span class="text-status-critical">-${removed}</span>
          ${renderCopyButton(scrollId)}
        </div>
      </div>
      <div data-scroll-id="${esc(scrollId)}" class="min-h-0 flex-1 select-text overflow-auto rounded-md border border-gridline bg-surface-2 py-2 ${MONO_TEXT_CLASSES}">${rows}</div>
    </div>`;
}

/**
 * Rollout history, with any two revisions comparable. Deployments get a
 * Replicas column (their revisions are ReplicaSets, which hold the replica
 * count — the current one at full scale and older ones parked at zero, which
 * is what makes a rollback possible); StatefulSet/DaemonSet revisions are
 * immutable ControllerRevision templates with no replica count of their own,
 * so the column is dropped for them rather than filled with a meaningless
 * value.
 */
function renderWorkloadRevisionsView(wd: WorkloadDetailState): string {
  if (wd.revisionsError) {
    return `<div class="text-sm text-status-critical">${esc(wd.revisionsError)}</div>`;
  }
  if (!wd.revisions) {
    return `<div class="text-sm text-ink-muted">Loading\u2026</div>`;
  }
  if (wd.revisions.length === 0) {
    return `<div class="text-sm text-ink-muted">No revision history found for this ${esc(wd.kind.toLowerCase())}.</div>`;
  }

  const showReplicas = wd.kind === "Deployment";
  const scrollId = `workload-revisions:${wd.ctx}:${wd.kind}:${wd.namespace}:${wd.name}`;

  const table = `
    <div class="max-h-56 shrink-0 select-text overflow-auto rounded-md border border-gridline" data-scroll-id="${esc(scrollId)}">
      <table class="data-table">
        <thead>
          <tr>
            <th title="Pick two revisions to compare"></th>
            <th>Revision</th>
            <th>Name</th>
            ${showReplicas ? "<th>Replicas</th>" : ""}
            <th>Image</th>
            <th>Age</th>
          </tr>
        </thead>
        <tbody>
          ${wd.revisions
            .map(
              (r) => `
          <tr class="${r.current ? "text-ink-primary" : "text-ink-secondary"}">
            <td>
              <input
                type="checkbox"
                ${wd.revisionCompare.includes(r.revision) ? "checked" : ""}
                onchange="window.__app.toggleWorkloadRevisionCompare(${r.revision})"
                title="Compare revision ${r.revision}"
              />
            </td>
            <td class="tabular ${r.current ? "font-semibold" : ""}">
              ${r.revision}${r.current ? ' <span class="text-status-good" title="Current revision">\u25cf</span>' : ""}
            </td>
            <td class="${r.current ? "font-medium" : ""}">${esc(r.name)}</td>
            ${
              showReplicas
                ? `<td class="tabular">${r.replicas ?? 0}${
                    r.ready_replicas !== null && r.replicas !== null && r.ready_replicas !== r.replicas
                      ? ` <span class="text-ink-muted">(${r.ready_replicas} ready)</span>`
                      : ""
                  }</td>`
                : ""
            }
            <td class="max-w-xs truncate" title="${esc(r.images.join(", "))}">${
              r.images.length > 0 ? esc(r.images.map(shortImageRef).join(", ")) : "\u2014"
            }</td>
            <td class="tabular" title="${esc(timeTitle("Created", r.created_at))}">${formatAgeDetailed(r.age_days, r.age_seconds)}</td>
          </tr>`,
            )
            .join("")}
        </tbody>
      </table>
    </div>`;

  return `
    <div class="flex h-full min-h-0 flex-col gap-2">
      <div class="text-xs text-ink-muted">
        ${wd.revisions.length} revision${wd.revisions.length === 1 ? "" : "s"} retained${
          showReplicas ? "" : " (ControllerRevision templates \u2014 no per-revision replica count)"
        }
      </div>
      ${table}
      ${renderRevisionDiff(wd, wd.revisions)}
    </div>`;
}

function renderWorkloadLogsView(wd: WorkloadDetailState): string {
  if (wd.podsError) {
    return `<div class="text-sm text-status-critical">${esc(wd.podsError)}</div>`;
  }
  if (wd.pods === null) {
    return `<div class="text-sm text-ink-muted">Loading…</div>`;
  }
  if (wd.pods.length === 0) {
    return `<div class="text-sm text-ink-muted">No pods found for this workload.</div>`;
  }

  const controls = `
    <div class="flex flex-wrap items-center gap-3 text-xs text-ink-secondary">
      <div class="flex overflow-hidden rounded-md border border-gridline">
        <button
          type="button"
          onclick="window.__app.setWorkloadLogMode('head')"
          ${wd.following ? "disabled" : ""}
          class="px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${wd.logMode === "head" ? "bg-surface-3 text-ink-primary" : ""}"
        >Head</button>
        <button
          type="button"
          onclick="window.__app.setWorkloadLogMode('tail')"
          ${wd.following ? "disabled" : ""}
          class="px-2 py-1 disabled:cursor-not-allowed disabled:opacity-50 ${wd.logMode === "tail" ? "bg-surface-3 text-ink-primary" : ""}"
        >Tail</button>
      </div>
      <label class="flex items-center gap-1.5">
        Lines
        <input
          type="number"
          min="1"
          max="5000"
          value="${wd.logLines}"
          ${wd.following ? "disabled" : ""}
          onchange="window.__app.setWorkloadLogLines(Number(this.value))"
          class="w-20 rounded border border-gridline bg-surface-2 px-1.5 py-1 disabled:cursor-not-allowed disabled:opacity-50"
        />
      </label>
      <label class="flex items-center gap-1.5">
        <input type="checkbox" ${wd.following ? "checked" : ""} onchange="window.__app.toggleWorkloadFollow()" />
        Follow
      </label>
      <label class="flex items-center gap-1.5">
        <input type="checkbox" ${wd.logWrap ? "checked" : ""} onchange="window.__app.toggleWorkloadLogWrap()" />
        Wrap
      </label>
      ${!wd.following ? `<button type="button" onclick="window.__app.refreshWorkloadLogs()" class="text-ink-secondary hover:text-ink-primary hover:underline">Refresh</button>` : ""}
      ${wd.logLoading ? `<span class="text-ink-muted">Loading…</span>` : ""}
      ${renderCopyButton("workload-log")}
    </div>`;

  const matchCount = countSearchMatches(wd.logText, wd.logSearch);
  const body = wd.logError
    ? `<div class="text-sm text-status-critical">${esc(wd.logError)}</div>`
    : `<pre data-scroll-id="workload-log" class="h-full select-text overflow-auto ${wd.logWrap ? "whitespace-pre-wrap" : "whitespace-pre"} rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-primary">${
        wd.logText
          ? highlightSearchMatches(ansiToHtml(wd.logText), wd.logSearch, wd.logSearchIndex)
          : '<span class="text-ink-muted">No log output.</span>'
      }</pre>`;

  return `
    <div class="flex h-full min-h-0 flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        ${controls}
        ${renderSearchBox("Workload", "logs", wd.logSearch, matchCount, wd.logSearchIndex)}
      </div>
      <div class="min-h-0 flex-1">${body}</div>
    </div>`;
}

/** A pod template's container: what every pod will run, with no status to show. */
function renderTemplateContainerCard(c: ContainerDetail, init: boolean): string {
  return `
    <div class="rounded-md border border-gridline bg-surface-1 p-3">
      <div class="flex items-center gap-2">
        <span class="truncate font-mono text-sm text-ink-primary">${esc(c.name)}</span>
        ${init ? '<span class="text-xs text-ink-muted">init</span>' : ""}
      </div>
      <div class="mt-2 grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
        <span class="text-ink-muted">Image</span><span class="break-all font-mono text-[11px] text-ink-primary">${esc(c.image) || "—"}</span>
        <span class="text-ink-muted">CPU</span><span>${requestLimit(c.cpu_request, c.cpu_limit)}</span>
        <span class="text-ink-muted">Memory</span><span>${requestLimit(c.memory_request, c.memory_limit)}</span>
        ${c.ports.length ? `<span class="text-ink-muted">Ports</span><span>${overviewChips(c.ports)}</span>` : ""}
      </div>
    </div>`;
}

/** One of the replica counts across the top of an Overview; amber when short of `of`, or when `warn` says so. */
function replicaTile(label: string, value: number, of: number, warn = value < of): string {
  const tone = warn ? "text-status-warning" : "text-ink-primary";
  return `
    <div class="rounded-md border border-gridline bg-surface-1 px-3 py-2">
      <div class="text-xs text-ink-muted">${esc(label)}</div>
      <div class="mt-0.5 text-lg font-semibold tabular ${tone}">${value}</div>
    </div>`;
}

/**
 * The Workload panel's Overview: whether it is rolled out and healthy, how it
 * rolls out, what scales it, which pods and Services are its, and what its
 * pods are built from. Pods, Services and autoscalers are matched against
 * what those tabs already loaded — nothing is fetched for this view.
 */
function renderWorkloadOverviewView(wd: WorkloadDetailState): string {
  if (wd.manifestError) return `<div class="text-sm text-status-critical">${esc(wd.manifestError)}</div>`;
  if (!wd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = wd.manifest.detail;
  const { ctx, kind, namespace, name } = wd;
  const row = state.workloads.get(ctx)?.find((w) => w.kind === kind && w.namespace === namespace && w.name === name);

  const progressing = d.conditions.find((c) => c.condition_type === "Progressing" && c.status === "False");
  const failure = row?.failure_message || (progressing ? [progressing.reason, progressing.message].filter(Boolean).join(": ") : "");
  const banner = failure
    ? `<div class="mb-3 whitespace-pre-wrap break-words rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(failure)}</div>`
    : "";

  const tiles = row
    ? `<div class="mb-3 grid grid-cols-4 gap-2">
        ${replicaTile("Desired", row.desired, row.desired)}
        ${replicaTile("Ready", row.ready, row.desired)}
        ${replicaTile("Updated", row.updated, row.desired)}
        ${replicaTile("Available", row.available, row.desired)}
      </div>`
    : "";

  // Behind means the controller has not yet acted on the latest spec change —
  // the replica counts above describe the previous one.
  const behind = d.observed_generation < d.generation;
  const revision = d.revision
    ? `<span class="font-mono text-xs">${esc(d.revision)}</span>${d.update_revision ? ` <span class="text-status-warning">→ ${esc(d.update_revision)} rolling out</span>` : ""}`
    : "—";

  const hpas = (state.hpa.get(ctx) ?? []).filter((h) => h.namespace === namespace && h.target_kind === kind && h.target_name === name);
  const kedas = (state.keda.get(ctx)?.scaled_objects ?? []).filter((k) => k.namespace === namespace && k.target_kind === kind && k.target_name === name);
  const scaledBy = [
    ...hpas.map((h) => `<button type="button" onclick="window.__app.openHpaDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(h.name)})" class="text-series-blue hover:underline">HPA ${esc(h.name)}</button>`),
    ...kedas.map((k) => `<button type="button" onclick="window.__app.openKedaDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(k.kind)},${jsArg(k.name)})" class="text-series-blue hover:underline">${esc(k.kind)} ${esc(k.name)}</button>`),
  ];

  const facts = [
    overviewRow("Strategy", esc(d.strategy) || "—"),
    ...(d.paused ? [overviewRow("Paused", '<span class="text-status-warning">yes — rollouts are held until it is resumed</span>')] : []),
    overviewRow("Revision", revision),
    ...(behind ? [overviewRow("Generation", `<span class="text-status-warning">${d.observed_generation} of ${d.generation} observed — the controller has not caught up with the latest change</span>`)] : []),
    overviewRow("Selector", overviewChips(d.selector)),
    ...(d.service_name
      ? [overviewRow("Service", `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Service',${jsArg(namespace)},${jsArg(d.service_name)})" class="text-series-blue hover:underline">${esc(d.service_name)}</button> <span class="text-xs text-ink-muted">headless, for stable pod names</span>`)]
      : []),
    ...(kind === "StatefulSet" ? [overviewRow("Pod management", esc(d.pod_management_policy))] : []),
    ...(d.node_selector.length ? [overviewRow("Node selector", overviewChips(d.node_selector))] : []),
    ...(d.misscheduled > 0 ? [overviewRow("Misscheduled", `<span class="text-status-warning">${d.misscheduled} pod${d.misscheduled === 1 ? "" : "s"} running where it should not</span>`)] : []),
    ...(kind !== "DaemonSet" ? [overviewRow("Scaled by", scaledBy.length ? scaledBy.join(" · ") : '<span class="text-ink-muted">nothing — replicas are set by hand</span>')] : []),
    overviewRow("Created", row?.created_at ? esc(exactTime(row.created_at).replace("\n", " · ")) : "—"),
  ].join("");

  // Its pods, from the Pods tab's list: the row's owner is already resolved
  // from ReplicaSet to Deployment, so this matches on the workload itself.
  // Only a complete list: a first load streaming in holds a partial one.
  const podList = state.podsLoadedComplete.has(ctx) ? state.pods.get(ctx) : undefined;
  const ownPods = (podList ?? []).filter((p) => p.namespace === namespace && p.owner_kind === kind && p.owner_name === name);
  const POD_CAP = 50;
  const pods = !podList
    ? overviewSection("Pods", podsNotLoadedNote(ctx))
    : overviewSection(
        `Pods (${ownPods.length})`,
        ownPods.length === 0
          ? `<div class="text-xs text-ink-muted">None.</div>`
          : `<table class="w-full text-left text-sm">
              <tbody>${ownPods
                .slice(0, POD_CAP)
                .map(
                  (p) => `
                <tr class="border-t border-gridline/60 first:border-t-0">
                  <td class="w-5 py-1.5" title="${esc(p.failure_message || p.phase)}">${statusDot(podIsHealthy(p))}</td>
                  <td class="py-1.5 pr-3"><button type="button" onclick="window.__app.openPodDetail(${jsArg(ctx)},${jsArg(p.namespace)},${jsArg(p.name)})" class="text-series-blue hover:underline">${esc(p.name)}</button></td>
                  <td class="py-1.5 pr-3 tabular text-xs">${esc(p.ready)}</td>
                  <td class="py-1.5 pr-3 tabular text-xs ${p.restarts > 0 ? "text-status-warning" : "text-ink-muted"}">${p.restarts} restart${p.restarts === 1 ? "" : "s"}</td>
                  <td class="truncate py-1.5 text-xs text-ink-muted">${esc(p.node ?? "")}</td>
                </tr>`,
                )
                .join("")}</tbody>
            </table>${ownPods.length > POD_CAP ? `<div class="text-xs text-ink-muted">and ${ownPods.length - POD_CAP} more — filter the Pods tab by owner to see them all.</div>` : ""}`,
      );

  // A Service is this workload's when its whole selector is among the pod
  // template's labels — exactly how the Service picks pods.
  const labels = new Set(d.template_labels);
  const services = (state.services.get(ctx) ?? []).filter(
    (svc) => svc.namespace === namespace && svc.selector.length > 0 && svc.selector.every((kv) => labels.has(kv)),
  );
  const servicesSection = services.length
    ? overviewSection(
        "Services",
        `<div class="flex flex-wrap gap-x-3 gap-y-1 text-sm">${services
          .map(
            (svc) =>
              `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Service',${jsArg(namespace)},${jsArg(svc.name)})" class="text-series-blue hover:underline">${esc(svc.name)}</button> <span class="text-xs text-ink-muted">${esc(svc.service_type)} · ${serviceEndpointsText(svc)}</span>`,
          )
          .join("")}</div>`,
      )
    : "";

  const template = overviewSection(
    "Pod template",
    [...d.init_containers.map((c) => renderTemplateContainerCard(c, true)), ...d.containers.map((c) => renderTemplateContainerCard(c, false))].join(""),
  );

  // Each claim template yields one PVC per pod, named <template>-<pod>.
  const claimRows = d.volume_claim_templates.map(
    (t) => `
    <tr class="border-t border-gridline/60 first:border-t-0">
      <td class="w-20 py-1.5 pr-3 text-xs text-ink-muted">PVC</td>
      <td class="py-1.5 pr-3 font-mono text-xs">${esc(t)}-${esc(name)}-<span class="text-ink-muted">N</span></td>
      <td class="py-1.5 text-right text-xs text-ink-muted">claim template, one per pod</td>
    </tr>`,
  );

  return `${banner}${tiles}<div>${facts}</div>${pods}${servicesSection}${renderConditionsSection(d.conditions)}${template}${renderUsesSection(ctx, namespace, d.references, claimRows)}`;
}

function renderWorkloadDetailPanel(): string {
  const wd = state.workloadDetail;
  if (!wd) return "";

  const tabs: { id: WorkloadDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "logs", label: "Logs" },
    { id: "events", label: "Events" },
    { id: "revisions", label: "Revisions" },
    { id: "graph", label: "Graph" },
  ];

  const podSelector =
    wd.view === "logs" && wd.pods && wd.pods.length > 0
      ? `
      <select
        class="min-w-0 flex-1 rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
        onchange="window.__app.setWorkloadDetailPod(this.value)"
      >
        <option value="${ALL_WORKLOAD_PODS}" ${wd.activePod === ALL_WORKLOAD_PODS ? "selected" : ""}>All pods (${wd.pods.length})</option>
        ${wd.pods.map((p) => `<option value="${esc(p)}" ${p === wd.activePod ? "selected" : ""}>${esc(p)}</option>`).join("")}
      </select>`
      : "";

  const containerSelector =
    wd.view === "logs" && wd.manifest && wd.manifest.containers.length > 1
      ? `
      <select
        class="rounded-md border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-secondary outline-none"
        onchange="window.__app.setWorkloadDetailContainer(this.value)"
      >
        ${wd.manifest.containers
          .map((c) => `<option value="${esc(c)}" ${c === wd.activeContainer ? "selected" : ""}>${esc(c)}</option>`)
          .join("")}
      </select>`
      : "";

  const body =
    wd.view === "overview"
      ? renderWorkloadOverviewView(wd)
      : wd.view === "yaml"
        ? renderWorkloadYamlView(wd)
        : wd.view === "logs"
          ? renderWorkloadLogsView(wd)
          : wd.view === "events"
            ? renderWorkloadEventsView(wd)
            : wd.view === "revisions"
              ? renderWorkloadRevisionsView(wd)
              : renderWorkloadGraphView(wd);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeWorkloadDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(wd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(wd.ctx)} · ${esc(wd.kind)} · ${esc(wd.namespace)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(
              `window.__app.diagnoseWorkload(${jsArg(wd.ctx)},${jsArg(wd.kind)},${jsArg(wd.namespace)},${jsArg(wd.name)})`,
              wd.kind.toLowerCase(),
            )}
            ${writeActionButton(
              "Restart",
              "Roll every pod through the controller's normal rollout",
              `window.__app.confirmRestartWorkload(${jsArg(wd.ctx)},${jsArg(wd.kind)},${jsArg(wd.namespace)},${jsArg(wd.name)})`,
            )}
            ${
              // A DaemonSet runs one pod per eligible node — there is no
              // replica count to set, so don't offer one.
              wd.kind === "DaemonSet"
                ? ""
                : writeActionButton(
                    "Scale…",
                    "Set the desired replica count",
                    `window.__app.confirmScaleWorkload(${jsArg(wd.ctx)},${jsArg(wd.kind)},${jsArg(wd.namespace)},${jsArg(wd.name)},${
                      workloadRowFor(wd.ctx, wd.kind, wd.namespace, wd.name)?.desired ?? 1
                    })`,
                  )
            }
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeWorkloadDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center justify-between gap-3 border-b border-gridline px-4 py-2">
          <div class="flex shrink-0 gap-1">
            ${tabs
              .map(
                (t) => `
              <button
                type="button"
                onclick="window.__app.setWorkloadDetailView(${jsArg(t.id)})"
                data-detail-tab ${wd.view === t.id ? "data-detail-tab-active" : ""}
                class="rounded-md px-3 py-1.5 text-xs font-medium ${wd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
              >${t.label}</button>`,
              )
              .join("")}
          </div>
          ${wd.view === "logs" ? `<div class="flex min-w-0 items-center gap-2">${podSelector}${containerSelector}</div>` : ""}
        </div>
        <div ${detailBodyAttrs(`workload:${wd.ctx}:${wd.kind}:${wd.namespace}:${wd.name}:${wd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// GitOps app detail panel (Overview / YAML / Diff / Events)
// ---------------------------------------------------------------------------

function renderGitOpsYamlView(gd: GitOpsDetailState): string {
  return renderYamlPane({
    error: gd.manifestError,
    loaded: !!gd.manifest,
    yaml: currentGitOpsYamlText(gd),
    editableYaml: gd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: gd.showManagedFields,
    toggleHandler: "toggleGitOpsManagedFields",
    searchKind: "GitOps",
    search: gd.yamlSearch,
    searchIndex: gd.yamlSearchIndex,
    scrollId: `gitops-yaml:${esc(gd.ctx)}:${esc(gd.namespace)}:${esc(gd.name)}`,
    target: { ctx: gd.ctx, kind: "Application", namespace: gd.namespace, name: gd.name },
  });
}

function renderNapYamlView(nd: NapDetailState): string {
  return renderYamlPane({
    error: nd.manifestError,
    loaded: !!nd.manifest,
    yaml: currentNapYamlText(nd),
    editableYaml: nd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: nd.showManagedFields,
    toggleHandler: "toggleNapManagedFields",
    searchKind: "Nap",
    search: nd.yamlSearch,
    searchIndex: nd.yamlSearchIndex,
    scrollId: `nap-yaml:${esc(nd.ctx)}:${esc(nd.name)}`,
    target: { ctx: nd.ctx, kind: "NodePool", namespace: "", name: nd.name },
  });
}

function renderNapGraphView(nd: NapDetailState): string {
  const note = `
    <div class="mb-3 text-xs text-ink-muted">
      Summed across every node this pool currently owns — excludes kubelet, runtime and OS overhead, same as the Node detail Graph.
    </div>`;
  return renderMetricsGraphView(nd, "setNapMetricsRange", `nap:${nd.ctx}:${nd.name}`, note);
}

/** How many of a pool's nodes the Overview lists before handing over to the Nodes tab. */
const NAP_NODES_SHOWN = 20;

/** A pool's provisioned amount of one resource, in the unit it is counted in. */
function napQuantity(r: NapResourceUse, v: number): string {
  return r.unit === "millicores" ? formatMillicores(v) : r.unit === "ki" ? formatKi(v) : String(v);
}

/** Karpenter's resource names as people say them. */
function napResourceLabel(name: string): string {
  return name === "cpu" ? "CPU" : name === "nvidia.com/gpu" ? "GPU" : name;
}

/** A budget of `0` or `0%`, which lets no node be disrupted. */
function napBudgetAllowsNone(b: NapBudget): boolean {
  return /^0+%?$/.test(b.nodes.trim());
}

/** What the capacity-type requirement allows, read with its operator. */
function napCapacityText(r: NapRequirement | undefined): string {
  // Karpenter's default when nothing constrains it.
  if (!r || r.operator === "DoesNotExist") return '<span class="text-ink-muted">on-demand — no capacity-type requirement</span>';
  const values = esc(r.values.join(", "));
  if (r.operator === "In") return values || "—";
  if (r.operator === "NotIn") return `anything but ${values}`;
  if (r.operator === "Exists") return "any — spot or on-demand";
  return `${esc(r.operator)} ${values}`;
}

function napBudgetText(b: NapBudget): string {
  const nodes = napBudgetAllowsNone(b) ? "no nodes" : `${esc(b.nodes)} of nodes`;
  const reasons = b.reasons.length ? ` · for ${esc(b.reasons.join(", "))}` : "";
  const when = b.schedule ? ` · from <span class="whitespace-nowrap font-mono">${esc(b.schedule)}</span>${b.duration ? ` for ${esc(b.duration)}` : ""}` : "";
  return `${nodes} at a time${reasons}${when}`;
}

/**
 * The NAP panel's Overview: whether the NodePool is ready and if not why, how
 * close it is to its limits, what nodes it may create, when Karpenter may take
 * them away again, and the nodes it has. All from the one fetched NodePool,
 * plus the Nodes tab's rows when they are loaded.
 */
function renderNapOverviewView(nd: NapDetailState): string {
  if (nd.manifestError) return `<div class="text-sm text-status-critical">${esc(nd.manifestError)}</div>`;
  if (!nd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = nd.manifest.detail;
  const { ctx, name } = nd;
  const red = (html: string) => `<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${html}</div>`;
  const amber = (html: string) => `<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">${html}</div>`;
  const why = (c: PodConditionInfo) => esc([c.reason, c.message].filter(Boolean).join(": "));
  const ready = d.conditions.find((c) => c.condition_type === "Ready");
  const atLimit = d.resources.filter((r) => r.limit !== null && r.used >= r.limit);
  const blocked = d.budgets.some((b) => napBudgetAllowsNone(b) && !b.reasons.length && !b.schedule);

  const banners = [
    ...(ready && ready.status !== "True" ? [red(`Not ready${why(ready) ? ` · ${why(ready)}` : ""}`)] : []),
    // What Ready rolls up, named — it says which part is failing.
    ...d.conditions.filter((c) => c.condition_type !== "Ready" && c.status === "False").map((c) => red(`${esc(c.condition_type)}${why(c) ? ` · ${why(c)}` : ""}`)),
    ...(atLimit.length
      ? [amber(`At its ${esc(atLimit.map((r) => napResourceLabel(r.name)).join(" and "))} limit — Karpenter creates no more nodes from this pool until some go away.`)]
      : []),
    ...(blocked ? [amber("Disruption is blocked — a budget allows no nodes at a time, so Karpenter neither consolidates nor replaces expired or drifted nodes.")] : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const facts = [
    overviewRow("Node class", d.node_class_name ? `${esc(d.node_class_kind || "NodeClass")}/${esc(d.node_class_name)}` : "—"),
    overviewRow("Weight", d.weight !== null ? `<span class="tabular">${d.weight}</span> <span class="text-xs text-ink-muted">higher is tried first</span>` : '<span class="text-ink-muted">unset — tried after any weighted pool</span>'),
    overviewRow("Capacity", napCapacityText(d.requirements.find((r) => r.key === "karpenter.sh/capacity-type"))),
    overviewRow(
      "Consolidation",
      d.consolidate_after === "Never"
        ? '<span class="text-ink-secondary">off — consolidateAfter is Never</span>'
        : `${d.consolidation_policy === "WhenEmpty" ? "empty nodes only" : d.consolidation_policy === "WhenEmptyOrUnderutilized" || d.consolidation_policy === "WhenUnderutilized" ? "empty or underutilized nodes" : esc(d.consolidation_policy)}${d.consolidate_after ? ` <span class="text-xs text-ink-muted">· after ${esc(d.consolidate_after)}</span>` : ""}`,
    ),
    overviewRow("Node lifetime", d.expire_after === "Never" ? '<span class="text-ink-secondary">never expire</span>' : `replaced after <span class="tabular">${esc(d.expire_after)}</span>`),
    ...(d.termination_grace_period ? [overviewRow("Drain timeout", `forced after <span class="tabular">${esc(d.termination_grace_period)}</span>`)] : []),
    overviewRow(
      d.budgets.length > 1 ? `Budgets (${d.budgets.length})` : "Budget",
      `<div class="flex flex-col gap-0.5">${d.budgets.map((b) => `<div>${napBudgetText(b)}</div>`).join("")}</div>${d.budgets_default ? '<div class="text-xs text-ink-muted">Karpenter\'s default — the pool sets none</div>' : ""}`,
    ),
  ].join("");

  // What Karpenter's limits bound is the capacity it has provisioned, not live use.
  const usage = overviewSection(
    "Provisioned",
    d.resources
      .map((r) => {
        // A limit of zero allows nothing, so it is full from the start.
        const pct = r.limit === null ? null : r.limit === 0 ? 100 : Math.min(100, Math.round((r.used / r.limit) * 100));
        return `
        <div class="text-sm">
          <div class="flex items-baseline justify-between gap-3">
            <span class="text-ink-muted">${esc(napResourceLabel(r.name))}</span>
            <span class="tabular">${napQuantity(r, r.used)}${r.limit !== null ? ` <span class="text-ink-muted">of ${napQuantity(r, r.limit)}${pct !== null ? ` · ${pct}%` : ""}</span>` : ' <span class="text-xs text-ink-muted">no limit</span>'}</span>
          </div>
          ${pct !== null ? `<div class="mt-1">${usageBar(pct)}</div>` : ""}
        </div>`;
      })
      .join(""),
  );

  const requirements = d.requirements.length
    ? overviewSection(
        "Requirements",
        `<table class="w-full text-left text-sm"><tbody>${d.requirements
          .map(
            (r) => `
        <tr class="border-t border-gridline/60 align-top first:border-t-0">
          <td class="py-1.5 pr-3 font-mono text-xs">${esc(r.key)}</td>
          <td class="py-1.5 pr-3 text-xs text-ink-muted">${esc(r.operator)}</td>
          <td class="py-1.5">${r.values.length ? overviewChips(r.values) : ""}${r.min_values !== null ? `<div class="mt-1 text-xs text-ink-muted">at least ${r.min_values} must stay possible</div>` : ""}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
      )
    : "";
  const marks = [
    ...(d.taints.length ? [overviewRow("Taints", overviewChips(d.taints))] : []),
    ...(d.startup_taints.length ? [overviewRow("Startup taints", overviewChips(d.startup_taints))] : []),
    ...(d.labels.length ? [overviewRow("Labels", overviewChips(d.labels))] : []),
  ];
  const nodeMarks = marks.length ? overviewSection("On every node", `<div>${marks.join("")}</div>`) : "";

  // From the Nodes tab's rows, so only once they have been loaded.
  const loaded = state.nodes.get(ctx);
  const mine = (loaded ?? []).filter((n) => n.node_pool === name).sort((a, b) => Number(a.ready) - Number(b.ready) || a.name.localeCompare(b.name));
  const nodes = overviewSection(
    loaded ? `Nodes (${mine.length})` : "Nodes",
    !loaded
      ? `<div class="text-xs text-ink-muted">This cluster's nodes have not been loaded yet — open the Nodes tab once.</div>`
      : mine.length === 0
        ? `<div class="text-xs text-ink-muted">None right now — Karpenter creates them when pods need them.</div>`
        : `<table class="w-full text-left text-sm"><tbody>${mine
            .slice(0, NAP_NODES_SHOWN)
            .map(
              (n) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3"><button type="button" onclick="window.__app.openNodeDetail(${jsArg(ctx)},${jsArg(n.name)})" class="text-left text-series-blue hover:underline">${esc(n.name)}</button></td>
          <td class="py-1.5 pr-3 text-xs ${!n.ready ? "text-status-critical" : n.unschedulable ? "text-status-warning" : "text-ink-secondary"}">${n.ready ? "Ready" : "NotReady"}${n.unschedulable ? " · cordoned" : ""}</td>
          <td class="py-1.5 pr-3 text-xs text-ink-muted">${esc(n.instance_type ?? "")}</td>
          <td class="py-1.5 text-right text-xs text-ink-muted" title="${esc(timeTitle("Created", n.created_at))}">${formatAgeDetailed(n.age_days, n.age_seconds)}</td>
        </tr>`,
            )
            .join("")}</tbody></table>${
            mine.length > NAP_NODES_SHOWN
              ? `<button type="button" onclick="window.__app.viewNodesForNodePool(${jsArg(ctx)},${jsArg(name)})" class="self-start text-xs text-series-blue hover:underline">All ${mine.length} in the Nodes tab</button>`
              : ""
          }`,
  );

  // NodeRegistrationHealthy stays Unknown until the pool has launched a node.
  const isHealthy = (c: PodConditionInfo): boolean | null => (c.status === "Unknown" && c.condition_type === "NodeRegistrationHealthy" ? null : c.status === "True");

  return `${banner}<div>${facts}</div>${usage}${requirements}${nodeMarks}${nodes}${renderConditionsSection(d.conditions, isHealthy)}`;
}

function renderNapDetailPanel(): string {
  const nd = state.napDetail;
  if (!nd) return "";

  const tabs: { id: NapDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "events", label: "Events" },
    { id: "graph", label: "Graph" },
  ];

  const body =
    nd.view === "overview"
      ? renderNapOverviewView(nd)
      : nd.view === "yaml"
        ? renderNapYamlView(nd)
        : nd.view === "events"
          ? renderEventsList(`nap-events:${nd.ctx}:${nd.name}`, nd.events, nd.eventsError)
          : renderNapGraphView(nd);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeNapDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(nd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(nd.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(`window.__app.diagnoseNapNodePool(${jsArg(nd.ctx)},${jsArg(nd.name)})`, "node pool")}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeNapDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setNapDetailView(${jsArg(t.id)})"
              data-detail-tab ${nd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${nd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`nap:${nd.ctx}:${nd.name}:${nd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

function renderKedaYamlView(kd: KedaDetailState): string {
  return renderYamlPane({
    error: kd.manifestError,
    loaded: !!kd.manifest,
    yaml: currentKedaYamlText(kd),
    editableYaml: kd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: kd.showManagedFields,
    toggleHandler: "toggleKedaManagedFields",
    searchKind: "Keda",
    search: kd.yamlSearch,
    searchIndex: kd.yamlSearchIndex,
    scrollId: `keda-yaml:${esc(kd.ctx)}:${esc(kd.namespace)}:${esc(kd.kind)}:${esc(kd.name)}`,
    target: { ctx: kd.ctx, kind: kd.kind, namespace: kd.namespace, name: kd.name },
  });
}

function renderKedaGraphView(kd: KedaDetailState): string {
  const note = `
    <div class="mb-3 text-xs text-ink-muted">
      ${esc(`${kd.targetKind}/${kd.targetName}`)} — the workload this autoscaler scales, summed across all its pods. A ScaledObject has no usage of its own; this is the load it reacts to.
    </div>`;
  return renderMetricsGraphView(
    kd,
    "setKedaMetricsRange",
    `keda:${kd.ctx}:${kd.namespace}:${kd.kind}:${kd.name}`,
    note,
  );
}

function renderHpaYamlView(hd: HpaDetailState): string {
  return renderYamlPane({
    error: hd.manifestError,
    loaded: !!hd.manifest,
    yaml: currentHpaYamlText(hd),
    editableYaml: hd.manifest?.yaml_without_managed_fields ?? "",
    showManagedFields: hd.showManagedFields,
    toggleHandler: "toggleHpaManagedFields",
    searchKind: "Hpa",
    search: hd.yamlSearch,
    searchIndex: hd.yamlSearchIndex,
    scrollId: `hpa-yaml:${esc(hd.ctx)}:${esc(hd.namespace)}:${esc(hd.name)}`,
    // Editable like the other panels: min/max are the two fields anyone
    // actually wants to change on an HPA, and `apply_manifest` resolves the
    // kind through discovery, so nothing here is special-cased.
    target: { ctx: hd.ctx, kind: "HorizontalPodAutoscaler", namespace: hd.namespace, name: hd.name },
  });
}

/**
 * Whether a reading is past its target, for the amber mark. Only when both
 * sides are utilization percentages — a raw quantity's units are the metric's
 * own, and comparing them as plain numbers would mislead.
 */
function hpaReadingOverTarget(m: HpaMetricRow): boolean {
  const pct = (v: string) => (/^\d+%$/.test(v) ? Number(v.slice(0, -1)) : null);
  const current = pct(m.current);
  const target = pct(m.target);
  return current !== null && target !== null && current > target;
}

/**
 * The HPA panel's Overview: whether it is scaling and if not why, each metric
 * against its target, how it scales up and down, and what it scales.
 */
function renderHpaOverviewView(hd: HpaDetailState): string {
  if (hd.manifestError) return `<div class="text-sm text-status-critical">${esc(hd.manifestError)}</div>`;
  if (!hd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  // Everything from the one fetched object. The table's row refreshes on its
  // own clock, and mixing it in could pair one revision's replica count with
  // another's condition message.
  const d = hd.manifest.detail;
  const { ctx, namespace } = hd;

  const condition = (type: string) => d.conditions.find((c) => c.condition_type === type);
  const active = condition("ScalingActive");
  const able = condition("AbleToScale");
  const limited = condition("ScalingLimited");
  const failing = [active, able].find((c) => c && c.status !== "True");
  const banners = [
    ...(failing
      ? [`<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">Not scaling · ${esc([failing.reason, failing.message].filter(Boolean).join(": "))}</div>`]
      : []),
    // Held at max is worth a look — it wants more than it may have; held at
    // min is the normal resting state and gets no banner.
    ...(limited?.status === "True" && d.current_replicas >= d.max_replicas
      ? [`<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">Held at its maximum of ${d.max_replicas}${limited.message ? ` · ${esc(limited.message)}` : ""}</div>`]
      : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const tiles = `<div class="mb-3 grid grid-cols-4 gap-2">
        ${replicaTile("Min", d.min_replicas, d.min_replicas)}
        ${replicaTile("Current", d.current_replicas, d.current_replicas, d.current_replicas >= d.max_replicas)}
        ${replicaTile("Desired", d.desired_replicas, d.desired_replicas)}
        ${replicaTile("Max", d.max_replicas, d.max_replicas)}
      </div>`;

  const workloadKinds = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
  const target = workloadKinds.has(d.target_kind)
    ? `<button type="button" onclick="window.__app.openWorkloadDetail(${jsArg(ctx)},${jsArg(d.target_kind)},${jsArg(namespace)},${jsArg(d.target_name)})" class="text-series-blue hover:underline">${esc(d.target_kind)}/${esc(d.target_name)}</button>`
    : `${esc(d.target_kind)}/${esc(d.target_name)}`;
  const facts = [
    overviewRow("Scales", target),
    ...(d.owner_kind
      ? [
          overviewRow(
            "Managed by",
            d.owner_kind === "ScaledObject"
              ? `<button type="button" onclick="window.__app.openKedaDetail(${jsArg(ctx)},${jsArg(namespace)},'ScaledObject',${jsArg(d.owner_name)})" class="text-series-blue hover:underline">KEDA ScaledObject ${esc(d.owner_name)}</button> <span class="text-xs text-ink-muted">edit that, not this</span>`
              : `${esc(d.owner_kind)}/${esc(d.owner_name)}`,
          ),
        ]
      : []),
    overviewRow(
      "Last scaled",
      d.last_scale_at ? `<span title="${esc(timeTitle("Scaled", d.last_scale_at))}">${relativeTime(d.last_scale_at)}</span>` : '<span class="text-ink-muted">never</span>',
    ),
  ].join("");

  const metrics = overviewSection(
    "Metrics",
    d.metrics.length === 0
      ? `<div class="text-xs text-ink-muted">No metrics — it scales on nothing.</div>`
      : `<table class="w-full text-left text-sm">
          <thead class="text-xs text-ink-muted"><tr><th class="py-1 pr-3 font-normal">Metric</th><th class="py-1 pr-3 font-normal">Current</th><th class="py-1 font-normal">Target</th></tr></thead>
          <tbody>${d.metrics
            .map((m) => {
              const unknown = m.current === "<unknown>";
              return `
            <tr class="border-t border-gridline/60">
              <td class="py-1.5 pr-3"><span class="font-mono text-xs">${esc(m.name)}</span> <span class="text-xs text-ink-muted">${esc(m.kind)}</span></td>
              <td class="py-1.5 pr-3 tabular ${unknown ? "text-status-critical" : hpaReadingOverTarget(m) ? "text-status-warning" : ""}">${unknown ? "unknown — no reading" : esc(m.current)}</td>
              <td class="py-1.5 tabular">${esc(m.target)}</td>
            </tr>`;
            })
            .join("")}</tbody>
        </table>`,
  );

  const behavior = overviewSection(
    d.behavior_is_default ? "Behavior (Kubernetes defaults)" : "Behavior",
    `<div class="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-sm">
      <span class="text-ink-muted">Scale up</span><div>${d.scale_up.map((l) => `<div>${esc(l)}</div>`).join("")}</div>
      <span class="text-ink-muted">Scale down</span><div>${d.scale_down.map((l) => `<div>${esc(l)}</div>`).join("")}</div>
    </div>`,
  );

  // ScalingLimited=True is a bound being reached, not a fault: neutral. False
  // is the plain healthy case; Unknown is no verdict either way: neutral.
  const isHealthy = (c: PodConditionInfo): boolean | null =>
    c.condition_type === "ScalingLimited" ? (c.status === "False" ? true : null) : c.status === "True";
  return `${banner}${tiles}<div>${facts}</div>${metrics}${behavior}${renderConditionsSection(d.conditions, isHealthy)}`;
}

function renderHpaDetailPanel(): string {
  const hd = state.hpaDetail;
  if (!hd) return "";

  const tabs: { id: HpaDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "events", label: "Events" },
  ];

  const body =
    hd.view === "overview"
      ? renderHpaOverviewView(hd)
      : hd.view === "yaml"
      ? renderHpaYamlView(hd)
      : renderEventsList(`hpa-events:${hd.ctx}:${hd.namespace}:${hd.name}`, hd.events, hd.eventsError);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeHpaDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(hd.name)}</div>
            <div class="truncate text-xs text-ink-muted">HorizontalPodAutoscaler · ${esc(hd.namespace)} · ${esc(hd.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(`window.__app.diagnoseHpa(${jsArg(hd.ctx)},${jsArg(hd.namespace)},${jsArg(hd.name)})`, "autoscaler")}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeHpaDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setHpaDetailView(${jsArg(t.id)})"
              data-detail-tab ${hd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${hd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`hpa:${hd.ctx}:${hd.namespace}:${hd.name}:${hd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

/**
 * Past this many characters a revealed value is shown truncated. A Helm
 * release Secret's one key can run to megabytes, and all of it would go into
 * the DOM on every render. Copy still copies the whole value.
 */
const SECRET_REVEAL_DISPLAY_CHARS = 20_000;

const SECRET_ACTION_BUTTON =
  "rounded border border-gridline px-2 py-1 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary";

/** The editor for a key being added or changed: its value as text or base64, and Save / Cancel. */
function renderSecretKeyEditor(e: SecretKeyEdit): string {
  if (e.status === "loading") return `<span class="text-xs text-ink-muted">Reading the current value…</span>`;
  if (e.status === "error") {
    return `<div class="flex items-center justify-between gap-2"><span class="text-xs text-status-critical">${esc(e.error ?? "")}</span><button type="button" onclick="window.__app.cancelSecretKeyEdit()" class="${SECRET_ACTION_BUTTON}">Close</button></div>`;
  }
  // Recorded on input without a render: rebuilding the field on each
  // keystroke would drop the caret. A background refresh still rebuilds it:
  // `data-filter-key` is the identity render restores focus and caret by,
  // and `data-scroll-id` the textarea's scroll position.
  return `
    <div class="flex flex-col gap-2">
      ${
        e.isNew
          ? `<input type="text" placeholder="Key name" value="${esc(e.key)}" data-secret-edit-key data-filter-key="secret-edit-key" spellcheck="false" autocomplete="off"
               oninput="window.__app.setSecretEditKey(this.value)"
               class="w-64 rounded border border-gridline bg-surface-1 px-2 py-1 font-mono text-xs text-ink-primary outline-none focus:border-series-blue" />`
          : ""
      }
      <textarea data-secret-edit-value data-filter-key="secret-edit-value" data-scroll-id="secret-edit-value" rows="${Math.min(16, Math.max(3, e.draft.split("\n").length + 1))}" spellcheck="false" autocomplete="off"
        placeholder="${e.base64 ? "The value, base64-encoded" : "The value"}"
        oninput="window.__app.setSecretEditDraft(this.value)"
        class="w-full select-text rounded border border-gridline bg-surface-1 p-2 font-mono text-xs text-ink-primary outline-none focus:border-series-blue">${esc(e.draft)}</textarea>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label class="flex items-center gap-1.5 text-xs text-ink-secondary" title="For a binary value, which text cannot carry: the field holds its base64 and the Secret gets the decoded bytes">
          <input type="checkbox" ${e.base64 ? "checked" : ""} onchange="window.__app.setSecretEditBase64(this.checked)" />
          Value is base64 (binary)
        </label>
        <div class="flex items-center gap-2">
          <button type="button" onclick="window.__app.cancelSecretKeyEdit()" class="${SECRET_ACTION_BUTTON}">Cancel</button>
          ${writeActionButton(e.isNew ? "Add…" : "Save…", "Review the change before it is written", "window.__app.reviewSecretKeyEdit()")}
        </div>
      </div>
    </div>`;
}

function externalSecretLink(sd: SecretDetailState, name: string): string {
  return `<button type="button" onclick="window.__app.openExternalSecretDetail(${jsArg(sd.ctx)},${jsArg(sd.namespace)},${jsArg(name)})" class="text-series-blue hover:underline">${esc(name)}</button>`;
}

function renderSecretKeysView(sd: SecretDetailState): string {
  if (sd.detailError) return `<div class="text-sm text-status-critical">${esc(sd.detailError)}</div>`;
  if (!sd.detail) return `<div class="text-sm text-ink-muted">Loading…</div>`;

  const notEditable = secretNotEditable(sd);
  // Linked here, where the missing Edit buttons would otherwise go unexplained.
  const writers = sd.detail.overview.immutable || sd.detail.overview.secret_type === "helm.sh/release.v1" ? [] : sd.detail.overview.external_secrets;
  const edit = sd.edit;
  const newCard = edit?.isNew
    ? `<div class="rounded-md border border-series-blue bg-surface-2 p-3"><div class="mb-2 text-xs font-medium text-ink-primary">New key</div>${renderSecretKeyEditor(edit)}</div>`
    : "";
  const addButton = notEditable || edit ? "" : writeActionButton("Add key", "Add a key to this Secret", "window.__app.addSecretKey()");
  if (sd.detail.keys.length === 0) {
    return `
      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2"><div class="text-sm text-ink-muted">This Secret has no keys.${
          writers.length
            ? ` <span class="text-xs">Written by ExternalSecret ${writers.map((w) => externalSecretLink(sd, w)).join(", ")}: change it in the store.</span>`
            : notEditable && notEditable !== "Loading…"
              ? ` <span class="text-xs">${esc(notEditable)}</span>`
              : ""
        }</div>${addButton}</div>
        ${newCard}
      </div>`;
  }

  const query = sd.keySearch.trim().toLowerCase();
  const shown = query ? sd.detail.keys.filter((k) => k.name.toLowerCase().includes(query)) : sd.detail.keys;
  const total = sd.detail.keys.length;

  const cards = shown.map((k) => {
    const r = sd.revealed.get(k.name);
    const arg = jsArg(k.name);
    let value: string;
    let actions: string;
    const editing = edit && !edit.isNew && edit.key === k.name;
    // Offered only for a Secret whose keys can change, and inert until write mode is on.
    const writeActions = notEditable || edit
      ? ""
      : `${writeActionButton("Edit", "Change this key's value", `window.__app.editSecretKey(${arg})`)}${writeActionButton("Remove", "Remove this key from the Secret", `window.__app.removeSecretKey(${arg})`, true)}`;
    if (editing) {
      value = renderSecretKeyEditor(edit);
      actions = "";
    } else if (!r) {
      value = `<span class="select-none tracking-widest text-ink-muted">••••••••</span>`;
      actions = `<button type="button" title="Show this value — it will be visible on screen" onclick="window.__app.revealSecretKey(${arg})" class="${SECRET_ACTION_BUTTON}">Reveal</button>`;
    } else if (r.status === "loading") {
      value = `<span class="text-xs text-ink-muted">Fetching…</span>`;
      actions = `<button type="button" onclick="window.__app.hideSecretKey(${arg})" class="${SECRET_ACTION_BUTTON}">Cancel</button>`;
    } else if (r.status === "error") {
      value = `<span class="text-xs text-status-critical">${esc(r.error)}</span>`;
      actions = `<button type="button" onclick="window.__app.revealSecretKey(${arg})" class="${SECRET_ACTION_BUTTON}">Retry</button>`;
    } else {
      const text = r.value.text;
      const truncated = text !== null && text.length > SECRET_REVEAL_DISPLAY_CHARS;
      value =
        text === null
          ? `<span class="text-xs text-ink-muted">Binary value, ${formatBytes(r.value.bytes)} — not shown as text. Copy copies it as base64.</span>`
          : `<pre data-scroll-id="secret-value:${esc(sd.ctx)}:${esc(sd.namespace)}:${esc(sd.name)}:${esc(k.name)}" class="max-h-48 select-text overflow-auto whitespace-pre-wrap break-all rounded border border-gridline bg-surface-1 p-2 text-xs text-ink-primary">${esc(truncated ? text.slice(0, SECRET_REVEAL_DISPLAY_CHARS) : text)}</pre>${
              truncated
                ? `<div class="mt-1 text-xs text-ink-muted">Showing the first ${SECRET_REVEAL_DISPLAY_CHARS.toLocaleString()} of ${text.length.toLocaleString()} characters. Copy copies all of it.</div>`
                : ""
            }`;
      actions = `
        <button type="button" onclick="window.__app.copySecretKey(${arg})" class="${SECRET_ACTION_BUTTON}">Copy</button>
        <button type="button" onclick="window.__app.hideSecretKey(${arg})" class="${SECRET_ACTION_BUTTON}">Hide</button>`;
    }
    const focused = sd.keyCursor === k.name;
    return `
      <div ${focused ? "data-secret-key-focused" : ""} class="rounded-md border ${focused || editing ? "border-series-blue" : "border-gridline"} bg-surface-2 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0">
            <span class="break-all font-mono text-xs text-ink-primary">${highlightSearchMatches(esc(k.name), query, -1)}</span>
            <span class="ml-2 text-xs text-ink-muted">${formatBytes(k.bytes)}</span>
          </div>
          <div class="flex shrink-0 items-center gap-2">${actions}${writeActions}</div>
        </div>
        <div class="mt-2">${value}</div>
      </div>`;
  });

  // `data-detail-search` puts it under Cmd+F like every other panel's search
  // box; `data-filter-key` keeps focus and caret across the re-render each
  // keystroke causes.
  const search = `
    <div class="flex items-center gap-2">
      <input
        type="text"
        placeholder="Filter keys…"
        value="${esc(sd.keySearch)}"
        data-detail-search
        data-filter-key="secret-key-search"
        oninput="window.__app.setSecretKeySearch(this.value)"
        class="w-48 rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
      />
      <span class="w-16 whitespace-nowrap text-right tabular text-xs text-ink-muted">${query ? `${shown.length} of ${total}` : `${total} key${total === 1 ? "" : "s"}`}</span>
    </div>`;

  return `
    <div class="flex flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 text-xs text-ink-muted">Values stay hidden until you reveal one, and are fetched only then. Closing this panel forgets every revealed value. ↑ ↓ pick a key, Enter reveals or hides it.${
          writers.length
            ? ` Written by ExternalSecret ${writers.map((w) => externalSecretLink(sd, w)).join(", ")}: its keys can't be changed here, since ESO puts the store's values back at its next refresh. Change the value in the store.`
            : notEditable && notEditable !== "Loading…"
              ? ` ${esc(notEditable)}`
              : " In write mode, Edit changes one key at a time."
        }</div>
        <div class="flex items-center gap-2">${addButton}${search}</div>
      </div>
      ${newCard}
      ${shown.length ? cards.join("") : `<div class="text-sm text-ink-muted">No keys match “${esc(sd.keySearch.trim())}”.</div>`}
    </div>`;
}

/** Days left before a certificate within which the Overview warns. */
const CERT_WARN_DAYS = 30;

/**
 * What each built-in Secret type holds, in words. A Map, not an object: a
 * custom type named `constructor` must not find a prototype method.
 */
const SECRET_TYPE_MEANING = new Map<string, string>(
  Object.entries({
  Opaque: "arbitrary keys",
  "kubernetes.io/tls": "a TLS certificate and its private key",
  "kubernetes.io/dockerconfigjson": "credentials for pulling images from a registry",
  "kubernetes.io/dockercfg": "credentials for pulling images (the legacy format)",
  "kubernetes.io/service-account-token": "an API token for a service account",
  "kubernetes.io/basic-auth": "a username and password",
  "kubernetes.io/ssh-auth": "an SSH private key",
  "bootstrap.kubernetes.io/token": "a token nodes use to join the cluster",
  "helm.sh/release.v1": "one revision of a Helm release — the Helm tab reads it",
  }),
);

/** A certificate's expiry against now: past, close, or comfortably ahead. */
function certExpiry(notAfter: string | null): { tone: string; text: string; days: number | null } {
  if (!notAfter) return { tone: "text-ink-muted", text: "no expiry recorded", days: null };
  const days = (Date.parse(notAfter) - Date.now()) / 86_400_000;
  // Rounded to the nearest unit, so two renders a moment apart agree.
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const a = Math.abs(days);
  const span = a < 1 ? "less than a day" : a < 60 ? unit(Math.round(a), "day") : a < 730 ? unit(Math.round(a / 30.44), "month") : unit(Math.round(a / 365.25), "year");
  if (days < 0) return { tone: "text-status-critical", text: `expired ${span} ago`, days };
  return { tone: days < CERT_WARN_DAYS ? "text-status-warning" : "text-ink-secondary", text: `expires in ${span}`, days };
}

/** `CN=api, O=x` → `api`, or the whole name when it has no CN. */
function commonName(dn: string): string {
  return dn.split(", ").find((p) => p.startsWith("CN="))?.slice(3) || dn;
}

/**
 * The Secrets panel's Overview: what the Secret's type holds, who writes it,
 * and — read in Rust, never shipped as values — its certificates with their
 * names and expiry, and a pull secret's registries.
 */
function renderSecretOverviewView(sd: SecretDetailState): string {
  if (sd.detailError) return `<div class="text-sm text-status-critical">${esc(sd.detailError)}</div>`;
  if (!sd.detail) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const o = sd.detail.overview;
  const { ctx, namespace } = sd;

  // Each key's leaf, which the backend picks out of the whole bundle: the one
  // whose expiry breaks whatever uses it. A bundle of CAs has none.
  const leaves = o.certificates.flatMap((k) => (k.leaf ? [{ key: k.key, cert: k.leaf, expiry: certExpiry(k.leaf.not_after) }] : []));
  const banners = leaves
    .filter((l) => l.expiry.days !== null && l.expiry.days < CERT_WARN_DAYS)
    .map((l) => {
      const bad = l.expiry.days! < 0;
      return `<div class="rounded-md border ${bad ? "border-status-critical/40 bg-status-critical/10 text-status-critical" : "border-status-warning/40 bg-status-warning/10 text-status-warning"} p-3 text-sm">
        The certificate in <span class="font-mono">${esc(l.key)}</span> (${esc(commonName(l.cert.subject))}) ${esc(l.expiry.text)}
        <span title="${esc(timeTitle("Expires", l.cert.not_after))}">· ${esc(exactTime(l.cert.not_after).split("\n")[0])}</span>
      </div>`;
    });
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  // Owners and the token's account live in the Secret's own namespace.
  const serviceAccountLink = (name: string) =>
    `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'ServiceAccount',${jsArg(namespace)},${jsArg(name)})" class="text-series-blue hover:underline">${esc(name)}</button>`;
  const ownerLink = (kind: string, name: string) =>
    kind === "ExternalSecret"
      ? `<button type="button" onclick="window.__app.openExternalSecretDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(name)})" class="text-series-blue hover:underline">${esc(name)}</button>`
      : kind === "ServiceAccount"
        ? serviceAccountLink(name)
        : esc(name);
  const helmRow = o.helm_release ? state.helm.get(ctx)?.find((r) => r.namespace === (o.helm_namespace || namespace) && r.name === o.helm_release) : undefined;
  const writers = [
    ...o.owners.map((w) => overviewRow(w.kind, `${ownerLink(w.kind, w.name)} <span class="text-xs text-ink-muted">owns it</span>`)),
    // Merge and Orphan: ESO writes it without owning it.
    ...o.external_secrets
      .filter((n) => !o.owners.some((w) => w.kind === "ExternalSecret" && w.name === n))
      .map((n) => overviewRow("ExternalSecret", `${ownerLink("ExternalSecret", n)} <span class="text-xs text-ink-muted">writes it</span>`)),
    ...(o.helm_release
      ? [
          overviewRow(
            "Helm release",
            helmRow
              ? `<button type="button" onclick="window.__app.openHelmDetail(${jsArg(ctx)},${jsArg(helmRow.namespace)},${jsArg(helmRow.name)},${helmRow.revision})" class="text-series-blue hover:underline">${esc(o.helm_release)}</button>`
              : esc(o.helm_release),
          ),
        ]
      : []),
    ...(o.cert_manager_certificate
      ? [
          overviewRow(
            "cert-manager",
            `Certificate <span class="font-mono">${esc(o.cert_manager_certificate)}</span>${o.cert_manager_issuer ? ` <span class="text-xs text-ink-muted">· from ${esc(o.cert_manager_issuer_kind || "Issuer")} ${esc(o.cert_manager_issuer)}</span>` : ""}`,
          ),
        ]
      : []),
    ...(o.service_account
      ? [overviewRow("Service account", `${serviceAccountLink(o.service_account)} <span class="text-xs text-ink-muted">its token</span>`)]
      : []),
    ...(o.managed_by && !o.helm_release ? [overviewRow("Managed by", esc(o.managed_by))] : []),
  ];

  const keys = sd.detail.keys;
  const facts = [
    overviewRow("Type", `<span class="font-mono text-xs">${esc(o.secret_type)}</span>${SECRET_TYPE_MEANING.has(o.secret_type) ? `<div class="text-xs text-ink-secondary">${esc(SECRET_TYPE_MEANING.get(o.secret_type)!)}</div>` : ""}`),
    overviewRow(
      "Keys",
      `<span class="tabular">${keys.length}</span> <span class="text-xs text-ink-muted">· ${formatBytes(keys.reduce((n, k) => n + k.bytes, 0))} · values under Keys</span>`,
    ),
    ...(o.registries.length ? [overviewRow("Registries", overviewChips(o.registries))] : []),
    overviewRow("Immutable", o.immutable ? "yes" : "no"),
    ...(o.created_at ? [overviewRow("Created", esc(exactTime(o.created_at).replace("\n", " · ")))] : []),
  ].join("");

  const writtenBy = overviewSection("Written by", writers.length ? `<div>${writers.join("")}</div>` : `<div class="text-xs text-ink-muted">Nothing records a writer — no owner, Helm release or cert-manager annotation.</div>`);

  const certSection = o.certificates.length
    ? overviewSection(
        "Certificates",
        o.certificates
          .map(
            (k) => `
        <div class="rounded-md border border-gridline bg-surface-1 p-3">
          <div class="mb-2 flex items-center justify-between gap-2 text-xs">
            <span class="font-mono text-ink-primary">${esc(k.key)}</span>
            <span class="text-ink-muted">${k.total === 1 ? "1 certificate" : `${k.total} certificates${k.total > k.certificates.length ? ` · first ${k.certificates.length} shown` : ""}`}</span>
          </div>
          ${k.certificates
            .map((c, i) => {
              const e = certExpiry(c.not_after);
              // No self-signed badge: matching names do not prove it, and nothing here verifies signatures.
              return `
          <div class="${i ? "mt-2 border-t border-gridline/60 pt-2" : ""} text-sm">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="min-w-0 break-all text-ink-primary">${esc(commonName(c.subject))}${c.is_ca ? ' <span class="rounded bg-surface-3 px-1 text-xs text-ink-secondary">CA</span>' : ""}</span>
              <span class="text-xs ${e.tone}" title="${esc(timeTitle("Valid until", c.not_after))}">${esc(e.text)}</span>
            </div>
            <div class="text-xs text-ink-muted" title="${esc(c.issuer)}">issued by ${esc(commonName(c.issuer))}</div>
            ${c.sans.length ? `<div class="mt-1">${overviewChips(c.sans)}</div>` : ""}
          </div>`;
            })
            .join("")}
        </div>`,
          )
          .join(""),
      )
    : "";

  return `${banner}<div>${facts}</div>${writtenBy}${certSection}`;
}

function renderSecretDetailPanel(): string {
  const sd = state.secretDetail;
  if (!sd) return "";

  const tabs: { id: SecretDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "keys", label: "Keys" },
    { id: "yaml", label: "YAML" },
  ];

  const body =
    sd.view === "overview"
      ? renderSecretOverviewView(sd)
      : sd.view === "keys"
      ? renderSecretKeysView(sd)
      : renderYamlPane({
          error: sd.detailError,
          loaded: !!sd.detail,
          yaml: currentSecretYamlText(sd),
          editableYaml: "",
          showManagedFields: sd.showManagedFields,
          toggleHandler: "toggleSecretManagedFields",
          searchKind: "Secret",
          search: sd.yamlSearch,
          searchIndex: sd.yamlSearchIndex,
          scrollId: `secret-yaml:${esc(sd.ctx)}:${esc(sd.namespace)}:${esc(sd.name)}`,
          target: { ctx: sd.ctx, kind: "Secret", namespace: sd.namespace, name: sd.name },
          readOnly: true,
        });

  // The write-mode toggle, as in every panel that can change the cluster:
  // the Keys view changes one key at a time.
  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeSecretDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(sd.name)}</div>
            <div class="truncate text-xs text-ink-muted">Secret · ${esc(sd.secretType)} · ${esc(sd.namespace)} · ${esc(sd.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${writeModeToggle(true)}
            ${claudeDiagnoseButton(`window.__app.diagnoseConfig(${jsArg(sd.ctx)},'Secret',${jsArg(sd.namespace)},${jsArg(sd.name)})`, "secret")}
            <button type="button" onclick="window.__app.closeSecretDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setSecretDetailView(${jsArg(t.id)})"
              data-detail-tab ${sd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${sd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`secret:${sd.ctx}:${sd.namespace}:${sd.name}:${sd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

function renderExternalSecretKeysView(ed: ExternalSecretDetailState): string {
  if (ed.detailError) return `<div class="text-sm text-status-critical">${esc(ed.detailError)}</div>`;
  if (!ed.detail) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const { mappings: allMappings, data_from: allDataFrom } = ed.detail;
  if (allMappings.length === 0 && allDataFrom.length === 0) {
    return `<div class="text-sm text-ink-muted">This ExternalSecret maps no keys.</div>`;
  }
  const query = ed.keySearch.trim().toLowerCase();
  const hit = (...fields: string[]) => !query || fields.some((f) => f.toLowerCase().includes(query));
  const mappings = allMappings.filter((m) => hit(m.secret_key, m.remote_key, m.property));
  const data_from = allDataFrom.filter((d) => hit(d));
  const mark = (text: string) => highlightSearchMatches(esc(text), query, -1);
  // Only when some entry pins one: a column that is empty on every row is noise.
  // Decided over every mapping, not the filtered ones, so the columns do not
  // come and go as the reader types.
  const withVersion = allMappings.some((m) => m.version);
  const table = mappings.length
    ? `
      <table class="data-table">
        <thead><tr><th>Secret key</th><th>Remote key</th><th>Property</th>${withVersion ? "<th>Version</th>" : ""}</tr></thead>
        <tbody>
          ${mappings
            .map(
              (m) => `
            <tr>
              <td class="font-mono text-ink-primary" title="${esc(m.secret_key)}">${mark(m.secret_key)}</td>
              <td class="font-mono" title="${esc(m.remote_key)}">${mark(m.remote_key)}</td>
              <td class="font-mono" title="${esc(m.property)}">${m.property ? mark(m.property) : '<span class="text-ink-muted">—</span>'}</td>
              ${withVersion ? `<td class="font-mono">${esc(m.version) || '<span class="text-ink-muted">latest</span>'}</td>` : ""}
            </tr>`,
            )
            .join("")}
        </tbody>
      </table>`
    : "";
  const from = data_from.length
    ? `
      <div>
        <div class="mb-1 text-xs font-medium text-ink-secondary">dataFrom <span class="font-normal text-ink-muted">— each adds any number of keys, known only once synced</span></div>
        <ul class="flex flex-col gap-1">${data_from.map((d) => `<li class="rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary">${mark(d)}</li>`).join("")}</ul>
      </div>`
    : "";
  // Same markup as the Secret panel's key filter: `data-detail-search` for
  // Cmd+F and for Escape stepping out of it before closing the panel,
  // `data-filter-key` so focus and caret survive each keystroke's re-render.
  const total = allMappings.length;
  const search = `
    <div class="flex items-center gap-2">
      <input
        type="text"
        placeholder="Filter keys…"
        value="${esc(ed.keySearch)}"
        data-detail-search
        data-filter-key="externalsecret-key-search"
        oninput="window.__app.setExternalSecretKeySearch(this.value)"
        class="w-48 rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
      />
      <span class="w-16 whitespace-nowrap text-right tabular text-xs text-ink-muted">${query ? `${mappings.length} of ${total}` : `${total} key${total === 1 ? "" : "s"}`}</span>
    </div>`;
  const nothing = mappings.length === 0 && data_from.length === 0;
  return `
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="min-w-0 text-xs text-ink-muted">Where each key of the Secret comes from. References only — the values live in the store.</div>
        ${search}
      </div>
      ${nothing ? `<div class="text-sm text-ink-muted">Nothing matches “${esc(ed.keySearch.trim())}”.</div>` : `${table}${from}`}
    </div>`;
}

/** What each creation policy does to the target Secret. */
const ES_CREATION_POLICY: Record<string, string> = {
  Owner: "ESO creates it and owns it — deleted with this ExternalSecret",
  Orphan: "ESO creates it but does not own it — it outlives this ExternalSecret",
  Merge: "ESO only merges keys into a Secret that must already exist",
  None: "ESO writes nothing — the sync is for reading only",
};

/** What each deletion policy does when the values are deleted in the store. */
const ES_DELETION_POLICY: Record<string, string> = {
  Retain: "the Secret keeps its last values",
  Delete: "the Secret is deleted once every remote value is gone",
  Merge: "keys whose remote value is gone are removed; the Secret stays",
};

/**
 * The ExternalSecret panel's Overview: whether it syncs and if not why —
 * alongside its store's own health, the usual cause — what it writes where
 * and how, and its conditions. Facts come from the fetched object; the store
 * and target Secret from their tabs' lists, fetched if never loaded.
 */
function renderExternalSecretOverviewView(ed: ExternalSecretDetailState): string {
  if (ed.detailError) return `<div class="text-sm text-status-critical">${esc(ed.detailError)}</div>`;
  if (!ed.detail) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const o = ed.detail.overview;
  const e = o.info;
  const { ctx, namespace } = ed;
  const storeNs = e.store_kind === "ClusterSecretStore" ? "" : namespace;
  const store = state.secretStores.get(ctx)?.stores.find((s) => s.kind === e.store_kind && s.namespace === storeNs && s.name === e.store_name);
  const secrets = state.secrets.get(ctx);
  const target = secrets?.find((s) => s.namespace === namespace && s.name === e.target_name);
  const loading = (tab: TabId) => ed.listsLoading.includes(tab);

  const banners = [
    ...(!e.ready
      ? [`<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(externalSecretStatus(e))}${e.message ? ` · ${esc(e.message)}` : ""}</div>`]
      : []),
    ...(store && !store.ready
      ? [
          `<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">Its ${esc(e.store_kind)} ${esc(e.store_name)} is not ready${store.reason ? ` · ${esc(store.reason)}` : ""}${store.message ? `: ${esc(store.message)}` : ""}</div>`,
        ]
      : []),
    // ESO creates the Secret for every policy but Merge and None, which expect it to exist.
    ...(secrets && !target && (o.creation_policy === "Merge" || o.creation_policy === "None")
      ? [`<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">The Secret ${esc(e.target_name)} does not exist, and with creationPolicy ${esc(o.creation_policy)} ESO will not create it.</div>`]
      : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const storeLink = `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},${jsArg(e.store_kind)},${jsArg(storeNs)},${jsArg(e.store_name)})" class="text-series-blue hover:underline">${esc(e.store_name)}</button>`;
  const storeState = store
    ? `<span class="${store.ready ? "text-ink-secondary" : "text-status-critical"}">${store.ready ? "ready" : "not ready"}</span>${store.provider ? ` · ${esc(store.provider)}` : ""}${store.target ? `<div class="break-all text-ink-muted">${esc(store.target)}</div>` : ""}`
    : loading("secretstores")
      ? "loading…"
      : ed.listErrors.secretstores
        ? `<span class="text-status-critical">${esc(ed.listErrors.secretstores)}</span>`
        : // One store kind may have failed to list while the other succeeded:
          // then absence proves nothing, so say why rather than "not found".
          state.secretStores.get(ctx)?.error
          ? `<span class="text-status-warning">not listed — ${esc(state.secretStores.get(ctx)!.error!)}</span>`
          : state.secretStores.has(ctx)
            ? '<span class="text-status-warning">not found on this cluster</span>'
          : "";
  const targetLink = `<button type="button" onclick="window.__app.openSecretDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(e.target_name)},${jsArg(target?.secret_type ?? e.target_type)})" class="text-series-blue hover:underline">${esc(e.target_name)}</button>`;
  const targetState = target
    ? `${esc(target.secret_type)} · ${target.keys ? `${target.keys.length} key${target.keys.length === 1 ? "" : "s"}` : "keys not listed"}`
    : loading("secrets")
      ? "loading…"
      : ed.listErrors.secrets
        ? `<span class="text-ink-muted" title="${esc(ed.listErrors.secrets)}">Secrets cannot be listed here</span>`
        : secrets
          ? '<span class="text-status-warning">does not exist</span>'
          : "";
  const interval = e.refresh_interval.replace(/(\d+h)0m0s$/, "$1").replace(/(\d+m)0s$/, "$1");

  const facts = [
    overviewRow(
      "Status",
      `<span class="${e.ready ? "text-status-good" : "text-status-critical"}">${esc(externalSecretStatus(e))}</span> <span class="text-xs text-ink-muted" title="${esc(timeTitle("Last synced", e.last_refresh))}">${e.last_refresh ? `· last sync ${relativeTime(e.last_refresh)}` : "· never synced"}</span>`,
    ),
    overviewRow("Store", `${esc(e.store_kind)} ${storeLink}${storeState ? `<div class="text-xs">${storeState}</div>` : ""}`),
    overviewRow("Target Secret", `${targetLink}${targetState ? `<div class="text-xs text-ink-secondary">${targetState}</div>` : ""}`),
    overviewRow(
      "Refresh",
      o.refresh_policy === "Periodic"
        ? interval === "0" || interval === "0s"
          ? "once — refreshInterval is 0"
          : `every ${esc(interval || "1h")}${e.refresh_interval ? "" : ' <span class="text-xs text-ink-muted">· ESO\'s default</span>'}`
        : o.refresh_policy === "OnChange"
          ? "only when this ExternalSecret changes"
          : o.refresh_policy === "CreatedOnce"
            ? "once, when the Secret is created"
            : esc(o.refresh_policy),
    ),
    overviewRow("Keys", `<span class="tabular">${e.data_count}</span> mapped${e.data_from_count ? ` · <span class="tabular">${e.data_from_count}</span> dataFrom` : ""} <button type="button" onclick="window.__app.setExternalSecretDetailView('keys')" class="ml-1 text-xs text-series-blue hover:underline">Show</button>`),
    overviewRow("Creation", `${esc(o.creation_policy)}${ES_CREATION_POLICY[o.creation_policy] ? `<div class="text-xs text-ink-secondary">${esc(ES_CREATION_POLICY[o.creation_policy])}</div>` : ""}`),
    overviewRow("If remote values go", `${esc(o.deletion_policy)}${ES_DELETION_POLICY[o.deletion_policy] ? `<div class="text-xs text-ink-secondary">${esc(ES_DELETION_POLICY[o.deletion_policy])}</div>` : ""}`),
    ...(o.template
      ? [
          overviewRow(
            "Template",
            `engine ${esc(o.template_engine)} · ${o.template_merge_policy === "Merge" ? "merged with the fetched keys" : "replaces the fetched keys"}${o.template_keys.length ? `<div class="mt-1">${overviewChips(o.template_keys)}</div>` : ""}`,
          ),
        ]
      : []),
    ...(o.target_immutable ? [overviewRow("Immutable", "yes — the Secret cannot change once written")] : []),
    ...(e.created_at ? [overviewRow("Created", esc(exactTime(e.created_at).replace("\n", " · ")))] : []),
  ].join("");

  return `${banner}<div>${facts}</div>${renderConditionsSection(o.conditions)}`;
}

function renderExternalSecretDetailPanel(): string {
  const ed = state.externalSecretDetail;
  if (!ed) return "";

  const tabs: { id: ExternalSecretDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "keys", label: "Keys" },
    { id: "yaml", label: "YAML" },
    { id: "events", label: "Events" },
  ];

  const body =
    ed.view === "overview"
      ? renderExternalSecretOverviewView(ed)
      : ed.view === "keys"
      ? renderExternalSecretKeysView(ed)
      : ed.view === "yaml"
        ? renderYamlPane({
            error: ed.detailError,
            loaded: !!ed.detail,
            yaml: currentExternalSecretYamlText(ed),
            editableYaml: ed.detail?.manifest.yaml_without_managed_fields ?? "",
            showManagedFields: ed.showManagedFields,
            toggleHandler: "toggleExternalSecretManagedFields",
            searchKind: "ExternalSecret",
            search: ed.yamlSearch,
            searchIndex: ed.yamlSearchIndex,
            scrollId: `externalsecret-yaml:${esc(ed.ctx)}:${esc(ed.namespace)}:${esc(ed.name)}`,
            // Editable like the other CRD panels: it holds references, not
            // values, so there is nothing redacted to write back.
            target: { ctx: ed.ctx, kind: "ExternalSecret", namespace: ed.namespace, name: ed.name },
          })
        : renderEventsList(`externalsecret-events:${ed.ctx}:${ed.namespace}:${ed.name}`, ed.events, ed.eventsError);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeExternalSecretDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(ed.name)}</div>
            <div class="truncate text-xs text-ink-muted">ExternalSecret · ${esc(ed.namespace)} · ${esc(ed.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(`window.__app.diagnoseExternalSecret(${jsArg(ed.ctx)},${jsArg(ed.namespace)},${jsArg(ed.name)})`, "external secret")}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeExternalSecretDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setExternalSecretDetailView(${jsArg(t.id)})"
              data-detail-tab ${ed.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${ed.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`externalsecret:${ed.ctx}:${ed.namespace}:${ed.name}:${ed.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

/** A trigger's health as KEDA reports it, or that it has not. */
function kedaTriggerHealth(t: KedaTriggerInfo): string {
  // KEDA's own spelling: Happy or Failing.
  if (t.health === "Failing")
    return `<span class="rounded bg-status-critical/15 px-1.5 py-0.5 text-xs text-status-critical">failing${t.failures ? ` · ${t.failures} in a row` : ""}</span>`;
  if (t.health === "Happy") return `<span class="rounded bg-status-good/15 px-1.5 py-0.5 text-xs text-status-good">healthy</span>`;
  if (t.health) return `<span class="rounded bg-surface-3 px-1.5 py-0.5 text-xs text-ink-secondary">${esc(t.health)}</span>`;
  return `<span class="text-xs text-ink-muted">not reported</span>`;
}

/**
 * The KEDA panel's Overview: whether it is ready and scaling, what it scales
 * between which bounds and how often it looks, each trigger and whether KEDA
 * can read it, and the HPA it drives. All from the one fetched object.
 */
function renderKedaOverviewView(kd: KedaDetailState): string {
  if (kd.manifestError) return `<div class="text-sm text-status-critical">${esc(kd.manifestError)}</div>`;
  if (!kd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = kd.manifest.detail;
  const { ctx, namespace } = kd;
  const condition = (type: string) => d.conditions.find((c) => c.condition_type === type);
  const ready = condition("Ready");
  const fallback = condition("Fallback");
  const active = condition("Active");

  const banners = [
    ...(ready && ready.status !== "True"
      ? [`<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">Not ready · ${esc([ready.reason, ready.message].filter(Boolean).join(": "))}</div>`]
      : []),
    ...(fallback?.status === "True"
      ? [`<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">In fallback · ${esc([fallback.reason, fallback.message].filter(Boolean).join(": ") || d.fallback)}</div>`]
      : []),
    ...(d.paused
      ? [`<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">Paused — KEDA is not scaling this${d.paused_replicas !== null ? `, holding it at ${esc(d.paused_replicas)} replica${d.paused_replicas === "1" ? "" : "s"}` : ""}.</div>`]
      : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const workloadKinds = new Set(["Deployment", "StatefulSet", "DaemonSet"]);
  const target =
    d.target_kind === "Job"
      ? '<span class="text-ink-secondary">a new Job per scaling event, from its job template</span>'
      : workloadKinds.has(d.target_kind)
        ? `<button type="button" onclick="window.__app.openWorkloadDetail(${jsArg(ctx)},${jsArg(d.target_kind)},${jsArg(namespace)},${jsArg(d.target_name)})" class="text-series-blue hover:underline">${esc(d.target_kind)}/${esc(d.target_name)}</button>`
        : `${esc(d.target_kind)}/${esc(d.target_name)}`;
  const replicas = `<span class="tabular">${d.min_replicas}–${d.max_replicas}</span>${d.target_kind === "Job" ? ' <span class="text-xs text-ink-muted">jobs at once</span>' : ""}${d.idle_replicas !== null ? ` <span class="text-xs text-ink-muted">· ${d.idle_replicas} while idle</span>` : ""}`;

  const facts = [
    overviewRow("Scales", target),
    overviewRow("Replicas", replicas),
    ...(d.hpa_name
      ? [overviewRow("HPA", `<button type="button" onclick="window.__app.openHpaDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(d.hpa_name)})" class="text-series-blue hover:underline">${esc(d.hpa_name)}</button> <span class="text-xs text-ink-muted">created and driven by KEDA</span>`)]
      : []),
    overviewRow("Checks triggers", `every <span class="tabular">${d.polling_interval}s</span>`),
    ...(d.cooldown_period !== null ? [overviewRow("Cooldown", `<span class="tabular">${d.cooldown_period}s</span> <span class="text-xs text-ink-muted">after the last activity, before scaling to idle</span>`)] : []),
    ...(d.scaling_strategy ? [overviewRow("Scaling strategy", esc(d.scaling_strategy))] : []),
    overviewRow("Fallback", esc(d.fallback) || '<span class="text-ink-muted">none configured</span>'),
    // KEDA starts Active as Unknown; only False means idle.
    overviewRow(
      "Active",
      active?.status === "True" ? "yes — a trigger is firing" : active?.status === "False" ? "no — idle" : '<span class="text-ink-muted">unknown — not determined yet</span>',
    ),
    overviewRow("Last active", d.last_active ? `<span title="${esc(timeTitle("Active", d.last_active))}">${relativeTime(d.last_active)}</span>` : '<span class="text-ink-muted">never</span>'),
  ].join("");

  const triggers = overviewSection(
    `Triggers (${d.triggers.length})`,
    d.triggers.length === 0
      ? `<div class="text-xs text-ink-muted">No triggers.</div>`
      : d.triggers
          .map(
            (t) => `
        <div class="rounded-md border border-gridline bg-surface-1 p-3">
          <div class="flex items-center justify-between gap-2">
            <div class="flex min-w-0 items-center gap-2">
              <span class="truncate font-mono text-sm text-ink-primary">${esc(t.trigger_type)}</span>
              ${t.name ? `<span class="text-xs text-ink-muted">${esc(t.name)}</span>` : ""}
              ${t.metric_type ? `<span class="text-xs text-ink-muted">${esc(t.metric_type)}</span>` : ""}
            </div>
            ${kedaTriggerHealth(t)}
          </div>
          ${t.auth_ref ? `<div class="mt-1.5 text-xs"><span class="text-ink-muted">Auth</span> <span class="font-mono">${esc(t.auth_ref)}</span></div>` : ""}
          ${t.metadata.length ? `<div class="mt-2">${overviewChips(t.metadata)}</div>` : ""}
        </div>`,
          )
          .join(""),
  );

  // Ready and Fallback have a right answer; Active False is simply idle and
  // Paused is a choice, so those two are neutral either way.
  const isHealthy = (c: PodConditionInfo): boolean | null =>
    c.condition_type === "Active" || c.condition_type === "Paused"
      ? null
      : c.condition_type === "Fallback"
        ? c.status === "False"
        : c.status === "True";

  return `${banner}<div>${facts}</div>${triggers}${renderConditionsSection(d.conditions, isHealthy)}`;
}

function renderKedaDetailPanel(): string {
  const kd = state.kedaDetail;
  if (!kd) return "";

  const tabs: { id: KedaDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "events", label: "Events" },
    // Omitted rather than shown broken when there is no plottable target.
    ...(kedaTargetIsGraphable(kd.targetKind, kd.targetName) ? [{ id: "graph" as const, label: "Graph" }] : []),
  ];

  const body =
    kd.view === "overview"
      ? renderKedaOverviewView(kd)
      : kd.view === "yaml"
        ? renderKedaYamlView(kd)
        : kd.view === "events"
          ? renderEventsList(`keda-events:${kd.ctx}:${kd.namespace}:${kd.kind}:${kd.name}`, kd.events, kd.eventsError)
          : renderKedaGraphView(kd);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeKedaDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(kd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(kd.kind)} · ${esc(kd.namespace)} · ${esc(kd.ctx)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(
              `window.__app.diagnoseKeda(${jsArg(kd.ctx)},${jsArg(kd.namespace)},${jsArg(kd.kind)},${jsArg(kd.name)})`,
              kd.kind === "ScaledJob" ? "ScaledJob" : "ScaledObject",
            )}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeKedaDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setKedaDetailView(${jsArg(t.id)})"
              data-detail-tab ${kd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${kd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`keda:${kd.ctx}:${kd.namespace}:${kd.kind}:${kd.name}:${kd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

/**
 * The drift diff for every resource an Application manages that ArgoCD does
 * not consider Synced.
 *
 * Worth being explicit about what is on screen, because it is easy to mistake
 * for ArgoCD's own diff and it is not one. ArgoCD renders the manifests from
 * Git and compares those against the cluster, inside its repo-server, and
 * stores none of that on the Application — `status.resources[]` names each
 * drifted resource and stops there. What this compares instead is the manifest
 * last *applied* to each resource against its live state: drift. The two
 * questions overlap enough for this to be useful, and diverge enough that the
 * panel labels itself every time rather than only when the diff comes back
 * empty.
 */
/**
 * A drifted resource's full identity. Group and version are included because
 * kind alone is not unique — two CRDs can share one — which is the same reason
 * the YAML editor records the group it read a manifest from.
 */
/**
 * Whether a resource differs at all, against the same side the view is
 * currently showing.
 *
 * A string comparison rather than a diff: this is asked for every resource on
 * every render, and `diffLines` builds an LCS table, so asking it that way
 * would be quadratic work to answer a yes/no question.
 */
function resourceHasDrift(r: GitOpsResourceDiff, showServerDefaults: boolean): boolean {
  if (r.error || !r.desired_available) return false;
  return r.desired_yaml !== (showServerDefaults ? r.live_yaml_full : r.live_yaml);
}

function resourceIdentity(r: GitOpsResourceDiff): string {
  return `${r.group || "core"}/${r.version}:${r.kind}:${r.namespace}:${r.name}`;
}

function renderGitOpsDiffView(gd: GitOpsDetailState): string {
  if (gd.diffError) {
    return `<div class="text-sm text-status-critical">${esc(gd.diffError)}</div>`;
  }
  if (!gd.diff) {
    return `<div class="text-sm text-ink-muted">Loading…</div>`;
  }
  if (gd.diff.length === 0) {
    return `
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">
        Every resource this application manages is Synced, so there is nothing to compare.
      </div>`;
  }

  // Clamped rather than trusted: a refetch can return fewer resources than the
  // selection was made against.
  const index = Math.min(gd.diffResource, gd.diff.length - 1);
  const resource = gd.diff[index];

  // An Application can manage the same kind and name in more than one
  // namespace, and `Kind/name` alone would render those two buttons
  // identically. Qualify with the namespace only when the set actually spans
  // more than one, the same way the Events table earns its Cluster column.
  const spansNamespaces = new Set(gd.diff.map((r) => r.namespace)).size > 1;
  const resourceLabel = (r: GitOpsResourceDiff) =>
    spansNamespaces && r.namespace ? `${r.namespace}/${r.kind}/${r.name}` : `${r.kind}/${r.name}`;

  // Annotated with whether there is anything to see. ArgoCD marks a resource
  // OutOfSync for reasons this view cannot show — Git having moved ahead — so
  // a picker of bare names gives no clue which entries are empty, and the
  // reader ends up opening each one to find the one that is not.
  const resourceNote = (r: GitOpsResourceDiff) => {
    if (r.error) return "unreadable";
    if (!r.desired_available) return "not comparable";
    return resourceHasDrift(r, gd.showServerDefaults) ? "" : "no drift";
  };

  const picker =
    gd.diff.length > 1
      ? `<div class="flex shrink-0 flex-wrap items-center gap-1.5">
          ${gd.diff
            .map((r, i) => {
              // Once per resource, not twice: the note compares two manifests
              // as strings, and this runs for every resource on every render.
              const note = resourceNote(r);
              return `<button
                type="button"
                onclick="window.__app.setGitOpsDiffResource(${i})"
                title="${esc(resourceIdentity(r))}"
                class="rounded-md px-2 py-1 text-xs font-medium ${
                  i === index ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"
                }"
              >${esc(resourceLabel(r))}${
                note ? `<span class="ml-1.5 font-normal text-ink-muted">${esc(note)}</span>` : ""
              }</button>`;
            })
            .join("")}
        </div>`
      : "";

  const heading = `
    <div class="shrink-0 text-xs">
      <span class="font-medium text-ink-primary">${esc(resource.kind)}/${esc(resource.name)}</span>
      ${resource.namespace ? `<span class="text-ink-muted"> &middot; ${esc(resource.namespace)}</span>` : ""}
      <span class="text-ink-muted"> &middot; ${esc(resource.sync_status)}</span>
    </div>`;

  // Shown whether or not there is anything to see, so a populated diff is
  // never taken for ArgoCD's.
  const caveat = `
    <div class="shrink-0 text-xs text-ink-muted">
      Drift only: what was last applied to this resource, versus its live state. Not ArgoCD&rsquo;s diff against Git.
    </div>`;

  const frame = (inner: string) => `<div class="flex min-h-0 flex-1 flex-col gap-2">${picker}${heading}${caveat}${inner}</div>`;

  if (resource.error) {
    return frame(`
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-status-critical">${esc(resource.error)}</div>`);
  }

  if (!resource.desired_available) {
    return frame(`
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">
        <div class="font-medium text-ink-primary">Nothing to compare against</div>
        <div class="mt-1">
          This resource carries no <code>last-applied-configuration</code> annotation, which is normal for anything
          applied server-side. What it was applied with is recorded in <code>managedFields</code> as per-field
          ownership, which cannot be turned back into a manifest to diff against. Said plainly rather than shown as an
          empty diff, which would read as &ldquo;no drift&rdquo;.
        </div>
      </div>`);
  }

  const live = gd.showServerDefaults ? resource.live_yaml_full : resource.live_yaml;
  const ops = diffLines(resource.desired_yaml, live);
  const added = ops?.filter((o) => o.kind === "add").length ?? 0;
  const removed = ops?.filter((o) => o.kind === "del").length ?? 0;
  // Full identity, not just kind+name: the scroll offset is restored by this
  // key across re-renders, so two drifted resources sharing a kind and name in
  // different namespaces would otherwise inherit each other's position — and
  // `renderCopyButton` targets the pane by the same key.
  const scrollId = `gitops-diff:${gd.ctx}:${gd.namespace}:${gd.name}:${resourceIdentity(resource)}`;

  // Only offered when there is something behind it, and it always says how
  // much — a quieter diff that does not admit what it is hiding is worse than
  // a noisy one.
  const defaultsToggle =
    resource.suppressed_lines > 0 || gd.showServerDefaults
      ? `<button
          type="button"
          onclick="window.__app.toggleGitOpsServerDefaults()"
          class="rounded-md px-2 py-1 text-xs ${gd.showServerDefaults ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
          title="Fields the API server filled in and that still hold their default value. Anything set to a non-default value is always shown."
        >${
          gd.showServerDefaults
            ? "Showing server defaults"
            : `${resource.suppressed_lines} default line${resource.suppressed_lines === 1 ? "" : "s"} hidden`
        }</button>`
      : "";

  if (!ops) {
    return frame(`
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">${esc(diffTooLarge(resource.desired_yaml, live))}</div>
      ${defaultsToggle ? `<div class="shrink-0">${defaultsToggle}</div>` : ""}`);
  }

  if (added === 0 && removed === 0) {
    return frame(`
      <div class="rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-secondary">
        <div class="font-medium text-ink-primary">No drift detected</div>
        <div class="mt-1">
          ArgoCD reports this resource as ${esc(resource.sync_status)}, but its live state matches the manifest last
          applied to it exactly, so nothing has changed it since. That leaves the other cause: Git has moved ahead of
          the cluster and has not been synced yet. ArgoCD computes that diff against your Git revision in its
          repo-server and does not store it on the Application, so this app cannot reproduce it &mdash; the ArgoCD UI
          can.
        </div>
      </div>
      ${defaultsToggle ? `<div class="shrink-0">${defaultsToggle}</div>` : ""}`);
  }

  return frame(`
    <div class="flex shrink-0 items-center justify-between text-xs">
      <div class="text-ink-secondary">
        <span class="font-medium text-ink-primary">last applied</span>
        &rarr; <span class="font-medium text-ink-primary">live</span>
      </div>
      <div class="flex items-center gap-3">
        ${defaultsToggle}
        <span class="text-status-good">+${added}</span>
        <span class="text-status-critical">-${removed}</span>
        ${renderCopyButton(scrollId)}
      </div>
    </div>
    <div data-scroll-id="${esc(scrollId)}" class="min-h-0 flex-1 select-text overflow-auto rounded-md border border-gridline bg-surface-2 py-2 ${MONO_TEXT_CLASSES}">${renderDiffRows(ops)}</div>`);
}

/** Argo CD's health spelling, coloured: Degraded and Missing are failures; anything short of Healthy is in between. */
function gitOpsHealthTone(health: string): string {
  return health === "Healthy" ? "text-status-good" : health === "Degraded" || health === "Missing" ? "text-status-critical" : "text-status-warning";
}

/**
 * The kinds that have a panel of their own, each with the API group it lives
 * in, so a CRD that happens to share a kind name is not opened in a panel
 * built for something else.
 */
const PANEL_LINKABLE: Record<string, string> = {
  Deployment: "apps",
  StatefulSet: "apps",
  DaemonSet: "apps",
  Pod: "",
  Service: "",
  ConfigMap: "",
  Secret: "",
  PersistentVolumeClaim: "",
  PersistentVolume: "",
  Namespace: "",
  MutatingWebhookConfiguration: "admissionregistration.k8s.io",
  ValidatingWebhookConfiguration: "admissionregistration.k8s.io",
  Ingress: "networking.k8s.io",
  GatewayClass: "gateway.networking.k8s.io",
  Gateway: "gateway.networking.k8s.io",
  HTTPRoute: "gateway.networking.k8s.io",
  GRPCRoute: "gateway.networking.k8s.io",
  TLSRoute: "gateway.networking.k8s.io",
  TCPRoute: "gateway.networking.k8s.io",
  UDPRoute: "gateway.networking.k8s.io",
  HorizontalPodAutoscaler: "autoscaling",
  ScaledObject: "keda.sh",
  ScaledJob: "keda.sh",
  ExternalSecret: "external-secrets.io",
  ServiceAccount: "",
  PodDisruptionBudget: "policy",
  Job: "batch",
  CronJob: "batch",
  SecretStore: "external-secrets.io",
  ClusterSecretStore: "external-secrets.io",
  Node: "",
  NodePool: "karpenter.sh",
  Application: "argoproj.io",
};

/** The API group of an `apiVersion`: empty for the core group's bare `v1`. */
function apiGroup(apiVersion: string): string {
  const slash = apiVersion.indexOf("/");
  return slash < 0 ? "" : apiVersion.slice(0, slash);
}

/** The panel call that opens an object, or null when its kind has no panel here. */
function resourcePanelCall(ctx: string, r: { group: string; kind: string; namespace: string; name: string }): string | null {
  if (PANEL_LINKABLE[r.kind] !== r.group) return null;
  const [c, ns, n] = [jsArg(ctx), jsArg(r.namespace), jsArg(r.name)];
  switch (r.kind) {
    case "Deployment":
    case "StatefulSet":
    case "DaemonSet":
      return `openWorkloadDetail(${c},${jsArg(r.kind)},${ns},${n})`;
    case "Pod":
      return `openPodDetail(${c},${ns},${n})`;
    case "Node":
      return `openNodeDetail(${c},${n})`;
    case "NodePool":
      return `openNapDetail(${c},${n})`;
    case "Application":
      return `openGitOpsDetail(${c},${ns},${n})`;
    case "Secret":
      return `openSecretDetail(${c},${ns},${n},${jsArg(state.secrets.get(ctx)?.find((s) => s.namespace === r.namespace && s.name === r.name)?.secret_type ?? "")})`;
    case "HorizontalPodAutoscaler":
      return `openHpaDetail(${c},${ns},${n})`;
    case "ScaledObject":
    case "ScaledJob":
      return `openKedaDetail(${c},${ns},${jsArg(r.kind)},${n})`;
    case "ExternalSecret":
      return `openExternalSecretDetail(${c},${ns},${n})`;
    default:
      return `openResourceDetail(${c},${jsArg(r.kind)},${ns},${n})`;
  }
}

/**
 * An object's name, linked to its own panel when it has one — and when
 * `inThisCluster`, since a GitOps app may deploy to another cluster entirely.
 */
function resourcePanelLink(ctx: string, r: { group: string; kind: string; namespace: string; name: string }, inThisCluster = true): string {
  const label = `${r.namespace ? `<span class="text-ink-muted">${esc(r.namespace)}/</span>` : ""}${esc(r.name)}`;
  const call = inThisCluster ? resourcePanelCall(ctx, r) : null;
  if (!call) return `<span>${label}</span>`;
  return `<button type="button" onclick="window.__app.${call}" class="text-left text-series-blue hover:underline">${label}</button>`;
}

/**
 * The GitOps panel's Overview: whether the Application is synced and healthy
 * and if not why, what it deploys from where to where, how it syncs, what the
 * last sync did, and which of its resources need attention. All from the one
 * fetched Application.
 */
function renderGitOpsOverviewView(gd: GitOpsDetailState): string {
  if (gd.manifestError) return `<div class="text-sm text-status-critical">${esc(gd.manifestError)}</div>`;
  if (!gd.manifest) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const d = gd.manifest.detail;
  const { ctx } = gd;
  const red = (html: string) => `<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${html}</div>`;
  const amber = (html: string) => `<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">${html}</div>`;
  const outOfSync = d.resources.filter((r) => r.status === "OutOfSync");
  const opFailed = d.operation_phase === "Failed" || d.operation_phase === "Error";

  const banners = [
    ...(d.health_status !== "Healthy" && d.health_status !== "Unknown"
      ? [(d.health_status === "Degraded" || d.health_status === "Missing" ? red : amber)(`${esc(d.health_status)}${d.health_message ? ` · ${esc(d.health_message)}` : ""}`)]
      : []),
    ...(d.sync_status === "OutOfSync"
      ? [amber(`Out of sync — ${outOfSync.length ? `${outOfSync.length} resource${outOfSync.length === 1 ? "" : "s"} differ${outOfSync.length === 1 ? "s" : ""} from Git; the Diff tab shows how` : "the live state differs from Git"}${d.automated ? "" : ". Auto-sync is off, so it stays that way until someone syncs"}.`)]
      : []),
    ...(opFailed
      ? [
          red(
            `Last sync ${d.operation_phase === "Error" ? "errored" : "failed"}${d.operation_message ? ` · ${esc(d.operation_message)}` : ""}${
              d.sync_failures.length
                ? `<ul class="mt-2 flex flex-col gap-1 text-xs">${d.sync_failures
                    .map(
                      (f) =>
                        `<li>${f.hook_type ? `${esc(f.hook_type)} hook ` : ""}<span class="font-mono">${esc(f.kind)}/${f.namespace ? `${esc(f.namespace)}/` : ""}${esc(f.name)}</span>${f.message ? ` — ${esc(f.message)}` : ""}</li>`,
                    )
                    .join("")}</ul>`
                : ""
            }`,
          ),
        ]
      : []),
    // Argo CD's conditions carry their severity in the type's suffix.
    ...d.conditions.filter((c) => c.condition_type.endsWith("Error")).map((c) => red(`${esc(c.condition_type)} · ${esc(c.message)}`)),
    ...d.conditions.filter((c) => c.condition_type.endsWith("Warning")).map((c) => amber(`${esc(c.condition_type)} · ${esc(c.message)}`)),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const revisions = d.sources.map((s) => s.revision).filter(Boolean);
  const source = (s: GitOpsSourceInfo) =>
    `<div class="min-w-0"><div class="truncate" title="${esc(s.repo_url)}">${esc(s.repo_url)}</div><div class="text-xs text-ink-secondary">${
      s.chart ? `chart <span class="font-mono">${esc(s.chart)}</span>` : s.path ? `<span class="font-mono">${esc(s.path)}</span>` : '<span class="text-ink-muted">repository root</span>'
    } @ <span class="font-mono">${esc(s.target_revision || "HEAD")}</span>${s.revision ? ` <span class="text-ink-muted">→ ${esc(s.revision)}</span>` : ""}</div></div>`;
  const cluster = d.destination_in_cluster
    ? `this cluster <span class="text-xs text-ink-muted">(${esc(ctx)})</span>`
    : esc(d.destination_name || d.destination_server || "—");
  const lastSync = d.operation_phase
    ? `<span class="${d.operation_phase === "Succeeded" ? "" : opFailed ? "text-status-critical" : "text-status-warning"}">${esc(d.operation_phase)}</span>${
        d.operation_finished
          ? ` <span class="text-ink-muted" title="${esc(timeTitle("Finished", d.operation_finished))}">· ${relativeTime(d.operation_finished)}</span>`
          : d.operation_started
            ? ` <span class="text-ink-muted" title="${esc(timeTitle("Started", d.operation_started))}">· started ${relativeTime(d.operation_started)}</span>`
            : ""
      }${d.operation_retries ? ` <span class="text-xs text-ink-muted">· ${d.operation_retries} retr${d.operation_retries === 1 ? "y" : "ies"}</span>` : ""}`
    : '<span class="text-ink-muted">none recorded</span>';

  const facts = [
    overviewRow(
      "Sync",
      `<span class="${d.sync_status === "Synced" ? "text-status-good" : "text-status-warning"}">${esc(d.sync_status)}</span>${revisions.length ? ` <span class="font-mono text-xs text-ink-muted">${esc(revisions.join(" · "))}</span>` : ""}`,
    ),
    overviewRow("Health", `<span class="${gitOpsHealthTone(d.health_status)}">${esc(d.health_status)}</span>`),
    overviewRow("Project", esc(d.project) || "—"),
    overviewRow(d.sources.length > 1 ? `Sources (${d.sources.length})` : "Source", d.sources.length ? `<div class="flex flex-col gap-1.5">${d.sources.map(source).join("")}</div>` : "—"),
    overviewRow("Destination", `${cluster} · namespace <span class="font-mono">${esc(d.destination_namespace) || "—"}</span>`),
    overviewRow(
      "Sync policy",
      d.automated
        ? `automated${d.prune ? " · prunes" : ""}${d.self_heal ? " · self-heals" : ""}${!d.prune && !d.self_heal ? ' <span class="text-xs text-ink-muted">· no prune, no self-heal</span>' : ""}`
        : '<span class="text-ink-secondary">manual — syncs only when someone asks</span>',
    ),
    ...(d.sync_options.length ? [overviewRow("Sync options", overviewChips(d.sync_options))] : []),
    ...(d.retry_limit !== null ? [overviewRow("Retries", `up to <span class="tabular">${d.retry_limit}</span> on failure`)] : []),
    overviewRow("Last sync", lastSync),
  ].join("");

  // A resource's health is known only when Argo CD writes it onto the Application.
  const attention = d.resources.filter((r) => r.status === "OutOfSync" || r.requires_pruning || (r.health && r.health !== "Healthy"));
  const kindCounts = [...d.resources.reduce((m, r) => m.set(r.kind, (m.get(r.kind) ?? 0) + 1), new Map<string, number>())]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${n} ${k}`);
  const attentionRows = attention
    .map(
      (r) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 text-xs text-ink-muted">${esc(r.kind)}</td>
          <td class="py-1.5 pr-3">${resourcePanelLink(ctx, r, d.destination_in_cluster)}</td>
          <td class="py-1.5 pr-3 text-xs ${r.status === "Synced" ? "text-ink-secondary" : "text-status-warning"}">${esc(r.status)}${r.requires_pruning ? " · to prune" : ""}</td>
          <td class="py-1.5 text-xs ${r.health ? gitOpsHealthTone(r.health) : "text-ink-muted"}" title="${esc(r.health_message)}">${esc(r.health) || "—"}</td>
        </tr>`,
    )
    .join("");
  // With health in Argo CD's app tree, an unhealthy app can't say which
  // resource is why; its workloads are the usual suspects.
  const suspects =
    d.resource_health_in_tree && d.health_status !== "Healthy"
      ? d.resources.filter((r) => r.group === "apps" && (r.kind === "Deployment" || r.kind === "StatefulSet" || r.kind === "DaemonSet"))
      : [];
  // An app's health is its worst resource's, so a Healthy app needs no note.
  const inTreeNote =
    d.resource_health_in_tree && d.health_status !== "Healthy"
      ? `<div class="text-xs text-ink-muted">Argo CD keeps each resource's health in its app tree rather than on the Application, so which one is ${esc(d.health_status)} can't be shown here${
          suspects.length ? `. Its workloads, where that usually comes from: ${suspects.map((r) => resourcePanelLink(ctx, r, d.destination_in_cluster)).join(", ")}` : ""
        }.</div>`
      : "";
  const resources = overviewSection(
    `Resources (${d.resources.length})`,
    d.resources.length === 0
      ? `<div class="text-xs text-ink-muted">Argo CD lists no resources for this app.</div>`
      : `${kindCounts.length ? overviewChips(kindCounts) : ""}${
          attention.length
            ? `<table class="w-full text-left text-sm"><tbody>${attentionRows}</tbody></table>`
            : `<div class="text-xs text-ink-secondary">All synced${d.health_status === "Healthy" ? " and healthy" : ""}.</div>`
        }${inTreeNote}`,
  );

  const images = d.images.length ? overviewSection(`Images (${d.images.length})`, overviewChips(d.images)) : "";
  const history = d.history.length
    ? overviewSection(
        "Recent deployments",
        `<table class="w-full text-left text-sm"><tbody>${d.history
          .map(
            (h) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 font-mono text-xs">${esc(h.revisions.filter(Boolean).join(" · ")) || "—"}</td>
          <td class="py-1.5 text-right text-xs text-ink-muted" title="${esc(timeTitle("Deployed", h.deployed_at))}">${h.deployed_at ? relativeTime(h.deployed_at) : "—"}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
      )
    : "";
  // Argo CD conditions have no status — each exists only while it holds.
  const conditions = d.conditions.length
    ? overviewSection(
        "Conditions",
        `<table class="w-full text-left text-sm"><tbody>${d.conditions
          .map(
            (c) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 ${c.condition_type.endsWith("Error") ? "text-status-critical" : c.condition_type.endsWith("Warning") ? "text-status-warning" : ""}">${esc(c.condition_type)}</td>
          <td class="py-1.5 text-xs text-ink-secondary" title="${esc(timeTitle("Since", c.last_transition))}">${esc(c.message)}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
      )
    : "";

  return `${banner}<div>${facts}</div>${resources}${images}${history}${conditions}`;
}

function renderGitOpsDetailPanel(): string {
  const gd = state.gitOpsDetail;
  if (!gd) return "";

  const tabs: { id: GitOpsDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "yaml", label: "YAML" },
    { id: "diff", label: "Diff" },
    { id: "events", label: "Events" },
  ];

  const body =
    gd.view === "overview"
      ? renderGitOpsOverviewView(gd)
      : gd.view === "yaml"
        ? renderGitOpsYamlView(gd)
        : gd.view === "diff"
          ? renderGitOpsDiffView(gd)
          : renderEventsList(`gitops-events:${gd.ctx}:${gd.namespace}:${gd.name}`, gd.events, gd.eventsError);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeGitOpsDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(gd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(gd.ctx)} · ${esc(gd.namespace)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(
              `window.__app.diagnoseGitOpsApp(${jsArg(gd.ctx)},${jsArg(gd.namespace)},${jsArg(gd.name)})`,
              "application",
            )}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeGitOpsDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setGitOpsDetailView(${jsArg(t.id)})"
              data-detail-tab ${gd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${gd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`gitops:${gd.ctx}:${gd.namespace}:${gd.name}:${gd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

function renderEvents(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type EventRow = { ctx: string; e: EventInfo };
  const rows: EventRow[] = ctxs.flatMap((ctx) => (state.events.get(ctx) || []).map((e) => ({ ctx, e })));
  // Events have no stable id from the API; this composite is unique enough in practice.
  const keyOf = (r: EventRow) => `${r.ctx}:${r.e.namespace}:${r.e.involved_object}:${r.e.reason}:${r.e.count}:${r.e.last_seen ?? ""}`;

  const columns: ColumnDef<EventRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: EventRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "type", label: "Type", value: (r) => r.e.event_type, filter: "enum" },
    { key: "namespace", label: "Namespace", value: (r) => r.e.namespace, filter: "enum" },
    { key: "object", label: "Object", value: (r) => r.e.involved_object, filter: "string" },
    { key: "reason", label: "Reason", value: (r) => r.e.reason, filter: "enum" },
    { key: "message", label: "Message", value: (r) => r.e.message, filter: "string" },
    { key: "count", label: "Count", value: (r) => r.e.count, filter: "number" },
    // Not filterable: a min/max range over a raw epoch timestamp isn't a usable control.
    {
      key: "last_seen",
      label: "Last seen",
      value: (r) => (r.e.last_seen ? Date.parse(r.e.last_seen) : 0),
      copyText: (r) => r.e.last_seen ?? "",
    },
  ];
  const filtered = applyFilters("events", rows, columns);
  const sorted = sortRows("events", filtered, columns);
  recordTableSnapshot("events", columns, sorted, keyOf);
  const paged = pageSlice("events", sorted);

  return `
    <div class="mb-3 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${filtered.length} of ${rows.length} event${rows.length === 1 ? "" : "s"}</div>
      <label class="flex items-center gap-2 text-xs text-ink-secondary">
        <input type="checkbox" ${state.eventsWarningsOnly ? "checked" : ""} onchange="window.__app.toggleEventsFilter()" />
        Warnings only
      </label>
    </div>
    ${hasActiveFilters("events") ? `<div class="mb-2 flex justify-end"><button onclick="window.__app.clearFilters('events')" class="text-xs text-ink-secondary hover:text-ink-primary hover:underline">Clear filters</button></div>` : ""}
    ${selectionToolbar("events")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:events">
      <table class="data-table">
        ${renderColGroup("events", columns, [32])}
        <thead>
          <tr>${selectAllCheckboxHeader("events", sorted, keyOf)}${sortableHeaderRow("events", columns)}</tr>
          <tr class="filter-row"><th></th>${filterRowCells("events", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map(
              (row) => {
                const { ctx, e } = row;
                // Cmd+D on a row diagnoses the object the event is about.
                const diagnosis = eventDiagnosis(ctx, e);
                return `
            <tr${diagnosis ? diagnoseAttrs(diagnosis.subject) : ""}>
              ${rowCheckboxCell("events", keyOf(row))}
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter events by this cluster" onclick="window.__app.setEnumFilter('events','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><span class="${e.event_type === "Warning" ? "text-status-warning" : "text-ink-muted"}">${esc(e.event_type)}</span></td>
              <td>
                <button
                  type="button"
                  title="Filter events by this namespace"
                  onclick="window.__app.setEnumFilter('events','namespace',[${jsArg(e.namespace)}])"
                  class="hover:text-series-blue hover:underline"
                >${esc(e.namespace)}</button>
              </td>
              <td>${eventObjectCell(ctx, e)}</td>
              <td><button type="button" data-row-open title="Open this event" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Event',${jsArg(e.namespace)},${jsArg(e.name)})" class="text-left hover:text-series-blue hover:underline">${esc(e.reason)}</button></td>
              <td class="max-w-md truncate" title="${esc(e.message)}"><button type="button" tabindex="-1" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Event',${jsArg(e.namespace)},${jsArg(e.name)})" class="max-w-full truncate text-left hover:text-ink-primary">${esc(e.message)}</button></td>
              <td class="tabular">${e.count}</td>
              <td class="tabular" title="${esc(timeTitle("Last seen", e.last_seen))}">${relativeTime(e.last_seen)}</td>
            </tr>`;
              },
            )
            .join("")}
        </tbody>
      </table>
      ${filtered.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching events.</div>' : ""}
    </div>
    ${renderPagination("events", sorted.length)}`;
}

/**
 * `-` and a pod-template hash: the decimal text of a uint32, safe-encoded —
 * 1 to 10 characters from an alphabet with no vowels, look-alikes or `-`.
 */
const REPLICASET_HASH = /^-[bcdfghjklmnpqrstvwxz2456789]{1,10}$/;

/** The panel call that opens an event's object (a ReplicaSet's Deployment), or null. */
function eventObjectCall(ctx: string, e: EventInfo): { call: string | null; owner: WorkloadInfo | undefined } {
  // apiVersion is optional on an event's object; without it the group is
  // unknown, and guessing the core group could route a same-named CRD into a
  // built-in panel. Such an object stays unlinked.
  const known = e.object_api_version !== "";
  const group = apiGroup(e.object_api_version);
  // A namespaced object's events live in its namespace; the event's own is the fallback.
  const namespace = e.object_namespace || (CLUSTER_SCOPED_KINDS.has(e.object_kind) ? "" : e.namespace);
  // A ReplicaSet has no panel, but it is named after its Deployment plus a
  // pod-template hash in Kubernetes' safe alphabet; open that Deployment when
  // the Workloads list confirms it exists, and never guess otherwise.
  // The hash alphabet has no `-`, so at most one Deployment can match; the
  // longest name is taken anyway, should two ever do.
  const owner =
    known && e.object_kind === "ReplicaSet" && group === "apps"
      ? state.workloads
          .get(ctx)
          ?.filter((w) => w.kind === "Deployment" && w.namespace === namespace && e.object_name.startsWith(`${w.name}-`) && REPLICASET_HASH.test(e.object_name.slice(w.name.length)))
          .sort((a, b) => b.name.length - a.name.length)[0]
      : undefined;
  const call = !known
    ? null
    : owner
      ? resourcePanelCall(ctx, { group: "apps", kind: "Deployment", namespace, name: owner.name })
      : resourcePanelCall(ctx, { group, kind: e.object_kind, namespace, name: e.object_name });
  return { call, owner };
}

/**
 * Whether a list holds the object: undefined while the list is not loaded,
 * which is not the same as the object being gone.
 */
function listedIn<T extends { name: string; namespace?: string }>(list: readonly T[] | undefined, namespace: string, name: string, also: (x: T) => boolean = () => true): boolean | undefined {
  return list === undefined ? undefined : list.some((x) => (x.namespace ?? "") === namespace && x.name === name && also(x));
}

/**
 * The same, for a list that comes with an `error`: one that could not list
 * some of what it covers (a kind RBAC forbids, say) leaves the rest out, so
 * an object missing from it is not known to be gone.
 */
function listedInResult<R extends { error: string | null }, T extends { name: string; namespace?: string }>(
  result: R | undefined,
  list: (r: R) => readonly T[],
  namespace: string,
  name: string,
  also: (x: T) => boolean = () => true,
): boolean | undefined {
  if (result === undefined) return undefined;
  return listedIn(list(result), namespace, name, also) || (result.error ? undefined : false);
}

interface EventDiagnosis {
  group: string;
  what: string;
  label: string;
  listed: (ctx: string, namespace: string, name: string, kind: string) => boolean | undefined;
}

let eventDiagnosesByKind: Map<string, EventDiagnosis> | undefined;

/**
 * The kinds other than a workload whose events lead to their own diagnosis:
 * the API group the kind must be in (a same-named CRD is not it), the
 * diagnosis, how its button names it, and whether the list behind its tab
 * holds it. Built on first use: it names constants declared further down.
 */
function eventDiagnoses(): Map<string, EventDiagnosis> {
  eventDiagnosesByKind ??= new Map(Object.entries(eventDiagnosisTable()));
  return eventDiagnosesByKind;
}

function eventDiagnosisTable(): Record<string, EventDiagnosis> {
  return {
    // Streamed in pages: a list still arriving says nothing about one pod.
    Pod: { group: "", what: "pod", label: "pod", listed: (ctx, ns, n) => (state.podsLoadedComplete.has(ctx) ? listedIn(state.pods.get(ctx), ns, n) : undefined) },
    Node: { group: "", what: "node", label: "node", listed: (ctx, ns, n) => listedIn(state.nodes.get(ctx), ns, n) },
    Namespace: { group: "", what: "namespace", label: "namespace", listed: (ctx, ns, n) => listedIn(state.namespaces.get(ctx), ns, n) },
    Service: { group: "", what: "service", label: "service", listed: (ctx, ns, n) => listedIn(state.services.get(ctx), ns, n) },
    PersistentVolume: { group: "", what: "pv", label: "volume", listed: (ctx, ns, n) => listedIn(state.pvs.get(ctx), ns, n) },
    ConfigMap: { group: "", what: "config", label: "config map", listed: (ctx, ns, n) => listedIn(state.configmaps.get(ctx), ns, n) },
    Secret: { group: "", what: "config", label: "secret", listed: (ctx, ns, n) => listedIn(state.secrets.get(ctx), ns, n) },
    ServiceAccount: { group: "", what: "serviceaccount", label: "service account", listed: (ctx, ns, n) => listedIn(state.serviceAccounts.get(ctx), ns, n) },
    PersistentVolumeClaim: { group: "", what: "pvc", label: "volume claim", listed: (ctx, ns, n) => listedIn(state.pvcs.get(ctx), ns, n) },
    Ingress: { group: "networking.k8s.io", what: "ingress", label: "ingress", listed: (ctx, ns, n) => listedIn(state.ingresses.get(ctx), ns, n) },
    Gateway: { group: GATEWAY_API_GROUP, what: "gateway", label: "gateway", listed: (ctx, ns, n) => listedInResult(state.gatewayApi.get(ctx), (r) => r.gateways, ns, n) },
    ...Object.fromEntries(
      ROUTE_KINDS.map((k) => [
        k,
        { group: GATEWAY_API_GROUP, what: "route", label: "route", listed: (ctx: string, ns: string, n: string, kind: string) => listedInResult(state.gatewayApi.get(ctx), (r) => r.routes, ns, n, (r) => r.kind === kind) },
      ]),
    ),
    HorizontalPodAutoscaler: { group: "autoscaling", what: "hpa", label: "autoscaler", listed: (ctx, ns, n) => listedIn(state.hpa.get(ctx), ns, n) },
    ScaledObject: { group: "keda.sh", what: "keda", label: "scaled object", listed: (ctx, ns, n, k) => listedInResult(state.keda.get(ctx), (r) => r.scaled_objects, ns, n, (o) => o.kind === k) },
    ScaledJob: { group: "keda.sh", what: "keda", label: "scaled job", listed: (ctx, ns, n, k) => listedInResult(state.keda.get(ctx), (r) => r.scaled_objects, ns, n, (o) => o.kind === k) },
    Job: { group: "batch", what: "job", label: "job", listed: (ctx, ns, n, k) => listedIn(state.jobs.get(ctx), ns, n, (j) => j.kind === k) },
    CronJob: { group: "batch", what: "job", label: "cron job", listed: (ctx, ns, n, k) => listedIn(state.jobs.get(ctx), ns, n, (j) => j.kind === k) },
    PodDisruptionBudget: { group: "policy", what: "pdb", label: "disruption budget", listed: (ctx, ns, n) => listedIn(state.pdbs.get(ctx), ns, n) },
    NodePool: { group: "karpenter.sh", what: "nodepool", label: "node pool", listed: (ctx, ns, n) => listedInResult(state.nap.get(ctx), (r) => r.node_pools, ns, n) },
    Application: { group: "argoproj.io", what: "application", label: "application", listed: (ctx, ns, n) => listedInResult(state.gitops.get(ctx), (r) => r.apps, ns, n) },
    ExternalSecret: { group: "external-secrets.io", what: "externalsecret", label: "external secret", listed: (ctx, ns, n) => listedInResult(state.externalSecrets.get(ctx), (r) => r.external_secrets, ns, n) },
    SecretStore: { group: "external-secrets.io", what: "secretstore", label: "secret store", listed: (ctx, ns, n, k) => listedInResult(state.secretStores.get(ctx), (r) => r.stores, ns, n, (x) => x.kind === k) },
    ClusterSecretStore: { group: "external-secrets.io", what: "secretstore", label: "secret store", listed: (ctx, ns, n, k) => listedInResult(state.secretStores.get(ctx), (r) => r.stores, ns, n, (x) => x.kind === k) },
  };
}

/** `spec.containers{api}` → `api`: the container an event is about, if it names one. */
function eventContainer(fieldPath: string): string {
  return /^spec\.(?:initContainers|containers|ephemeralContainers)\{([^}]+)\}/.exec(fieldPath)?.[1] ?? "";
}

/**
 * The diagnosis an event leads to: its object's own, or for a ReplicaSet its
 * Deployment's, which covers its ReplicaSets — a ReplicaSet has no diagnosis
 * of its own, as it has no panel. A workload only when the Workloads list
 * confirms it exists; any other kind unless its tab's list, once loaded,
 * says it is gone, as the object of an hour-old event often is. For a pod,
 * the container the event names, else the one the pod list says is failing,
 * is the one whose logs are read. Null for a kind without a diagnosis.
 */
function eventDiagnosis(ctx: string, e: EventInfo): { subject: DiagnoseSubject; label: string } | null {
  const { owner } = eventObjectCall(ctx, e);
  const subject = (what: string, kind: string, namespace: string, name: string, container = ""): DiagnoseSubject => ({ what, ctx, kind, namespace, name, container });
  if (owner) return { subject: subject("workload", "Deployment", owner.namespace, owner.name), label: `deployment ${owner.name}, which owns this ReplicaSet,` };
  if (e.object_api_version === "") return null;
  const group = apiGroup(e.object_api_version);
  const namespace = e.object_namespace || (CLUSTER_SCOPED_KINDS.has(e.object_kind) ? "" : e.namespace);
  if (group === "apps") {
    const w = state.workloads.get(ctx)?.find((w) => w.kind === e.object_kind && w.namespace === namespace && w.name === e.object_name);
    return w ? { subject: subject("workload", w.kind, w.namespace, w.name), label: `${w.kind.toLowerCase()} ${w.name}` } : null;
  }
  const d = eventDiagnoses().get(e.object_kind);
  if (!d || d.group !== group || d.listed(ctx, namespace, e.object_name, e.object_kind) === false) return null;
  const container =
    e.object_kind === "Pod"
      ? eventContainer(e.field_path) || (state.pods.get(ctx)?.find((p) => p.namespace === namespace && p.name === e.object_name)?.failure_container ?? "")
      : "";
  return { subject: subject(d.what, e.object_kind, namespace, e.object_name, container), label: `${d.label} ${e.object_name}` };
}

/**
 * The Events table's object: its name opens the object's panel when it has
 * one, and the funnel beside it narrows the table to that object's events —
 * what clicking the name used to do.
 */
function eventObjectCell(ctx: string, e: EventInfo): string {
  const { call, owner } = eventObjectCall(ctx, e);
  const label = `<span class="text-ink-muted">${esc(e.object_kind)}/</span>${esc(e.object_name)}`;
  const filter = `<button type="button" title="Show only this object's events" aria-label="Show only this object's events" onclick="window.__app.setStringFilter('events','object',${jsArg(e.involved_object)})" class="ml-1 shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"><svg width="11" height="11" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M1 2h14l-5.5 6.5V14l-3-1.5V8.5z"/></svg></button>`;
  return `<span class="inline-flex min-w-0 max-w-full items-center">${
    call
      ? `<button type="button" title="${owner ? `Open its Deployment ${esc(owner.name)}` : `Open this ${esc(e.object_kind)}`}" onclick="window.__app.${call}" class="min-w-0 truncate text-left hover:text-series-blue hover:underline">${label}</button>`
      : `<span class="min-w-0 truncate" title="${esc(e.involved_object)}">${label}</span>`
  }${filter}</span>`;
}

function gitOpsAppHealthy(a: GitOpsAppInfo): boolean {
  return a.sync_status === "Synced" && a.health_status === "Healthy";
}

/** Shared "the CRDs aren't there" panel for the addon-backed tabs, so NAP and KEDA explain an empty table the same way GitOps does rather than looking broken. */
function addonNotInstalledPanel(title: string, product: string, crds: string, multi: boolean): string {
  return `
    <div class="rounded-lg border border-gridline bg-surface-1 p-5 text-sm text-ink-secondary">
      <div class="mb-2 text-sm font-medium text-ink-primary">${esc(title)}</div>
      <p>
        No <span class="text-ink-primary">${esc(product)}</span> (<code class="rounded bg-surface-2 px-1 py-0.5">${esc(crds)}</code>)
        was found in ${multi ? "any of the selected clusters" : "this cluster"}.
      </p>
    </div>`;
}

/** Banner for the mixed case: some selected clusters have the addon, some don't. */
function addonPartialNotice(product: string, missing: string[]): string {
  if (missing.length === 0) return "";
  return `
    <div class="mb-3 rounded-md border border-gridline bg-surface-2 px-3 py-2 text-xs text-ink-secondary">
      No ${esc(product)} in ${missing.map(esc).join(", ")}.
    </div>`;
}

function renderNap(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.nap.get(ctx) }));
  const answered = results.filter((r) => r.result);
  const notInstalled = answered.filter((r) => !r.result!.installed).map((r) => r.ctx);

  type NapRow = { ctx: string; p: NapNodePoolInfo };
  const allRows: NapRow[] = results.flatMap((r) => (r.result?.node_pools ?? []).map((p) => ({ ctx: r.ctx, p })));

  if (allRows.length === 0 && !state.tabLoading) {
    if (notInstalled.length > 0 && notInstalled.length === answered.length) {
      return addonNotInstalledPanel(
        "Node Auto Provisioning not enabled",
        "Karpenter / NAP",
        "nodepools.karpenter.sh",
        ctxs.length > 1,
      );
    }
    // Some clusters have the addon and simply have nothing to show, while
    // others may not have it at all — keep naming the latter, or this mixed
    // case reads as "nothing is configured anywhere". Renders to nothing
    // when every answering cluster does have the addon.
    return `
      ${addonPartialNotice('Karpenter / NAP', notInstalled)}
      <div class="text-sm text-ink-muted">No NAP node pools found.</div>`;
  }

  const rows = state.unhealthyOnly.nap ? allRows.filter((r) => !r.p.ready) : allRows;
  const keyOf = (r: NapRow) => `${r.ctx}:${r.p.name}`;

  const columns: ColumnDef<NapRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: NapRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "name", label: "Name", value: (r) => r.p.name, filter: "string" },
    { key: "nodeclass", label: "Node class", value: (r) => r.p.node_class, filter: "enum" },
    { key: "capacity", label: "Capacity", value: (r) => r.p.capacity_types, filter: "enum" },
    { key: "nodes", label: "Nodes", value: (r) => r.p.nodes, filter: "number" },
    {
      key: "cpu",
      label: "CPU Usage/Limit",
      value: (r) => r.p.cpu_used_millicores,
      filter: "number",
      copyText: (r) => `${formatMillicores(r.p.cpu_used_millicores)} / ${formatMillicores(r.p.cpu_limit_millicores)}`,
    },
    {
      key: "memory",
      label: "Memory Usage/Limit",
      value: (r) => r.p.memory_used_ki,
      filter: "number",
      copyText: (r) => `${formatKi(r.p.memory_used_ki)} / ${formatKi(r.p.memory_limit_ki)}`,
    },
    { key: "weight", label: "Weight", value: (r) => r.p.weight, filter: "number" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.p.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.p.age_days, r.p.age_seconds),
      sortValue: (r) => r.p.age_seconds,
    },
  ];
  const filtered = applyFilters("nap", rows, columns);
  const sorted = sortRows("nap", filtered, columns, (r) => !r.p.ready);
  recordTableSnapshot("nap", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (r.p.ready ? "Ready" : r.p.status_reason || "Not ready"),
  });

  return `
    ${addonPartialNotice("Karpenter / NAP", notInstalled)}
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.nap ? `${rows.length} of ${allRows.length} not ready` : ""}</div>
      ${unhealthyOnlyToggle("nap")}
    </div>
    ${filterSummary("nap", rows.length, filtered.length)}
    ${selectionToolbar("nap")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:nap">
      <table class="data-table">
        ${renderColGroup("nap", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("nap", sorted, keyOf)}<th></th>${sortableHeaderRow("nap", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("nap", columns, rows)}</tr>
        </thead>
        <tbody>
          ${sorted
            .map((row) => {
              const { ctx, p } = row;
              return `
            <tr data-diagnose-what="nodepool" data-diagnose-ctx="${esc(ctx)}" data-diagnose-name="${esc(p.name)}">
              ${rowCheckboxCell("nap", keyOf(row))}
              <td title="${esc(p.ready ? "Ready" : p.status_reason || "Not ready")}">${statusDot(p.ready)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter('nap','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td>
                <span class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    title="View node pool details (Overview, YAML, Events, Graph)"
                    data-row-open onclick="window.__app.openNapDetail(${jsArg(ctx)},${jsArg(p.name)})"
                    class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                  </button>
                  <button
                    type="button"
                    title="View nodes provisioned by this pool"
                    data-row-name onclick="window.__app.viewNodesForNodePool(${jsArg(ctx)},${jsArg(p.name)})"
                    class="text-ink-primary hover:text-series-blue hover:underline"
                  >${esc(p.name)}</button>
                </span>
              </td>
              <td>${esc(p.node_class) || "—"}</td>
              <td>${esc(p.capacity_types) || "—"}</td>
              <td class="tabular">${p.nodes}</td>
              <td class="tabular">${formatMillicores(p.cpu_used_millicores)} / ${formatMillicores(p.cpu_limit_millicores)}</td>
              <td class="tabular">${formatKi(p.memory_used_ki)} / ${formatKi(p.memory_limit_ki)}</td>
              <td class="tabular">${p.weight}</td>
              <td class="tabular" title="${esc(timeTitle("Created", p.created_at))}">${formatAgeDetailed(p.age_days, p.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching node pools.</div>' : ""}
    </div>`;
}

/**
 * HorizontalPodAutoscalers across the selected clusters.
 *
 * Simpler than the KEDA and NAP tabs either side of it, because there is no
 * addon to be absent: `autoscaling/v2` is part of Kubernetes, so an empty list
 * means nothing is autoscaled rather than nothing is installed, and none of
 * the "not enabled" panels apply.
 *
 * The health signal is `AbleToScale` and `ScalingActive`, deliberately *not*
 * `ScalingLimited`. Measured against this fleet: 47 of 49 autoscalers report
 * ScalingLimited=True, because sitting at `minReplicas` with load below target
 * is exactly that condition — treating it as a warning would paint almost
 * every row red and mean nothing. What does matter is ScalingActive going
 * false, which is how "cannot read my metrics" presents, and which the replica
 * counts alone make look identical to idle.
 */
function renderHpa(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;

  type HpaRow = { ctx: string; h: HpaInfo };
  const allRows: HpaRow[] = ctxs.flatMap((ctx) => (state.hpa.get(ctx) ?? []).map((h) => ({ ctx, h })));
  const healthy = hpaIsHealthy;

  if (allRows.length === 0 && !state.tabLoading) {
    return `<div class="text-sm text-ink-muted">No horizontal pod autoscalers found.</div>`;
  }

  const rows = state.unhealthyOnly.hpa ? allRows.filter((r) => !healthy(r.h)) : allRows;
  const keyOf = (r: HpaRow) => `${r.ctx}:${r.h.namespace}:${r.h.name}`;

  const columns: ColumnDef<HpaRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: HpaRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.h.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.h.name, filter: "string" },
    { key: "target", label: "Target", value: (r) => `${r.h.target_kind}/${r.h.target_name}`, filter: "string" },
    { key: "targets", label: "Targets", value: (r) => r.h.targets, filter: "string" },
    { key: "min", label: "Min", value: (r) => r.h.min_replicas, filter: "number" },
    { key: "max", label: "Max", value: (r) => r.h.max_replicas, filter: "number" },
    { key: "replicas", label: "Replicas", value: (r) => r.h.current_replicas, filter: "number" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.h.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.h.age_days, r.h.age_seconds),
      sortValue: (r) => r.h.age_seconds,
    },
  ];
  const filtered = applyFilters("hpa", rows, columns);
  const sorted = sortRows("hpa", filtered, columns, (r) => !healthy(r.h));
  recordTableSnapshot("hpa", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (healthy(r.h) ? "Scaling" : r.h.condition_reason || "Not scaling"),
  });

  return `
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.hpa ? `${rows.length} of ${allRows.length} not scaling` : ""}</div>
      ${unhealthyOnlyToggle("hpa")}
    </div>
    ${filterSummary("hpa", rows.length, filtered.length)}
    ${selectionToolbar("hpa")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:hpa">
      <table class="data-table">
        ${renderColGroup("hpa", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("hpa", sorted, keyOf)}<th></th>${sortableHeaderRow("hpa", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("hpa", columns, rows)}</tr>
        </thead>
        <tbody>
          ${sorted
            .map((row) => {
              const { ctx, h } = row;
              const ok = healthy(h);
              // Its own tone rather than the red dot: an autoscaler pinned at
              // its ceiling is working correctly and still the thing to know
              // before asking why load is not being absorbed.
              const atCeiling = h.current_replicas >= h.max_replicas;
              const status = ok ? "Scaling" : h.condition_reason || "Not scaling";
              return `
            <tr data-diagnose-what="hpa" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(h.namespace)}" data-diagnose-name="${esc(h.name)}">
              ${rowCheckboxCell("hpa", keyOf(row))}
              <td title="${esc(status)}">${statusDot(ok)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter('hpa','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter by this namespace" onclick="window.__app.setEnumFilter('hpa','namespace',[${jsArg(h.namespace)}])" class="hover:text-series-blue hover:underline">${esc(h.namespace)}</button></td>
              <td>
                <span class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    title="View autoscaler details (YAML, Events)"
                    data-row-open onclick="window.__app.openHpaDetail(${jsArg(ctx)},${jsArg(h.namespace)},${jsArg(h.name)})"
                    class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                  </button>
                  <span class="truncate text-ink-primary">${esc(h.name)}</span>
                </span>
              </td>
              <td>${esc(`${h.target_kind}/${h.target_name}`)}</td>
              <td class="max-w-md truncate" title="${esc(h.targets)}">${esc(h.targets) || "—"}</td>
              <td class="tabular">${h.min_replicas}</td>
              <td class="tabular ${atCeiling ? "text-status-warning" : ""}" ${atCeiling ? 'title="At its ceiling — it cannot scale up further"' : ""}>${h.max_replicas}</td>
              <td class="tabular" ${h.current_replicas !== h.desired_replicas ? `title="Scaling toward ${h.desired_replicas}"` : ""}>${h.current_replicas}${h.current_replicas !== h.desired_replicas ? ` <span class="text-ink-muted">&rarr; ${h.desired_replicas}</span>` : ""}</td>
              <td class="tabular" title="${esc(timeTitle("Created", h.created_at))}">${formatAgeDetailed(h.age_days, h.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching autoscalers.</div>' : ""}
    </div>`;
}

/**
 * The Secrets tab: name, type, key count and age — never a value. See
 * `secrets.rs` for how the values are kept out of the list.
 *
 * No status column: a Secret has no health to report.
 */
function renderSecrets(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;

  type SecretRow = { ctx: string; s: SecretInfo };
  const allRows: SecretRow[] = ctxs.flatMap((ctx) => (state.secrets.get(ctx) ?? []).map((s) => ({ ctx, s })));
  if (allRows.length === 0 && !state.tabLoading) {
    // A 403 is the common case on this tab — the usual read-only roles exclude
    // Secrets — and the error banner above already says so. "No secrets found"
    // under it would state the opposite as fact.
    if (state.tabErrorsByContext.size > 0) return "";
    return `<div class="text-sm text-ink-muted">No secrets found.</div>`;
  }
  const keyOf = (r: SecretRow) => `${r.ctx}:${r.s.namespace}:${r.s.name}`;

  const columns: ColumnDef<SecretRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: SecretRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.s.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.s.name, filter: "string" },
    { key: "type", label: "Type", value: (r) => r.s.secret_type, filter: "enum" },
    {
      key: "keys",
      label: "Keys",
      // -1 rather than 0 for a Helm release Secret, whose keys were not read:
      // sorted and filtered as "unknown", never as "empty".
      value: (r) => r.s.keys?.length ?? -1,
      filter: "number",
      copyText: (r) => (r.s.keys ? String(r.s.keys.length) : "—"),
    },
    {
      key: "age",
      label: "Age",
      value: (r) => r.s.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.s.age_days, r.s.age_seconds),
      sortValue: (r) => r.s.age_seconds,
    },
  ];
  const filtered = applyFilters("secrets", allRows, columns);
  const sorted = sortRows("secrets", filtered, columns);
  recordTableSnapshot("secrets", columns, sorted, keyOf);
  const paged = pageSlice("secrets", sorted);

  return `
    ${filterSummary("secrets", allRows.length, filtered.length)}
    ${selectionToolbar("secrets")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:secrets">
      <table class="data-table">
        ${renderColGroup("secrets", columns, [32])}
        <thead>
          <tr>${selectAllCheckboxHeader("secrets", sorted, keyOf)}${sortableHeaderRow("secrets", columns)}</tr>
          <tr class="filter-row"><th></th>${filterRowCells("secrets", columns, allRows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map((row) => {
              const { ctx, s: sec } = row;
              const keys = sec.keys
                ? `<td class="tabular" title="${esc(sec.keys.map((k) => k.name).join(", "))}">${sec.keys.length}</td>`
                : `<td class="tabular text-ink-muted" title="Not read — Helm keeps a full copy of each release revision here, so these are listed without their contents. The Helm tab shows the releases.">—</td>`;
              return `
            <tr${diagnoseAttrs({ what: "config", ctx, kind: "Secret", namespace: sec.namespace, name: sec.name, container: "" })}>
              ${rowCheckboxCell("secrets", keyOf(row))}
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter('secrets','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter by this namespace" onclick="window.__app.setEnumFilter('secrets','namespace',[${jsArg(sec.namespace)}])" class="hover:text-series-blue hover:underline">${esc(sec.namespace)}</button></td>
              <td>
                <button
                  type="button"
                  title="View secret details (keys, YAML)"
                  data-row-open onclick="window.__app.openSecretDetail(${jsArg(ctx)},${jsArg(sec.namespace)},${jsArg(sec.name)},${jsArg(sec.secret_type)})"
                  class="text-ink-primary hover:text-series-blue hover:underline"
                >${esc(sec.name)}</button>${sec.immutable ? ' <span class="text-ink-muted" title="Immutable — its data cannot be changed, only deleted and recreated">(immutable)</span>' : ""}
              </td>
              <td><button type="button" title="Filter by this type" onclick="window.__app.setEnumFilter('secrets','type',[${jsArg(sec.secret_type)}])" class="hover:text-series-blue hover:underline">${esc(sec.secret_type)}</button></td>
              ${keys}
              <td class="tabular" title="${esc(timeTitle("Created", sec.created_at))}">${formatAgeDetailed(sec.age_days, sec.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching secrets.</div>' : ""}
    </div>
    ${renderPagination("secrets", sorted.length)}`;
}

/** "Synced", or why not. A brand new object with no condition yet is pending, not failing. */
function externalSecretStatus(e: ExternalSecretInfo): string {
  if (e.ready) return "Synced";
  return e.reason || "Not synced yet";
}

/**
 * The ExternalSecrets tab: which store each Secret is synced from, into which
 * Secret, and whether the last sync worked. The status dot is the Ready
 * condition, so a failing sync sorts to the top and carries the provider's
 * own error as its tooltip.
 */
function renderExternalSecrets(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.externalSecrets.get(ctx) }));
  const answered = results.filter((r) => r.result);
  const notInstalled = answered.filter((r) => !r.result!.installed).map((r) => r.ctx);

  type EsRow = { ctx: string; e: ExternalSecretInfo };
  const allRows: EsRow[] = results.flatMap((r) => (r.result?.external_secrets ?? []).map((e) => ({ ctx: r.ctx, e })));

  if (allRows.length === 0 && !state.tabLoading) {
    if (notInstalled.length > 0 && notInstalled.length === answered.length) {
      return addonNotInstalledPanel("External Secrets Operator not installed", "External Secrets Operator", "externalsecrets.external-secrets.io", ctxs.length > 1);
    }
    // Same as Secrets: a failed cluster already has its banner, and "none found"
    // beneath it would state the opposite as fact.
    if (state.tabErrorsByContext.size > 0) return addonPartialNotice("External Secrets Operator", notInstalled);
    return `
      ${addonPartialNotice("External Secrets Operator", notInstalled)}
      <div class="text-sm text-ink-muted">No ExternalSecrets found.</div>`;
  }

  const rows = state.unhealthyOnly.externalsecrets ? allRows.filter((r) => !r.e.ready) : allRows;
  const keyOf = (r: EsRow) => `${r.ctx}:${r.e.namespace}:${r.e.name}`;
  const refreshTime = (r: EsRow) => (r.e.last_refresh ? Date.parse(r.e.last_refresh) : 0);

  const columns: ColumnDef<EsRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: EsRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.e.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.e.name, filter: "string" },
    { key: "store", label: "Store", value: (r) => `${r.e.store_kind}/${r.e.store_name}`, filter: "string" },
    { key: "target", label: "Target Secret", value: (r) => r.e.target_name, filter: "string" },
    {
      key: "keys",
      label: "Keys",
      value: (r) => r.e.data_count,
      filter: "number",
      copyText: (r) => `${r.e.data_count}${r.e.data_from_count ? ` + ${r.e.data_from_count} dataFrom` : ""}`,
    },
    { key: "refresh", label: "Refresh", value: (r) => r.e.refresh_interval || "default", filter: "enum" },
    {
      key: "synced",
      label: "Last sync",
      value: (r) => relativeTime(r.e.last_refresh),
      sortValue: refreshTime,
      copyText: (r) => r.e.last_refresh ?? "—",
    },
    {
      key: "age",
      label: "Age",
      value: (r) => r.e.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.e.age_days, r.e.age_seconds),
      sortValue: (r) => r.e.age_seconds,
    },
  ];
  const filtered = applyFilters("externalsecrets", rows, columns);
  const sorted = sortRows("externalsecrets", filtered, columns, (r) => !r.e.ready);
  recordTableSnapshot("externalsecrets", columns, sorted, keyOf, { header: "Status", text: (r) => externalSecretStatus(r.e) });
  const paged = pageSlice("externalsecrets", sorted);

  return `
    ${addonPartialNotice("External Secrets Operator", notInstalled)}
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.externalsecrets ? `${rows.length} of ${allRows.length} not synced` : ""}</div>
      ${unhealthyOnlyToggle("externalsecrets")}
    </div>
    ${filterSummary("externalsecrets", rows.length, filtered.length)}
    ${selectionToolbar("externalsecrets")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:externalsecrets">
      <table class="data-table">
        ${renderColGroup("externalsecrets", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("externalsecrets", sorted, keyOf)}<th></th>${sortableHeaderRow("externalsecrets", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("externalsecrets", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map((row) => {
              const { ctx, e } = row;
              const status = externalSecretStatus(e);
              return `
            <tr data-diagnose-what="externalsecret" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(e.namespace)}" data-diagnose-name="${esc(e.name)}">
              ${rowCheckboxCell("externalsecrets", keyOf(row))}
              <td title="${esc(e.message ? `${status}: ${e.message}` : status)}">${statusDot(e.ready)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter('externalsecrets','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter by this namespace" onclick="window.__app.setEnumFilter('externalsecrets','namespace',[${jsArg(e.namespace)}])" class="hover:text-series-blue hover:underline">${esc(e.namespace)}</button></td>
              <td>
                <button
                  type="button"
                  title="View ExternalSecret details (keys, YAML, events)"
                  data-row-open onclick="window.__app.openExternalSecretDetail(${jsArg(ctx)},${jsArg(e.namespace)},${jsArg(e.name)})"
                  class="text-ink-primary hover:text-series-blue hover:underline"
                >${esc(e.name)}</button>
              </td>
              <td class="truncate" title="${esc(`${e.store_kind} ${e.store_name}`)}"><span class="text-ink-muted">${esc(e.store_kind)}/</span>${esc(e.store_name)}</td>
              <td><button type="button" title="Open the Secret this writes" onclick="window.__app.openSecretDetail(${jsArg(ctx)},${jsArg(e.namespace)},${jsArg(e.target_name)},${jsArg(e.target_type)})" class="hover:text-series-blue hover:underline">${esc(e.target_name)}</button></td>
              <td class="tabular">${e.data_count}${e.data_from_count ? ` <span class="text-ink-muted" title="${e.data_from_count} dataFrom entr${e.data_from_count === 1 ? "y" : "ies"}, each adding any number of keys">+ ${e.data_from_count} dataFrom</span>` : ""}</td>
              <td class="tabular" ${e.refresh_interval ? "" : 'title="ESO\'s default interval"'}>${esc(e.refresh_interval) || '<span class="text-ink-muted">default</span>'}</td>
              <td class="tabular" title="${esc(timeTitle("Last synced", e.last_refresh) || "Never synced")}">${e.last_refresh ? relativeTime(e.last_refresh) : '<span class="text-ink-muted">never</span>'}</td>
              <td class="tabular" title="${esc(timeTitle("Created", e.created_at))}">${formatAgeDetailed(e.age_days, e.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching ExternalSecrets.</div>' : ""}
    </div>
    ${renderPagination("externalsecrets", sorted.length)}`;
}

// ---------------------------------------------------------------------------
// Namespaces, Services, Ingress, PVC and PV tabs
// ---------------------------------------------------------------------------
//
// Each health check below is shared by its tab's unhealthy-only filter, its
// status dot and the tab switcher's problem count, so the three cannot drift.

/** A namespace stuck Terminating is the usual reason to come looking. */
function namespaceIsHealthy(n: NamespaceInfo): boolean {
  return n.status === "Active";
}

/**
 * A LoadBalancer still waiting for an address, or a Service whose selector
 * matches no ready pod — traffic sent to it goes nowhere. An unknown endpoint
 * count (no selector, or EndpointSlices not readable) is not counted against it.
 */
function serviceIsHealthy(s: ServiceInfo): boolean {
  return !s.pending_load_balancer && s.endpoints_ready !== 0;
}

/** No address yet: no controller has picked it up, or its class matches none. */
function ingressIsHealthy(i: IngressInfo): boolean {
  return i.address.length > 0;
}

function pvcIsHealthy(c: PvcInfo): boolean {
  return c.status === "Bound";
}

/** Released is a claim gone and its data kept — expected under Retain, so not a fault. */
function pvIsHealthy(v: PvInfo): boolean {
  return v.status !== "Failed" && v.status !== "Pending";
}

/**
 * A Kubernetes quantity as a plain number, for sorting capacities: "10Gi" must
 * sort below "1Ti", which as text it does not. Covers the whole quantity
 * grammar — binary suffixes (Ki…Ei), decimal SI suffixes (n, u, m, k, M…E;
 * case matters, `m` is milli), and exponents (`1e9`, `5E-3`) — so no valid
 * capacity falls through. Anything else is NaN, sorted after every real value.
 */
function quantityBytes(q: string): number {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:(Ki|Mi|Gi|Ti|Pi|Ei)|([numkMGTPE])|[eE]([+-]?\d+))?$/.exec(q.trim());
  if (!m) return Number.NaN;
  const n = Number(m[1]);
  if (m[2]) return n * 1024 ** ["Ki", "Mi", "Gi", "Ti", "Pi", "Ei"].indexOf(m[2]) * 1024;
  if (m[3]) return n * 10 ** { n: -9, u: -6, m: -3, k: 3, M: 6, G: 9, T: 12, P: 15, E: 18 }[m[3] as "n"];
  if (m[4]) return n * 10 ** Number(m[4]);
  return n;
}

/**
 * The Capacity columns' sort key. An empty or unparseable capacity sorts after
 * every real one in ascending order, rather than ahead of them as -1 did, and
 * NaN never reaches the comparator, where it would leave the order undefined.
 */
function capacitySortKey(q: string): number {
  const bytes = quantityBytes(q);
  return Number.isFinite(bytes) ? bytes : Number.MAX_VALUE;
}

/** The Cluster cell shared by the five tables: a link that filters to that cluster. */
function resourceClusterCell(tab: TabId, ctx: string): string {
  return `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter(${jsArg(tab)},'cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`;
}

function resourceNamespaceCell(tab: TabId, ns: string): string {
  return `<td><button type="button" title="Filter by this namespace" onclick="window.__app.setEnumFilter(${jsArg(tab)},'namespace',[${jsArg(ns)}])" class="hover:text-series-blue hover:underline">${esc(ns)}</button></td>`;
}

/** The Name cell: opens the shared detail panel, and is what Enter and a click activate. */
function resourceNameCell(ctx: string, kind: ResourceKind, namespace: string, name: string): string {
  return `
    <td>
      <button
        type="button"
        title="View details (overview, YAML, events)"
        data-row-open onclick="window.__app.openResourceDetail(${jsArg(ctx)},${jsArg(kind)},${jsArg(namespace)},${jsArg(name)})"
        class="text-ink-primary hover:text-series-blue hover:underline"
      >${esc(name)}</button>
    </td>`;
}

function resourceAgeCell(r: { age_days: number; age_seconds: number; created_at: string | null }): string {
  return `<td class="tabular" title="${esc(timeTitle("Created", r.created_at))}">${formatAgeDetailed(r.age_days, r.age_seconds)}</td>`;
}

function resourceAgeColumn<T>(get: (row: T) => { age_days: number; age_seconds: number }): ColumnDef<T> {
  return {
    key: "age",
    label: "Age",
    value: (r) => get(r).age_days,
    filter: "number",
    copyText: (r) => formatAgeDetailed(get(r).age_days, get(r).age_seconds),
    sortValue: (r) => get(r).age_seconds,
  };
}

/**
 * The scaffolding every one of the five tables shares — the unhealthy-only
 * line, filter summary, selection toolbar, header rows, empty state and
 * pagination — around the rows each tab renders itself.
 */
function resourceTable<T>(o: {
  tab: TabId;
  noun: string;
  allRows: T[];
  rows: T[];
  columns: ColumnDef<T>[];
  keyOf: (row: T) => string;
  /**
   * The status column and the unhealthy-only line, for kinds that have a
   * health. Left out for ConfigMaps, which have none — each row then has no
   * status cell either.
   */
  health?: { healthy: (row: T) => boolean; unhealthyLabel: string; statusText: (row: T) => string };
  renderRow: (row: T) => string;
}): string {
  const { tab, health } = o;
  const filtered = applyFilters(tab, o.rows, o.columns);
  const sorted = sortRows(tab, filtered, o.columns, health ? (r) => !health.healthy(r) : undefined);
  recordTableSnapshot(tab, o.columns, sorted, o.keyOf, health ? { header: "Status", text: health.statusText } : undefined);
  const paged = pageSlice(tab, sorted);
  return `
    ${
      health
        ? `<div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly[tab] ? `${o.rows.length} of ${o.allRows.length} ${esc(health.unhealthyLabel)}` : ""}</div>
      ${unhealthyOnlyToggle(tab)}
    </div>`
        : ""
    }
    ${filterSummary(tab, o.rows.length, filtered.length)}
    ${selectionToolbar(tab)}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:${tab}">
      <table class="data-table">
        ${renderColGroup(tab, o.columns, health ? [32, 36] : [32])}
        <thead>
          <tr>${selectAllCheckboxHeader(tab, sorted, o.keyOf)}${health ? "<th></th>" : ""}${sortableHeaderRow(tab, o.columns)}</tr>
          <tr class="filter-row"><th></th>${health ? "<th></th>" : ""}${filterRowCells(tab, o.columns, o.rows)}</tr>
        </thead>
        <tbody>${paged.map(o.renderRow).join("")}</tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? `<div class="p-4 text-sm text-ink-muted">No matching ${esc(o.noun)}.</div>` : ""}
    </div>
    ${renderPagination(tab, sorted.length)}`;
}

function renderNamespaces(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; n: NamespaceInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.namespaces.get(ctx) ?? []).map((n) => ({ ctx, n })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No namespaces found.</div>`;
  const rows = state.unhealthyOnly.namespaces ? allRows.filter((r) => !namespaceIsHealthy(r.n)) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "name", label: "Name", value: (r) => r.n.name, filter: "string" },
    { key: "status", label: "Status", value: (r) => r.n.status, filter: "enum" },
    { key: "labels", label: "Labels", value: (r) => r.n.labels.join(", "), filter: "string" },
    resourceAgeColumn((r) => r.n),
  ];
  return resourceTable({
    tab: "namespaces",
    noun: "namespaces",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.n.name}`,
    health: { healthy: (r) => namespaceIsHealthy(r.n), unhealthyLabel: "terminating", statusText: (r) => r.n.status },
    renderRow: ({ ctx, n }) => `
      <tr data-diagnose-what="namespace" data-diagnose-ctx="${esc(ctx)}" data-diagnose-name="${esc(n.name)}">
        ${rowCheckboxCell("namespaces", `${ctx}:${n.name}`)}
        <td title="${esc(n.status)}">${statusDot(namespaceIsHealthy(n))}</td>
        ${multi ? resourceClusterCell("namespaces", ctx) : ""}
        ${resourceNameCell(ctx, "Namespace", "", n.name)}
        <td class="${namespaceIsHealthy(n) ? "" : "text-status-critical"}">${esc(n.status)}</td>
        <td class="truncate text-ink-secondary" title="${esc(n.labels.join("\n"))}">${esc(n.labels.join(", "))}</td>
        ${resourceAgeCell(n)}
      </tr>`,
  });
}

function serviceEndpointsText(s: ServiceInfo): string {
  return s.endpoints_ready === null ? "—" : `${s.endpoints_ready}/${s.endpoints_total ?? s.endpoints_ready}`;
}

function serviceStatus(s: ServiceInfo): string {
  if (s.pending_load_balancer) return "LoadBalancer address pending";
  if (s.endpoints_ready === 0) return s.endpoints_total ? "No ready endpoints" : "Selector matches no pods";
  return "Healthy";
}

function renderServices(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; s: ServiceInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.services.get(ctx) ?? []).map((s) => ({ ctx, s })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No services found.</div>`;
  const rows = state.unhealthyOnly.services ? allRows.filter((r) => !serviceIsHealthy(r.s)) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.s.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.s.name, filter: "string" },
    { key: "type", label: "Type", value: (r) => r.s.service_type, filter: "enum" },
    { key: "clusterIp", label: "Cluster IP", value: (r) => r.s.cluster_ip, filter: "string" },
    { key: "external", label: "External", value: (r) => r.s.external.join(", "), filter: "string" },
    { key: "ports", label: "Ports", value: (r) => r.s.ports.join(", "), filter: "string" },
    {
      key: "endpoints",
      label: "Endpoints",
      value: (r) => r.s.endpoints_ready ?? -1,
      filter: "number",
      copyText: (r) => serviceEndpointsText(r.s),
    },
    { key: "selector", label: "Selector", value: (r) => r.s.selector.join(", "), filter: "string" },
    resourceAgeColumn((r) => r.s),
  ];
  return resourceTable({
    tab: "services",
    noun: "services",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.s.namespace}:${r.s.name}`,
    health: { healthy: (r) => serviceIsHealthy(r.s), unhealthyLabel: "unhealthy", statusText: (r) => serviceStatus(r.s) },
    renderRow: ({ ctx, s }) => `
      <tr data-diagnose-what="service" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(s.namespace)}" data-diagnose-name="${esc(s.name)}">
        ${rowCheckboxCell("services", `${ctx}:${s.namespace}:${s.name}`)}
        <td title="${esc(serviceStatus(s))}">${statusDot(serviceIsHealthy(s))}</td>
        ${multi ? resourceClusterCell("services", ctx) : ""}
        ${resourceNamespaceCell("services", s.namespace)}
        ${resourceNameCell(ctx, "Service", s.namespace, s.name)}
        <td>${esc(s.service_type)}</td>
        <td class="tabular text-ink-secondary">${esc(s.cluster_ip) || "—"}</td>
        <td class="truncate tabular ${s.pending_load_balancer ? "text-status-warning" : ""}" title="${esc(s.external.join("\n"))}">${s.pending_load_balancer ? "pending" : esc(s.external.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate tabular" title="${esc(s.ports.join("\n"))}">${esc(s.ports.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="tabular ${s.endpoints_ready === 0 ? "text-status-critical" : ""}" title="${esc(s.endpoints_ready === null ? "Nothing to count: no selector, an ExternalName, or EndpointSlices not readable" : "Ready / total endpoints")}">${serviceEndpointsText(s)}</td>
        <td class="truncate text-ink-secondary" title="${esc(s.selector.join("\n"))}">${esc(s.selector.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        ${resourceAgeCell(s)}
      </tr>`,
  });
}

function renderIngresses(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; i: IngressInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.ingresses.get(ctx) ?? []).map((i) => ({ ctx, i })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No ingresses found.</div>`;
  const rows = state.unhealthyOnly.ingresses ? allRows.filter((r) => !ingressIsHealthy(r.i)) : allRows;
  const backends = (i: IngressInfo) => [...new Set(i.rules.map((r) => r.backend).concat(i.default_backend ?? []))];
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.i.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.i.name, filter: "string" },
    { key: "class", label: "Class", value: (r) => r.i.class || "default", filter: "enum" },
    { key: "hosts", label: "Hosts", value: (r) => r.i.hosts.join(", "), filter: "string" },
    { key: "address", label: "Address", value: (r) => r.i.address.join(", "), filter: "string" },
    { key: "tls", label: "TLS", value: (r) => (r.i.tls ? "yes" : "no"), filter: "enum" },
    { key: "backends", label: "Backends", value: (r) => backends(r.i).join(", "), filter: "string" },
    resourceAgeColumn((r) => r.i),
  ];
  return resourceTable({
    tab: "ingresses",
    noun: "ingresses",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.i.namespace}:${r.i.name}`,
    health: { healthy: (r) => ingressIsHealthy(r.i), unhealthyLabel: "without an address", statusText: (r) => (ingressIsHealthy(r.i) ? "Healthy" : "No address") },
    renderRow: ({ ctx, i }) => `
      <tr data-diagnose-what="ingress" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(i.namespace)}" data-diagnose-name="${esc(i.name)}">
        ${rowCheckboxCell("ingresses", `${ctx}:${i.namespace}:${i.name}`)}
        <td title="${ingressIsHealthy(i) ? "Has an address" : "No address: no controller has picked it up"}">${statusDot(ingressIsHealthy(i))}</td>
        ${multi ? resourceClusterCell("ingresses", ctx) : ""}
        ${resourceNamespaceCell("ingresses", i.namespace)}
        ${resourceNameCell(ctx, "Ingress", i.namespace, i.name)}
        <td>${esc(i.class) || '<span class="text-ink-muted">default</span>'}</td>
        <td class="truncate" title="${esc(i.hosts.join("\n"))}">${esc(i.hosts.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate tabular ${ingressIsHealthy(i) ? "" : "text-status-critical"}" title="${esc(i.address.join("\n"))}">${esc(i.address.join(", ")) || "none"}</td>
        <td>${i.tls ? "yes" : '<span class="text-ink-muted">no</span>'}</td>
        <td class="truncate text-ink-secondary" title="${esc(backends(i).join("\n"))}">${esc(backends(i).join(", "))}</td>
        ${resourceAgeCell(i)}
      </tr>`,
  });
}

const GATEWAY_API_GROUP = "gateway.networking.k8s.io";

const ROUTE_KINDS: readonly RouteKind[] = ["HTTPRoute", "GRPCRoute", "TLSRoute", "TCPRoute", "UDPRoute"];

function isRouteKind(kind: string): kind is RouteKind {
  return (ROUTE_KINDS as readonly string[]).includes(kind);
}

/**
 * The Gateway API conditions with negative polarity, where True is the
 * fault: a listener's Conflicted and OverlappingTLSConfig, a route parent's
 * PartiallyInvalid. Mirrors `NEGATIVE` in gateway_api.rs.
 */
const GATEWAY_NEGATIVE_CONDITIONS = new Set(["Conflicted", "OverlappingTLSConfig", "PartiallyInvalid"]);

/** Whether a Gateway API condition says all is well. */
function gatewayConditionOk(c: PodConditionInfo): boolean {
  return c.status === (GATEWAY_NEGATIVE_CONDITIONS.has(c.condition_type) ? "False" : "True");
}

/** A core Service: the one kind of backend the app has a panel for. */
function isCoreService(b: RouteBackendInfo): boolean {
  return b.kind === "Service" && b.group === "";
}

/** A Gateway API Gateway, as opposed to another group's kind of that name. */
function isGatewayParent(p: RouteParentInfo): boolean {
  return p.kind === "Gateway" && p.group === GATEWAY_API_GROUP;
}

/**
 * A route's backend as text: `svc:80`, `other-ns/svc:80`, `Kind/name` for
 * another core kind, `Kind.group/name` for another group's.
 */
function routeBackendText(b: RouteBackendInfo, routeNamespace: string): string {
  const ns = b.namespace !== routeNamespace ? `${b.namespace}/` : "";
  const kind = isCoreService(b) ? "" : `${b.kind}${b.group ? `.${b.group}` : ""}/`;
  return `${ns}${kind}${b.name}${b.port !== null ? `:${b.port}` : ""}`;
}

/** Every backend a route sends to, once each. */
function routeBackends(r: RouteInfo): string[] {
  return [...new Set(r.rules.flatMap((rule) => rule.backends.map((b) => routeBackendText(b, r.namespace))))];
}

/**
 * A parent as `ns/name` for a Gateway, `Kind/ns/name` for another kind and
 * `Kind.group/ns/name` for another group's: one text per parent, which the
 * Routes tab's Gateways filter matches exactly.
 */
function routeParentText(p: RouteParentInfo): string {
  if (isGatewayParent(p)) return `${p.namespace}/${p.name}`;
  return `${p.kind}${p.group && p.group !== GATEWAY_API_GROUP ? `.${p.group}` : ""}/${p.namespace}/${p.name}`;
}

/** The first condition that is not well, short: `BackendsAvailable False: EndpointsNotFound`. */
function firstFailingCondition(conditions: PodConditionInfo[]): string | null {
  const c = conditions.find((x) => !gatewayConditionOk(x));
  return c ? `${c.condition_type} ${c.status || "Unknown"}${c.reason ? `: ${c.reason}` : ""}` : null;
}

function gatewayStatus(g: GatewayInfo): string {
  if (g.healthy) return "Programmed";
  if (g.conditions.length === 0) return "Not reported";
  const own = firstFailingCondition(g.conditions);
  if (own) return own;
  const l = g.listeners.find((x) => x.problem);
  return l ? `Listener ${l.name}: ${firstFailingCondition(l.conditions) ?? "not reported"}` : "Unknown";
}

function routeStatus(r: RouteInfo): string {
  if (r.healthy) return "Accepted";
  if (r.parents.length === 0) return "No parent";
  const p = r.parents.find((x) => x.problem);
  if (!p) return "Unknown";
  return p.conditions.length === 0 ? "Not reported" : (firstFailingCondition(p.conditions) ?? "Unknown");
}

/**
 * The partial cases the two Gateway API tabs share: some selected clusters
 * without it, and some kind that is served but would not list.
 */
function gatewayApiNotices(results: { ctx: string; result: GatewayApiResult | undefined }[], multi: boolean): string {
  const answered = results.filter((r) => r.result);
  const notInstalled = answered.filter((r) => !r.result!.installed).map((r) => r.ctx);
  const errors = answered
    .filter((r) => r.result!.error)
    .map((r) => `<div class="mb-3 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-status-warning">${multi ? `${esc(r.ctx)}: ` : ""}${esc(r.result!.error!)}</div>`)
    .join("");
  return `${addonPartialNotice("Gateway API", notInstalled)}${errors}`;
}

/** Every selected cluster answered and none has the Gateway API. */
function gatewayApiMissingEverywhere(results: { ctx: string; result: GatewayApiResult | undefined }[]): boolean {
  const answered = results.filter((r) => r.result);
  return answered.length > 0 && answered.length === results.length && answered.every((r) => !r.result!.installed);
}

function renderGateways(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.gatewayApi.get(ctx) }));
  type Row = { ctx: string; g: GatewayInfo };
  const allRows: Row[] = results.flatMap((r) => (r.result?.gateways ?? []).map((g) => ({ ctx: r.ctx, g })));
  const classes = results.flatMap((r) => (r.result?.classes ?? []).map((c) => ({ ctx: r.ctx, c })));
  // The classes are few — usually one per controller — so a line above the
  // table rather than a tab of their own.
  const classLine = classes.length
    ? `<div class="mb-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
        <span class="text-ink-muted">GatewayClass${classes.length === 1 ? "" : "es"}</span>
        ${classes
          .map(
            ({ ctx, c }: { ctx: string; c: GatewayClassInfo }) => `
          <span class="inline-flex items-center gap-1.5" title="${esc(c.problem ?? "Accepted")}">
            ${statusDot(c.healthy)}
            <button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'GatewayClass','',${jsArg(c.name)})" class="text-ink-primary hover:text-series-blue hover:underline">${multi ? `<span class="text-ink-muted">${esc(ctx)}/</span>` : ""}${esc(c.name)}</button>
            <span class="font-mono text-ink-muted">${esc(c.controller)}</span>
          </span>`,
          )
          .join("")}
      </div>`
    : "";
  if (allRows.length === 0 && !state.tabLoading) {
    if (gatewayApiMissingEverywhere(results)) return addonNotInstalledPanel("Gateway API not installed", "Gateway API", "gateways.gateway.networking.k8s.io", multi);
    return `${gatewayApiNotices(results, multi)}${classLine}<div class="text-sm text-ink-muted">No Gateways found.</div>`;
  }
  const rows = state.unhealthyOnly.gateways ? allRows.filter((r) => !r.g.healthy) : allRows;
  const listeners = (g: GatewayInfo) => g.listeners.map((l) => `${l.protocol}:${l.port}`).join(", ");
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.g.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.g.name, filter: "string" },
    { key: "class", label: "Class", value: (r) => r.g.class, filter: "enum" },
    { key: "status", label: "Status", value: (r) => gatewayStatus(r.g), filter: "enum" },
    { key: "address", label: "Address", value: (r) => r.g.addresses.join(", "), filter: "string" },
    { key: "listeners", label: "Listeners", value: (r) => listeners(r.g), filter: "string" },
    { key: "routes", label: "Routes", value: (r) => r.g.attached_routes, filter: "number" },
    resourceAgeColumn((r) => r.g),
  ];
  return `${gatewayApiNotices(results, multi)}${classLine}${resourceTable({
    tab: "gateways",
    noun: "Gateways",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.g.namespace}:${r.g.name}`,
    health: { healthy: (r) => r.g.healthy, unhealthyLabel: "not programmed", statusText: (r) => r.g.problem ?? "Programmed" },
    renderRow: ({ ctx, g }) => `
      <tr data-diagnose-what="gateway" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(g.namespace)}" data-diagnose-name="${esc(g.name)}">
        ${rowCheckboxCell("gateways", `${ctx}:${g.namespace}:${g.name}`)}
        <td title="${esc(g.problem ?? "Accepted and programmed")}">${statusDot(g.healthy)}</td>
        ${multi ? resourceClusterCell("gateways", ctx) : ""}
        ${resourceNamespaceCell("gateways", g.namespace)}
        ${resourceNameCell(ctx, "Gateway", g.namespace, g.name)}
        <td><button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'GatewayClass','',${jsArg(g.class)})" class="hover:text-series-blue hover:underline">${esc(g.class)}</button></td>
        <td class="truncate ${g.healthy ? "" : "text-status-critical"}" title="${esc(g.problem ?? "")}">${esc(gatewayStatus(g))}</td>
        <td class="truncate tabular ${g.addresses.length ? "" : "text-ink-muted"}" title="${esc(g.addresses.join("\n"))}">${esc(g.addresses.join(", ")) || "none yet"}</td>
        <td class="truncate font-mono text-xs text-ink-secondary" title="${esc(g.listeners.map((l) => `${l.name}: ${l.protocol}:${l.port}${l.hostname ? ` ${l.hostname}` : ""}`).join("\n"))}">${esc(listeners(g))}</td>
        <td class="tabular">${g.attached_routes}</td>
        ${resourceAgeCell(g)}
      </tr>`,
  })}`;
}

function renderRoutes(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.gatewayApi.get(ctx) }));
  type Row = { ctx: string; r: RouteInfo };
  const allRows: Row[] = results.flatMap((x) => (x.result?.routes ?? []).map((r) => ({ ctx: x.ctx, r })));
  if (allRows.length === 0 && !state.tabLoading) {
    if (gatewayApiMissingEverywhere(results)) return addonNotInstalledPanel("Gateway API not installed", "Gateway API", "httproutes.gateway.networking.k8s.io", multi);
    return `${gatewayApiNotices(results, multi)}<div class="text-sm text-ink-muted">No routes found.</div>`;
  }
  const rows = state.unhealthyOnly.routes ? allRows.filter((x) => !x.r.healthy) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (x: Row) => x.ctx, filter: "enum" as const }] : []),
    { key: "kind", label: "Kind", value: (x) => x.r.kind, filter: "enum" },
    { key: "namespace", label: "Namespace", value: (x) => x.r.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (x) => x.r.name, filter: "string" },
    { key: "hostnames", label: "Hostnames", value: (x) => x.r.hostnames.join(", "), filter: "string" },
    { key: "parents", label: "Gateways", value: (x) => x.r.parents.map(routeParentText).join(", "), values: (x) => x.r.parents.map(routeParentText), filter: "enum" },
    { key: "backends", label: "Backends", value: (x) => routeBackends(x.r).join(", "), filter: "string" },
    { key: "status", label: "Status", value: (x) => routeStatus(x.r), filter: "enum" },
    resourceAgeColumn((x) => x.r),
  ];
  return `${gatewayApiNotices(results, multi)}${resourceTable({
    tab: "routes",
    noun: "routes",
    allRows,
    rows,
    columns,
    keyOf: (x) => `${x.ctx}:${x.r.kind}:${x.r.namespace}:${x.r.name}`,
    health: { healthy: (x) => x.r.healthy, unhealthyLabel: "with a failing condition", statusText: (x) => x.r.problem ?? "Accepted" },
    renderRow: ({ ctx, r }) => `
      <tr data-diagnose-what="route" data-diagnose-kind="${esc(r.kind)}" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(r.namespace)}" data-diagnose-name="${esc(r.name)}">
        ${rowCheckboxCell("routes", `${ctx}:${r.kind}:${r.namespace}:${r.name}`)}
        <td title="${esc(r.problem ?? "Accepted by every parent")}">${statusDot(r.healthy)}</td>
        ${multi ? resourceClusterCell("routes", ctx) : ""}
        <td class="text-ink-secondary">${esc(r.kind)}</td>
        ${resourceNamespaceCell("routes", r.namespace)}
        ${resourceNameCell(ctx, r.kind, r.namespace, r.name)}
        <td class="truncate" title="${esc(r.hostnames.join("\n"))}">${esc(r.hostnames.join(", ")) || '<span class="text-ink-muted">any</span>'}</td>
        <td class="truncate" title="${esc(r.parents.map((p) => `${routeParentText(p)}${p.section ? ` (${p.section})` : ""}`).join("\n"))}">${
          r.parents
            .map((p) =>
              isGatewayParent(p)
                ? `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Gateway',${jsArg(p.namespace)},${jsArg(p.name)})" class="hover:text-series-blue hover:underline"><span class="text-ink-muted">${esc(p.namespace)}/</span>${esc(p.name)}</button>`
                : esc(routeParentText(p)),
            )
            .join(", ") || '<span class="text-status-critical">none</span>'
        }</td>
        <td class="truncate font-mono text-xs text-ink-secondary" title="${esc(routeBackends(r).join("\n"))}">${esc(routeBackends(r).join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate ${r.healthy ? "" : "text-status-critical"}" title="${esc(r.problem ?? "")}">${esc(routeStatus(r))}</td>
        ${resourceAgeCell(r)}
      </tr>`,
  })}`;
}

/** The Routes tab, filtered to the routes attached to one Gateway, leaving its panel for Back to restore. */
function viewRoutesForGateway(ctx: string, namespace: string, name: string) {
  pushViewHistory(["routes"]);
  resourceDetailToken += 1;
  state.resourceDetail = null;
  state.yamlEdit = null;
  state.filterState.routes = {
    cluster: { enumValues: new Set([ctx]) },
    parents: { enumValues: new Set([`${namespace}/${name}`]) },
  };
  state.unhealthyOnly.routes = false;
  state.activeTab = "routes";
  render();
  loadTabData();
}

function renderPvcs(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; c: PvcInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.pvcs.get(ctx) ?? []).map((c) => ({ ctx, c })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No persistent volume claims found.</div>`;
  const rows = state.unhealthyOnly.pvcs ? allRows.filter((r) => !pvcIsHealthy(r.c)) : allRows;
  const size = (c: PvcInfo) => c.capacity || c.requested;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.c.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.c.name, filter: "string" },
    { key: "status", label: "Status", value: (r) => r.c.status, filter: "enum" },
    { key: "volume", label: "Volume", value: (r) => r.c.volume, filter: "string" },
    { key: "capacity", label: "Capacity", value: (r) => size(r.c), filter: "string", sortValue: (r) => capacitySortKey(size(r.c)) },
    { key: "access", label: "Access", value: (r) => r.c.access_modes.join(","), filter: "enum" },
    { key: "storageClass", label: "Storage class", value: (r) => r.c.storage_class, filter: "enum" },
    resourceAgeColumn((r) => r.c),
  ];
  return resourceTable({
    tab: "pvcs",
    noun: "claims",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.c.namespace}:${r.c.name}`,
    health: { healthy: (r) => pvcIsHealthy(r.c), unhealthyLabel: "not bound", statusText: (r) => r.c.status },
    renderRow: ({ ctx, c }) => `
      <tr data-diagnose-what="pvc" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(c.namespace)}" data-diagnose-name="${esc(c.name)}">
        ${rowCheckboxCell("pvcs", `${ctx}:${c.namespace}:${c.name}`)}
        <td title="${esc(c.status)}">${statusDot(pvcIsHealthy(c))}</td>
        ${multi ? resourceClusterCell("pvcs", ctx) : ""}
        ${resourceNamespaceCell("pvcs", c.namespace)}
        ${resourceNameCell(ctx, "PersistentVolumeClaim", c.namespace, c.name)}
        <td class="${pvcIsHealthy(c) ? "" : "text-status-critical"}">${esc(c.status)}</td>
        <td class="truncate">${
          c.volume
            ? `<button type="button" title="Open the PersistentVolume" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'PersistentVolume','',${jsArg(c.volume)})" class="hover:text-series-blue hover:underline">${esc(c.volume)}</button>`
            : '<span class="text-ink-muted">—</span>'
        }</td>
        <td class="tabular" ${c.capacity ? "" : 'title="Requested — not bound yet"'}>${c.capacity ? esc(c.capacity) : `<span class="text-ink-muted">${esc(c.requested) || "—"}</span>`}</td>
        <td>${esc(c.access_modes.join(","))}</td>
        <td>${esc(c.storage_class) || '<span class="text-ink-muted">—</span>'}</td>
        ${resourceAgeCell(c)}
      </tr>`,
  });
}

function renderPvs(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; v: PvInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.pvs.get(ctx) ?? []).map((v) => ({ ctx, v })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No persistent volumes found.</div>`;
  const rows = state.unhealthyOnly.pvs ? allRows.filter((r) => !pvIsHealthy(r.v)) : allRows;
  const claim = (v: PvInfo) => (v.claim_name ? `${v.claim_namespace}/${v.claim_name}` : "");
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "name", label: "Name", value: (r) => r.v.name, filter: "string" },
    { key: "status", label: "Status", value: (r) => r.v.status, filter: "enum" },
    { key: "claim", label: "Claim", value: (r) => claim(r.v), filter: "string" },
    { key: "capacity", label: "Capacity", value: (r) => r.v.capacity, filter: "string", sortValue: (r) => capacitySortKey(r.v.capacity) },
    { key: "access", label: "Access", value: (r) => r.v.access_modes.join(","), filter: "enum" },
    { key: "reclaim", label: "Reclaim", value: (r) => r.v.reclaim_policy, filter: "enum" },
    { key: "storageClass", label: "Storage class", value: (r) => r.v.storage_class, filter: "enum" },
    { key: "source", label: "Source", value: (r) => r.v.source, filter: "enum" },
    resourceAgeColumn((r) => r.v),
  ];
  return resourceTable({
    tab: "pvs",
    noun: "volumes",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.v.name}`,
    health: { healthy: (r) => pvIsHealthy(r.v), unhealthyLabel: "failed or pending", statusText: (r) => r.v.status },
    renderRow: ({ ctx, v }) => `
      <tr${diagnoseAttrs({ what: "pv", ctx, kind: "PersistentVolume", namespace: "", name: v.name, container: "" })}>
        ${rowCheckboxCell("pvs", `${ctx}:${v.name}`)}
        <td title="${esc(v.reason ? `${v.status}: ${v.reason}` : v.status)}">${statusDot(pvIsHealthy(v))}</td>
        ${multi ? resourceClusterCell("pvs", ctx) : ""}
        ${resourceNameCell(ctx, "PersistentVolume", "", v.name)}
        <td class="${pvIsHealthy(v) ? (v.status === "Released" ? "text-status-warning" : "") : "text-status-critical"}">${esc(v.status)}</td>
        <td class="truncate">${
          v.claim_name
            ? `<button type="button" title="Open the claim" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'PersistentVolumeClaim',${jsArg(v.claim_namespace)},${jsArg(v.claim_name)})" class="hover:text-series-blue hover:underline"><span class="text-ink-muted">${esc(v.claim_namespace)}/</span>${esc(v.claim_name)}</button>`
            : '<span class="text-ink-muted">—</span>'
        }</td>
        <td class="tabular">${esc(v.capacity) || "—"}</td>
        <td>${esc(v.access_modes.join(","))}</td>
        <td>${esc(v.reclaim_policy)}</td>
        <td>${esc(v.storage_class) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate text-ink-secondary">${esc(v.source) || "—"}</td>
        ${resourceAgeCell(v)}
      </tr>`,
  });
}

function renderConfigMaps(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; c: ConfigMapInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.configmaps.get(ctx) ?? []).map((c) => ({ ctx, c })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No ConfigMaps found.</div>`;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.c.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.c.name, filter: "string" },
    {
      // Filters on the key names, so "which ConfigMap has application.yaml"
      // is one filter; sorts by how many there are.
      key: "keys",
      label: "Keys",
      value: (r) => r.c.keys.map((k) => k.name).join(", "),
      filter: "string",
      sortValue: (r) => r.c.keys.length,
    },
    {
      key: "size",
      label: "Size",
      value: (r) => r.c.total_bytes,
      filter: "number",
      copyText: (r) => formatBytes(r.c.total_bytes),
    },
    { key: "immutable", label: "Immutable", value: (r) => (r.c.immutable ? "yes" : "no"), filter: "enum" },
    resourceAgeColumn((r) => r.c),
  ];
  return resourceTable({
    tab: "configmaps",
    noun: "ConfigMaps",
    allRows,
    rows: allRows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.c.namespace}:${r.c.name}`,
    renderRow: ({ ctx, c }) => {
      const names = c.keys.map((k) => k.name);
      return `
      <tr${diagnoseAttrs({ what: "config", ctx, kind: "ConfigMap", namespace: c.namespace, name: c.name, container: "" })}>
        ${rowCheckboxCell("configmaps", `${ctx}:${c.namespace}:${c.name}`)}
        ${multi ? resourceClusterCell("configmaps", ctx) : ""}
        ${resourceNamespaceCell("configmaps", c.namespace)}
        ${resourceNameCell(ctx, "ConfigMap", c.namespace, c.name)}
        <td class="truncate" title="${esc(names.join("\n"))}"><span class="tabular">${names.length}</span>${names.length ? ` <span class="text-ink-muted">· ${esc(names.join(", "))}</span>` : ""}</td>
        <td class="tabular">${formatBytes(c.total_bytes)}</td>
        <td>${c.immutable ? "yes" : '<span class="text-ink-muted">no</span>'}</td>
        ${resourceAgeCell(c)}
      </tr>`;
    },
  });
}

function renderServiceAccounts(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; a: ServiceAccountInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.serviceAccounts.get(ctx) ?? []).map((a) => ({ ctx, a })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No ServiceAccounts found.</div>`;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.a.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.a.name, filter: "string" },
    { key: "identity", label: "Workload identity", value: (r) => r.a.workload_identity_client_id, filter: "string" },
    { key: "pull", label: "Pull secrets", value: (r) => r.a.image_pull_secrets.join(", "), filter: "string" },
    { key: "automount", label: "Automount token", value: (r) => (r.a.automount_token === false ? "no" : "yes"), filter: "enum" },
    resourceAgeColumn((r) => r.a),
  ];
  return resourceTable({
    tab: "serviceaccounts",
    noun: "ServiceAccounts",
    allRows,
    rows: allRows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.a.namespace}:${r.a.name}`,
    renderRow: ({ ctx, a }) => `
      <tr${diagnoseAttrs({ what: "serviceaccount", ctx, kind: "ServiceAccount", namespace: a.namespace, name: a.name, container: "" })}>
        ${rowCheckboxCell("serviceaccounts", `${ctx}:${a.namespace}:${a.name}`)}
        ${multi ? resourceClusterCell("serviceaccounts", ctx) : ""}
        ${resourceNamespaceCell("serviceaccounts", a.namespace)}
        ${resourceNameCell(ctx, "ServiceAccount", a.namespace, a.name)}
        <td class="truncate font-mono text-xs" title="${esc(a.workload_identity_client_id)}">${esc(a.workload_identity_client_id) || '<span class="font-sans text-ink-muted">—</span>'}</td>
        <td class="truncate" title="${esc(a.image_pull_secrets.join("\n"))}">${esc(a.image_pull_secrets.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td>${a.automount_token === false ? "no" : `yes${a.automount_token === null ? ' <span class="text-ink-muted">· default</span>' : ""}`}</td>
        ${resourceAgeCell(a)}
      </tr>`,
  });
}

/** A PDB that matches pods yet allows no disruption: every drain and node upgrade waits on it. */
function pdbIsHealthy(p: PdbInfo): boolean {
  return !(p.expected_pods > 0 && p.disruptions_allowed === 0);
}

function pdbStatus(p: PdbInfo): string {
  if (!pdbIsHealthy(p)) return "Blocks evictions";
  if (p.expected_pods === 0) return "Selects no pods";
  return `${p.disruptions_allowed} allowed`;
}

/** What the budget asks for, as written. */
function pdbBudgetText(p: PdbInfo): string {
  return p.min_available !== null ? `min available ${p.min_available}` : p.max_unavailable !== null ? `max unavailable ${p.max_unavailable}` : "—";
}

function renderPdbs(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; p: PdbInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.pdbs.get(ctx) ?? []).map((p) => ({ ctx, p })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No PodDisruptionBudgets found.</div>`;
  const rows = state.unhealthyOnly.pdbs ? allRows.filter((r) => !pdbIsHealthy(r.p)) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.p.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.p.name, filter: "string" },
    { key: "budget", label: "Budget", value: (r) => pdbBudgetText(r.p), filter: "string" },
    { key: "allowed", label: "Allowed", value: (r) => r.p.disruptions_allowed, filter: "number" },
    {
      key: "healthy",
      label: "Healthy",
      value: (r) => r.p.current_healthy,
      filter: "number",
      copyText: (r) => `${r.p.current_healthy}/${r.p.desired_healthy} (${r.p.expected_pods} expected)`,
    },
    { key: "selector", label: "Selector", value: (r) => r.p.selector.join(", "), filter: "string" },
    resourceAgeColumn((r) => r.p),
  ];
  return resourceTable({
    tab: "pdbs",
    noun: "PodDisruptionBudgets",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.p.namespace}:${r.p.name}`,
    health: { healthy: (r) => pdbIsHealthy(r.p), unhealthyLabel: "blocking evictions", statusText: (r) => pdbStatus(r.p) },
    renderRow: ({ ctx, p }) => `
      <tr data-diagnose-what="pdb" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(p.namespace)}" data-diagnose-name="${esc(p.name)}">
        ${rowCheckboxCell("pdbs", `${ctx}:${p.namespace}:${p.name}`)}
        <td title="${esc(pdbStatus(p))}">${statusDot(pdbIsHealthy(p), p.expected_pods === 0)}</td>
        ${multi ? resourceClusterCell("pdbs", ctx) : ""}
        ${resourceNamespaceCell("pdbs", p.namespace)}
        ${resourceNameCell(ctx, "PodDisruptionBudget", p.namespace, p.name)}
        <td class="tabular">${esc(pdbBudgetText(p))}</td>
        <td class="tabular ${pdbIsHealthy(p) ? "" : "text-status-critical"}" title="${esc(pdbStatus(p))}">${p.disruptions_allowed}</td>
        <td class="tabular ${p.expected_pods === 0 ? "text-ink-muted" : ""}" title="Healthy now / needed healthy · pods it matches">${p.current_healthy}/${p.desired_healthy} <span class="text-ink-muted">· ${p.expected_pods} pod${p.expected_pods === 1 ? "" : "s"}</span></td>
        <td class="truncate text-ink-secondary" title="${esc(p.selector.join("\n"))}">${esc(p.selector.join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        ${resourceAgeCell(p)}
      </tr>`,
  });
}

/** The admission webhook configuration kinds. */
function isWebhookKind(kind: string): kind is WebhookKind {
  return kind === "MutatingWebhookConfiguration" || kind === "ValidatingWebhookConfiguration";
}

/** `Mutating` or `Validating`, as the Kind column shows it. */
function webhookKindLabel(kind: string): string {
  return kind.replace(/WebhookConfiguration$/, "");
}

/** What a failing configuration does to the requests it matches. */
function webhookStatus(c: WebhookConfigInfo): string {
  if (c.healthy) return c.webhooks.length ? "Reachable" : "No webhooks";
  return c.blocking ? "Rejecting requests" : "Skipped (Ignore)";
}

/** `3 Fail · 1 Ignore`. */
function webhookPolicies(c: WebhookConfigInfo): string {
  const fail = c.webhooks.filter((w) => w.failure_policy === "Fail").length;
  const ignore = c.webhooks.length - fail;
  return [fail ? `${fail} Fail` : "", ignore ? `${ignore} Ignore` : ""].filter(Boolean).join(" · ") || "—";
}

/** The distinct Services or URLs a configuration's webhooks call. */
function webhookTargets(c: WebhookConfigInfo): string[] {
  return [...new Set(c.webhooks.map((w) => (w.service_name ? `${w.service_namespace}/${w.service_name}` : w.target)))];
}

function renderWebhooks(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; c: WebhookConfigInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.webhooks.get(ctx) ?? []).map((c) => ({ ctx, c })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No admission webhook configurations found.</div>`;
  const rows = state.unhealthyOnly.webhooks ? allRows.filter((r) => !r.c.healthy) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "kind", label: "Kind", value: (r) => webhookKindLabel(r.c.kind), filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.c.name, filter: "string" },
    { key: "webhooks", label: "Webhooks", value: (r) => r.c.webhooks.length, filter: "number" },
    { key: "policy", label: "Failure policy", value: (r) => webhookPolicies(r.c), filter: "string" },
    { key: "calls", label: "Calls", value: (r) => webhookTargets(r.c).join(", "), filter: "string" },
    { key: "status", label: "Status", value: (r) => webhookStatus(r.c), filter: "enum" },
    resourceAgeColumn((r) => r.c),
  ];
  return resourceTable({
    tab: "webhooks",
    noun: "webhook configurations",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.c.kind}:${r.c.name}`,
    health: { healthy: (r) => r.c.healthy, unhealthyLabel: "failing", statusText: (r) => r.c.problem ?? webhookStatus(r.c) },
    renderRow: ({ ctx, c }) => `
      <tr${diagnoseAttrs({ what: "webhook", ctx, kind: c.kind, namespace: "", name: c.name, container: "" })}>
        ${rowCheckboxCell("webhooks", `${ctx}:${c.kind}:${c.name}`)}
        <td title="${esc(c.problem ?? webhookStatus(c))}">${statusDot(c.healthy)}</td>
        ${multi ? resourceClusterCell("webhooks", ctx) : ""}
        <td class="text-ink-secondary">${esc(webhookKindLabel(c.kind))}</td>
        ${resourceNameCell(ctx, c.kind, "", c.name)}
        <td class="tabular">${c.webhooks.length}</td>
        <td class="tabular text-ink-secondary">${esc(webhookPolicies(c))}</td>
        <td class="truncate font-mono text-xs text-ink-secondary" title="${esc(webhookTargets(c).join("\n"))}">${esc(webhookTargets(c).join(", ")) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate ${c.healthy ? "" : "text-status-critical"}" title="${esc(c.problem ?? "")}">${esc(webhookStatus(c))}</td>
        ${resourceAgeCell(c)}
      </tr>`,
  });
}

/**
 * A failed Job that no CronJob made: what the Jobs badge counts. A CronJob's
 * failed runs stay red in the Jobs table, but are counted once, as their
 * CronJob, on the CronJobs badge.
 */
function jobNeedsAttention(j: JobInfo): boolean {
  return j.kind === "Job" && !j.healthy && !j.owner.startsWith("CronJob/");
}

/** A CronJob whose newest run failed: what the CronJobs badge counts. */
function cronJobNeedsAttention(j: JobInfo): boolean {
  return j.kind === "CronJob" && !j.healthy;
}

/** A run's length: seconds stay seconds. */
function jobDuration(seconds: number | null): string {
  return seconds === null ? "—" : formatSpan(seconds * 1000);
}

/** What a Job did: succeeded of desired, and failed attempts. */
function jobCompletionsText(j: JobInfo): string {
  const done = j.completions === null ? `${j.succeeded} succeeded` : `${j.succeeded}/${j.completions}`;
  return j.failed > 0 ? `${done} · ${j.failed} failed` : done;
}

/** The runs a CronJob keeps, and how many are running. */
function cronJobRunsText(j: JobInfo): string {
  const kept = j.jobs.length ? `${j.jobs.length} kept` : "none kept";
  return j.active > 0 ? `${kept} · ${j.active} running` : kept;
}

/** A time cell: how long ago, the exact time on hover, a dash for never. */
function jobTimeCell(label: string, iso: string | null): string {
  return `<td class="text-ink-secondary" title="${esc(iso ? timeTitle(label, iso) : `Never ${label.toLowerCase()}`)}">${iso ? esc(relativeTime(iso)) : '<span class="text-ink-muted">—</span>'}</td>`;
}

/** A time column, newest first when sorted descending; never sorts oldest. */
function jobTimeColumn<R>(key: string, label: string, iso: (r: R) => string | null): ColumnDef<R> {
  return {
    key,
    label,
    value: (r) => iso(r) ?? "",
    sortValue: (r) => {
      const t = iso(r);
      return t ? Date.parse(t) : 0;
    },
    copyText: (r) => iso(r) ?? "",
  };
}

/** The Jobs tab: every Job, its CronJob's runs among them. */
function renderJobs(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; j: JobInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.jobs.get(ctx) ?? []).filter((j) => j.kind === "Job").map((j) => ({ ctx, j })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No Jobs found.</div>`;
  const rows = state.unhealthyOnly.jobs ? allRows.filter((r) => !r.j.healthy) : allRows;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.j.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.j.name, filter: "string" },
    { key: "status", label: "Status", value: (r) => r.j.status, filter: "enum" },
    { key: "owner", label: "Owner", value: (r) => r.j.owner, filter: "string" },
    { key: "completions", label: "Completions", value: (r) => r.j.succeeded, filter: "number", copyText: (r) => jobCompletionsText(r.j) },
    { key: "duration", label: "Duration", value: (r) => r.j.duration_seconds ?? -1, filter: "number", copyText: (r) => jobDuration(r.j.duration_seconds) },
    resourceAgeColumn((r) => r.j),
  ];
  return resourceTable({
    tab: "jobs",
    noun: "Jobs",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:Job:${r.j.namespace}:${r.j.name}`,
    health: { healthy: (r) => r.j.healthy, unhealthyLabel: "failed", statusText: (r) => r.j.failure_message ?? r.j.status },
    renderRow: ({ ctx, j }) => `
      <tr data-diagnose-what="job" data-diagnose-ctx="${esc(ctx)}" data-diagnose-kind="Job" data-diagnose-ns="${esc(j.namespace)}" data-diagnose-name="${esc(j.name)}">
        ${rowCheckboxCell("jobs", `${ctx}:Job:${j.namespace}:${j.name}`)}
        <td title="${esc(j.failure_message ?? j.status)}">${statusDot(j.healthy, j.status === "Pending" || j.status === "Suspended")}</td>
        ${multi ? resourceClusterCell("jobs", ctx) : ""}
        ${resourceNamespaceCell("jobs", j.namespace)}
        ${resourceNameCell(ctx, "Job", j.namespace, j.name)}
        <td class="${j.healthy ? "" : "text-status-critical"}" title="${esc(j.failure_message ?? "")}">${esc(j.status)}</td>
        <td class="truncate font-mono text-xs text-ink-secondary">${
          j.owner.startsWith("CronJob/")
            ? `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'CronJob',${jsArg(j.namespace)},${jsArg(j.owner.slice("CronJob/".length))})" class="hover:text-series-blue hover:underline">${esc(j.owner)}</button>`
            : esc(j.owner) || '<span class="text-ink-muted">—</span>'
        }</td>
        <td class="tabular">${esc(jobCompletionsText(j))}</td>
        <td class="tabular">${esc(jobDuration(j.duration_seconds))}</td>
        ${resourceAgeCell(j)}
      </tr>`,
  });
}

/** The CronJobs tab: schedules, and how their runs went. */
function renderCronJobs(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type Row = { ctx: string; j: JobInfo };
  const allRows: Row[] = ctxs.flatMap((ctx) => (state.jobs.get(ctx) ?? []).filter((j) => j.kind === "CronJob").map((j) => ({ ctx, j })));
  if (allRows.length === 0 && !state.tabLoading) return `<div class="text-sm text-ink-muted">No CronJobs found.</div>`;
  const rows = state.unhealthyOnly.cronjobs ? allRows.filter((r) => !r.j.healthy) : allRows;
  const schedule = (j: JobInfo) => `${j.schedule}${j.time_zone ? ` (${j.time_zone})` : ""}`;
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.j.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.j.name, filter: "string" },
    { key: "status", label: "Status", value: (r) => r.j.status, filter: "enum" },
    { key: "schedule", label: "Schedule", value: (r) => schedule(r.j), filter: "string" },
    jobTimeColumn<Row>("last", "Last run", (r) => r.j.last_schedule_time),
    jobTimeColumn<Row>("success", "Last success", (r) => r.j.last_successful_time),
    { key: "runs", label: "Runs", value: (r) => r.j.jobs.length, filter: "number", copyText: (r) => cronJobRunsText(r.j) },
    { key: "duration", label: "Newest run took", value: (r) => r.j.duration_seconds ?? -1, filter: "number", copyText: (r) => jobDuration(r.j.duration_seconds) },
    resourceAgeColumn((r) => r.j),
  ];
  return resourceTable({
    tab: "cronjobs",
    noun: "CronJobs",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:CronJob:${r.j.namespace}:${r.j.name}`,
    health: { healthy: (r) => r.j.healthy, unhealthyLabel: "failed", statusText: (r) => r.j.failure_message ?? r.j.status },
    renderRow: ({ ctx, j }) => `
      <tr data-diagnose-what="job" data-diagnose-ctx="${esc(ctx)}" data-diagnose-kind="CronJob" data-diagnose-ns="${esc(j.namespace)}" data-diagnose-name="${esc(j.name)}">
        ${rowCheckboxCell("cronjobs", `${ctx}:CronJob:${j.namespace}:${j.name}`)}
        <td title="${esc(j.failure_message ?? j.status)}">${statusDot(j.healthy, j.status === "Suspended")}</td>
        ${multi ? resourceClusterCell("cronjobs", ctx) : ""}
        ${resourceNamespaceCell("cronjobs", j.namespace)}
        ${resourceNameCell(ctx, "CronJob", j.namespace, j.name)}
        <td class="${j.healthy ? "" : "text-status-critical"}" title="${esc(j.failure_message ?? "")}">${esc(j.status)}</td>
        <td class="truncate font-mono text-xs text-ink-secondary" title="${esc(j.time_zone ? `${j.schedule} in ${j.time_zone}` : `${j.schedule} in the controller's time zone`)}">${esc(schedule(j))}</td>
        ${jobTimeCell("Last scheduled", j.last_schedule_time)}
        ${jobTimeCell("Last succeeded", j.last_successful_time)}
        <td class="tabular">${esc(cronJobRunsText(j))}</td>
        <td class="tabular">${esc(jobDuration(j.duration_seconds))}</td>
        ${resourceAgeCell(j)}
      </tr>`,
  });
}

/** The Pods tab, filtered to a Job's pods, leaving its panel for Back to restore. */
function viewPodsForJob(ctx: string, namespace: string, name: string) {
  viewPodsForWorkload(ctx, "Job", namespace, name);
  closeResourceDetail();
}

/** The Pods tab, filtered to a CronJob's runs: its pods are its Jobs'. */
function viewPodsForCronJob(ctx: string, namespace: string, name: string) {
  const cj = state.jobs.get(ctx)?.find((j) => j.kind === "CronJob" && j.namespace === namespace && j.name === name);
  pushViewHistory(["pods"]);
  // After the history entry, so Back reopens the panel; before the switch,
  // so it does not cover the Pods table.
  resourceDetailToken += 1;
  state.resourceDetail = null;
  state.yamlEdit = null;
  state.filterState.pods = {
    cluster: { enumValues: new Set([ctx]) },
    namespace: { enumValues: new Set([namespace]) },
    owner: { enumValues: new Set((cj?.jobs ?? []).map((job) => `Job/${job}`)) },
  };
  state.unhealthyOnly.pods = false;
  state.activeTab = "pods";
  render();
  loadTabData();
}

function renderSecretStores(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.secretStores.get(ctx) }));
  const answered = results.filter((r) => r.result);
  const notInstalled = answered.filter((r) => !r.result!.installed).map((r) => r.ctx);
  // One kind listed and the other refused: said once, above the stores that did list.
  const partial = answered
    .filter((r) => r.result!.error)
    .map((r) => `<div class="mb-3 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-status-warning">${multi ? `${esc(r.ctx)}: ` : ""}${esc(r.result!.error!)}</div>`)
    .join("");
  type Row = { ctx: string; s: SecretStoreInfo };
  const allRows: Row[] = results.flatMap((r) => (r.result?.stores ?? []).map((s) => ({ ctx: r.ctx, s })));

  if (allRows.length === 0 && !state.tabLoading) {
    if (notInstalled.length > 0 && notInstalled.length === answered.length) {
      return addonNotInstalledPanel("External Secrets Operator not installed", "External Secrets Operator", "secretstores.external-secrets.io", multi);
    }
    if (state.tabErrorsByContext.size > 0) return addonPartialNotice("External Secrets Operator", notInstalled);
    return `${addonPartialNotice("External Secrets Operator", notInstalled)}${partial}<div class="text-sm text-ink-muted">No SecretStores found.</div>`;
  }

  const rows = state.unhealthyOnly.secretstores ? allRows.filter((r) => !r.s.ready) : allRows;
  const status = (s: SecretStoreInfo) => (s.ready ? "Ready" : s.reason || "Not ready");
  const columns: ColumnDef<Row>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: Row) => r.ctx, filter: "enum" as const }] : []),
    { key: "scope", label: "Scope", value: (r) => (r.s.kind === "ClusterSecretStore" ? "Cluster" : "Namespaced"), filter: "enum" },
    { key: "namespace", label: "Namespace", value: (r) => r.s.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.s.name, filter: "string" },
    { key: "provider", label: "Provider", value: (r) => r.s.provider, filter: "enum" },
    { key: "target", label: "Target", value: (r) => r.s.target, filter: "string" },
    { key: "auth", label: "Auth", value: (r) => r.s.auth, filter: "enum" },
    { key: "capabilities", label: "Capabilities", value: (r) => r.s.capabilities, filter: "enum" },
    resourceAgeColumn((r) => r.s),
  ];
  return `${addonPartialNotice("External Secrets Operator", notInstalled)}${partial}${resourceTable({
    tab: "secretstores",
    noun: "SecretStores",
    allRows,
    rows,
    columns,
    keyOf: (r) => `${r.ctx}:${r.s.kind}:${r.s.namespace}:${r.s.name}`,
    health: { healthy: (r) => r.s.ready, unhealthyLabel: "not ready", statusText: (r) => status(r.s) },
    renderRow: ({ ctx, s }) => `
      <tr${diagnoseAttrs({ what: "secretstore", ctx, kind: s.kind, namespace: s.namespace, name: s.name, container: "" })}>
        ${rowCheckboxCell("secretstores", `${ctx}:${s.kind}:${s.namespace}:${s.name}`)}
        <td title="${esc([status(s), s.message].filter(Boolean).join(": "))}">${statusDot(s.ready)}</td>
        ${multi ? resourceClusterCell("secretstores", ctx) : ""}
        <td class="${s.kind === "ClusterSecretStore" ? "" : "text-ink-secondary"}">${s.kind === "ClusterSecretStore" ? "Cluster" : "Namespaced"}</td>
        ${s.namespace ? resourceNamespaceCell("secretstores", s.namespace) : '<td class="text-ink-muted">—</td>'}
        ${resourceNameCell(ctx, s.kind, s.namespace, s.name)}
        <td>${esc(s.provider) || "—"}</td>
        <td class="truncate" title="${esc(s.target)}">${esc(s.target) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="truncate text-ink-secondary" title="${esc([s.auth, s.identity].filter(Boolean).join(" · "))}">${esc(s.auth) || '<span class="text-ink-muted">—</span>'}</td>
        <td class="text-ink-secondary">${esc(s.capabilities) || "—"}</td>
        ${resourceAgeCell(s)}
      </tr>`,
  })}`;
}

/**
 * A ConfigMap's values, one card per key, with a filter on key names and
 * values both. Not masked as Secrets are — a ConfigMap holds configuration,
 * not credentials — but fetched only when this view opens, never with the table.
 */
function renderConfigMapDataView(rd: ResourceDetailState): string {
  if (rd.dataError) return `<div class="text-sm text-status-critical">${esc(rd.dataError)}</div>`;
  if (!rd.data) return `<div class="text-sm text-ink-muted">Loading…</div>`;
  const total = rd.data.length;
  if (total === 0) return `<div class="text-sm text-ink-muted">This ConfigMap has no keys.</div>`;
  const q = rd.dataSearch.trim().toLowerCase();
  const shown = rd.data
    .map((e, index) => ({ e, index }))
    .filter(({ e }) => !q || e.key.toLowerCase().includes(q) || (!e.binary && e.value.toLowerCase().includes(q)));
  const cards = shown.map(
    ({ e, index }) => `
      <div class="rounded-md border border-gridline bg-surface-1 p-3">
        <div class="flex items-center justify-between gap-2">
          <div class="min-w-0 truncate">
            <span class="font-mono text-sm text-ink-primary">${highlightSearchMatches(esc(e.key), q, -1)}</span>
            <span class="ml-2 text-xs text-ink-muted">${formatBytes(e.bytes)}${e.binary ? " · binary" : ""}</span>
          </div>
          ${
            e.binary
              ? ""
              : `<button type="button" onclick="window.__app.copyConfigMapValue(${index})" class="shrink-0 rounded border border-gridline px-2 py-0.5 text-xs text-ink-secondary hover:bg-surface-3 hover:text-ink-primary">Copy</button>`
          }
        </div>
        ${
          e.binary
            ? `<div class="mt-2 text-xs text-ink-muted">Binary data isn't shown.</div>`
            : `<pre class="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded bg-surface-2 p-2 font-mono text-xs text-ink-primary">${e.value ? highlightSearchMatches(esc(e.value), q, -1) : '<span class="text-ink-muted">(empty)</span>'}</pre>`
        }
      </div>`,
  );
  // The Secret panel's key filter markup: `data-detail-search` puts it under
  // Cmd+F and Escape's step-out; `data-filter-key` keeps focus across renders.
  return `
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-end gap-2">
        <input
          type="text"
          placeholder="Filter keys and values…"
          value="${esc(rd.dataSearch)}"
          data-detail-search
          data-filter-key="configmap-data-search"
          oninput="window.__app.setConfigMapDataSearch(this.value)"
          class="w-56 rounded border border-gridline bg-surface-2 px-2 py-1 text-xs text-ink-primary outline-none focus:border-series-blue"
        />
        <span class="w-16 whitespace-nowrap text-right tabular text-xs text-ink-muted">${q ? `${shown.length} of ${total}` : `${total} key${total === 1 ? "" : "s"}`}</span>
      </div>
      ${shown.length ? cards.join("") : `<div class="text-sm text-ink-muted">No keys match “${esc(rd.dataSearch.trim())}”.</div>`}
    </div>`;
}

// ---------------------------------------------------------------------------
// The detail panel the resource tabs share (Overview / YAML / Events, and Data for a ConfigMap)
// ---------------------------------------------------------------------------

/** The tab whose list each resource panel's Overview reads. */
const RESOURCE_KIND_TAB: Record<ResourceKind, TabId> = {
  Namespace: "namespaces",
  Service: "services",
  Ingress: "ingresses",
  GatewayClass: "gateways",
  Gateway: "gateways",
  HTTPRoute: "routes",
  GRPCRoute: "routes",
  TLSRoute: "routes",
  TCPRoute: "routes",
  UDPRoute: "routes",
  PersistentVolumeClaim: "pvcs",
  PersistentVolume: "pvs",
  ConfigMap: "configmaps",
  ServiceAccount: "serviceaccounts",
  PodDisruptionBudget: "pdbs",
  MutatingWebhookConfiguration: "webhooks",
  ValidatingWebhookConfiguration: "webhooks",
  Job: "jobs",
  CronJob: "cronjobs",
  SecretStore: "secretstores",
  ClusterSecretStore: "secretstores",
  Event: "events",
};

function openResourceDetail(ctx: string, kind: ResourceKind, namespace: string, name: string) {
  pushViewHistory();
  // Every other panel, through the registry rather than by name.
  for (const p of DETAIL_PANEL_CLOSERS) if (p.isOpen() && p.close !== closeResourceDetail) p.close();
  const token = ++resourceDetailToken;
  state.resourceDetail = {
    ctx,
    kind,
    namespace,
    name,
    view: "overview",
    data: null,
    dataError: null,
    dataLoading: false,
    dataSearch: "",
    manifest: null,
    manifestError: null,
    showManagedFields: false,
    yamlSearch: "",
    yamlSearchIndex: 0,
    events: null,
    eventsError: null,
    eventsLoading: false,
    listsLoading: [],
    listErrors: {},
  };

  // The Overview reads its tab's list — and a store's, the ExternalSecrets
  // that use it. Opened from a link on another panel, those may never have
  // loaded for this cluster: fetch them rather than say so.
  const lists: TabId[] = [RESOURCE_KIND_TAB[kind], ...(kind === "SecretStore" || kind === "ClusterSecretStore" ? (["externalsecrets"] as const) : [])];
  for (const tab of lists) {
    if (tabHasDataForContext(tab, ctx)) continue;
    state.resourceDetail.listsLoading.push(tab);
    fetchTabDataForContext(tab, ctx)
      .catch((e) => {
        if (token === resourceDetailToken && state.resourceDetail) state.resourceDetail.listErrors[tab] = String(e);
      })
      .finally(() => {
        if (token !== resourceDetailToken || !state.resourceDetail) return;
        state.resourceDetail.listsLoading = state.resourceDetail.listsLoading.filter((t) => t !== tab);
        // An event's siblings need its row, which this list may just have brought.
        fetchEventSiblings(token);
        render();
      });
  }
  fetchEventSiblings(token);
  render();

  api
    .getResourceManifest(ctx, kind, namespace, name)
    .then((manifest) => {
      if (token !== resourceDetailToken || !state.resourceDetail) return;
      state.resourceDetail.manifest = manifest;
      render();
    })
    .catch((e) => {
      if (token !== resourceDetailToken || !state.resourceDetail) return;
      state.resourceDetail.manifestError = String(e);
      render();
    });
}

function closeResourceDetail() {
  resourceDetailToken += 1;
  state.resourceDetail = null;
  state.yamlEdit = null;
  render();
}

function setResourceDetailView(view: ResourceDetailState["view"]) {
  if (!state.resourceDetail) return;
  state.resourceDetail.view = view;
  render();
  if (view === "events" && !state.resourceDetail.events && !state.resourceDetail.eventsLoading) fetchResourceEvents();
  if (view === "data" && !state.resourceDetail.data && !state.resourceDetail.dataLoading) fetchConfigMapData();
}

async function fetchConfigMapData() {
  const rd = state.resourceDetail;
  if (!rd || rd.kind !== "ConfigMap") return;
  const token = resourceDetailToken;
  rd.dataLoading = true;
  rd.dataError = null;
  render();
  try {
    const data = await api.getConfigMapData(rd.ctx, rd.namespace, rd.name);
    if (token !== resourceDetailToken || !state.resourceDetail) return;
    state.resourceDetail.data = data;
  } catch (e) {
    if (token !== resourceDetailToken || !state.resourceDetail) return;
    state.resourceDetail.dataError = String(e);
  } finally {
    if (token === resourceDetailToken && state.resourceDetail) state.resourceDetail.dataLoading = false;
    render();
  }
}

function setConfigMapDataSearch(query: string) {
  if (!state.resourceDetail) return;
  state.resourceDetail.dataSearch = query;
  render();
}

/** Copies one value by its index in the fetched list, so no value has to travel through an inline handler. */
async function copyConfigMapValue(index: number) {
  const entry = state.resourceDetail?.data?.[index];
  if (!entry || entry.binary) return;
  if (await copyPlainTextToClipboard(entry.value)) showCopyToast(`Copied ${entry.key}`);
}

async function fetchResourceEvents() {
  const rd = state.resourceDetail;
  if (!rd) return;
  const token = resourceDetailToken;
  rd.eventsLoading = true;
  rd.eventsError = null;
  render();
  try {
    const events = await api.getResourceEvents(rd.ctx, rd.kind, rd.namespace, rd.name);
    if (token !== resourceDetailToken || !state.resourceDetail) return;
    state.resourceDetail.events = events;
  } catch (e) {
    if (token !== resourceDetailToken || !state.resourceDetail) return;
    state.resourceDetail.eventsError = String(e);
  } finally {
    if (token === resourceDetailToken && state.resourceDetail) state.resourceDetail.eventsLoading = false;
    render();
  }
}

function toggleResourceManagedFields() {
  if (!state.resourceDetail) return;
  state.resourceDetail.showManagedFields = !state.resourceDetail.showManagedFields;
  render();
}

function currentResourceYamlText(rd: ResourceDetailState): string {
  if (!rd.manifest) return "";
  return rd.showManagedFields ? rd.manifest.yaml_full : rd.manifest.yaml_without_managed_fields;
}

function setResourceSearch(_view: string, query: string) {
  if (!state.resourceDetail) return;
  state.resourceDetail.yamlSearch = query;
  state.resourceDetail.yamlSearchIndex = 0;
  pendingSearchScroll = true;
  render();
}

function moveResourceSearch(_view: string, delta: number) {
  const rd = state.resourceDetail;
  if (!rd || !rd.yamlSearch) return;
  const count = countSearchMatches(currentResourceYamlText(rd), rd.yamlSearch);
  if (count === 0) return;
  rd.yamlSearchIndex = (((rd.yamlSearchIndex + delta) % count) + count) % count;
  pendingSearchScroll = true;
  render();
}

/** One label/value line of the Overview; `value` is already HTML. */
function overviewRow(label: string, value: string): string {
  return `
    <div class="flex gap-3 border-b border-gridline/60 py-2 text-sm last:border-b-0">
      <div class="w-36 shrink-0 text-ink-muted">${esc(label)}</div>
      <div class="min-w-0 flex-1 break-words text-ink-primary">${value}</div>
    </div>`;
}

function overviewChips(items: string[]): string {
  if (items.length === 0) return '<span class="text-ink-muted">—</span>';
  return `<div class="flex flex-wrap gap-1">${items
    .map((t) => `<span class="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-ink-secondary">${esc(t)}</span>`)
    .join("")}</div>`;
}

/**
 * The Overview reads the row the table already loaded, so it needs no fetch of
 * its own and follows each refresh. Looked up afresh on every render: an
 * object deleted since the panel opened says so rather than showing stale facts.
 */
function renderResourceOverview(rd: ResourceDetailState): string {
  const { ctx, kind, namespace, name } = rd;
  const created = (r: { created_at: string | null }) => esc(exactTime(r.created_at).replace("\n", " · ")) || "—";
  const link = (label: string, k: ResourceKind, ns: string, n: string) =>
    `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},${jsArg(k)},${jsArg(ns)},${jsArg(n)})" class="text-series-blue hover:underline">${esc(label)}</button>`;
  const ownTab = RESOURCE_KIND_TAB[kind];
  const gone = rd.listsLoading.includes(ownTab)
    ? `<div class="text-sm text-ink-muted">Loading…</div>`
    : rd.listErrors[ownTab]
      ? `<div class="text-sm text-status-critical">${esc(rd.listErrors[ownTab]!)}</div><div class="mt-1 text-xs text-ink-muted">The YAML tab fetches the object directly.</div>`
      : `<div class="text-sm text-ink-muted">Not in the last list fetched for ${esc(ctx)} — it may have been deleted, or the tab has not loaded yet. The YAML tab fetches it directly.</div>`;
  const rows: string[] = [];

  if (kind === "Namespace") {
    const n = state.namespaces.get(ctx)?.find((x) => x.name === name);
    if (!n) return gone;
    rows.push(overviewRow("Status", `<span class="${namespaceIsHealthy(n) ? "" : "text-status-critical"}">${esc(n.status)}</span>`));
    // Counted from what other tabs already loaded, never fetched for this.
    const counts: [string, number | undefined][] = [
      ["Pods", state.pods.get(ctx)?.filter((p) => p.namespace === name).length],
      ["Services", state.services.get(ctx)?.filter((s) => s.namespace === name).length],
      ["Ingresses", state.ingresses.get(ctx)?.filter((i) => i.namespace === name).length],
      ["PVCs", state.pvcs.get(ctx)?.filter((c) => c.namespace === name).length],
    ];
    for (const [label, count] of counts) if (count !== undefined) rows.push(overviewRow(label, `<span class="tabular">${count}</span>`));
    rows.push(overviewRow("Labels", overviewChips(n.labels)));
    rows.push(overviewRow("Created", created(n)));
  } else if (kind === "Service") {
    const s = state.services.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!s) return gone;
    rows.push(overviewRow("Status", `<span class="${serviceIsHealthy(s) ? "" : "text-status-critical"}">${esc(serviceStatus(s))}</span>`));
    rows.push(overviewRow("Type", esc(s.service_type)));
    rows.push(overviewRow("Cluster IP", `<span class="tabular">${esc(s.cluster_ip) || "—"}</span>`));
    rows.push(overviewRow("External", s.pending_load_balancer ? '<span class="text-status-warning">pending</span>' : overviewChips(s.external)));
    rows.push(overviewRow("Ports", overviewChips(s.ports)));
    rows.push(overviewRow("Endpoints", `<span class="tabular">${serviceEndpointsText(s)}</span> <span class="text-xs text-ink-muted">ready / total</span>`));
    rows.push(overviewRow("Selector", overviewChips(s.selector)));
    rows.push(overviewRow("Created", created(s)));
  } else if (kind === "Ingress") {
    const i = state.ingresses.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!i) return gone;
    rows.push(overviewRow("Class", esc(i.class) || '<span class="text-ink-muted">cluster default</span>'));
    rows.push(overviewRow("Address", i.address.length ? overviewChips(i.address) : '<span class="text-status-critical">none — no controller has picked it up</span>'));
    rows.push(overviewRow("TLS", i.tls ? "yes" : "no"));
    if (i.default_backend) rows.push(overviewRow("Default backend", `<span class="font-mono text-xs">${esc(i.default_backend)}</span>`));
    rows.push(overviewRow("Created", created(i)));
    const rules = i.rules.length
      ? `
        <div class="mt-4 text-xs font-medium uppercase tracking-wide text-ink-muted">Rules</div>
        <table class="mt-2 w-full text-left text-sm">
          <thead class="text-xs text-ink-muted"><tr><th class="py-1 pr-3 font-normal">Host</th><th class="py-1 pr-3 font-normal">Path</th><th class="py-1 font-normal">Backend</th></tr></thead>
          <tbody>${i.rules
            .map(
              (r) =>
                `<tr class="border-t border-gridline/60"><td class="py-1.5 pr-3">${esc(r.host)}</td><td class="py-1.5 pr-3 font-mono text-xs">${esc(r.path)}</td><td class="py-1.5 font-mono text-xs">${esc(r.backend)}</td></tr>`,
            )
            .join("")}</tbody>
        </table>`
      : "";
    return `<div>${rows.join("")}</div>${rules}`;
  } else if (kind === "GatewayClass") {
    const res = state.gatewayApi.get(ctx);
    const c = res?.classes.find((x) => x.name === name);
    if (!c) return gone;
    const banner = c.problem ? `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(c.problem)}</div>` : "";
    rows.push(overviewRow("Controller", `<span class="font-mono text-xs">${esc(c.controller)}</span>`));
    if (c.description) rows.push(overviewRow("Description", esc(c.description)));
    const gateways = (res?.gateways ?? []).filter((g) => g.class === name);
    rows.push(
      overviewRow(
        "Gateways",
        gateways.length
          ? gateways.map((g) => `<div class="flex items-center gap-2">${statusDot(g.healthy)}${link(`${g.namespace}/${g.name}`, "Gateway", g.namespace, g.name)}</div>`).join("")
          : '<span class="text-ink-muted">none use it</span>',
      ),
    );
    rows.push(overviewRow("Created", created(c)));
    return `${banner}<div>${rows.join("")}</div>${renderConditionsSection(c.conditions, gatewayConditionOk)}`;
  } else if (kind === "Gateway") {
    const res = state.gatewayApi.get(ctx);
    const g = res?.gateways.find((x) => x.namespace === namespace && x.name === name);
    if (!g) return gone;
    const banner = g.problem ? `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(g.problem)}</div>` : "";
    rows.push(overviewRow("Status", `<span class="${g.healthy ? "" : "text-status-critical"}">${esc(gatewayStatus(g))}</span>`));
    rows.push(overviewRow("Class", g.class ? link(g.class, "GatewayClass", "", g.class) : '<span class="text-ink-muted">—</span>'));
    rows.push(overviewRow("Addresses", g.addresses.length ? overviewChips(g.addresses) : '<span class="text-status-critical">none yet — its controller has not published one</span>'));
    rows.push(overviewRow("Created", created(g)));
    const listeners = overviewSection(
      "Listeners",
      `<table class="w-full text-left text-sm">
        <thead class="text-xs text-ink-muted"><tr><th class="py-1 pr-3 font-normal">Name</th><th class="py-1 pr-3 font-normal">Port</th><th class="py-1 pr-3 font-normal">Hostname</th><th class="py-1 pr-3 font-normal">TLS</th><th class="py-1 pr-3 font-normal">Routes from</th><th class="py-1 pr-3 text-right font-normal">Routes</th><th class="py-1 font-normal">Status</th></tr></thead>
        <tbody>${g.listeners
          .map(
            (l) => `
          <tr class="border-t border-gridline/60">
            <td class="py-1.5 pr-3">${esc(l.name)}</td>
            <td class="py-1.5 pr-3 font-mono text-xs">${esc(l.protocol)}:${l.port}</td>
            <td class="py-1.5 pr-3 font-mono text-xs">${esc(l.hostname) || '<span class="text-ink-muted">any</span>'}</td>
            <td class="py-1.5 pr-3 text-xs" title="${esc(l.certificates.join("\n"))}">${l.tls_mode ? `${esc(l.tls_mode)}${l.certificates.length ? ` <span class="text-ink-muted">· ${esc(l.certificates.join(", "))}</span>` : ""}` : '<span class="text-ink-muted">—</span>'}</td>
            <td class="py-1.5 pr-3 text-xs">${esc(l.allowed_namespaces)}</td>
            <td class="py-1.5 pr-3 text-right tabular">${l.attached_routes ?? "—"}</td>
            <td class="py-1.5 text-xs ${l.problem ? "text-status-critical" : "text-status-good"}" title="${esc(l.problem ?? "")}">${esc(l.problem ? (firstFailingCondition(l.conditions) ?? "not reported") : "Programmed")}</td>
          </tr>`,
          )
          .join("")}</tbody>
      </table>`,
    );
    // Attached as the routes' own status says, failing first.
    const attached = (res?.routes ?? [])
      .filter((r) => r.parents.some((p) => isGatewayParent(p) && p.namespace === namespace && p.name === name))
      .sort((a, b) => Number(a.healthy) - Number(b.healthy) || a.namespace.localeCompare(b.namespace) || a.name.localeCompare(b.name));
    const shown = attached.slice(0, 15);
    const routes = attached.length
      ? overviewSection(
          `Routes (${attached.length})`,
          `${shown
            .map(
              (r) =>
                `<div class="flex items-center gap-2 text-sm" title="${esc(r.problem ?? "Accepted")}">${statusDot(r.healthy)}${link(`${r.namespace}/${r.name}`, r.kind, r.namespace, r.name)}<span class="text-xs text-ink-muted">${esc(r.kind)}${r.healthy ? "" : ` · ${esc(routeStatus(r))}`}</span></div>`,
            )
            .join("")}
          <div><button type="button" onclick="window.__app.viewRoutesForGateway(${jsArg(ctx)},${jsArg(namespace)},${jsArg(name)})" class="text-sm text-series-blue hover:underline">${attached.length > shown.length ? `all ${attached.length} in the Routes tab` : "view in the Routes tab"}</button></div>`,
        )
      : "";
    return `${banner}<div>${rows.join("")}</div>${listeners}${routes}${renderConditionsSection(g.conditions, gatewayConditionOk)}`;
  } else if (isRouteKind(kind)) {
    const r = state.gatewayApi.get(ctx)?.routes.find((x) => x.kind === kind && x.namespace === namespace && x.name === name);
    if (!r) return gone;
    const banner = r.problem ? `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(r.problem)}</div>` : "";
    rows.push(overviewRow("Status", `<span class="${r.healthy ? "" : "text-status-critical"}">${esc(routeStatus(r))}</span>`));
    if (kind !== "TCPRoute" && kind !== "UDPRoute") rows.push(overviewRow("Hostnames", r.hostnames.length ? overviewChips(r.hostnames) : '<span class="text-ink-muted">any its Gateway listens for</span>'));
    rows.push(overviewRow("Created", created(r)));
    const parents = overviewSection(
      "Gateways",
      r.parents.length
        ? r.parents
            .map(
              (p) => `
          <div class="rounded-md border border-gridline/60 px-3 py-2 text-sm">
            <div class="flex items-center gap-2">${statusDot(!p.problem)}${isGatewayParent(p) ? link(`${p.namespace}/${p.name}`, "Gateway", p.namespace, p.name) : esc(routeParentText(p))}${p.section ? `<span class="text-xs text-ink-muted">${esc(p.section)}</span>` : ""}</div>
            ${
              p.conditions.length
                ? `<div class="mt-1 flex flex-col gap-0.5 text-xs">${p.conditions
                    .map((c) => `<div class="${conditionTone(gatewayConditionOk(c))}">${esc(c.condition_type)} ${esc(c.status)}<span class="text-ink-secondary">${gatewayConditionOk(c) ? "" : esc([c.reason, c.message].filter(Boolean).map((x) => ` · ${x}`).join(""))}</span></div>`)
                    .join("")}</div>`
                : `<div class="mt-1 text-xs text-status-critical">${esc(p.problem ?? "")}</div>`
            }
          </div>`,
            )
            .join("")
        : '<div class="text-sm text-status-critical">It names no parent, so no Gateway serves it.</div>',
    );
    // A Service opens its panel; a weight is shown where a rule splits traffic.
    const backendCell = (b: RouteBackendInfo, split: boolean) => {
      const label = routeBackendText(b, namespace);
      const weight = split && b.weight !== null ? ` <span class="text-ink-muted">weight ${b.weight}</span>` : "";
      return `${isCoreService(b) ? link(label, "Service", b.namespace, b.name) : esc(label)}${weight}`;
    };
    const rules = r.rules.length
      ? overviewSection(
          `Rules (${r.rules.length})`,
          `<table class="w-full text-left text-sm">
            <thead class="text-xs text-ink-muted"><tr>${r.rules.some((x) => x.matches.length) ? '<th class="py-1 pr-3 font-normal">Matches</th>' : ""}<th class="py-1 pr-3 font-normal">Filters</th><th class="py-1 font-normal">Backends</th></tr></thead>
            <tbody>${r.rules
              .map(
                (rule) => `
              <tr class="border-t border-gridline/60 align-top">
                ${r.rules.some((x) => x.matches.length) ? `<td class="py-1.5 pr-3 font-mono text-xs">${rule.matches.map((m) => `<div>${esc(m)}</div>`).join("")}</td>` : ""}
                <td class="py-1.5 pr-3 text-xs">${rule.filters.map((f) => `<div>${esc(f)}</div>`).join("") || '<span class="text-ink-muted">—</span>'}</td>
                <td class="py-1.5 font-mono text-xs">${rule.backends.map((b) => `<div>${backendCell(b, rule.backends.length > 1)}</div>`).join("") || '<span class="text-ink-muted">none</span>'}</td>
              </tr>`,
              )
              .join("")}</tbody>
          </table>`,
        )
      : "";
    return `${banner}<div>${rows.join("")}</div>${parents}${rules}`;
  } else if (kind === "PersistentVolumeClaim") {
    const c = state.pvcs.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!c) return gone;
    rows.push(overviewRow("Status", `<span class="${pvcIsHealthy(c) ? "" : "text-status-critical"}">${esc(c.status)}</span>`));
    rows.push(overviewRow("Volume", c.volume ? link(c.volume, "PersistentVolume", "", c.volume) : '<span class="text-ink-muted">not bound</span>'));
    rows.push(overviewRow("Capacity", `<span class="tabular">${esc(c.capacity) || "—"}</span>`));
    rows.push(overviewRow("Requested", `<span class="tabular">${esc(c.requested) || "—"}</span>`));
    rows.push(overviewRow("Access modes", esc(c.access_modes.join(", ")) || "—"));
    rows.push(overviewRow("Storage class", esc(c.storage_class) || "—"));
    rows.push(overviewRow("Volume mode", esc(c.volume_mode) || "—"));
    rows.push(overviewRow("Created", created(c)));
  } else if (kind === "ConfigMap") {
    const c = state.configmaps.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!c) return gone;
    rows.push(overviewRow("Size", `<span class="tabular">${formatBytes(c.total_bytes)}</span> <span class="text-xs text-ink-muted">across ${c.keys.length} key${c.keys.length === 1 ? "" : "s"}</span>`));
    rows.push(overviewRow("Immutable", c.immutable ? "yes" : "no"));
    rows.push(overviewRow("Created", created(c)));
    const keys = c.keys.length
      ? `
        <div class="mt-4 text-xs font-medium uppercase tracking-wide text-ink-muted">Keys</div>
        <table class="mt-2 w-full text-left text-sm">
          <tbody>${c.keys
            .map(
              (k) =>
                `<tr class="border-t border-gridline/60"><td class="py-1.5 pr-3 font-mono text-xs">${esc(k.name)}</td><td class="py-1.5 text-right tabular text-xs text-ink-muted">${formatBytes(k.bytes)}${k.binary ? " · binary" : ""}</td></tr>`,
            )
            .join("")}</tbody>
        </table>
        <div class="mt-2 text-xs text-ink-muted">The values are under Data.</div>`
      : "";
    return `<div>${rows.join("")}</div>${keys}`;
  } else if (kind === "Event") {
    return renderEventOverview(rd, gone);
  } else if (kind === "ServiceAccount") {
    const a = state.serviceAccounts.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!a) return gone;
    const secretLink = (n: string) =>
      `<button type="button" onclick="window.__app.openSecretDetail(${jsArg(ctx)},${jsArg(namespace)},${jsArg(n)},${jsArg(state.secrets.get(ctx)?.find((x) => x.namespace === namespace && x.name === n)?.secret_type ?? "")})" class="text-series-blue hover:underline">${esc(n)}</button>`;
    rows.push(
      overviewRow(
        "Workload identity",
        a.workload_identity_client_id
          ? `<span class="font-mono text-xs">${esc(a.workload_identity_client_id)}</span><div class="text-xs text-ink-muted">pods using this account sign in to Azure as this client ID</div>`
          : '<span class="text-ink-muted">none — no azure.workload.identity/client-id annotation</span>',
      ),
    );
    if (a.workload_identity_tenant_id) rows.push(overviewRow("Tenant", `<span class="font-mono text-xs">${esc(a.workload_identity_tenant_id)}</span>`));
    if (a.workload_identity_token_expiration) rows.push(overviewRow("Token lifetime", `<span class="tabular">${esc(a.workload_identity_token_expiration)}s</span>`));
    rows.push(overviewRow("Pull secrets", a.image_pull_secrets.length ? a.image_pull_secrets.map(secretLink).join(", ") : '<span class="text-ink-muted">none</span>'));
    if (a.secrets.length) rows.push(overviewRow("Token secrets", a.secrets.map(secretLink).join(", ")));
    rows.push(overviewRow("Automount token", a.automount_token === false ? "no — pods get no API token unless they ask" : a.automount_token === null ? "yes <span class=\"text-xs text-ink-muted\">· Kubernetes' default</span>" : "yes"));
    rows.push(overviewRow("Created", created(a)));
  } else if (kind === "PodDisruptionBudget") {
    const p = state.pdbs.get(ctx)?.find((x) => x.namespace === namespace && x.name === name);
    if (!p) return gone;
    const banner = !pdbIsHealthy(p)
      ? `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">Blocks every eviction — ${p.current_healthy} of ${p.expected_pods} pod${p.expected_pods === 1 ? "" : "s"} ${p.current_healthy === 1 ? "is" : "are"} healthy and it needs ${p.desired_healthy}, so a drain or node upgrade waits on it.</div>`
      : p.expected_pods === 0
        ? `<div class="mb-3 rounded-md border border-gridline bg-surface-2 p-3 text-sm text-ink-secondary">Selects no pods — it protects nothing, so check the selector.</div>`
        : "";
    rows.push(overviewRow("Disruptions allowed", `<span class="tabular ${pdbIsHealthy(p) ? "" : "text-status-critical"}">${p.disruptions_allowed}</span> <span class="text-xs text-ink-muted">pods may be evicted right now</span>`));
    rows.push(overviewRow("Budget", esc(pdbBudgetText(p))));
    rows.push(overviewRow("Healthy", `<span class="tabular">${p.current_healthy}</span> <span class="text-xs text-ink-muted">of ${p.expected_pods} matched · needs ${p.desired_healthy}</span>`));
    rows.push(overviewRow("Selector", overviewChips(p.selector)));
    rows.push(
      overviewRow(
        "Unhealthy pods",
        p.unhealthy_pod_eviction_policy === "AlwaysAllow"
          ? "always evictable"
          : 'evictable only while the budget holds <span class="text-xs text-ink-muted">· IfHealthyBudget</span>',
      ),
    );
    if (p.reason) rows.push(overviewRow("Condition", `${esc(p.reason)}${p.message ? ` <span class="text-xs text-ink-muted">· ${esc(p.message)}</span>` : ""}`));
    rows.push(overviewRow("Created", created(p)));
    return `${banner}<div>${rows.join("")}</div>`;
  } else if (isWebhookKind(kind)) {
    const c = state.webhooks.get(ctx)?.find((x) => x.kind === kind && x.name === name);
    if (!c) return gone;
    const banner = c.problem
      ? `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(c.problem)} — ${
          c.blocking ? "under failurePolicy Fail the API server rejects every request it matches." : "under failurePolicy Ignore what it matches is admitted without the check."
        }</div>`
      : "";
    rows.push(overviewRow("Kind", esc(kind)));
    rows.push(overviewRow("Webhooks", `<span class="tabular">${c.webhooks.length}</span> <span class="text-xs text-ink-muted">· ${esc(webhookPolicies(c))}</span>`));
    rows.push(overviewRow("Created", created(c)));
    const hooks = c.webhooks
      .map((w) => {
        const target = w.service_name
          ? `${link(`${w.service_namespace}/${w.service_name}`, "Service", w.service_namespace, w.service_name)}<span class="font-mono text-xs text-ink-muted">:${w.port}${esc(w.target.slice(w.target.indexOf(":") + String(w.port).length + 1))}</span>`
          : `<span class="font-mono text-xs">${esc(w.target)}</span>`;
        const endpoints = w.ready_endpoints === null ? "" : ` <span class="text-xs ${w.ready_endpoints === 0 ? "text-status-critical" : "text-ink-muted"}">· ${w.ready_endpoints} ready endpoint${w.ready_endpoints === 1 ? "" : "s"}</span>`;
        const expiry = certExpiry(w.ca_expires_at);
        const ca = w.ca_certificates
          ? `${w.ca_certificates} certificate${w.ca_certificates === 1 ? "" : "s"}${w.ca_expires_at ? ` <span class="text-xs ${expiry.tone}" title="${esc(exactTime(w.ca_expires_at).replace("\n", " · "))}">· ${esc(expiry.text)}</span>` : ""}`
          : `<span class="${w.service_name ? "text-status-critical" : "text-ink-muted"}">none</span>`;
        return `<div class="rounded-md border border-gridline p-3">
          <div class="flex items-center gap-2 text-sm font-medium" title="${esc(w.problem ?? "Reachable")}">${statusDot(w.healthy)}<span class="font-mono">${esc(w.name)}</span></div>
          ${w.problem ? `<div class="mt-1 text-sm text-status-critical">${esc(w.problem)}</div>` : ""}
          <div class="mt-2">
            ${overviewRow("Calls", `${target}${endpoints}`)}
            ${overviewRow("On failure", `${esc(w.failure_policy)} <span class="text-xs text-ink-muted">· timeout ${w.timeout_seconds}s · side effects ${esc(w.side_effects)}${w.reinvocation_policy ? ` · reinvocation ${esc(w.reinvocation_policy)}` : ""}</span>`)}
            ${overviewRow("Rules", overviewChips(w.rules))}
            ${overviewRow("Namespaces", w.namespace_selector ? `<span class="font-mono text-xs">${esc(w.namespace_selector)}</span>` : '<span class="text-ink-muted">all</span>')}
            ${overviewRow("Objects", w.object_selector ? `<span class="font-mono text-xs">${esc(w.object_selector)}</span>` : '<span class="text-ink-muted">all</span>')}
            ${
              w.match_conditions.length
                ? overviewRow(
                    "Match conditions",
                    `<div class="flex flex-col gap-1">${w.match_conditions
                      .map((c) => `<div class="text-xs"><span class="font-medium">${esc(c.name)}</span> <span class="font-mono text-ink-muted whitespace-pre-wrap break-words">${esc(c.expression)}</span></div>`)
                      .join("")}</div>`,
                  )
                : ""
            }
            ${overviewRow("CA bundle", ca)}
          </div>
        </div>`;
      })
      .join("");
    return `${banner}<div>${rows.join("")}</div>${c.webhooks.length ? overviewSection(`Webhooks (${c.webhooks.length})`, hooks) : ""}`;
  } else if (kind === "Job" || kind === "CronJob") {
    const j = state.jobs.get(ctx)?.find((x) => x.kind === kind && x.namespace === namespace && x.name === name);
    if (!j) return gone;
    const banner = j.healthy
      ? ""
      : `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${esc(j.failure_message ?? "Failed")}</div>`;
    const when = (iso: string | null) => (iso ? `${esc(relativeTime(iso))} <span class="text-xs text-ink-muted">· ${esc(exactTime(iso).replace("\n", " · "))}</span>` : '<span class="text-ink-muted">never</span>');
    rows.push(overviewRow("Status", `<span class="${j.healthy ? "" : "text-status-critical"}">${esc(j.status)}</span>`));
    if (j.kind === "Job") {
      rows.push(overviewRow("Completions", `<span class="tabular">${esc(jobCompletionsText(j))}</span>${j.active ? ` <span class="text-xs text-ink-muted">· ${j.active} running</span>` : ""}`));
      rows.push(overviewRow("Duration", `<span class="tabular">${esc(jobDuration(j.duration_seconds))}</span>`));
      if (j.owner) {
        const [ownerKind, ownerName] = [j.owner.slice(0, j.owner.indexOf("/")), j.owner.slice(j.owner.indexOf("/") + 1)];
        rows.push(
          overviewRow(
            "Made by",
            ownerKind === "CronJob"
              ? `<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'CronJob',${jsArg(namespace)},${jsArg(ownerName)})" class="text-series-blue hover:underline">${esc(j.owner)}</button>`
              : esc(j.owner),
          ),
        );
      }
      rows.push(
        overviewRow(
          "Pods",
          `<button type="button" onclick="window.__app.viewPodsForJob(${jsArg(ctx)},${jsArg(namespace)},${jsArg(name)})" class="text-series-blue hover:underline">view its pods</button>`,
        ),
      );
    } else {
      rows.push(overviewRow("Schedule", `<span class="font-mono text-xs">${esc(j.schedule)}</span>${j.time_zone ? ` <span class="text-xs text-ink-muted">· ${esc(j.time_zone)}</span>` : ' <span class="text-xs text-ink-muted">· the controller\'s time zone</span>'}`));
      if (j.suspend) rows.push(overviewRow("Suspended", '<span class="text-status-warning">yes — no new runs start</span>'));
      rows.push(overviewRow("Last scheduled", when(j.last_schedule_time)));
      rows.push(overviewRow("Last succeeded", when(j.last_successful_time)));
      if (j.active) rows.push(overviewRow("Running", `<span class="tabular">${j.active}</span> run${j.active === 1 ? "" : "s"}`));
      rows.push(overviewRow("Newest run took", `<span class="tabular">${esc(jobDuration(j.duration_seconds))}</span>`));
      const runs = (state.jobs.get(ctx) ?? []).filter((x) => x.kind === "Job" && x.namespace === namespace && x.owner === `CronJob/${name}`);
      const runRow = (job: string) => {
        const r = runs.find((x) => x.name === job);
        return `<div class="flex items-center gap-2">${r ? statusDot(r.healthy, r.status === "Pending" || r.status === "Suspended") : ""}<button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Job',${jsArg(namespace)},${jsArg(job)})" class="text-series-blue hover:underline">${esc(job)}</button>${
          r ? ` <span class="text-xs text-ink-muted">${esc(r.status)} · ${esc(jobDuration(r.duration_seconds))}</span>` : ""
        }</div>`;
      };
      rows.push(overviewRow("Runs kept", j.jobs.length ? j.jobs.map(runRow).join("") : '<span class="text-ink-muted">none</span>'));
      if (j.jobs.length) {
        rows.push(
          overviewRow(
            "Pods",
            `<button type="button" onclick="window.__app.viewPodsForCronJob(${jsArg(ctx)},${jsArg(namespace)},${jsArg(name)})" class="text-series-blue hover:underline">view its runs' pods</button>`,
          ),
        );
      }
    }
    rows.push(overviewRow("Created", created(j)));
    return `${banner}<div>${rows.join("")}</div>`;
  } else if (kind === "SecretStore" || kind === "ClusterSecretStore") {
    const st = state.secretStores.get(ctx)?.stores.find((x) => x.kind === kind && x.namespace === namespace && x.name === name);
    if (!st) return gone;
    const banner = st.ready
      ? ""
      : `<div class="mb-3 rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">Not ready${st.reason ? ` · ${esc(st.reason)}` : ""}${st.message ? `: ${esc(st.message)}` : ""}</div>`;
    rows.push(overviewRow("Status", st.ready ? `<span class="text-status-good">Ready</span>${st.message ? ` <span class="text-xs text-ink-muted">· ${esc(st.message)}</span>` : ""}` : `<span class="text-status-critical">${esc(st.reason || "Not ready")}</span>`));
    rows.push(overviewRow("Scope", kind === "ClusterSecretStore" ? "every namespace" : `namespace <span class="font-mono">${esc(namespace)}</span> only`));
    rows.push(overviewRow("Provider", esc(st.provider) || "—"));
    rows.push(overviewRow("Target", st.target ? `<span class="break-all">${esc(st.target)}</span>` : "—"));
    rows.push(overviewRow("Auth", `${esc(st.auth) || "—"}${st.identity ? `<div class="font-mono text-xs text-ink-secondary">${esc(st.identity)}</div>` : ""}`));
    rows.push(overviewRow("Capabilities", esc(st.capabilities) || "—"));
    rows.push(overviewRow("Created", created(st)));
    // From the ExternalSecrets tab's rows, when they are loaded.
    const loaded = state.externalSecrets.get(ctx);
    const users = (loaded?.external_secrets ?? []).filter(
      (e) => e.store_kind === kind && e.store_name === name && (kind === "ClusterSecretStore" || e.namespace === namespace),
    );
    const usedBy = overviewSection(
      loaded ? `Used by (${users.length})` : "Used by",
      !loaded
        ? rd.listsLoading.includes("externalsecrets")
          ? `<div class="text-xs text-ink-muted">Loading the ExternalSecrets…</div>`
          : rd.listErrors.externalsecrets
            ? `<div class="text-xs text-status-critical">Could not list ExternalSecrets: ${esc(rd.listErrors.externalsecrets)}</div>`
            : `<div class="text-xs text-ink-muted">The ExternalSecrets have not been listed for this cluster.</div>`
        : users.length === 0
          ? `<div class="text-xs text-ink-muted">No ExternalSecret reads from it.</div>`
          : `<table class="w-full text-left text-sm"><tbody>${users
              .map(
                (e) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3"><button type="button" onclick="window.__app.openExternalSecretDetail(${jsArg(ctx)},${jsArg(e.namespace)},${jsArg(e.name)})" class="text-left text-series-blue hover:underline"><span class="text-ink-muted">${esc(e.namespace)}/</span>${esc(e.name)}</button></td>
          <td class="py-1.5 text-right text-xs ${e.ready ? "text-ink-secondary" : "text-status-critical"}">${e.ready ? "synced" : "not synced"}</td>
        </tr>`,
              )
              .join("")}</tbody></table>`,
    );
    return `${banner}<div>${rows.join("")}</div>${usedBy}`;
  } else {
    const v = state.pvs.get(ctx)?.find((x) => x.name === name);
    if (!v) return gone;
    rows.push(overviewRow("Status", `<span class="${pvIsHealthy(v) ? "" : "text-status-critical"}">${esc(v.status)}</span>${v.reason ? ` <span class="text-ink-muted">· ${esc(v.reason)}</span>` : ""}`));
    rows.push(overviewRow("Claim", v.claim_name ? link(`${v.claim_namespace}/${v.claim_name}`, "PersistentVolumeClaim", v.claim_namespace, v.claim_name) : '<span class="text-ink-muted">unclaimed</span>'));
    rows.push(overviewRow("Capacity", `<span class="tabular">${esc(v.capacity) || "—"}</span>`));
    rows.push(overviewRow("Access modes", esc(v.access_modes.join(", ")) || "—"));
    rows.push(overviewRow("Reclaim policy", esc(v.reclaim_policy) || "—"));
    rows.push(overviewRow("Storage class", esc(v.storage_class) || "—"));
    rows.push(overviewRow("Source", `<span class="font-mono text-xs">${esc(v.source) || "—"}</span>`));
    rows.push(overviewRow("Created", created(v)));
  }
  return `<div>${rows.join("")}</div>`;
}

/**
 * Events seen outside the Events tab's own list — the panel's "other events
 * on this object", which includes Normal ones the tab's warnings-only list
 * leaves out — so opening one of those finds its row too.
 */
const knownEvents = new Map<string, EventInfo>();
const eventKey = (ctx: string, namespace: string, name: string) => `${ctx}|${namespace}|${name}`;

/**
 * A bound on `knownEvents`. A Map keeps insertion order, so re-inserting on
 * every sighting and dropping from the front makes it least-recently-seen
 * first out. Generous enough that panels in recent history still find their
 * row; an evicted one says it is no longer listed, and its YAML still loads.
 */
const KNOWN_EVENTS_MAX = 2000;

function rememberEvent(ctx: string, e: EventInfo) {
  const key = eventKey(ctx, e.namespace, e.name);
  knownEvents.delete(key);
  knownEvents.set(key, e);
  while (knownEvents.size > KNOWN_EVENTS_MAX) knownEvents.delete(knownEvents.keys().next().value!);
}

function findEvent(ctx: string, namespace: string, name: string): EventInfo | undefined {
  return state.events.get(ctx)?.find((e) => e.namespace === namespace && e.name === name) ?? knownEvents.get(eventKey(ctx, namespace, name));
}

/**
 * Every event about the opened event's object, for its "other events"
 * section — fetched once the event's own row is known, filtered by object
 * before the cluster-wide cap rather than taken from the tab's list.
 */
function fetchEventSiblings(token: number) {
  const rd = state.resourceDetail;
  if (!rd || rd.kind !== "Event" || rd.events || rd.eventsLoading) return;
  const e = findEvent(rd.ctx, rd.namespace, rd.name);
  if (!e) return;
  rd.eventsLoading = true;
  api
    .getObjectEvents(rd.ctx, e.object_kind, e.object_namespace, e.object_name, e.object_uid)
    .then((events) => {
      for (const x of events) rememberEvent(rd.ctx, x);
      if (token !== resourceDetailToken || !state.resourceDetail) return;
      state.resourceDetail.events = events;
    })
    .catch((err) => {
      if (token === resourceDetailToken && state.resourceDetail) state.resourceDetail.eventsError = String(err);
    })
    .finally(() => {
      if (token !== resourceDetailToken || !state.resourceDetail) return;
      state.resourceDetail.eventsLoading = false;
      render();
    });
}

/**
 * An event's Overview: its whole message, which the table truncates; the
 * object it is about, linked to that object's panel, and the field within
 * it; how often and over what span it has fired; who reported it; and every
 * other event about the same object, each opening its own panel.
 */
/**
 * A duration, not an age: seconds stay seconds, where the age formatter
 * rounds anything under a minute up to "1m".
 */
function formatSpan(ms: number): string {
  const sec = Math.round(ms / 1000);
  return sec < 60 ? `${sec}s` : formatAgeDetailed(Math.floor(ms / 86_400_000), sec);
}

/** An event's object as a link to its panel, or plain text when it has none. */
function eventObjectLink(ctx: string, e: EventInfo): string {
  const { call, owner } = eventObjectCall(ctx, e);
  const label = `<span class="text-ink-muted">${esc(e.object_kind)}/</span>${esc(e.object_name)}`;
  if (!call) return `<span>${label}</span>`;
  return `<button type="button" onclick="window.__app.${call}" class="text-left text-series-blue hover:underline">${label}</button>${
    owner ? ` <span class="text-xs text-ink-muted">· opens its Deployment ${esc(owner.name)}</span>` : ""
  }`;
}

function renderEventOverview(rd: ResourceDetailState, gone: string): string {
  const { ctx } = rd;
  const e = findEvent(ctx, rd.namespace, rd.name);
  if (!e) return gone;
  const warning = e.event_type === "Warning";
  const when = (iso: string | null) => (iso ? `${relativeTime(iso)} <span class="text-xs text-ink-muted">· ${esc(exactTime(iso).replace("\n", " · "))}</span>` : "—");
  const span = e.first_seen && e.last_seen && e.count > 1 ? Date.parse(e.last_seen) - Date.parse(e.first_seen) : 0;
  const rows = [
    overviewRow("Type", `<span class="${warning ? "text-status-warning" : "text-ink-secondary"}">${esc(e.event_type) || "—"}</span>`),
    overviewRow("Reason", esc(e.reason) || "—"),
    overviewRow("Message", `<div class="whitespace-pre-wrap break-words">${esc(e.message) || "—"}</div>`),
    overviewRow("Object", `${eventObjectLink(ctx, e)}${e.field_path ? `<div class="font-mono text-xs text-ink-muted">${esc(e.field_path)}</div>` : ""}`),
    overviewRow(
      "Count",
      `<span class="tabular">${e.count}</span>${span > 0 ? ` <span class="text-xs text-ink-muted">over ${esc(formatSpan(span))}</span>` : ""}`,
    ),
    overviewRow("First seen", when(e.first_seen)),
    overviewRow("Last seen", when(e.last_seen)),
    ...(e.source ? [overviewRow("Reported by", esc(e.source))] : []),
    ...(e.action ? [overviewRow("Action", esc(e.action))] : []),
    ...(e.related ? [overviewRow("Related", esc(e.related))] : []),
    overviewRow("Namespace", esc(e.namespace) || "—"),
  ];
  const banner = warning
    ? `<div class="mb-3 rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">${esc(e.reason)}${e.count > 1 ? ` · ${e.count} times` : ""}</div>`
    : "";

  const others = (rd.events ?? []).filter((x) => x.name !== e.name);
  const siblings = overviewSection(
    rd.events ? `Other events on this ${esc(e.object_kind)} (${others.length})` : `Other events on this ${esc(e.object_kind)}`,
    rd.eventsError
      ? `<div class="text-xs text-status-critical">${esc(rd.eventsError)}</div>`
      : !rd.events
        ? `<div class="text-xs text-ink-muted">Loading…</div>`
        : others.length === 0
          ? `<div class="text-xs text-ink-muted">None — this is the only event recorded for it.</div>`
          : `<table class="w-full text-left text-sm"><tbody>${others
              .map(
                (x) => `
        <tr class="border-t border-gridline/60 align-top first:border-t-0">
          <td class="w-20 py-1.5 pr-3 text-xs ${x.event_type === "Warning" ? "text-status-warning" : "text-ink-muted"}">${esc(x.event_type)}</td>
          <td class="py-1.5 pr-3"><button type="button" onclick="window.__app.openResourceDetail(${jsArg(ctx)},'Event',${jsArg(x.namespace)},${jsArg(x.name)})" class="text-left text-series-blue hover:underline">${esc(x.reason)}</button><div class="line-clamp-2 text-xs text-ink-secondary">${esc(x.message)}</div></td>
          <td class="py-1.5 pr-3 text-right text-xs tabular text-ink-muted">${x.count > 1 ? `×${x.count}` : ""}</td>
          <td class="whitespace-nowrap py-1.5 text-right text-xs text-ink-muted" title="${esc(timeTitle("Last seen", x.last_seen))}">${relativeTime(x.last_seen)}</td>
        </tr>`,
              )
              .join("")}</tbody></table>`,
  );
  return `${banner}<div>${rows.join("")}</div>${siblings}`;
}

function renderResourceDetailPanel(): string {
  const rd = state.resourceDetail;
  if (!rd) return "";
  const id = `${rd.ctx}:${rd.kind}:${rd.namespace}:${rd.name}`;
  // An Event's own name is generated (`api-x.17f3a2…`); its reason and the
  // object it is about say what it is.
  const ev = rd.kind === "Event" ? findEvent(rd.ctx, rd.namespace, rd.name) : undefined;
  const evDiagnosis = ev ? eventDiagnosis(rd.ctx, ev) : null;
  const title = ev ? ev.reason || "Event" : rd.name;
  const subtitle = [rd.kind, ev?.involved_object, rd.namespace, rd.ctx].filter(Boolean).join(" · ");
  const tabs: { id: ResourceDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    ...(rd.kind === "ConfigMap" ? [{ id: "data" as const, label: "Data" }] : []),
    { id: "yaml", label: "YAML" },
    // Events about an Event are not a thing; its Overview lists its siblings instead.
    ...(rd.kind === "Event" ? [] : [{ id: "events" as const, label: "Events" }]),
  ];
  const body =
    rd.view === "overview"
      ? renderResourceOverview(rd)
      : rd.view === "data"
        ? renderConfigMapDataView(rd)
        : rd.view === "yaml"
          ? renderYamlPane({
              error: rd.manifestError,
              loaded: !!rd.manifest,
              yaml: currentResourceYamlText(rd),
              editableYaml: rd.manifest?.yaml_without_managed_fields ?? "",
              showManagedFields: rd.showManagedFields,
              toggleHandler: "toggleResourceManagedFields",
              searchKind: "Resource",
              search: rd.yamlSearch,
              searchIndex: rd.yamlSearchIndex,
              scrollId: `resource-yaml:${esc(id)}`,
              target: { ctx: rd.ctx, kind: rd.kind, namespace: rd.namespace, name: rd.name },
            })
          : renderEventsList(`resource-events:${id}`, rd.events, rd.eventsError);

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeResourceDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(title)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(subtitle)}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${
              rd.kind === "Namespace"
                ? claudeDiagnoseButton(`window.__app.diagnoseNamespace(${jsArg(rd.ctx)},${jsArg(rd.name)})`, "namespace")
                : rd.kind === "Service"
                ? claudeDiagnoseButton(`window.__app.diagnoseService(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "service")
                : rd.kind === "Ingress"
                  ? claudeDiagnoseButton(`window.__app.diagnoseIngress(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "ingress")
                  : rd.kind === "Gateway"
                  ? claudeDiagnoseButton(`window.__app.diagnoseGateway(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "gateway")
                  : isRouteKind(rd.kind)
                  ? claudeDiagnoseButton(`window.__app.diagnoseRoute(${jsArg(rd.ctx)},${jsArg(rd.kind)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "route")
                  : rd.kind === "PersistentVolumeClaim"
                    ? claudeDiagnoseButton(`window.__app.diagnosePvc(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "volume claim")
                    : rd.kind === "Job" || rd.kind === "CronJob"
                    ? claudeDiagnoseButton(`window.__app.diagnoseJob(${jsArg(rd.ctx)},${jsArg(rd.kind)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, rd.kind === "Job" ? "job" : "cron job")
                    : rd.kind === "PodDisruptionBudget"
                    ? claudeDiagnoseButton(`window.__app.diagnosePdb(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "disruption budget")
                    : rd.kind === "PersistentVolume"
                    ? claudeDiagnoseButton(`window.__app.diagnosePv(${jsArg(rd.ctx)},${jsArg(rd.name)})`, "volume")
                    : isWebhookKind(rd.kind)
                    ? claudeDiagnoseButton(`window.__app.diagnoseWebhook(${jsArg(rd.ctx)},${jsArg(rd.kind)},${jsArg(rd.name)})`, "webhook configuration")
                    : rd.kind === "ConfigMap"
                    ? claudeDiagnoseButton(`window.__app.diagnoseConfig(${jsArg(rd.ctx)},'ConfigMap',${jsArg(rd.namespace)},${jsArg(rd.name)})`, "config map")
                    : rd.kind === "ServiceAccount"
                    ? claudeDiagnoseButton(`window.__app.diagnoseServiceAccount(${jsArg(rd.ctx)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "service account")
                    : rd.kind === "SecretStore" || rd.kind === "ClusterSecretStore"
                    ? claudeDiagnoseButton(`window.__app.diagnoseSecretStore(${jsArg(rd.ctx)},${jsArg(rd.kind)},${jsArg(rd.namespace)},${jsArg(rd.name)})`, "secret store")
                    : evDiagnosis
                      ? claudeDiagnoseButton(`window.__app.diagnoseSubject(${jsArg(JSON.stringify(evDiagnosis.subject))})`, evDiagnosis.label)
                      : ""
            }
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeResourceDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setResourceDetailView(${jsArg(t.id)})"
              data-detail-tab ${rd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${rd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`resource:${id}:${rd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${body}</div>
      </div>
    </div>`;
}

function renderKeda(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.keda.get(ctx) }));
  const answered = results.filter((r) => r.result);
  const notInstalled = answered.filter((r) => !r.result!.installed).map((r) => r.ctx);

  type KedaRow = { ctx: string; s: KedaScaledObjectInfo };
  const allRows: KedaRow[] = results.flatMap((r) => (r.result?.scaled_objects ?? []).map((s) => ({ ctx: r.ctx, s })));

  if (allRows.length === 0 && !state.tabLoading) {
    if (notInstalled.length > 0 && notInstalled.length === answered.length) {
      return addonNotInstalledPanel("KEDA not enabled", "KEDA", "scaledobjects.keda.sh", ctxs.length > 1);
    }
    // Some clusters have the addon and simply have nothing to show, while
    // others may not have it at all — keep naming the latter, or this mixed
    // case reads as "nothing is configured anywhere". Renders to nothing
    // when every answering cluster does have the addon.
    return `
      ${addonPartialNotice('KEDA', notInstalled)}
      <div class="text-sm text-ink-muted">No KEDA scaled objects found.</div>`;
  }

  const rows = state.unhealthyOnly.keda ? allRows.filter((r) => !r.s.ready) : allRows;
  const keyOf = (r: KedaRow) => `${r.ctx}:${r.s.namespace}:${r.s.kind}:${r.s.name}`;

  const columns: ColumnDef<KedaRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: KedaRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.s.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.s.name, filter: "string" },
    { key: "kind", label: "Kind", value: (r) => r.s.kind, filter: "enum" },
    { key: "target", label: "Target", value: (r) => (r.s.target_name ? `${r.s.target_kind}/${r.s.target_name}` : r.s.target_kind), filter: "string" },
    { key: "triggers", label: "Triggers", value: (r) => r.s.triggers, filter: "string" },
    { key: "min", label: "Min", value: (r) => r.s.min_replicas, filter: "number" },
    { key: "max", label: "Max", value: (r) => r.s.max_replicas, filter: "number" },
    { key: "active", label: "Active", value: (r) => (r.s.active ? "Active" : "Idle"), filter: "enum" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.s.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.s.age_days, r.s.age_seconds),
      sortValue: (r) => r.s.age_seconds,
    },
  ];
  const filtered = applyFilters("keda", rows, columns);
  const sorted = sortRows("keda", filtered, columns, (r) => !r.s.ready);
  recordTableSnapshot("keda", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (r.s.paused ? "Paused" : r.s.ready ? "Ready" : "Not ready"),
  });

  return `
    ${addonPartialNotice("KEDA", notInstalled)}
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.keda ? `${rows.length} of ${allRows.length} not ready` : ""}</div>
      ${unhealthyOnlyToggle("keda")}
    </div>
    ${filterSummary("keda", rows.length, filtered.length)}
    ${selectionToolbar("keda")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:keda">
      <table class="data-table">
        ${renderColGroup("keda", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("keda", sorted, keyOf)}<th></th>${sortableHeaderRow("keda", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("keda", columns, rows)}</tr>
        </thead>
        <tbody>
          ${sorted
            .map((row) => {
              const { ctx, s: so } = row;
              const status = so.paused ? "Paused" : so.ready ? "Ready" : "Not ready";
              return `
            <tr data-diagnose-what="keda" data-diagnose-ctx="${esc(ctx)}" data-diagnose-kind="${esc(so.kind)}" data-diagnose-ns="${esc(so.namespace)}" data-diagnose-name="${esc(so.name)}">
              ${rowCheckboxCell("keda", keyOf(row))}
              <td title="${esc(status)}">${statusDot(so.ready, so.paused)}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter by this cluster" onclick="window.__app.setEnumFilter('keda','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter by this namespace" onclick="window.__app.setEnumFilter('keda','namespace',[${jsArg(so.namespace)}])" class="hover:text-series-blue hover:underline">${esc(so.namespace)}</button></td>
              <td>
                <span class="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    title="View ${esc(so.kind.toLowerCase())} details (YAML, Events${kedaTargetIsGraphable(so.target_kind, so.target_name) ? ", Graph" : ""})"
                    data-row-open onclick="window.__app.openKedaDetail(${jsArg(ctx)},${jsArg(so.namespace)},${jsArg(so.kind)},${jsArg(so.name)})"
                    class="shrink-0 rounded p-0.5 text-ink-muted hover:bg-surface-3 hover:text-ink-primary"
                  >
                    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16.5"/><circle cx="12" cy="8" r="0.5" fill="currentColor" stroke="none"/></svg>
                  </button>
                  <span class="truncate text-ink-primary">${esc(so.name)}</span>
                </span>
              </td>
              <td>${esc(so.kind)}</td>
              <td>${esc(so.target_name ? `${so.target_kind}/${so.target_name}` : so.target_kind)}</td>
              <td class="max-w-md truncate" title="${esc(so.triggers)}">${esc(so.triggers) || "—"}</td>
              <td class="tabular">${so.min_replicas}</td>
              <td class="tabular">${so.max_replicas}</td>
              <td><span class="${so.active ? "text-status-good" : "text-ink-muted"}">${so.active ? "Active" : "Idle"}</span></td>
              <td class="tabular" title="${esc(timeTitle("Created", so.created_at))}">${formatAgeDetailed(so.age_days, so.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching scaled objects.</div>' : ""}
    </div>`;
}

function renderGitOps(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  const results = ctxs.map((ctx) => ({ ctx, result: state.gitops.get(ctx) }));
  const notInstalled = results.filter((r) => r.result && !r.result.installed).map((r) => r.ctx);

  type GitOpsRow = { ctx: string; a: GitOpsAppInfo };
  const allRows: GitOpsRow[] = results.flatMap((r) => (r.result?.apps ?? []).map((a) => ({ ctx: r.ctx, a })));

  if (allRows.length === 0 && !state.tabLoading) {
    if (notInstalled.length > 0 && notInstalled.length === results.filter((r) => r.result).length) {
      return `
        <div class="rounded-lg border border-gridline bg-surface-1 p-5 text-sm text-ink-secondary">
          <div class="mb-2 text-sm font-medium text-ink-primary">No GitOps controller detected</div>
          <p>
            No <span class="text-ink-primary">ArgoCD</span> (<code class="rounded bg-surface-2 px-1 py-0.5">applications.argoproj.io</code>)
            was found in ${ctxs.length > 1 ? "any of the selected clusters" : "this cluster"}.
          </p>
        </div>`;
    }
    return `<div class="text-sm text-ink-muted">No ArgoCD applications found.</div>`;
  }

  const rows = state.unhealthyOnly.gitops ? allRows.filter((r) => !gitOpsAppHealthy(r.a)) : allRows;
  const keyOf = (r: GitOpsRow) => `${r.ctx}:${r.a.namespace}:${r.a.name}`;

  const columns: ColumnDef<GitOpsRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (r: GitOpsRow) => r.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (r) => r.a.namespace, filter: "enum" },
    { key: "name", label: "Name", value: (r) => r.a.name, filter: "string" },
    { key: "destination", label: "Destination NS", value: (r) => r.a.destination_namespace, filter: "enum" },
    {
      key: "sync",
      label: "Sync",
      // `value` stays the status string: it's what the enum filter dropdown
      // lists, and a per-row timestamp there would make that dropdown a
      // useless wall of one-off values instead of ~3 checkable states.
      value: (r) => r.a.sync_status,
      filter: "enum",
      // Sorting overrides to the timestamp instead: recency is the more
      // common reason to sort this column (finding what's gone stale),
      // while status still has its own filter for narrowing to OutOfSync.
      sortValue: (r) => (r.a.last_synced_at ? Date.parse(r.a.last_synced_at) : 0),
      copyText: (r) => `${r.a.sync_status}${r.a.last_synced_at ? ` (${r.a.last_synced_at})` : ""}`,
    },
    { key: "health", label: "Health", value: (r) => r.a.health_status, filter: "enum" },
    { key: "repo", label: "Repo", value: (r) => r.a.repo_url, filter: "string" },
    { key: "path", label: "Path", value: (r) => r.a.path, filter: "string" },
    { key: "revision", label: "Revision", value: (r) => r.a.revision, filter: "string" },
    {
      key: "age",
      label: "Age",
      value: (r) => r.a.age_days,
      filter: "number",
      copyText: (r) => formatAgeDetailed(r.a.age_days, r.a.age_seconds),
      sortValue: (r) => r.a.age_seconds,
    },
  ];
  const filtered = applyFilters("gitops", rows, columns);
  const sorted = sortRows("gitops", filtered, columns, (r) => !gitOpsAppHealthy(r.a));
  recordTableSnapshot("gitops", columns, sorted, keyOf, {
    header: "Status",
    text: (r) => (gitOpsAppHealthy(r.a) ? "Healthy" : `${r.a.sync_status}/${r.a.health_status}`),
  });
  const paged = pageSlice("gitops", sorted);

  const notice =
    notInstalled.length > 0
      ? `<div class="mb-2 text-xs text-ink-muted">ArgoCD not detected in: ${notInstalled.map(esc).join(", ")}</div>`
      : "";

  return `
    ${notice}
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.gitops ? `${rows.length} of ${allRows.length} unhealthy` : ""}</div>
      ${unhealthyOnlyToggle("gitops")}
    </div>
    ${filterSummary("gitops", rows.length, filtered.length)}
    ${selectionToolbar("gitops")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:gitops">
      <table class="data-table">
        ${renderColGroup("gitops", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("gitops", sorted, keyOf)}<th></th>${sortableHeaderRow("gitops", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("gitops", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map((row) => {
              const { ctx, a } = row;
              return `
            <tr data-diagnose-what="application" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(a.namespace)}" data-diagnose-name="${esc(a.name)}">
              ${rowCheckboxCell("gitops", keyOf(row))}
              <td title="${esc(gitOpsAppHealthy(a) ? "" : `${a.sync_status} · ${a.health_status}`)}">${statusDot(gitOpsAppHealthy(a))}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter GitOps apps by this cluster" onclick="window.__app.setEnumFilter('gitops','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter GitOps apps by this namespace" onclick="window.__app.setEnumFilter('gitops','namespace',[${jsArg(a.namespace)}])" class="hover:text-series-blue hover:underline">${esc(a.namespace)}</button></td>
              <td>
                <button
                  type="button"
                  title="View Application details (Overview, YAML, Diff, Events)"
                  data-row-open onclick="window.__app.openGitOpsDetail(${jsArg(ctx)},${jsArg(a.namespace)},${jsArg(a.name)})"
                  class="text-ink-primary hover:text-series-blue hover:underline"
                >${esc(a.name)}</button>
              </td>
              <td>${esc(a.destination_namespace)}</td>
              <td class="${a.sync_status === "Synced" ? "" : "text-status-warning"}" title="${esc(timeTitle("Last synced", a.last_synced_at))}">
                ${esc(a.sync_status)}${a.last_synced_at ? ` <span class="tabular text-ink-muted">· ${relativeTime(a.last_synced_at)}</span>` : ""}
              </td>
              <td class="${a.health_status === "Healthy" ? "" : a.health_status === "Degraded" ? "text-status-critical" : "text-status-warning"}">${esc(a.health_status)}</td>
              <td class="max-w-xs truncate" title="${esc(a.repo_url)}">${esc(a.repo_url)}</td>
              <td class="max-w-xs truncate" title="${esc(a.path)}">${esc(a.path) || "—"}</td>
              <td class="tabular">${esc(a.revision) || "—"}</td>
              <td class="tabular" title="${esc(timeTitle("Created", a.created_at))}">${formatAgeDetailed(a.age_days, a.age_seconds)}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching applications.</div>' : ""}
    </div>
    ${renderPagination("gitops", sorted.length)}`;
}

/** `deployed` is Helm's own success status; everything else (failed, pending-*, superseded, unknown) is worth flagging. */
/**
 * Why this node is worth diagnosing, or null if it isn't.
 *
 * `ready` alone is not the question. Across 185 nodes on the two live
 * clusters every single one was Ready, and the one node actually worth
 * looking at was carrying `VMEventScheduled` — Azure had scheduled a redeploy
 * after the VM faulted. Readiness says nothing about that until the node goes
 * away.
 *
 * `conditions` already holds only the conditions whose status is True, so
 * anything in it besides `Ready` is a condition reporting a problem — the
 * polarity convention Kubernetes uses, where `Ready` is the odd one out.
 */
function nodeConcern(n: NodeInfo): string | null {
  if (!n.ready) return "Node is not Ready";
  const flagged = n.conditions.filter((c) => c !== "Ready");
  if (flagged.length > 0) return flagged.join(", ");
  if (n.unschedulable) return "Node is cordoned";
  return null;
}

function helmReleaseHealthy(r: HelmReleaseInfo): boolean {
  return r.status === "deployed";
}

/**
 * Why this release is worth diagnosing, or null if it isn't.
 *
 * Deliberately wider than `helmReleaseHealthy`. Helm marks a release
 * `deployed` the moment one upgrade succeeds, so a chart that failed fifteen
 * times and was then rolled back reads as healthy — and on both live clusters
 * that is *every* failure there is: 36 failed revisions between them, and not
 * one release whose current revision is anything but `deployed`. Gating the
 * button on the status alone would have shipped it invisible.
 */
function helmReleaseConcern(r: HelmReleaseInfo): string | null {
  if (!helmReleaseHealthy(r)) return `Release is ${r.status}`;
  if (r.failed_revisions > 0) {
    return `${r.failed_revisions} of ${r.revision_count} stored revisions failed`;
  }
  return null;
}

function helmStatusClass(status: string): string {
  if (status === "deployed") return "";
  if (status === "failed") return "text-status-critical";
  return "text-status-warning";
}

function renderHelm(): string {
  const ctxs = selectedContextsList();
  const multi = ctxs.length > 1;
  type HelmRow = { ctx: string; r: HelmReleaseInfo };
  const allRows: HelmRow[] = ctxs.flatMap((ctx) => (state.helm.get(ctx) || []).map((r) => ({ ctx, r })));

  if (allRows.length === 0 && !state.tabLoading) {
    return `
      <div class="rounded-lg border border-gridline bg-surface-1 p-5 text-sm text-ink-secondary">
        <div class="mb-2 text-sm font-medium text-ink-primary">No Helm releases found</div>
        <p>
          Helm stores each release as a <code class="rounded bg-surface-2 px-1 py-0.5">helm.sh/release.v1</code>
          Secret. None were found in ${ctxs.length > 1 ? "any of the selected clusters" : "this cluster"} —
          either nothing is installed via Helm, or the releases live in namespaces this kubeconfig can't read.
        </p>
      </div>`;
  }

  const rows = state.unhealthyOnly.helm ? allRows.filter((r) => !helmReleaseHealthy(r.r)) : allRows;
  const keyOf = (row: HelmRow) => `${row.ctx}:${row.r.namespace}:${row.r.name}`;

  const columns: ColumnDef<HelmRow>[] = [
    ...(multi ? [{ key: "cluster", label: "Cluster", value: (row: HelmRow) => row.ctx, filter: "enum" as const }] : []),
    { key: "namespace", label: "Namespace", value: (row) => row.r.namespace, filter: "enum" },
    { key: "name", label: "Release", value: (row) => row.r.name, filter: "string" },
    { key: "status", label: "Status", value: (row) => row.r.status, filter: "enum" },
    { key: "chart", label: "Chart", value: (row) => row.r.chart_name, filter: "enum" },
    { key: "chart_version", label: "Chart ver.", value: (row) => row.r.chart_version, filter: "string" },
    { key: "app_version", label: "App ver.", value: (row) => row.r.app_version, filter: "string" },
    { key: "revision", label: "Rev", value: (row) => row.r.revision, filter: "number" },
    {
      key: "updated",
      label: "Updated",
      value: (row) => row.r.age_days,
      filter: "number",
      copyText: (row) => formatAgeDetailed(row.r.age_days, row.r.age_seconds),
      sortValue: (row) => row.r.age_seconds,
    },
    { key: "description", label: "Description", value: (row) => row.r.description, filter: "string" },
  ];
  const filtered = applyFilters("helm", rows, columns);
  const sorted = sortRows("helm", filtered, columns, (r) => !helmReleaseHealthy(r.r));
  recordTableSnapshot("helm", columns, sorted, keyOf, {
    header: "Health",
    text: (row) => (helmReleaseHealthy(row.r) ? "Healthy" : row.r.status),
  });
  const paged = pageSlice("helm", sorted);

  return `
    <div class="mb-2 flex items-center justify-between">
      <div class="text-xs text-ink-muted">${state.unhealthyOnly.helm ? `${rows.length} of ${allRows.length} not deployed` : ""}</div>
      ${unhealthyOnlyToggle("helm")}
    </div>
    ${filterSummary("helm", rows.length, filtered.length)}
    ${selectionToolbar("helm")}
    <div class="overflow-auto rounded-lg border border-gridline" data-scroll-id="table:helm">
      <table class="data-table">
        ${renderColGroup("helm", columns, [32, 36])}
        <thead>
          <tr>${selectAllCheckboxHeader("helm", sorted, keyOf)}<th></th>${sortableHeaderRow("helm", columns)}</tr>
          <tr class="filter-row"><th></th><th></th>${filterRowCells("helm", columns, rows)}</tr>
        </thead>
        <tbody>
          ${paged
            .map((row) => {
              const { ctx, r } = row;
              return `
            <tr data-diagnose-what="release" data-diagnose-ctx="${esc(ctx)}" data-diagnose-ns="${esc(r.namespace)}" data-diagnose-name="${esc(r.name)}">
              ${rowCheckboxCell("helm", keyOf(row))}
              <td title="${esc(helmReleaseConcern(r) ?? "")}">${statusDot(helmReleaseHealthy(r))}</td>
              ${
                multi
                  ? `<td class="text-ink-muted"><button type="button" title="Filter releases by this cluster" onclick="window.__app.setEnumFilter('helm','cluster',[${jsArg(ctx)}])" class="hover:text-series-blue hover:underline">${esc(ctx)}</button></td>`
                  : ""
              }
              <td><button type="button" title="Filter releases by this namespace" onclick="window.__app.setEnumFilter('helm','namespace',[${jsArg(r.namespace)}])" class="hover:text-series-blue hover:underline">${esc(r.namespace)}</button></td>
              <td>
                <button
                  type="button"
                  title="View release details (Overview, Values, Manifest, Notes)"
                  data-row-open onclick="window.__app.openHelmDetail(${jsArg(ctx)},${jsArg(r.namespace)},${jsArg(r.name)},${r.revision})"
                  class="text-ink-primary hover:text-series-blue hover:underline"
                >${esc(r.name)}</button>
              </td>
              <td class="${helmStatusClass(r.status)}">${esc(r.status)}</td>
              <td>${esc(r.chart_name) || "—"}</td>
              <td class="tabular">${esc(r.chart_version) || "—"}</td>
              <td class="tabular">${esc(r.app_version) || "—"}</td>
              <td class="tabular" title="${r.revision_count} revision${r.revision_count === 1 ? "" : "s"} retained">${r.revision}</td>
              <td class="tabular" title="${esc(timeTitle("Last deployed", r.last_deployed))}">${formatAgeDetailed(r.age_days, r.age_seconds)}</td>
              <td class="max-w-xs truncate" title="${esc(r.description)}">${esc(r.description) || "—"}</td>
            </tr>`;
            })
            .join("")}
        </tbody>
      </table>
      ${sorted.length === 0 && !state.tabLoading ? '<div class="p-4 text-sm text-ink-muted">No matching releases.</div>' : ""}
    </div>
    ${renderPagination("helm", sorted.length)}`;
}

// ---------------------------------------------------------------------------
// Helm release detail panel (Overview / Values / Manifest / Notes)
// ---------------------------------------------------------------------------

/**
 * Built-in kinds that live outside any namespace — only a fallback for an
 * object whose scope discovery could not resolve.
 */
const CLUSTER_SCOPED_KINDS = new Set([
  "Namespace",
  "Node",
  "NodePool",
  "PersistentVolume",
  "StorageClass",
  "ClusterRole",
  "ClusterRoleBinding",
  "CustomResourceDefinition",
  "PriorityClass",
  "IngressClass",
  "MutatingWebhookConfiguration",
  "ValidatingWebhookConfiguration",
  "APIService",
  "ClusterIssuer",
  "ClusterSecretStore",
  "GatewayClass",
]);

/** How many rendered objects the Overview lists before the Manifest tab takes over. */
const HELM_RESOURCES_SHOWN = 50;

/** A revision's status coloured: failures red, the live one plain, history muted, anything in flight amber. */
function helmRevisionTone(status: string): string {
  return status === "failed" ? "text-status-critical" : status === "deployed" ? "" : status === "superseded" ? "text-ink-muted" : "text-status-warning";
}

/**
 * The Helm panel's Overview: whether the release is deployed and if not why,
 * which chart and version it runs, what it overrides, what it rendered and
 * whether those workloads are ready, its hooks and subcharts, and its stored
 * history. All from the one decoded release, plus the Workloads tab's rows
 * when they are loaded.
 */
function renderHelmOverviewView(hd: HelmDetailState): string {
  const o = hd.detail!.overview;
  const { ctx, namespace } = hd;
  const red = (html: string) => `<div class="rounded-md border border-status-critical/40 bg-status-critical/10 p-3 text-sm text-status-critical">${html}</div>`;
  const amber = (html: string) => `<div class="rounded-md border border-status-warning/40 bg-status-warning/10 p-3 text-sm text-status-warning">${html}</div>`;

  // What the chart rendered, with the release namespace filled in where the
  // chart leaves it to Helm.
  const resources = o.resources.map((r) => ({
    group: apiGroup(r.api_version),
    kind: r.kind,
    // The API server's discovery decides; a cluster-scoped object keeps no
    // namespace even if the chart wrote one, which the API server ignores.
    namespace: r.namespaced === false ? "" : r.namespace || (r.namespaced ?? !CLUSTER_SCOPED_KINDS.has(r.kind) ? namespace : ""),
    name: r.name,
  }));
  const loadedWorkloads = state.workloads.get(ctx);
  const workloadOf = (r: { group: string; kind: string; namespace: string; name: string }) =>
    r.group === "apps" ? loadedWorkloads?.find((w) => w.kind === r.kind && w.namespace === r.namespace && w.name === r.name) : undefined;
  const isWorkload = (r: { group: string; kind: string }) => r.group === "apps" && ["Deployment", "StatefulSet", "DaemonSet"].includes(r.kind);
  const notReady = resources.filter((r) => isWorkload(r) && workloadOf(r) && !workloadOf(r)!.healthy);
  const failedHooks = o.hooks.filter((h) => h.phase === "Failed");
  const since = o.history[0]?.modified_at ?? o.last_deployed;

  const banners = [
    ...(o.status === "failed" ? [red(`Failed${o.description ? ` · ${esc(o.description)}` : ""}`)] : []),
    ...(o.status.startsWith("pending-")
      ? [
          amber(
            `Stuck in ${esc(o.status)}${since ? `, which started <span title="${esc(timeTitle("Started", since))}">${relativeTime(since)}</span>` : ""} — Helm refuses another upgrade until it finishes or is rolled back.`,
          ),
        ]
      : []),
    ...(o.status === "uninstalling" ? [amber("Being uninstalled.")] : []),
    ...(failedHooks.length ? [red(`Hook${failedHooks.length === 1 ? "" : "s"} failed: ${failedHooks.map((h) => `<span class="font-mono">${esc(h.kind)}/${esc(h.name)}</span>`).join(", ")}`)] : []),
    ...(notReady.length ? [amber(`Not ready: ${notReady.map((r) => resourcePanelLink(ctx, r)).join(", ")}`)] : []),
    ...(o.deprecated ? [amber("This chart version is marked deprecated by its maintainers.")] : []),
  ];
  const banner = banners.length ? `<div class="mb-3 flex flex-col gap-2">${banners.join("")}</div>` : "";

  const stored = o.history.length;
  const failedRevisions = o.history.filter((h) => h.status === "failed").length;
  const facts = [
    overviewRow("Status", `<span class="${helmStatusClass(o.status)}">${esc(o.status) || "—"}</span>${o.description && o.status !== "failed" ? ` <span class="text-xs text-ink-muted">· ${esc(o.description)}</span>` : ""}`),
    overviewRow("Chart", `<span class="font-mono">${esc(o.chart_name)}-${esc(o.chart_version)}</span>${o.chart_description ? `<div class="text-xs text-ink-secondary">${esc(o.chart_description)}</div>` : ""}`),
    overviewRow("App version", esc(o.app_version) || "—"),
    overviewRow(
      "Revision",
      `<span class="tabular">${hd.revision}</span>${stored ? ` <span class="text-xs text-ink-muted">· ${stored} stored${failedRevisions ? `, <span class="text-status-critical">${failedRevisions} failed</span>` : ""}</span>` : ""}`,
    ),
    overviewRow("Last deployed", o.last_deployed ? `<span title="${esc(timeTitle("Deployed", o.last_deployed))}">${relativeTime(o.last_deployed)}</span>` : "—"),
    overviewRow("First installed", o.first_deployed ? `<span title="${esc(timeTitle("Installed", o.first_deployed))}">${relativeTime(o.first_deployed)}</span>` : "—"),
    overviewRow(
      "Values",
      o.overridden_keys.length
        ? `${overviewChips(o.overridden_keys)}<button type="button" onclick="window.__app.setHelmDetailView('values')" class="mt-1 text-xs text-series-blue hover:underline">Show the overrides</button>`
        : '<span class="text-ink-secondary">the chart\'s defaults — nothing overridden</span>',
    ),
    ...(o.kube_version ? [overviewRow("Kubernetes", `requires <span class="font-mono">${esc(o.kube_version)}</span>`)] : []),
    ...(o.home ? [overviewRow("Home", `<span class="break-all">${esc(o.home)}</span>`)] : []),
    ...(o.sources.length ? [overviewRow("Sources", `<div class="flex flex-col">${o.sources.map((src) => `<span class="break-all">${esc(src)}</span>`).join("")}</div>`)] : []),
  ].join("");

  // Workloads first — they are what "is it working" turns on — then the rest by kind.
  const ordered = [...resources].sort((a, b) => Number(isWorkload(b)) - Number(isWorkload(a)) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const kindCounts = [...resources.reduce((m, r) => m.set(r.kind, (m.get(r.kind) ?? 0) + 1), new Map<string, number>())]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${n} ${k}`);
  const readiness = (r: (typeof resources)[number]) => {
    if (!isWorkload(r)) return "";
    const w = workloadOf(r);
    if (!loadedWorkloads) return '<span class="text-ink-muted">—</span>';
    // The Workloads list drops a kind it could not list rather than failing,
    // so absence from it is not proof of absence from the cluster.
    if (!w) return `<span class="text-ink-muted" title="Not in the Workloads tab's last list, which may be missing a kind it could not list">—</span>`;
    return `<span class="tabular ${w.healthy ? "text-ink-secondary" : "text-status-warning"}">${w.ready}/${w.desired} ready</span>`;
  };
  const resourceSection = overviewSection(
    `Resources (${resources.length})`,
    resources.length === 0
      ? `<div class="text-xs text-ink-muted">This release renders nothing.</div>`
      : `${overviewChips(kindCounts)}<table class="w-full text-left text-sm"><tbody>${ordered
          .slice(0, HELM_RESOURCES_SHOWN)
          .map(
            (r) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 text-xs text-ink-muted">${esc(r.kind)}</td>
          <td class="py-1.5 pr-3">${resourcePanelLink(ctx, r)}</td>
          <td class="py-1.5 text-right text-xs">${readiness(r)}</td>
        </tr>`,
          )
          .join("")}</tbody></table>${
          resources.length > HELM_RESOURCES_SHOWN
            ? `<button type="button" onclick="window.__app.setHelmDetailView('manifest')" class="self-start text-xs text-series-blue hover:underline">${resources.length - HELM_RESOURCES_SHOWN} more in the Manifest tab</button>`
            : ""
        }${
          !loadedWorkloads && resources.some(isWorkload) ? '<div class="text-xs text-ink-muted">Open the Workloads tab once to see whether these workloads are ready.</div>' : ""
        }`,
  );

  const hooks = o.hooks.length
    ? overviewSection(
        `Hooks (${o.hooks.length})`,
        `<table class="w-full text-left text-sm"><tbody>${o.hooks
          .map(
            (h) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 text-xs text-ink-muted">${esc(h.kind)}</td>
          <td class="py-1.5 pr-3 font-mono text-xs">${esc(h.name)}</td>
          <td class="py-1.5 pr-3 text-xs text-ink-secondary">${esc(h.events.join(", "))}</td>
          <td class="py-1.5 text-right text-xs ${h.phase === "Failed" ? "text-status-critical" : h.phase === "Succeeded" ? "text-ink-secondary" : h.phase ? "text-status-warning" : "text-ink-muted"}" title="${esc(timeTitle("Completed", h.completed_at))}">${esc(h.phase) || "not run"}${h.completed_at ? ` · ${relativeTime(h.completed_at)}` : ""}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
      )
    : "";

  const deps = o.dependencies.length
    ? overviewSection(
        `Subcharts (${o.dependencies.length})`,
        `<table class="w-full text-left text-sm"><tbody>${o.dependencies
          .map(
            (d) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3"><span class="font-mono text-xs">${esc(d.alias || d.name)}</span>${d.alias ? ` <span class="text-xs text-ink-muted">(${esc(d.name)})</span>` : ""}</td>
          <td class="py-1.5 pr-3 font-mono text-xs text-ink-secondary">${esc(d.version)}</td>
          <td class="py-1.5 text-right text-xs ${d.enabled ? "text-ink-secondary" : "text-ink-muted"}">${d.enabled ? "enabled" : "disabled"}${d.condition ? ` <span class="text-ink-muted">· ${esc(d.condition)}</span>` : ""}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
      )
    : "";

  const history = overviewSection(
    "History",
    o.history_error
      ? `<div class="text-xs text-status-critical">${esc(o.history_error)}</div>`
      : `<table class="w-full text-left text-sm"><tbody>${o.history
          .map(
            (h) => `
        <tr class="border-t border-gridline/60 first:border-t-0">
          <td class="py-1.5 pr-3 tabular text-xs">${h.revision}${h.revision === hd.revision ? ' <span class="text-ink-muted">· this one</span>' : ""}</td>
          <td class="py-1.5 pr-3 text-xs ${helmRevisionTone(h.status)}">${esc(h.status)}</td>
          <td class="py-1.5 text-right text-xs text-ink-muted" title="${esc(timeTitle("Changed", h.modified_at))}">${h.modified_at ? relativeTime(h.modified_at) : "—"}</td>
        </tr>`,
          )
          .join("")}</tbody></table>`,
  );

  return `${banner}<div>${facts}</div>${resourceSection}${hooks}${deps}${history}`;
}

function renderHelmDetailBody(hd: HelmDetailState): string {
  if (hd.detailError) {
    return `<div class="text-sm text-status-critical">${esc(hd.detailError)}</div>`;
  }
  if (!hd.detail) {
    return `<div class="text-sm text-ink-muted">Loading…</div>`;
  }
  if (hd.view === "overview") return renderHelmOverviewView(hd);

  const text = currentHelmText(hd);
  const scrollId = `helm-${hd.view}:${esc(hd.ctx)}:${esc(hd.namespace)}:${esc(hd.name)}`;
  const matchCount = countSearchMatches(text, hd.search);

  // Notes are plain prose from the chart author, so the YAML colouriser would
  // only add noise; Values and Manifest are both YAML.
  const highlighted =
    hd.view === "notes"
      ? highlightSearchMatches(esc(text), hd.search, hd.searchIndex)
      : highlightSearchMatches(highlightYaml(text), hd.search, hd.searchIndex);

  const emptyMessage =
    hd.view === "values"
      ? hd.showDefaultValues
        ? "This chart ships no default values."
        : "No user-supplied values — the release uses the chart defaults."
      : hd.view === "notes"
        ? "This chart provides no notes."
        : "This release has no rendered manifest.";

  const valuesToggle =
    hd.view === "values"
      ? `<label class="flex items-center gap-2 text-xs text-ink-secondary">
          <input type="checkbox" ${hd.showDefaultValues ? "checked" : ""} onchange="window.__app.toggleHelmDefaultValues()" />
          Show chart defaults
        </label>`
      : "";

  return `
    <div class="flex h-full min-h-0 flex-col gap-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-3">
          ${valuesToggle}
          ${renderCopyButton(scrollId)}
        </div>
        ${renderSearchBox("Helm", hd.view, hd.search, matchCount, hd.searchIndex)}
      </div>
      <pre data-scroll-id="${scrollId}" class="min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap rounded-md border border-gridline bg-surface-2 p-3 text-xs text-ink-primary">${
        text ? highlighted : `<span class="text-ink-muted">${esc(emptyMessage)}</span>`
      }</pre>
    </div>`;
}

function renderHelmDetailPanel(): string {
  const hd = state.helmDetail;
  if (!hd) return "";

  const tabs: { id: HelmDetailState["view"]; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "values", label: "Values" },
    { id: "manifest", label: "Manifest" },
    { id: "notes", label: "Notes" },
  ];

  return `
    <div class="fixed inset-0 z-40 flex justify-end bg-black/40" onclick="window.__app.closeHelmDetail()">
      ${slideOverShell()}
        <div class="flex items-center justify-between border-b border-gridline px-4 py-3">
          <div class="min-w-0">
            <div class="truncate text-sm font-medium text-ink-primary">${esc(hd.name)}</div>
            <div class="truncate text-xs text-ink-muted">${esc(hd.ctx)} · ${esc(hd.namespace)} · revision ${hd.revision}</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            ${claudeDiagnoseButton(`window.__app.diagnoseHelmRelease(${jsArg(hd.ctx)},${jsArg(hd.namespace)},${jsArg(hd.name)})`, "release")}
            ${writeModeToggle(true)}
            <button type="button" onclick="window.__app.closeHelmDetail()" class="rounded-md p-1 text-ink-secondary hover:bg-surface-2 hover:text-ink-primary" title="Close">✕</button>
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-gridline px-4 py-2">
          ${tabs
            .map(
              (t) => `
            <button
              type="button"
              onclick="window.__app.setHelmDetailView(${jsArg(t.id)})"
              data-detail-tab ${hd.view === t.id ? "data-detail-tab-active" : ""}
              class="rounded-md px-3 py-1.5 text-xs font-medium ${hd.view === t.id ? "bg-surface-3 text-ink-primary" : "text-ink-secondary hover:text-ink-primary"}"
            >${t.label}</button>`,
            )
            .join("")}
        </div>
        <div ${detailBodyAttrs(`helm:${hd.ctx}:${hd.namespace}:${hd.name}:${hd.view}`)} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">${renderHelmDetailBody(hd)}</div>
      </div>
    </div>`;
}

function renderCost(): string {
  return `
    <div class="rounded-lg border border-gridline bg-surface-1 p-5 text-sm text-ink-secondary">
      <div class="mb-2 text-sm font-medium text-ink-primary">Cost breakdown — not wired up yet</div>
      <p class="mb-2">
        Kubernetes' own API doesn't carry Azure billing data, so this tab needs the
        <span class="text-ink-primary">Azure Cost Management API</span> (or Kubecost /
        OpenCost if you run one in-cluster) rather than kubeconfig access alone.
      </p>
      <p>
        To wire this up: create an app registration with <span class="text-ink-primary">Cost Management Reader</span>
        on the subscription(s) these AKS clusters live in, then add a Rust command in
        <code class="rounded bg-surface-2 px-1 py-0.5">src-tauri/src/cost.rs</code> that calls the
        Cost Management "query" REST API scoped to each cluster's resource group and renders it here.
        See README.md for a fuller sketch.
      </p>
    </div>`;
}

// Attached once on `document` rather than re-attached per render, since
// render() replaces the whole #app subtree — a listener on the dropdown
// itself would be destroyed along with it. Clicks inside the dropdown
// (the toggle button or a checkbox) are excluded via closest() so checking
// multiple boxes doesn't close the menu after each one.
document.addEventListener("click", (e) => {
  if (state.openEnumFilter === null) return;
  const target = e.target instanceof Element ? e.target : null;
  if (target?.closest("[data-enum-dropdown]")) return;
  closeEnumDropdown();
});

/** True for inputs/textareas/contenteditable — used to keep Cmd+Left as native cursor-to-line-start there instead of app back-navigation. */
function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
}

/**
 * Every full-screen detail panel, in the priority order `closeOpenDetailPanel`
 * closes them in. Single source of truth for that and for
 * `isAnyDetailPanelOpen` below — adding a panel means adding one entry here,
 * not hand-updating every place that used to enumerate them separately. That
 * duplication is exactly what let the NAP panel ship without being wired
 * into Escape/Cmd+Left or the Cmd+Right guard.
 */
const DETAIL_PANEL_CLOSERS: { isOpen: () => boolean; close: () => void }[] = [
  { isOpen: () => !!state.hpaDetail, close: closeHpaDetail },
  { isOpen: () => !!state.podDetail, close: closePodDetail },
  { isOpen: () => !!state.nodeDetail, close: closeNodeDetail },
  { isOpen: () => !!state.workloadDetail, close: closeWorkloadDetail },
  { isOpen: () => !!state.gitOpsDetail, close: closeGitOpsDetail },
  { isOpen: () => !!state.helmDetail, close: closeHelmDetail },
  { isOpen: () => !!state.napDetail, close: closeNapDetail },
  { isOpen: () => !!state.kedaDetail, close: closeKedaDetail },
  { isOpen: () => !!state.secretDetail, close: closeSecretDetail },
  { isOpen: () => !!state.externalSecretDetail, close: closeExternalSecretDetail },
  { isOpen: () => !!state.resourceDetail, close: closeResourceDetail },
];

function isAnyDetailPanelOpen(): boolean {
  return DETAIL_PANEL_CLOSERS.some((p) => p.isOpen());
}

/**
 * Elements that give the *unmodified* navigation keys — the four arrows,
 * PageUp/PageDown and Home/End — their own meaning, so tab stepping and the
 * row cursor must not steal them.
 *
 * Deliberately broader than `isEditableTarget`: a focused `<select>` (the
 * auto-refresh interval, page size, metrics range, pod/container pickers)
 * moves through its own options on every one of these keys, whereas
 * Cmd+Left/Right — which `isEditableTarget` guards — has no competing
 * meaning there, so widening that helper instead would needlessly disable
 * view-history navigation while a dropdown happens to hold focus.
 */
/**
 * The subset of `consumesPlainNavKeys` that applies to PageUp/PageDown.
 *
 * A single-line `<input>` does nothing at all with these two — unlike Home/End,
 * which move its caret, and unlike the arrows, which do the same. Treating
 * every input alike meant that after typing in a column's `Filter…` box, the
 * very next thing a reader wants — page through what they just filtered to —
 * silently did nothing, because focus was still in the box and the guard
 * dropped the key before the table ever saw it.
 *
 * `<select>` still consumes: PageUp/PageDown step through its options.
 * `<textarea>` and contenteditable still consume: they scroll.
 */
function consumesPageKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.tagName === "INPUT") return false;
  return consumesPlainNavKeys(target);
}

function consumesPlainNavKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio")) {
    // Neither has any arrow/Home/End behavior of its own, and the row-select
    // checkbox is focusable — so treating every <input> alike would leave the
    // row cursor dead after tabbing onto one. They do still consume Enter and
    // Space, which `consumesActivationKeys` accounts for separately.
    return false;
  }
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

/**
 * True while something is layered over the tab content that fully *takes* a
 * plain arrow key — everything in the return below, currently the shortcuts
 * list, a confirmation dialog, the cluster palette, Claude's
 * panel and diagnosis view, the metrics-backend editor and an open enum
 * dropdown. Read the expression rather than trusting this sentence; a list in
 * prose falls behind the code it describes, which this one has done twice.
 *
 * Detail panels are deliberately excluded, which is the whole reason this is
 * separate from `isAnyOverlayOpen`. A panel doesn't swallow Left/Right, it
 * redirects them to its own tab bar (see `stepDetailTab`) — so adding panels
 * back into this predicate would silently kill that. Use `isAnyOverlayOpen`
 * for the "is anything at all on top" question; use this one only where a
 * detail panel should still get a say.
 */
function isNonPanelOverlayOpen(): boolean {
  return isBlockingOverlayOpen() || isClaudeOverlayOpen();
}

/**
 * The overlays that take a navigation key outright, with nothing of their own
 * to scroll: a dialog, a palette, a dropdown, the shortcuts list.
 */
function isBlockingOverlayOpen(): boolean {
  return (
    state.shortcutsOpen ||
    !!state.confirm ||
    !!state.clusterPalette ||
    // Claude's *setup* panel belongs here and not below: it is a floating
    // settings popover, not a slide-over, with no scroll container and so no
    // `data-detail-body` of its own. Routing it down the scrollable path made
    // `detailPanelScroller` fall through to whatever detail panel happened to
    // be open underneath — scrolling a panel hidden behind it.
    state.claudePanelOpen ||
    !!state.tabPalette ||
    !!state.metricsBackendEditor ||
    state.openEnumFilter !== null
  );
}

/**
 * Claude's diagnosis view — the slide-over one.
 *
 * Split out of `isNonPanelOverlayOpen` because it is the one overlay that
 * *has* somewhere to put a navigation key: it renders a slide-over whose body
 * is an `overflow-auto` scroll container. Lumping it in with the dialogs meant
 * PageUp/PageDown, Home/End and the arrows were all dropped by the first
 * guard, so a diagnosis five thousand pixels tall could not be scrolled by
 * keyboard at all — and because Diagnose was then reachable only from an
 * unhealthy row, it looked like the keys broke whenever the table had red
 * rows in it.
 *
 * Still modal, so it consumes the key either way: nothing should page the
 * table behind an open panel.
 */
function isClaudeOverlayOpen(): boolean {
  return !!state.claudeDiagnose;
}

/** True while anything at all covers the tab content, detail panels included — the broad guard for keys that no overlay should let through. */
function isAnyOverlayOpen(): boolean {
  return isNonPanelOverlayOpen() || isAnyDetailPanelOpen();
}

let settleDepth = 0;
const MAX_SETTLE_RENDERS = 3;

/**
 * Re-derives how many rows fit the table and, if that changed, re-renders at
 * the new size. Returns whether it did, so the caller can abandon the render
 * it is in the middle of.
 *
 * Measured from the rendered layout rather than set by the reader: the row
 * height moves with the UI scale, and the height left for the table moves
 * with the window and with whichever toolbars a tab happens to show.
 *
 * This converges rather than oscillating, which is the thing worth being
 * careful about when a render feeds back into its own input. The height the
 * box gets is `min(natural, available)`; once the page holds the rows that
 * fit, `natural` and `available` agree and the next measurement returns the
 * same count. The pagination bar is always rendered for the same reason — if
 * it came and went with the page size, it would move `available` underneath
 * the answer. `settleDepth` is a backstop against a layout that still
 * refuses to settle: a couple of corrective renders, then leave it be rather
 * than spin.
 *
 * @param pre where the reader was before the caller's render, passed straight
 *   through to the corrective one — see render()'s own note on why it cannot
 *   be re-captured at that point.
 */
function settleAutoPageSize(app: HTMLElement, available: number | null, pre: PreRenderState): boolean {
  if (settleDepth >= MAX_SETTLE_RENDERS || available === null) return false;

  const box = app.querySelector<HTMLElement>('[data-scroll-id^="table:"]');
  const row = box?.querySelector<HTMLElement>("tbody tr");
  const thead = box?.querySelector<HTMLElement>("thead");
  // Nothing to measure from: no table on this tab, or a table with no rows
  // (filtered to nothing). Keep whatever size is in hand.
  if (!box || !row || !thead) return false;

  const rowHeight = row.getBoundingClientRect().height;
  if (rowHeight <= 0) return false;

  const room = available - thead.getBoundingClientRect().height;
  const fits = Math.max(1, Math.floor(room / rowHeight));
  if (fits === state.pageSize) return false;

  // Keep the reader roughly where they were: hold the first visible row
  // rather than the page number, which means something different at a
  // different size. Resizing the window then scrolls the page under them by
  // at most a row, instead of jumping them somewhere unrelated.
  const tab = state.activeTab;
  const anchorRow = (currentPage(tab, tableSnapshots[tab]?.rows.length ?? 0) - 1) * state.pageSize;
  state.pageSize = fits;
  // ...unless the reader just asked for a specific page, in which case they
  // get it. Anchoring on the first visible row is right for a resize and
  // wrong for a page step: the first row of page N is row (N-1) * oldSize,
  // and dividing that by a LARGER `fits` floors to N-1 — so page 2 lands back
  // on page 1 and the keypress looks dead. It needs the row height to differ
  // between two pages, which is rarer than it sounds but entirely reachable:
  // any per-row control that only some rows carry does it, the Pods table's
  // node glyph among them, and the unhealthy-first sort does not reliably
  // keep the odd row out of first place.
  if (!pageStepInFlight) state.tablePage[tab] = Math.floor(anchorRow / fits) + 1;

  settleDepth += 1;
  render(pre);
  settleDepth -= 1;
  return true;
}

/** Floor for the table box on a very short window, so it degrades to a small scrolling table rather than a sliver. In rem-equivalents so it tracks the UI scale; applied here rather than as a CSS min-height, which would also floor the deliberate collapse used for measuring below. */
const TABLE_MIN_HEIGHT_REM = 10;

/**
 * Makes the active table's own box the vertical scroller, and offsets the
 * filter row below the title row.
 *
 * Both header rows are `position: sticky`, but sticky only holds against the
 * nearest scrolling ancestor — and the table box, while it carries
 * `overflow-auto` for wide tables, has no height of its own, so it never
 * scrolls vertically. `main` scrolls instead and carries the whole box, stuck
 * header and all, up out of view. Giving the box a height moves the vertical
 * scrolling into it, which is what the header needs to stick to.
 *
 * The height is measured rather than a `calc()` guess: what sits above and
 * below the table varies at runtime — the filter summary and selection
 * toolbar appear only sometimes — and all of it grows with the UI scale.
 * Collapsing the box first and reading what `main` then needs gives the exact
 * remainder, whatever is present.
 */
function sizeTableScrollBox(app: HTMLElement): number | null {
  const box = app.querySelector<HTMLElement>('[data-scroll-id^="table:"]');
  if (!box) return null; // Metrics and Cost have no table.

  const main = app.querySelector<HTMLElement>('[data-scroll-id="main"]');
  if (!main) return null;

  // Collapsing the box below its scrolled position forces scrollTop to 0 —
  // the browser clamps it, since there is briefly nothing to scroll — and
  // restoring the height does not bring it back. Left unsaved, every render
  // (each 15s auto-refresh, and each keystroke that re-renders) snapped the
  // table back to the top, losing both the reading position and the row
  // cursor. Saved here rather than relying on render()'s scroll restore,
  // which runs earlier and so cannot undo this, and which the resize path
  // doesn't go through at all.
  const { scrollTop, scrollLeft } = box;

  // What the table would occupy unconstrained, so a short table can hug its
  // rows instead of padding a bordered box with dead space.
  box.style.height = "auto";
  const natural = box.scrollHeight;

  // How much room is left once the box takes none.
  //
  // Measured as the geometric span of main's children, NOT via
  // main.scrollHeight: scrollHeight never reports less than clientHeight, so
  // with the box collapsed and the rest of the content short it returns the
  // full viewport height — making `clientHeight - scrollHeight` zero and
  // collapsing every table onto its floor, about three rows. Rect deltas have
  // no such floor and are unaffected by however far main is scrolled.
  box.style.height = "0px";
  const kids = [...main.children].map((k) => k.getBoundingClientRect());
  const occupied = kids.length > 0 ? Math.max(...kids.map((r) => r.bottom)) - Math.min(...kids.map((r) => r.top)) : 0;

  const mainStyle = getComputedStyle(main);
  const usable = main.clientHeight - parseFloat(mainStyle.paddingTop) - parseFloat(mainStyle.paddingBottom);
  const rootFontPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

  // The height the table may occupy, before capping it to what it needs.
  // Returned for the row-fit calculation, which has to reason about the space
  // available rather than the height the box settles on: a box hugging a
  // short page would otherwise report that only that page's rows fit, and the
  // page size could never grow again.
  const available = Math.max(TABLE_MIN_HEIGHT_REM * rootFontPx, usable - occupied);

  // No paint happens between these writes, so the measuring doesn't flicker.
  box.style.height = `${Math.min(natural, available)}px`;

  box.scrollTop = scrollTop;
  box.scrollLeft = scrollLeft;

  // The title row's height is only knowable once rendered at the current
  // scale, so the filter row's offset is set from it here rather than in CSS.
  const titleRow = box.querySelector<HTMLElement>("thead tr:first-child");
  const offset = titleRow?.getBoundingClientRect().height ?? 0;
  for (const th of box.querySelectorAll<HTMLElement>("tr.filter-row th")) {
    th.style.top = `${offset}px`;
  }

  // scrollIntoView is not sticky-aware: `block: "nearest"` aligns the target
  // row's top with the scrollport's top, which is precisely where the frozen
  // header sits — so every keyboard move parked its row *underneath* the
  // header. Measured in a browser: from scrollTop 200, revealing row 1 landed
  // at scrollTop 62, exactly the header's height, leaving the first two rows
  // above the fold and unreachable by arrowing up.
  //
  // scroll-padding-top is the mechanism built for this: it tells programmatic
  // scrolling to treat the top N pixels of the scrollport as occupied,
  // without affecting manual scrolling, so row 1 now resolves to scrollTop 0.
  const thead = box.querySelector<HTMLElement>("thead");
  box.style.scrollPaddingTop = `${thead?.getBoundingClientRect().height ?? 0}px`;

  return available;
}

/** How far one arrow press scrolls a detail panel, in px — roughly what a browser's own arrow scrolling moves, since that's the feel this is standing in for. */
const DETAIL_SCROLL_LINE_PX = 40;

/**
 * Whether `el` can actually be scrolled by setting `scrollTop`.
 *
 * Overflowing is not enough: an element with `overflow: visible` still
 * reports a scrollHeight larger than its clientHeight, but silently ignores
 * scrollTop because it is not a scroll container. Treating that as scrollable
 * would make the caller claim the key and then do nothing — worse than not
 * handling it, since preventDefault also stops the browser's own scrolling.
 */
function isScrollable(el: HTMLElement): boolean {
  if (el.scrollHeight <= el.clientHeight + 1) return false;
  const overflowY = getComputedStyle(el).overflowY;
  return overflowY !== "visible" && overflowY !== "clip";
}

/**
 * The scrollable region of the open detail panel, if it has one.
 *
 * Needed because the panes that actually overflow — the YAML `<pre>`, the log
 * `<pre>`, the events list — aren't focusable, so the browser's own arrow
 * scrolling never reaches them: it scrolls the focused element's nearest
 * scrollable ancestor, and with focus on `<body>` that isn't the panel at all.
 * Hence scrolling it explicitly.
 *
 * Prefers a `data-scroll-id` descendant, since those are the panes built to
 * scroll (and whose position render() already preserves), falling back to the
 * panel body itself. Returns null when nothing overflows — the Graph tab,
 * or a short manifest — so the caller can leave the key alone.
 */
function detailPanelScroller(): HTMLElement | null {
  // Last, not first: `render` emits the detail panels before Claude's, so with
  // a diagnosis open over a detail panel the topmost one is the last in the
  // document — and it is the one the reader is looking at.
  const bodies = document.querySelectorAll<HTMLElement>("[data-detail-body]");
  const body = bodies[bodies.length - 1];
  if (!body) return null;
  const pane = [...body.querySelectorAll<HTMLElement>("[data-scroll-id]")].find(isScrollable);
  return pane ?? (isScrollable(body) ? body : null);
}

/**
 * The tab content's own scroll container.
 *
 * Same problem `detailPanelScroller` solves, one level out: the region that
 * overflows is a `<div data-scroll-id="main">`, not the document, so the
 * browser's arrow scrolling never reaches it — it scrolls the focused
 * element's nearest scrollable ancestor, and with focus on `<body>` that is
 * the document, which does not scroll here.
 *
 * Which is why "just don't preventDefault and let the browser scroll" does
 * not work on a tab with no table: there was nothing to fall through to.
 *
 * Returns null when the content fits, so the caller leaves the key alone.
 */
function mainContentScroller(): HTMLElement | null {
  const main = document.querySelector<HTMLElement>('[data-scroll-id="main"]');
  return main && isScrollable(main) ? main : null;
}

/** Scrolls the tab content by a line, a near-full page, or to either edge. */
function scrollMainContent(mode: "line" | "page" | "edge", direction: 1 | -1): boolean {
  const el = mainContentScroller();
  if (!el) return false;
  if (mode === "edge") {
    el.scrollTop = direction > 0 ? el.scrollHeight : 0;
  } else {
    el.scrollTop += direction * (mode === "page" ? el.clientHeight * 0.9 : DETAIL_SCROLL_LINE_PX);
  }
  return true;
}

/** Scrolls the open detail panel by a line, a near-full page, or to either edge. */
function scrollDetailPanel(mode: "line" | "page" | "edge", direction: 1 | -1): boolean {
  const el = detailPanelScroller();
  if (!el) return false;
  if (mode === "edge") {
    el.scrollTop = direction > 0 ? el.scrollHeight : 0;
  } else {
    // A page leaves a sliver of overlap so the reader keeps their place.
    el.scrollTop += direction * (mode === "page" ? el.clientHeight * 0.9 : DETAIL_SCROLL_LINE_PX);
  }
  return true;
}

/**
 * The active table's first text filter — the object's own name in every
 * table, though not always under that heading: Helm labels the same column
 * "Release".
 *
 * `type="text"` is what distinguishes it: enum filters are buttons and the
 * numeric ones are `type="number"`, so this skips both. The Workloads filter
 * row holds fifteen focusable controls, thirteen of them min/max pairs, which
 * is why tabbing to the one you want was never a real answer.
 *
 * Selects the existing text, the same as the panel search box does, so a
 * second press replaces the query rather than appending to it.
 */
function focusTableFilter(): boolean {
  const input = document.querySelector<HTMLInputElement>(
    `[data-scroll-id="table:${state.activeTab}"] tr.filter-row input[type="text"]`,
  );
  if (!input) return false;
  input.focus();
  input.select();
  return true;
}

/**
 * Cmd+F: puts the cursor in the open detail panel's search box.
 *
 * Only some views have one — the YAML pane, the two log panes and Helm's
 * value views do; Events, Graph and Revisions don't — so this reports
 * whether it found one, which is what lets the caller decide where the key
 * goes next. Not whether to claim it: the handler claims Cmd+F either way,
 * so on a pane with nothing to search it simply leaves the caret alone.
 *
 * Selects the existing query so a second Cmd+F retypes rather than appends,
 * which is what the browser's own find bar does. The input already carries a
 * `data-filter-key`, so `render()`'s focus restoration keeps the caret there
 * across the re-render that typing triggers.
 */
function focusDetailSearch(): boolean {
  const input = document.querySelector<HTMLInputElement>("[data-detail-search]");
  if (!input) return false;
  input.focus();
  input.select();
  return true;
}

/**
 * Left/Right inside an open detail panel step that panel's own tabs (YAML /
 * Events / Graph, and the wider sets Pods and Workloads carry) rather than
 * the main tab bar hidden behind it.
 *
 * Reads the rendered buttons instead of consulting each panel's tab list:
 * six panels define those lists locally, with different lengths and members,
 * and a second copy here would be six chances to drift. Only one panel is
 * ever open — they close each other — so a document-wide query is
 * unambiguous, and a panel added later is picked up with no change here.
 */
function stepDetailTab(delta: number): boolean {
  const tabs = [...document.querySelectorAll<HTMLElement>("[data-detail-tab]")];
  if (tabs.length === 0) return false;
  const active = tabs.findIndex((t) => t.hasAttribute("data-detail-tab-active"));
  const from = active === -1 ? 0 : active;
  // Clamped, like the main tab bar it mirrors.
  const next = Math.min(tabs.length - 1, Math.max(0, from + delta));
  if (next !== active) tabs[next].click();
  return true;
}

/**
 * Adds the natively-clickable elements to `consumesPlainNavKeys`. A focused
 * `<button>` or link already responds to Enter and Space on its own, so the
 * row cursor must not act on top of it and fire two things at once.
 */
function consumesActivationKeys(target: EventTarget | null): boolean {
  if (consumesPlainNavKeys(target)) return true;
  if (!(target instanceof HTMLElement)) return false;
  // Checkbox and radio are deliberately re-included here after being excluded
  // from the nav guard: they ignore the arrows but do act on Enter/Space, so
  // the row cursor must not fire on top of them.
  return (
    target.tagName === "BUTTON" ||
    target.tagName === "A" ||
    (target instanceof HTMLInputElement && (target.type === "checkbox" || target.type === "radio"))
  );
}

/**
 * The `<tr>` the row cursor sits on, clamped to the rows actually rendered.
 *
 * A table with no cursor yet gets one on its first row. Rows being
 * keyboard-addressable at all was invisible until you happened to press an
 * arrow key — and until then Enter looked like it did nothing, because there
 * was nothing for it to open. Showing the cursor from the start is what makes
 * the rest of the scheme discoverable.
 */
function focusedRowElement(): HTMLElement | null {
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${state.activeTab}"] tbody`);
  if (!tbody || tbody.children.length === 0) return null;

  const index = state.focusedRow[state.activeTab] ?? 0;
  // Recorded so the next arrow press steps from here rather than starting over.
  state.focusedRow[state.activeTab] = Math.min(index, tbody.children.length - 1);
  return tbody.children[state.focusedRow[state.activeTab]!] as HTMLElement;
}

/** The selection key of the row at `index` among those currently rendered, read off the shared checkbox cell. */
function renderedRowKey(index: number): string | null {
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${state.activeTab}"] tbody`);
  const row = tbody?.children[index];
  return row?.querySelector<HTMLElement>("[data-row-key]")?.dataset.rowKey ?? null;
}

/** Home/End: jumps the cursor to the first or last row on screen. Shared with `pageTableRows`, which falls back to exactly this once there is no page left to turn. */
function jumpRowFocus(toEnd: boolean): boolean {
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${state.activeTab}"] tbody`);
  const count = tbody?.children.length ?? 0;
  if (count === 0) return false;
  const target = toEnd ? count - 1 : 0;
  if (state.focusedRow[state.activeTab] !== target) {
    state.focusedRow[state.activeTab] = target;
    pendingRowFocusScroll = true;
    render();
  }
  return true;
}

/**
 * Shift+Up/Down: moves the cursor and selects what it passes over, so a run
 * of rows can be picked without reaching for the mouse.
 *
 * Additive rather than a true anchored range: reversing direction leaves the
 * rows already picked selected instead of deselecting them. That keeps the
 * behavior honest about what the model underneath actually is — a set of
 * selected keys with no anchor — rather than implying a range that
 * `toggleAllRowsSelected` and the header checkbox would then contradict.
 * Space still un-picks any single row, and the toolbar's Clear resets.
 */
function extendRowSelection(delta: number): boolean {
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${state.activeTab}"] tbody`);
  const count = tbody?.children.length ?? 0;
  if (count === 0) return false;

  const current = state.focusedRow[state.activeTab];
  // A first Shift+Arrow selects where the cursor lands rather than sweeping
  // from an imagined position off the end of the table.
  const from = current ?? (delta > 0 ? 0 : count - 1);
  const to = current === undefined ? from : Math.min(count - 1, Math.max(0, from + delta));

  const selection = rowSelection(state.activeTab);
  let selectionGrew = false;
  for (const index of new Set([from, to])) {
    const key = renderedRowKey(index);
    if (key && !selection.has(key)) {
      selection.add(key);
      selectionGrew = true;
    }
  }

  // Held at an end with everything already picked, repeated Shift+Arrow has
  // nothing to show — and render() replaces the whole app's innerHTML, so
  // skipping it there keeps a held key from rebuilding the table per repeat.
  const cursorMoved = to !== current;
  if (cursorMoved) state.focusedRow[state.activeTab] = to;
  if (cursorMoved || selectionGrew) {
    // Only a moved cursor needs scrolling into view; a selection change
    // alone happens on a row already on screen.
    if (cursorMoved) pendingRowFocusScroll = true;
    render();
  }
  return true;
}

/** Cmd+A: selects every row the current filters match, not just the page on screen — the same set the header's select-all checkbox covers. */
function selectAllRowsInTable(): boolean {
  const tab = state.activeTab;
  if (!tableSnapshots[tab]?.rows.length) return false;
  toggleAllRowsSelected(tab, true);
  return true;
}

/**
 * PageUp/PageDown.
 *
 * Where the table holds more rows than are on screen, these step the app's
 * own pagination — the most literal reading of the key when the pager
 * already says "Page 3 of 11", and the only way to cross a page boundary
 * from the keyboard, which the row cursor deliberately can't do. Whether a
 * table paginates is derived from the row counts rather than a list of which
 * tabs do: fewer rows rendered than the snapshot holds is exactly what "there
 * are other pages" means, and it stays right if a table's pagination is
 * later added or removed.
 *
 * Otherwise — every row already on screen, or already on the last/first page
 * — the cursor jumps to the far end instead, so the key always does
 * something rather than silently no-opping on the short tables.
 */
function pageTableRows(delta: number): boolean {
  const tab = state.activeTab;
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${tab}"] tbody`);
  const visible = tbody?.children.length ?? 0;
  if (visible === 0) return false;

  const total = tableSnapshots[tab]?.rows.length ?? visible;
  if (total > visible) {
    const current = currentPage(tab, total);
    const next = Math.min(pageCount(total), Math.max(1, current + delta));
    if (next !== current) {
      // Set before `setTablePage`, whose render then draws the cursor on the
      // newly shown page in the same pass rather than needing a second one.
      state.focusedRow[tab] = 0;
      pendingRowFocusScroll = true;
      setTablePage(tab, next);
      return true;
    }
  }

  return jumpRowFocus(delta > 0);
}

/**
 * Enter: opens the focused row's detail panel.
 *
 * Dispatched by clicking the row's own marked button rather than
 * reconstructing the call — that button already carries the right
 * identifiers, so this needs no row-key lookup and, crucially, no mapping
 * from the cursor's on-screen index back to a paginated offset. Tables whose
 * rows have no detail panel (Overview, Resource Usage, Events, KEDA) simply
 * have nothing to find, so Enter is a no-op there by construction.
 */
function activateFocusedRow(): boolean {
  const open = focusedRowElement()?.querySelector<HTMLElement>("[data-row-open]");
  if (!open) return false;
  open.click();
  return true;
}

/**
 * Cmd+X: clicks the focused row's name — the same thing a left-click on the
 * object does, which is not always what Enter does.
 *
 * On Nodes, Workloads and NAP the name is a drill-down, marked
 * `data-row-name`: a workload's name jumps to its pods, a node's to the pods
 * scheduled on it, a node pool's to the nodes it provisioned. The detail panel
 * is the separate ⓘ glyph beside it, which is Enter's. On Pods, GitOps and
 * Helm the name IS the panel opener, and on HPA and KEDA the name is plain
 * text — in both cases this falls back to `data-row-open`, so the key still
 * does something rather than nothing.
 *
 * Clicked rather than called, for the reason `activateFocusedRow` gives: the
 * button carries the arguments, so the key cannot disagree with the click.
 */
function activateFocusedRowName(): boolean {
  const row = focusedRowElement();
  const target = row?.querySelector<HTMLElement>("[data-row-name]") ?? row?.querySelector<HTMLElement>("[data-row-open]");
  if (!target) return false;
  target.click();
  return true;
}

/**
 * The diagnosis the focused table row stands for, for Cmd+D.
 *
 * No table renders a row-level Diagnose button any more. One made a failing
 * row taller than a healthy one, and `settleAutoPageSize` sizes the page from
 * the first row's height, so paging broke. Each diagnosable row carries its
 * target in data attributes instead; attributes cost no height, so the
 * shortcut survives without the button coming back.
 *
 * Unconditional, unlike the buttons it stands in for: those appeared only on
 * an unhealthy row, whereas the detail panel offers Diagnose for any row. The
 * shortcut agrees with the panel rather than with a button that is gone.
 */
/**
 * What a Diagnose leads to: which diagnosis (`what`, as a row carries it in
 * `data-diagnose-what`) and its subject.
 */
interface DiagnoseSubject {
  what: string;
  ctx: string;
  /** The object's kind, where one diagnosis serves several: workloads, routes, Jobs and CronJobs, KEDA. */
  kind: string;
  namespace: string;
  name: string;
  /** For a pod, the container whose logs to read; empty for none. */
  container: string;
}

/** The row attributes `diagnoseFocusedRow` reads a subject back from. */
function diagnoseAttrs(s: DiagnoseSubject): string {
  return ` data-diagnose-what="${esc(s.what)}" data-diagnose-ctx="${esc(s.ctx)}" data-diagnose-kind="${esc(s.kind)}" data-diagnose-ns="${esc(s.namespace)}" data-diagnose-name="${esc(s.name)}" data-diagnose-container="${esc(s.container)}"`;
}

function diagnoseFocusedRow(): boolean {
  const d = focusedRowElement()?.dataset;
  return runDiagnosis({
    what: d?.diagnoseWhat ?? "",
    ctx: d?.diagnoseCtx ?? "",
    kind: d?.diagnoseKind ?? "",
    namespace: d?.diagnoseNs ?? "",
    name: d?.diagnoseName ?? "",
    container: d?.diagnoseContainer ?? "",
  });
}

/** A subject passed through an onclick, as JSON. */
function diagnoseSubject(json: string): void {
  runDiagnosis(JSON.parse(json) as DiagnoseSubject);
}

/** Starts the diagnosis a subject names; false for none. */
function runDiagnosis(s: DiagnoseSubject): boolean {
  const { ctx, namespace: ns, name } = s;
  switch (s.what) {
    case "node":
      diagnoseNode(ctx, name);
      return true;
    case "nodepool":
      diagnoseNapNodePool(ctx, name);
      return true;
    case "hpa":
      diagnoseHpa(ctx, ns, name);
      return true;
    case "service":
      diagnoseService(ctx, ns, name);
      return true;
    case "namespace":
      diagnoseNamespace(ctx, name);
      return true;
    case "ingress":
      diagnoseIngress(ctx, ns, name);
      return true;
    case "gateway":
      diagnoseGateway(ctx, ns, name);
      return true;
    case "route":
      diagnoseRoute(ctx, s.kind || "HTTPRoute", ns, name);
      return true;
    case "pvc":
      diagnosePvc(ctx, ns, name);
      return true;
    case "externalsecret":
      diagnoseExternalSecret(ctx, ns, name);
      return true;
    case "secretstore":
      diagnoseSecretStore(ctx, s.kind || "SecretStore", ns, name);
      return true;
    case "serviceaccount":
      diagnoseServiceAccount(ctx, ns, name);
      return true;
    case "config":
      diagnoseConfig(ctx, s.kind || "ConfigMap", ns, name);
      return true;
    case "pv":
      diagnosePv(ctx, name);
      return true;
    case "webhook":
      diagnoseWebhook(ctx, s.kind || "ValidatingWebhookConfiguration", name);
      return true;
    case "cluster":
      diagnoseCluster(ctx);
      return true;
    case "job":
      diagnoseJob(ctx, s.kind || "Job", ns, name);
      return true;
    case "pdb":
      diagnosePdb(ctx, ns, name);
      return true;
    case "keda":
      diagnoseKeda(ctx, ns, s.kind || "ScaledObject", name);
      return true;
    case "pod":
      diagnosePod(ctx, ns, name, s.container);
      return true;
    case "workload":
      diagnoseWorkload(ctx, s.kind, ns, name);
      return true;
    case "application":
      diagnoseGitOpsApp(ctx, ns, name);
      return true;
    case "release":
      diagnoseHelmRelease(ctx, ns, name);
      return true;
    default:
      return false;
  }
}

/**
 * Cmd/Ctrl+D: diagnoses what is in focus — the open detail panel's subject if
 * there is one, else the focused row.
 *
 * The panel case clicks the panel's own Diagnose button rather than calling
 * anything directly: the button already carries the right arguments — which
 * container a pod diagnoses, which kind a workload is — so the shortcut
 * cannot disagree with the click, and it inherits the signed-out gating for
 * free, since a disabled button ignores a click.
 *
 * An open detail panel always wins over the row cursor, including one with
 * nothing to diagnose (a Secret, a Service): it covers the table, and diagnosing a
 * row you cannot see, while a panel for something else is in front of you,
 * would be the wrong subject.
 */
function diagnoseFromKeyboard(): "done" | "signed-out" | "nothing" {
  const inPanel = document.querySelector<HTMLButtonElement>("[data-detail-panel] [data-diagnose]");
  if (inPanel) {
    // Say why nothing happened rather than swallowing the keypress: a disabled
    // button gives no feedback to someone who never reached for the mouse.
    if (inPanel.disabled) return "signed-out";
    inPanel.click();
    return "done";
  }
  if (isAnyDetailPanelOpen()) return "nothing";
  // A single cluster's Overview has no table, so no row cursor: its own
  // Diagnose button is the subject, clicked for the same reasons as a panel's.
  const overview = state.activeTab === "overview" ? document.querySelector<HTMLButtonElement>("[data-overview-diagnose] [data-diagnose]") : null;
  if (overview) {
    if (overview.disabled) return "signed-out";
    overview.click();
    return "done";
  }
  // Signed out answers the same as a disabled button would, for the same
  // reason — the keypress must not vanish.
  if (!focusedRowElement()?.dataset.diagnoseWhat) return "nothing";
  if (state.claudeAuth?.signed_in !== true) return "signed-out";
  return diagnoseFocusedRow() ? "done" : "nothing";
}

/** Space: toggles the focused row's selection — the same checkbox the "N rows selected" toolbar and its Copy to clipboard act on. Clicked rather than called directly, for the same reason as `activateFocusedRow`. */
function toggleFocusedRowSelection(): boolean {
  const box = focusedRowElement()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!box) return false;
  box.click();
  return true;
}

/**
 * Moves the active table's keyboard row cursor by `delta`.
 *
 * Returns whether the key was consumed: false when there is no row to move
 * to — the tab has no table at all (Metrics, Cost), or its table is filtered
 * down to nothing — so Up/Down still scroll normally in exactly the cases
 * where a cursor would have nowhere to go. True once the table has rows,
 * including at the clamped ends, where a list cursor stopping dead is less
 * jarring than the page suddenly scrolling instead.
 */
function moveTableRowFocus(delta: number): boolean {
  const tbody = document.querySelector<HTMLElement>(`[data-scroll-id="table:${state.activeTab}"] tbody`);
  const count = tbody?.children.length ?? 0;
  if (count === 0) return false;

  const current = state.focusedRow[state.activeTab];
  // A first press lands on the near end rather than stepping one row from an
  // imagined position just off the table.
  const next =
    current === undefined
      ? delta > 0
        ? 0
        : count - 1
      : Math.min(count - 1, Math.max(0, current + delta));

  if (next !== current) {
    state.focusedRow[state.activeTab] = next;
    pendingRowFocusScroll = true;
    render();
  }
  return true;
}

/**
 * Steps the active tab along the visible tab bar.
 *
 * Clamped rather than wrapped: both directions are always available, so each
 * end stays one keypress away without wrapping, and a Cost -> Overview jump
 * from one extra keypress reads as a mis-key rather than a shortcut.
 * `selectTab` no-ops when the target equals the current tab, so the clamped
 * ends cost nothing.
 */
function stepTab(delta: number) {
  const ids = TABS.map((t) => t.id);
  const current = ids.indexOf(state.activeTab);
  if (current === -1) return;
  selectTab(ids[Math.min(ids.length - 1, Math.max(0, current + delta))]);
}

/**
 * Escape's innermost step: leave a filter field, keeping what is typed in it.
 *
 * Escape used to reach straight past the field to `clearFilters`, so stepping
 * out of a filter you had just narrowed threw the filter away — the opposite of
 * what the key is for at that moment.
 *
 * An allowlist rather than "any field with a filter key" — table filters, the
 * cluster filter, and a detail panel's search box — and deliberately so: the cluster palette's query, the YAML editor and the
 * confirmation dialog's number all carry `data-filter-key` as well, and Escape
 * there belongs to the thing the field sits in, not to the field. A denylist
 * would quietly capture the next one of those to be added.
 *
 * Restricted to `input` for a second reason: the enum dropdown's trigger is a
 * button in the same filter row, and Escape must keep closing the open dropdown
 * rather than blurring the button.
 */
function blurFocusedFilterField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLInputElement)) return false;
  const key = target.dataset.filterKey;
  if (!key) return false;
  // A column filter in the active table, or the sidebar's cluster filter —
  // which has exactly the same complaint: Escape in it used to clear the tab's
  // filters, which are not even the filter being typed in.
  const isTableFilter = target.closest('[data-scroll-id^="table:"]') !== null;
  // And a detail panel's search box — the YAML and logs search in every panel,
  // and the Secret panel's key filter — all marked `data-detail-search` for
  // Cmd+F. Escaping straight past one closed the panel under the reader, with
  // the query and anything revealed in it; stepping out first leaves the
  // arrows free to scroll the panel, or to pick a key in a Secret's Keys view.
  const isPanelSearch = target.hasAttribute("data-detail-search");
  if (!isTableFilter && !isPanelSearch && key !== "cluster-filter") return false;
  target.blur();
  return true;
}

/** Closes whichever detail panel is open, reporting whether there was one. */
function closeOpenDetailPanel(): boolean {
  const panel = DETAIL_PANEL_CLOSERS.find((p) => p.isOpen());
  if (!panel) return false;
  panel.close();
  return true;
}

/**
 * Clicking a row puts the cursor on it.
 *
 * Rows no longer tint on hover — that mark said only "the pointer is resting
 * here", which is not a thing worth remembering, and it competed with this one
 * for the same visual language. A click is the deliberate version of the same
 * gesture, and leaves something that stays put.
 *
 * Delegated from the document rather than an onclick per row: there are ten
 * table renderers, and this way none of them has to know about it.
 *
 * The mark is moved in place rather than through render(). A checkbox fires
 * its `change` as activation behaviour *after* the click has finished
 * bubbling, so re-rendering here tore the input out of the document before its
 * own handler ever ran — clicking a row's checkbox moved the cursor and then
 * silently failed to select the row.
 */
document.addEventListener("click", (e) => {
  const target = e.target;
  if (!(target instanceof Element)) return;

  const row = target.closest("tbody tr");
  // Scoped to the active tab's own table: detail panels contain tables of
  // their own (events, revisions), and a click in one of those is not a row
  // cursor move.
  const inActiveTable = row?.closest(`[data-scroll-id="table:${state.activeTab}"]`);
  if (!row || !inActiveTable || !row.parentElement) return;

  const index = [...row.parentElement.children].indexOf(row);
  if (index < 0 || state.focusedRow[state.activeTab] === index) return;

  state.focusedRow[state.activeTab] = index;
  inActiveTable.querySelector("[data-row-focused]")?.removeAttribute("data-row-focused");
  row.setAttribute("data-row-focused", "");
});

document.addEventListener("keydown", (e) => {
  // Everything below belongs to the container while a shell is open — Escape
  // included, or vim would be unusable, and Cmd+B/K/F/R/A too, since none of
  // them is gated on `isEditableTarget` and all of them are ordinary keys to a
  // remote program. The overlay is closed with its own button or by exiting
  // the shell, which is what its hint line says.
  //
  // Placed before every other branch rather than folded into
  // `isNonPanelOverlayOpen`: that predicate is consulted per-shortcut and some
  // shortcuts deliberately ignore it, whereas this has to be absolute.
  if (isExecOpen()) {
    // One exception: a session whose remote process has exited has nothing left
    // to receive keys, so Escape closes the panel as it does for every other
    // overlay.
    //
    // This branch only fires when focus is outside the terminal. With focus
    // inside it, xterm stops Escape from propagating — a real Escape keypress
    // there never reaches this listener at all — so exec.ts carries the same
    // rule in xterm's own key handler. Hence both places, deliberately.
    if (e.key === "Escape" && isExecEnded()) {
      e.preventDefault();
      closeExec();
    }
    return;
  }

  if (e.key === "?" && !isEditableTarget(e.target)) {
    e.preventDefault();
    toggleShortcuts();
    return;
  }

  if (e.key === "Escape") {
    // Innermost first: a focused filter field is stepped out of and nothing
    // else happens — not the chain below, and not the write-mode disarm at the
    // end. One press leaves the field with the filter intact; a second then
    // reaches the chain and clears it. Escape peels one layer at a time, which
    // is what the rest of this chain already does for overlays.
    if (blurFocusedFilterField(e.target)) return;

    // Ordered by what is drawn on top of what. The shortcuts list is above
    // everything, including a confirmation dialog — it can be opened over one.
    if (state.shortcutsOpen) toggleShortcuts();
    // Then the dialog, which holds a pending cluster change: escaping past it
    // to close the panel underneath would strand it over a view it no longer
    // belongs to.
    else if (state.confirm) cancelConfirm();
    // Before the panel closers below: an open editor holds unsaved text, and
    // Escape reaching past it would close the panel and take the draft with it.
    else if (state.yamlEdit) cancelYamlEdit();
    else if (state.secretDetail?.edit) cancelSecretKeyEdit();
    else if (state.clusterPalette) closeClusterPalette();
    // A query is cleared first, then the switcher closes. Trimmed, as
    // everywhere else in the switcher: a query of spaces matches as empty and
    // its hint already says Esc closes.
    else if (state.tabPalette) {
      if (state.tabPalette.query.trim()) setTabPaletteQuery("");
      else closeTabPalette();
    }
    else if (state.claudeDiagnose) closeClaudeDiagnose();
    else if (state.claudePanelOpen) toggleClaudePanel();
    else if (state.metricsBackendEditor) closeMetricsBackendEditor();
    else if (state.openEnumFilter !== null) closeEnumDropdown();
    else if (!closeOpenDetailPanel() && hasActiveFilters(state.activeTab)) clearFilters(state.activeTab);

    // And disarm write mode, whatever else Escape just did.
    //
    // Deliberately unconditional rather than only when nothing else closed:
    // Escape then means one thing everywhere — back out to a state that cannot
    // change the cluster — instead of depending on what happened to be open.
    // The cost is that stringing several write operations together means
    // re-arming between them, which is the right way round for a key whose job
    // is to bail out.
    //
    // An open shell never reaches here: the handler returns early for it, so
    // Escape goes to the container. That matters twice over, because dropping
    // write mode closes the shell.
    returnToReadOnly();
    return;
  }
  // Option+arrows sort: Left/Right choose the column, Up/Down the direction.
  //
  // Option is the one modifier the arrows here don't already claim — plain is
  // tab and row movement, Cmd is view history, Shift extends row selection —
  // and every one of those handlers excludes altKey precisely to leave it
  // alone. Deliberately not a mode: nothing to enter, nothing to escape, and
  // the ▲▼ in the header is the only indicator it needs.
  if (
    ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) &&
    e.altKey &&
    !e.metaKey &&
    !e.ctrlKey &&
    !e.shiftKey
  ) {
    // In a text field, Option+arrow is word-wise movement and belongs to the
    // field. Behind an overlay, the table isn't even visible.
    if (consumesPlainNavKeys(e.target) || isAnyOverlayOpen()) return;

    // Claimed from here on whether or not there is anything to sort. On
    // Windows and Linux — which this app bundles for, `targets: "all"` —
    // Alt+Left/Right is the WebView's back and forward, so letting it fall
    // through on Metrics or Cost, the two tabs with no table, would navigate
    // the shell out from under the reader instead of doing nothing.
    e.preventDefault();
    if (e.key === "ArrowLeft") stepSortColumn(-1);
    else if (e.key === "ArrowRight") stepSortColumn(1);
    else setSortDirection(e.key === "ArrowUp" ? "asc" : "desc");
    return;
  }

  // Plain Left/Right step the tab bar. Checked before the Cmd gate below,
  // since this is the unmodified key — Cmd+Left/Right keep their existing
  // view-history meaning. Any other modifier is left alone too: Shift+Arrow
  // is a text-selection gesture, and Alt/Ctrl+Arrow are word-wise or
  // platform-level movement.
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    // Deliberately not `isAnyOverlayOpen`: a detail panel doesn't swallow the
    // key, it redirects it to its own tabs. Only the things layered *above* a
    // panel take it away entirely.
    if (consumesPlainNavKeys(e.target) || isNonPanelOverlayOpen()) return;
    const delta = e.key === "ArrowRight" ? 1 : -1;
    if (isAnyDetailPanelOpen()) {
      if (stepDetailTab(delta)) e.preventDefault();
      return;
    }
    // Prevents the key also scrolling a horizontally-scrollable table.
    e.preventDefault();
    stepTab(delta);
    return;
  }
  // Plain Up/Down step the active table's row cursor, the vertical
  // counterpart to Left/Right above and gated on exactly the same two
  // guards.
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (consumesPlainNavKeys(e.target) || isBlockingOverlayOpen()) return;
    const delta = e.key === "ArrowDown" ? 1 : -1;
    if (isClaudeOverlayOpen()) {
      if (scrollDetailPanel("line", delta)) e.preventDefault();
      return;
    }
    // The Secret panel's Keys view has a cursor of its own; anywhere else a
    // panel's arrows scroll it.
    if (state.secretDetail?.view === "keys" && moveSecretKeyCursor(delta)) {
      e.preventDefault();
      return;
    }
    // With a panel open these scroll its content instead of moving the row
    // cursor hidden behind it — see `detailPanelScroller` for why the browser
    // won't do this on its own.
    if (isAnyDetailPanelOpen()) {
      if (scrollDetailPanel("line", delta)) e.preventDefault();
      return;
    }
    // A tab with no table — Metrics, Cost — scrolls instead. Done explicitly
    // rather than by letting the key fall through: see `mainContentScroller`
    // for why the browser will not scroll this region on its own.
    if (moveTableRowFocus(delta) || scrollMainContent("line", delta)) e.preventDefault();
    return;
  }
  // Shift+Up/Down carry the selection along with the cursor.
  if ((e.key === "ArrowUp" || e.key === "ArrowDown") && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
    // Still the broad guard: a panel has no row selection to extend, and
    // Shift+Arrow is a text-selection gesture worth leaving to the pane.
    if (consumesPlainNavKeys(e.target) || isAnyOverlayOpen()) return;
    if (extendRowSelection(e.key === "ArrowDown" ? 1 : -1)) e.preventDefault();
    return;
  }
  // Home/End jump the cursor to the ends of what's on screen.
  if ((e.key === "Home" || e.key === "End") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (consumesPlainNavKeys(e.target) || isBlockingOverlayOpen()) return;
    const toEnd = e.key === "End";
    if (isClaudeOverlayOpen()) {
      if (scrollDetailPanel("edge", toEnd ? 1 : -1)) e.preventDefault();
      return;
    }
    if (isAnyDetailPanelOpen()) {
      if (scrollDetailPanel("edge", toEnd ? 1 : -1)) e.preventDefault();
      return;
    }
    if (jumpRowFocus(toEnd) || scrollMainContent("edge", toEnd ? 1 : -1)) e.preventDefault();
    return;
  }
  // PageUp/PageDown step the table's pagination where there is any, else
  // jump the cursor to the far end. Same two guards as the arrows.
  if ((e.key === "PageUp" || e.key === "PageDown") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (consumesPageKeys(e.target) || isBlockingOverlayOpen()) return;
    const delta = e.key === "PageDown" ? 1 : -1;
    if (isClaudeOverlayOpen()) {
      if (scrollDetailPanel("page", delta)) e.preventDefault();
      return;
    }
    if (isAnyDetailPanelOpen()) {
      if (scrollDetailPanel("page", delta)) e.preventDefault();
      return;
    }
    if (pageTableRows(delta) || scrollMainContent("page", delta)) e.preventDefault();
    return;
  }
  // Enter opens the cursor's row; Space selects it. Guarded one step wider
  // than the navigation keys, since a focused button or link already handles
  // both of these itself.
  // Enter on the Secret panel's key cursor reveals or hides that key. Ahead of
  // the row branch below, whose overlay guard would otherwise swallow it: the
  // panel is the overlay here, and the cursor is inside it.
  if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && state.secretDetail?.view === "keys") {
    if (consumesActivationKeys(e.target) || isNonPanelOverlayOpen()) return;
    if (toggleSecretKeyAtCursor()) e.preventDefault();
    return;
  }
  if ((e.key === "Enter" || e.key === " ") && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    if (consumesActivationKeys(e.target) || isAnyOverlayOpen()) return;
    if (e.key === "Enter" ? activateFocusedRow() : toggleFocusedRowSelection()) e.preventDefault();
    return;
  }
  if (!hasPrimaryModifier(e)) return;

  // Cmd+B shows or hides the cluster list, the same as the ‹ button — the
  // binding every editor and chat app uses for its sidebar, so it is the first
  // thing anyone tries.
  //
  // Not gated on isEditableTarget, for the same reason as Cmd+S below: Cmd+B
  // means bold in a rich text editor, and this app has none, so there is
  // nothing in a plain input for it to collide with. Overlays don't gate it
  // either — same reasoning as Cmd+R: collapsing the sidebar behind a panel is
  // harmless and is what was asked for.
  if (e.key === "b" || e.key === "B") {
    e.preventDefault();
    toggleSidebar();
    return;
  }

  // Cmd+D diagnoses what is in focus — an open detail panel's subject, or the
  // focused row. See `diagnoseFromKeyboard`.
  //
  // Gated on isNonPanelOverlayOpen so it cannot fire while the diagnosis it
  // just opened is on screen: `claudeDiagnose` is one of that predicate's
  // members, which makes a second press a no-op rather than a re-request.
  //
  // Not gated on isEditableTarget, for the same reason as Cmd+S below — there
  // is no competing meaning for it inside a plain text input, and this app has
  // no rich text editor where Cmd+D would mean something else.
  if (e.key === "d" || e.key === "D") {
    // Claimed before the overlay guard, not after. Unhandled it reaches the
    // WebView as "add bookmark" — meaningless here and not dismissible from
    // inside the app — and the guarded case is exactly the one that invites a
    // second press: the diagnosis panel is already on screen.
    e.preventDefault();
    if (isNonPanelOverlayOpen()) return;
    if (diagnoseFromKeyboard() === "signed-out") {
      showCopyToast("Sign in to Claude first — see the AI button in the top bar");
    }
    return;
  }

  // Cmd+X does what left-clicking the focused row's name does — see
  // `activateFocusedRowName` for why that is not simply Enter again.
  //
  // Unlike Cmd+B, Cmd+D and Cmd+S it IS gated on isEditableTarget, and left
  // unclaimed there rather than swallowed: Cmd+X is Cut, and in a filter box
  // Cut is what it has to stay. Outside an editable field Cut has nothing to
  // act on — a table cell cannot be cut from — so claiming it costs nothing.
  //
  // Gated on isAnyOverlayOpen, the same as Enter, so it cannot open a row
  // that is hidden behind a panel or a dialog.
  if (e.key === "x" || e.key === "X") {
    if (isEditableTarget(e.target) || isAnyOverlayOpen()) return;
    if (activateFocusedRowName()) e.preventDefault();
    return;
  }

  // Cmd+S opens the cluster switcher. Not gated on isEditableTarget: unlike
  // Cmd+Left's native cursor-movement conflict, Cmd+S has no competing meaning
  // inside a plain text input, so it should open the switcher no matter where
  // focus currently is. preventDefault matters more here than for most keys:
  // Ctrl+S is "save page" to a browser engine, and must not reach the WebView.
  if (e.key === "s" || e.key === "S") {
    e.preventDefault();
    openClusterPalette();
    return;
  }

  // Cmd+K opens the tab switcher, and closes it again. Not gated on
  // isEditableTarget, for the same reason as Cmd+S: no competing meaning in a
  // plain text input. Absent from Tauri's default macOS menu, so nothing
  // intercepts it before the page.
  if (e.key === "k" || e.key === "K") {
    e.preventDefault();
    if (state.tabPalette) closeTabPalette();
    else openTabPalette();
    return;
  }

  // Cmd+1 to Cmd+8 switch tab groups, in the bar's order. Not while anything
  // sits over the table: a panel, palette or dialog belongs to the view it
  // opened on, and switching the view under it would strand it.
  if (/^[1-9]$/.test(e.key) && Number(e.key) <= TAB_GROUPS.length) {
    e.preventDefault();
    if (!isAnyOverlayOpen()) selectTabGroup(TAB_GROUPS[Number(e.key) - 1].id);
    return;
  }

  // Cmd+F focuses an open detail panel's search box. Not gated on
  // isEditableTarget, for the same reason as Cmd+S above: there's no
  // competing meaning inside a text field, and re-pressing it to reselect
  // the current query is useful rather than surprising.
  //
  // It is gated on isNonPanelOverlayOpen, though: the palette and Claude's
  // views don't close a detail panel when they open, so both can be up at
  // once. Without this, Cmd+F would move focus into the panel's search box
  // *behind* the overlay — every subsequent keystroke would vanish into a
  // hidden input while the overlay looked focused. The guard runs after the
  // key is claimed, so that case does nothing rather than falling through to
  // the WebView.
  //
  // With no panel open at all it falls through to the table's own filter box,
  // so the key keeps one meaning — find in whatever is on screen — rather
  // than doing nothing on the tab where you most want it.
  if (e.key === "f" || e.key === "F") {
    // Claimed before the overlay guard, not after — this said "either way"
    // while returning first, so with an overlay up it reached the WebView
    // after all. That is the case the claim matters most in: the WebView's
    // own find has no business searching a document the app is rewriting
    // every 30 seconds, and the reader cannot dismiss it from here, so
    // surfacing it over an open overlay is the worst version of that.
    e.preventDefault();
    if (isNonPanelOverlayOpen()) return;
    if (focusDetailSearch()) return;
    // Several panel tabs carry no search box — Events, Graph and Revisions
    // among them — so `focusDetailSearch` failing does not mean the table is
    // reachable: an open panel on one of those still covers it completely.
    // Falling through there would put the caret in a filter the reader cannot
    // see and send every keystroke into it, which is the exact failure the
    // overlay guard above exists to prevent.
    if (!isAnyDetailPanelOpen()) focusTableFilter();
    return;
  }

  // Cmd+R refreshes the fleet, matching the "Refresh now" button.
  //
  // Always claimed, overlay or not: the alternative is the webview's own
  // reload, which throws away the entire session — selected clusters, every
  // cached tab, scroll positions, an open panel — to fetch the same data
  // this does in place. Refreshing behind an overlay is harmless, since it
  // re-fetches data rather than changing what's on screen.
  if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    manualRefresh();
    return;
  }

  // Cmd+A selects every matching row. Guarded on `isEditableTarget` rather
  // than the wider activation set: Cmd+A inside a text field is select-all-
  // text and must stay that way, but a focused button has no such meaning.
  if (e.key === "a" || e.key === "A") {
    if (isEditableTarget(e.target) || isAnyOverlayOpen()) return;
    if (selectAllRowsInTable()) e.preventDefault();
    return;
  }

  // Cmd+Left / Cmd+Right walk the view history, panels included: from a
  // panel reached by a link in another, Back returns to that panel on the
  // same view and scroll position; from a panel opened off a table, to the
  // table. With no history left, Back still closes an open panel.
  if (e.key === "ArrowLeft" && !isEditableTarget(e.target)) {
    if (!goBackView()) closeOpenDetailPanel();
    return;
  }
  if (e.key === "ArrowRight" && !isEditableTarget(e.target)) {
    goForwardView();
    return;
  }
  // "=" is the unshifted key that carries "+" on a US layout, and some layouts
  // report the numpad key as "Add" — accept all three so Cmd+Plus works
  // however the user's keyboard sends it. Same for Cmd+Minus ("_" when
  // shifted, "Subtract" on the numpad).
  if (e.key === "+" || e.key === "=" || e.key === "Add") {
    e.preventDefault();
    stepUiScale(1);
    return;
  }
  if (e.key === "-" || e.key === "_" || e.key === "Subtract") {
    e.preventDefault();
    stepUiScale(-1);
    return;
  }
  if (e.key === "0") {
    e.preventDefault();
    resetUiScale();
  }
});

let resizeFrame: number | null = null;
window.addEventListener("resize", () => {
  // A full render, not just a re-size: the window changing shape also changes
  // how many rows fit, and `settleAutoPageSize` runs as part of rendering.
  //
  // Coalesced to one render per frame, because that render rebuilds all of
  // #app's innerHTML: dragging a window edge fires resize far faster than the
  // display refreshes, so rendering per event would spend the drag rebuilding
  // DOM that is already stale before it paints. Dropping the extra events
  // costs nothing — the render reads live geometry rather than the event, so
  // the one that survives sees the size the window ended the frame at.
  if (resizeFrame !== null) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = null;
    render();
  });
});

init();
