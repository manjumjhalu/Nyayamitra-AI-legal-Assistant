import mongoose, { Schema, type InferSchemaType, Types } from "mongoose";

const { ObjectId } = Schema.Types;
const opts = { timestamps: true } as const;

export const ROLES = ["advocate", "judge", "researcher", "admin"] as const;
export type Role = (typeof ROLES)[number];

/* ---------------- organizations ---------------- */
const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 200 },
    kind: { type: String, enum: ["law_firm", "chamber", "court", "institution", "individual"], default: "individual" },
    retentionDays: { type: Number, default: 0 },
  },
  opts,
);

/* ---------------- users ---------------- */
const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 200 },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, enum: ROLES, required: true, default: "advocate" },
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    barCouncilId: { type: String, trim: true, maxlength: 60 },
    court: { type: String, trim: true, maxlength: 200 },
    phone: { type: String, trim: true, maxlength: 20 },
    preferredLanguage: { type: String, enum: ["en", "kn"], default: "en" },
    status: { type: String, enum: ["active", "pending", "disabled"], default: "active" },
    refreshTokenHashes: { type: [String], default: [], select: false },
    lastLoginAt: Date,
    preferences: { reducedMotion: { type: Boolean, default: false }, lowPower3d: { type: Boolean, default: false } },
  },
  opts,
);

/* ---------------- cases ---------------- */
const caseSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    members: [{ type: ObjectId, ref: "User" }],
    title: { type: String, required: true, trim: true, maxlength: 300 },
    caseNumber: { type: String, trim: true, maxlength: 120 },
    court: { type: String, trim: true, maxlength: 200 },
    caseType: { type: String, enum: ["criminal", "civil", "writ", "bail", "family", "commercial", "other"], default: "criminal" },
    stage: { type: String, enum: ["pre_filing", "filed", "investigation", "trial", "arguments", "reserved", "disposed", "appeal"], default: "filed" },
    status: { type: String, enum: ["active", "closed", "archived"], default: "active", index: true },
    client: { type: String, trim: true, maxlength: 200 },
    opposingParty: { type: String, trim: true, maxlength: 200 },
    firNumber: { type: String, trim: true, maxlength: 60 },
    policeStation: { type: String, trim: true, maxlength: 120 },
    sections: [{ type: String, maxlength: 40 }],
    nextHearing: Date,
    outcome: { type: String, enum: ["pending", "allowed", "dismissed", "partly_allowed", "acquitted", "convicted", "settled", "withdrawn", "bail_granted", "bail_rejected"], default: "pending" },
    notes: { type: String, maxlength: 20000 },
  },
  opts,
);

/* ---------------- documents ---------------- */
const processingLogSchema = new Schema({ stage: String, status: String, ms: Number, detail: String, at: Date }, { _id: false });
const documentSchema = new Schema(
  {
    repo: { type: String, enum: ["public", "private"], required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", index: true }, // null for public
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", index: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    originalName: { type: String, required: true, maxlength: 300 },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true, index: true },
    storagePath: { type: String, required: true, select: false },
    encrypted: { type: Boolean, default: true },
    version: { type: Number, default: 1 },
    previousVersionId: { type: ObjectId, ref: "Document" },
    source: { type: String, default: "upload", maxlength: 300 }, // provenance: upload | sci.gov.in URL | dataset name …
    sourceUrl: { type: String, maxlength: 1000 },
    court: { type: String, maxlength: 200 },
    year: Number,
    language: String,
    docType: { type: String, index: true },
    classification: Schema.Types.Mixed,
    decisionDate: Date,          // judgment / order date (from the source, e.g. Indian Kanoon publishdate)
    caseNumber: { type: String, maxlength: 300 }, // official case number from the source
    citation: { type: String, maxlength: 300 },   // reporter citation, only when the source provides one
    suggestedMeta: Schema.Types.Mixed, // {court, year, title} each {value, basis}; pre-fills for admin approval
    license: { type: String, maxlength: 300 }, // usage terms for public-repository material
    status: { type: String, enum: ["uploaded", "queued", "processing", "processed", "failed"], default: "uploaded", index: true },
    approval: { type: String, enum: ["not_required", "pending", "approved", "rejected"], default: "not_required", index: true },
    approvedBy: { type: ObjectId, ref: "User" },
    approvedAt: Date,
    rejectionReason: String,
    maskNames: { type: Boolean, default: false },
    ocrLang: { type: String, enum: ["auto", "en", "kn"], default: "auto" },
    forceOcr: { type: Boolean, default: false },
    pageCount: Number,
    ocrPages: Number,
    pages: [Schema.Types.Mixed],
    extractedText: { type: String, select: false },
    maskedText: { type: String, select: false },
    pageTexts: { type: [Schema.Types.Mixed], select: false },
    pii: Schema.Types.Mixed,
    sections: [Schema.Types.Mixed],
    caseNumbers: [String],
    entitySummary: Schema.Types.Mixed,
    nerEngine: String,
    vectorCount: Number,
    analyses: { type: Schema.Types.Mixed, default: {} }, // kind -> analysis result
    timeline: [Schema.Types.Mixed],
    processingLogs: [processingLogSchema],
    processingError: String,
    attempts: { type: Number, default: 0 },
    aiJobId: String,
    deletedAt: Date,
  },
  opts,
);
documentSchema.index({ orgId: 1, sha256: 1 });

/* ---------------- conversations & messages ---------------- */
const conversationSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    userId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case" },
    documentIds: [{ type: ObjectId, ref: "Document" }],
    mode: { type: String, enum: ["document", "case", "research"], default: "research" },
    includePublic: { type: Boolean, default: true },
    title: { type: String, default: "New conversation", maxlength: 200 },
  },
  opts,
);
const messageSchema = new Schema(
  {
    conversationId: { type: ObjectId, ref: "Conversation", required: true, index: true },
    role: { type: String, enum: ["user", "assistant"], required: true },
    content: { type: String, required: true, maxlength: 50000 },
    sources: [Schema.Types.Mixed],
    verification: Schema.Types.Mixed,
    diagnostics: Schema.Types.Mixed,
    llm: Schema.Types.Mixed,
    feedback: { type: String, enum: ["up", "down", null], default: null },
  },
  opts,
);

/* ---------------- research entities ---------------- */
const judgmentSchema = new Schema(
  {
    documentId: { type: ObjectId, ref: "Document", required: true, unique: true },
    title: String,
    court: String,
    caseNumber: String,
    decisionDate: Date,
    year: Number,
    bench: [String],
    parties: Schema.Types.Mixed,
    outcome: String,
    statutes: [String],
    summary: String,
  },
  opts,
);
const citationSchema = new Schema(
  {
    documentId: { type: ObjectId, ref: "Document", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization" },
    repo: String,
    citation: { type: String, required: true, index: true },
    reporter: String,
    caseName: String,
    count: Number,
    linkedDocumentId: { type: ObjectId, ref: "Document" }, // resolved to a judgment in the public repository
  },
  opts,
);
const legalEntitySchema = new Schema(
  {
    documentId: { type: ObjectId, ref: "Document", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization" },
    repo: String,
    label: { type: String, required: true, index: true },
    text: { type: String, required: true },
    count: Number,
  },
  opts,
);

/* ---------------- models / training ---------------- */
const modelVersionSchema = new Schema(
  {
    name: { type: String, required: true },
    kind: { type: String, enum: ["llm", "embedding", "ner", "reranker", "classifier", "lora_adapter"], required: true },
    baseModel: String,
    version: String,
    path: String,
    metrics: Schema.Types.Mixed,
    active: { type: Boolean, default: false },
    notes: String,
  },
  opts,
);
const trainingJobSchema = new Schema(
  {
    name: String,
    baseModel: String,
    method: { type: String, enum: ["lora", "qlora"] },
    dataset: String,
    config: Schema.Types.Mixed,
    status: { type: String, enum: ["planned", "running", "completed", "failed", "cancelled"], default: "planned" },
    metrics: Schema.Types.Mixed,
    outputPath: String,
    startedAt: Date,
    finishedAt: Date,
    createdBy: { type: ObjectId, ref: "User" },
  },
  opts,
);

/* ---------------- audit ---------------- */
const auditSchema = new Schema(
  {
    at: { type: Date, default: () => new Date(), index: true },
    userId: { type: ObjectId, ref: "User", index: true },
    orgId: { type: ObjectId, ref: "Organization", index: true },
    role: String,
    action: { type: String, required: true, index: true },
    resourceType: String,
    resourceId: String,
    status: { type: String, enum: ["success", "denied", "error"], default: "success" },
    ip: String,
    meta: Schema.Types.Mixed,
    ai: { model: String, promptTokens: Number, completionTokens: Number, latencyMs: Number },
  },
  { timestamps: false },
);

const evaluationSchema = new Schema(
  {
    mode: { type: String, enum: ["retrieval", "rag"], required: true },
    dataset: String,
    documentId: { type: ObjectId, ref: "Document" },
    documentTitle: String,
    summary: Schema.Types.Mixed,
    rows: [Schema.Types.Mixed],
    config: Schema.Types.Mixed,
    createdBy: { type: ObjectId, ref: "User" },
  },
  opts,
);

const evalDatasetSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, match: /^[a-z0-9_]{3,60}$/ },
    description: { type: String, maxlength: 1000 },
    documentId: { type: ObjectId, ref: "Document", required: true },
    items: [{ _id: false, q: { type: String, required: true, maxlength: 1000 }, pages: [Number], answerable: { type: Boolean, default: true } }],
    createdBy: { type: ObjectId, ref: "User" },
  },
  opts,
);

/* Indian Kanoon API: response cache (avoids paying twice) and per-day paid-call ledger */
const ikCacheSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    endpoint: String,
    body: Schema.Types.Mixed,
    expiresAt: { type: Date, index: { expireAfterSeconds: 0 } },
  },
  opts,
);
const ikUsageSchema = new Schema(
  {
    day: { type: String, required: true, unique: true }, // YYYY-MM-DD (local)
    calls: { type: Number, default: 0 },
    costInr: { type: Number, default: 0 },
    byEndpoint: { type: Schema.Types.Mixed, default: {} },
  },
  opts,
);

/* Last real-inference health probe per component (persisted so history survives AI-service restarts) */
const modelHealthSchema = new Schema(
  {
    component: { type: String, required: true, unique: true },
    ok: Boolean,
    model: String,
    device: String,
    latencyMs: Number,
    detail: String,
    error: String,
    checkedAt: Date,
    lastSuccessAt: Date,
  },
  opts,
);

/* Saved Indian Kanoon references (bookmarks; metadata only, no judgment text) */
const savedRefSchema = new Schema(
  {
    userId: { type: ObjectId, ref: "User", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", required: true },
    tid: { type: String, required: true },
    title: { type: String, maxlength: 400 },
    court: String,
    date: String,
    url: String,
    note: { type: String, maxlength: 1000 },
  },
  opts,
);
savedRefSchema.index({ userId: 1, tid: 1 }, { unique: true });

const bridgeOverrideSchema = new Schema(
  {
    old: String,
    new: String,
    subject: String,
    verified: { type: Boolean, default: true },
    verifiedBy: { type: ObjectId, ref: "User" },
    note: String,
  },
  opts,
);

export const Organization = mongoose.model("Organization", organizationSchema, "organizations");
export const User = mongoose.model("User", userSchema, "users");
export const Case = mongoose.model("Case", caseSchema, "cases");
export const Doc = mongoose.model("Document", documentSchema, "documents");
export const Conversation = mongoose.model("Conversation", conversationSchema, "conversations");
export const Message = mongoose.model("Message", messageSchema, "messages");
export const Judgment = mongoose.model("Judgment", judgmentSchema, "judgments");
export const Citation = mongoose.model("Citation", citationSchema, "citations");
export const LegalEntity = mongoose.model("LegalEntity", legalEntitySchema, "legal_entities");
export const ModelVersion = mongoose.model("ModelVersion", modelVersionSchema, "model_versions");
export const TrainingJob = mongoose.model("TrainingJob", trainingJobSchema, "training_jobs");
export const AuditLog = mongoose.model("AuditLog", auditSchema, "audit_logs");
export const Evaluation = mongoose.model("Evaluation", evaluationSchema, "evaluations");
export const EvalDataset = mongoose.model("EvalDataset", evalDatasetSchema, "eval_datasets");
export const IkCache = mongoose.model("IkCache", ikCacheSchema, "ik_cache");
export const ModelHealth = mongoose.model("ModelHealth", modelHealthSchema, "model_health");
export const SavedRef = mongoose.model("SavedRef", savedRefSchema, "saved_references");
export const IkUsage = mongoose.model("IkUsage", ikUsageSchema, "ik_usage");
export const BridgeOverride = mongoose.model("BridgeOverride", bridgeOverrideSchema, "bridge_overrides");

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const isValidId = (id: unknown): id is string => typeof id === "string" && Types.ObjectId.isValid(id);

export { Types };
