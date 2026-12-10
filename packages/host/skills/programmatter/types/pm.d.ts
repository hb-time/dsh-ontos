/**
 * ProgramMatter v2.0 Core Type Definitions
 * Matches schemas/handle.schema.json, schemas/envelope.schema.json, and schemas/manifest.schema.json.
 */

export type PmUri = `pm://${string}`;
export type Hlc = `${number}.${number}@${string}`;
export type Duration = `${number}${'ms' | 's' | 'm' | 'h' | 'd'}`;

export type RiskLevel = 'R0' | 'R1' | 'R2' | 'R3' | 'R4';
export type Quality = 'good' | 'uncertain' | 'stale' | 'bad' | 'unknown';
export type BindingMode = 'real' | 'sim' | 'shadow' | 'replay';
export type ReconcileMode = 'direct' | 'async' | 'observe';
export type TaintLevel = 'trusted' | 'external' | 'user';
export type MaturityLevel = 'L0' | 'L1' | 'L2' | 'L3' | 'L4' | 'L5';
export type SnapshotView = 'brief' | 'spec' | 'status' | 'full';

export type BaseLifecycle =
  | 'discovered'
  | 'provisioning'
  | 'initializing'
  | 'ready'
  | 'busy'
  | 'maintenance'
  | 'offline'
  | 'fault'
  | 'safe'
  | 'retired';

export type LifecycleState = BaseLifecycle | `${BaseLifecycle}.${string}`;

export type ResultCode =
  | 'OK'
  | 'ACCEPTED'
  | 'NOT_FOUND_OK'
  | 'INVALID_ARGUMENT'
  | 'OUT_OF_RANGE'
  | 'NOT_FOUND'
  | 'NOT_SUPPORTED'
  | 'CONFLICT'
  | 'PRECONDITION_FAILED'
  | 'LEASE_HELD'
  | 'PREEMPTED'
  | 'INTERLOCKED'
  | 'SAFETY_TRIPPED'
  | 'APPROVAL_REQUIRED'
  | 'PERMISSION_DENIED'
  | 'UNAUTHENTICATED'
  | 'BUDGET_EXCEEDED'
  | 'RATE_LIMITED'
  | 'UNAVAILABLE'
  | 'DEADLINE_EXCEEDED'
  | 'CANCELLED'
  | 'DEVICE_FAULT'
  | 'PARTIAL'
  | 'RESYNC_REQUIRED'
  | 'INTERNAL';

export interface Quantity {
  value: number;
  unit: string;
}

export interface Condition {
  type: string;
  state: 'true' | 'false' | 'unknown';
  reason?: string;
  message?: string;
  since: Hlc;
}

export interface LeaseRef {
  id: string;
  holder: string;
  expiresAt: Hlc;
}

export interface MatterMeta {
  version: number;
  generation: number;
  observedGeneration: number;
  lifecycle: LifecycleState;
  quality: Quality;
  observedAt?: Hlc;
  createdAt: Hlc;
  updatedAt: Hlc;
  source: string;
  binding: BindingMode;
  owner?: string;
  lease?: LeaseRef;
  taint?: TaintLevel;
  ephemeral?: boolean;
  conditions?: Condition[];
}

export interface Matter<
  TSpec extends Record<string, unknown> = Record<string, unknown>,
  TStatus extends Record<string, unknown> = Record<string, unknown>
> {
  uri: PmUri;
  kind: string;
  id: string;
  label: string;
  tags: string[];
  traits: string[];
  spec: TSpec;
  status: TStatus;
  meta: MatterMeta;
}

export interface Relation {
  role: string;
  uri: PmUri;
  kind?: string;
  label?: string;
  attrs?: Record<string, unknown>;
}

export interface Actor {
  type: 'human' | 'ai' | 'automation' | 'device' | 'system';
  id: string;
  delegatedBy?: string;
}

export interface CallContext {
  requestId: string;
  traceId: string;
  parentSpanId?: string;
  actor: Actor;
  session: string;
  idempotencyKey?: string;
  ifVersion?: number;
  deadline?: string;
  dryRun?: boolean;
  lease?: string;
  approval?: string;
  reason?: string;
  budget?: {
    maxOps?: number;
    maxRisk?: RiskLevel;
  };
}

export interface Result<T = unknown> {
  ok: boolean;
  code: ResultCode;
  message?: string;
  data?: T;
  uri?: PmUri;
  version?: number;
  job?: PmUri;
  retryable?: boolean;
  retryAfter?: Duration;
  hint?: string;
  details?: unknown;
  warnings?: string[];
  trace?: {
    traceId: string;
    spanId: string;
    durationMs: number;
  };
}

export type MatterEventType =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'lifecycle_changed'
  | 'quality_changed'
  | 'reconciled'
  | 'action_started'
  | 'action_finished'
  | 'alert'
  | 'lease_changed'
  | 'safety';

export interface MatterEvent {
  seq: number;
  type: MatterEventType;
  uri: PmUri;
  kind: string;
  diff?: Record<string, { from: unknown; to: unknown }>;
  version: number;
  at: Hlc;
  actor?: string;
  requestId?: string;
  traceId?: string;
  source: string;
}

export interface EventSelector {
  uri?: PmUri;
  uriPrefix?: string;
  kind?: string;
  trait?: string;
  types?: MatterEventType[];
  since?: number;
}

export interface ReconcileOutcome {
  converged: boolean;
  observedGeneration?: number;
  retryAfter?: Duration;
  reason?: string;
}

export interface StreamRequest {
  channel: string;
  rate?: string;
  format?: string;
  window?: Duration;
}

export interface StreamHandle {
  stream: `stream://${string}`;
  format: string;
  rate?: string;
  schema?: Record<string, unknown>;
}

export interface ProviderCtx<TDriver = unknown> {
  hub: HubApi;
  driver: TDriver;
  config: Record<string, unknown>;
  secrets: { get(ref: `secret://${string}`): Promise<string> };
  signal: AbortSignal;
}

export interface KindProviderV2<
  TSpec extends Record<string, unknown> = Record<string, unknown>,
  TStatus extends Record<string, unknown> = Record<string, unknown>,
  TDriver = unknown
> {
  kind: string;
  start?(ctx: ProviderCtx<TDriver>): Promise<void>;
  stop?(): Promise<void>;
  resync?(): Promise<void>;
  create?(spec: Partial<TSpec>, ctx: ProviderCtx<TDriver>): Promise<Result>;
  update?(handle: Matter<TSpec, TStatus>, specPatch: Partial<TSpec>, ctx: ProviderCtx<TDriver>): Promise<Result>;
  remove?(handle: Matter<TSpec, TStatus>, ctx: ProviderCtx<TDriver>): Promise<Result>;
  invoke?(
    handle: Matter<TSpec, TStatus>,
    action: string,
    args: Record<string, unknown>,
    ctx: ProviderCtx<TDriver>
  ): Promise<Result | undefined>;
  reconcile?(handle: Matter<TSpec, TStatus>, ctx: ProviderCtx<TDriver>): Promise<ReconcileOutcome>;
  relations?(handle: Matter<TSpec, TStatus>, hub: HubApi): Relation[];
  toSafeState?(handle: Matter<TSpec, TStatus>, reason: string, ctx: ProviderCtx<TDriver>): Promise<Result>;
  openStream?(handle: Matter<TSpec, TStatus>, req: StreamRequest, ctx: ProviderCtx<TDriver>): Promise<StreamHandle>;
}

export interface BatchOp {
  verb: 'create' | 'update' | 'delete' | 'invoke';
  uri?: PmUri;
  kind?: string;
  spec?: Record<string, unknown>;
  action?: string;
  args?: Record<string, unknown>;
}

export interface HubApi {
  get(uri: PmUri, opts?: { view?: SnapshotView; at?: Hlc }, ctx?: Partial<CallContext>): Promise<Result<Matter>>;
  list(
    opts?: { kind?: string; trait?: string; uriPrefix?: string; view?: SnapshotView; limit?: number; cursor?: string },
    ctx?: Partial<CallContext>
  ): Promise<Result<{ items: Matter[]; nextCursor?: string }>>;
  query(
    opts: { where?: Record<string, unknown>; search?: string; sort?: string; limit?: number; cursor?: string },
    ctx?: Partial<CallContext>
  ): Promise<Result<{ items: Matter[]; nextCursor?: string }>>;
  describe(target: PmUri | string, ctx?: Partial<CallContext>): Promise<Result<Record<string, unknown>>>;
  relations(uri: PmUri, opts?: { roles?: string[]; depth?: number }, ctx?: Partial<CallContext>): Promise<Result<Relation[]>>;
  create(kind: string, spec: Record<string, unknown>, ctx?: Partial<CallContext>): Promise<Result>;
  update(uri: PmUri, specPatch: Record<string, unknown>, ctx?: Partial<CallContext>): Promise<Result>;
  delete(uri: PmUri, ctx?: Partial<CallContext>): Promise<Result>;
  invoke(uri: PmUri, action: string, args?: Record<string, unknown>, ctx?: Partial<CallContext>): Promise<Result>;
  batch(
    ops: BatchOp[],
    opts?: { mode?: 'stop-on-error' | 'best-effort' | 'saga' | 'atomic' },
    ctx?: Partial<CallContext>
  ): Promise<Result>;
  watch(uri: PmUri, on: boolean, ctx?: Partial<CallContext>): Promise<Result>;
  subscribe(selector: EventSelector, listener: (evt: MatterEvent) => void): () => void;
  upsert(
    desc: Pick<Matter, 'uri' | 'kind' | 'id' | 'label'> & Partial<Pick<Matter, 'tags' | 'traits' | 'spec' | 'status' | 'meta'>>,
    opts?: { source?: string; silent?: boolean }
  ): Matter;
  removeHandle(uri: PmUri, opts?: { source?: string; silent?: boolean }): boolean;
  registerPack(
    manifest: Record<string, unknown>,
    opts: {
      providers: Record<string, KindProviderV2>;
      drivers?: Partial<Record<BindingMode, unknown>>;
      binding?: BindingMode;
      config?: Record<string, unknown>;
    }
  ): Promise<Result>;
}
