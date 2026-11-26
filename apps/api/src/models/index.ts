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
    cnr: { type: String, trim: true, maxlength: 16 },              // eCourts Case Number Record, when known
    priority: { type: String, enum: ["normal", "high", "urgent"], default: "normal" },
    judges: [{ type: ObjectId, ref: "User", index: true }],         // denormalised from active judge_assignments (sync filter)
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
    retrievedAt: Date,           // when the material was fetched from its external source (provenance)
    court: { type: String, maxlength: 200 },
    year: Number,
    language: String,
    docType: { type: String, index: true },
    restrictedCategory: { type: String, enum: ["fir", "police_investigation", "charge_sheet", "witness_statement", "crime_scene_photo", "forensic_report"], index: true },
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
    // ingest = extracted during document processing (existing); verification = Citation & Precedent engine
    engine: { type: String, enum: ["ingest", "verification"], default: "ingest", index: true },
    citation: { type: String, index: true, required: function (this: { engine?: string }) { return this.engine !== "verification"; } },
    reporter: String,
    caseName: String,
    count: Number,
    linkedDocumentId: { type: ObjectId, ref: "Document" }, // resolved to a judgment in the public repository
    // ---- verification engine fields
    caseId: { type: ObjectId, ref: "Case", index: true },
    createdBy: { type: ObjectId, ref: "User" },
    year: Number,
    court: String,
    courtBasis: String,
    occurrences: [Schema.Types.Mixed], // [{page, sentence, treatment, basis, explicit}]
    treatment: Schema.Types.Mixed,     // strongest treatment found in the citing text, with its sentence
    verification: {
      status: { type: String, enum: ["UNVERIFIED", "VERIFIED", "PARTIALLY_VERIFIED", "NOT_FOUND", "CONFLICTING_SOURCES", "MANUAL_REVIEW_REQUIRED"], default: "UNVERIFIED" },
      checkedAt: Date,
      checkedBy: { type: ObjectId, ref: "User" },
      source: String,      // indian_kanoon | local_public_repository | manual
      sourceUrl: String,
      matchedTitle: String,
      matchedCourt: String,
      matchedDate: String,
      ikTid: String,
      scores: Schema.Types.Mixed,
      supportingPassage: String,
      reasons: [String],
      limitations: [String],
      manualNote: String,
    },
  },
  opts,
);
citationSchema.index({ documentId: 1, engine: 1 });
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

/* ================= Case Timeline & Hearing Management ================= */
export const EVENT_TYPES = ["filing", "fir", "incident", "investigation", "arrest", "charge_sheet", "hearing", "interim_order", "judgment", "deadline", "other"] as const;
const caseEventSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    createdBy: { type: ObjectId, ref: "User", required: true },
    date: { type: Date, required: true },
    dateText: { type: String, maxlength: 80 },  // literal date string from the source document
    type: { type: String, enum: EVENT_TYPES, required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, maxlength: 4000 },
    origin: { type: String, enum: ["manual", "ai"], required: true },
    status: { type: String, enum: ["proposed", "verified", "rejected"], required: true, index: true },
    source: { documentId: { type: ObjectId, ref: "Document" }, documentTitle: String, page: Number, excerpt: { type: String, maxlength: 1000 } },
    ai: { confidence: String, method: String, reasons: [String], candidateId: String, needsVerification: Boolean },
    verifiedBy: { type: ObjectId, ref: "User" },
    verifiedAt: Date,
  },
  opts,
);
caseEventSchema.index({ caseId: 1, status: 1, date: 1 });

const hearingSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    createdBy: { type: ObjectId, ref: "User", required: true },
    court: { type: String, required: true, trim: true, maxlength: 200 },
    courtHall: { type: String, trim: true, maxlength: 60 },
    judge: { type: String, trim: true, maxlength: 200 },
    caseNumber: { type: String, trim: true, maxlength: 120 },
    scheduledAt: { type: Date, required: true },
    purpose: { type: String, required: true, trim: true, maxlength: 300 },
    status: { type: String, enum: ["scheduled", "held", "adjourned", "cancelled"], default: "scheduled", index: true },
    outcome: { type: String, maxlength: 4000 },
    nextHearingId: { type: ObjectId, ref: "Hearing" },
    previousHearingId: { type: ObjectId, ref: "Hearing" },
    notes: { type: String, maxlength: 4000 },
  },
  opts,
);
hearingSchema.index({ orgId: 1, scheduledAt: 1 });
hearingSchema.index({ caseId: 1, scheduledAt: -1 });

const reminderSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    userId: { type: ObjectId, ref: "User", required: true, index: true },
    kind: { type: String, enum: ["hearing", "deadline", "filing", "custom"], required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    notes: { type: String, maxlength: 2000 },
    dueAt: { type: Date, required: true },
    remindAt: { type: Date, required: true },
    hearingId: { type: ObjectId, ref: "Hearing" },
    status: { type: String, enum: ["open", "done", "dismissed"], default: "open", index: true },
    completedAt: Date,
  },
  opts,
);
reminderSchema.index({ userId: 1, status: 1, remindAt: 1 });

/* ================= Document Comparison ================= */
const documentComparisonSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    createdBy: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", index: true },
    title: { type: String, trim: true, maxlength: 300 },
    documents: [{ _id: false, documentId: { type: ObjectId, ref: "Document", required: true }, title: String, docType: String, pageCount: Number, sha256: String }],
    options: { useNer: Boolean, useLlm: Boolean },
    status: { type: String, enum: ["queued", "processing", "done", "failed"], default: "queued", index: true },
    error: String,
    stats: Schema.Types.Mixed,
    resultId: { type: ObjectId, ref: "ComparisonResult" },
    observations: [{ userId: { type: ObjectId, ref: "User" }, userName: String, text: { type: String, maxlength: 4000 }, ref: String, at: Date }],
    startedAt: Date,
    finishedAt: Date,
  },
  opts,
);
const comparisonResultSchema = new Schema(
  {
    comparisonId: { type: ObjectId, ref: "DocumentComparison", required: true, unique: true },
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    result: Schema.Types.Mixed,
  },
  opts,
);

/* ================= Citation & Precedent Verification ================= */
const precedentRelationshipSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", index: true },
    sourceDocumentId: { type: ObjectId, ref: "Document", index: true }, // uploaded judgment (when the citing side is ours)
    citationId: { type: ObjectId, ref: "Citation", index: true },
    from: { title: String, court: String, date: String, citation: String, ikTid: String, url: String, documentId: { type: ObjectId, ref: "Document" } },
    to: { title: String, court: String, date: String, citation: String, ikTid: String, url: String, documentId: { type: ObjectId, ref: "Document" } },
    relation: { type: String, enum: ["cites", "cited_by", "similar"], required: true },
    treatment: { type: String, enum: ["followed", "distinguished", "referred", "overruled", "reversed", "modified", "cited_by_counsel", "unknown"], default: "unknown" },
    treatmentBasis: String,
    evidenceSentence: { type: String, maxlength: 1500 },
    source: { type: String, enum: ["uploaded_judgment_text", "indian_kanoon_citelist", "indian_kanoon_citedbylist", "semantic_similarity"], required: true },
    verified: { type: Boolean, default: false },
    needsReview: Boolean,
  },
  opts,
);
precedentRelationshipSchema.index({ orgId: 1, "from.ikTid": 1, "to.ikTid": 1, relation: 1 });

const citationVerificationLogSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    citationId: { type: ObjectId, ref: "Citation", required: true, index: true },
    userId: { type: ObjectId, ref: "User", required: true },
    at: { type: Date, default: () => new Date(), index: true },
    query: String,
    sourcesChecked: [String],
    candidates: [Schema.Types.Mixed],
    result: String,
    scores: Schema.Types.Mixed,
    costInr: Number,
    error: String,
  },
  { timestamps: false },
);

/* ================= Evidence Management ================= */
export const EVIDENCE_CATEGORIES = ["documentary", "digital", "photographic", "audio", "video", "supporting"] as const;
const evidenceSchema = new Schema(
  {
    evidenceId: { type: String, required: true, unique: true }, // human-readable, e.g. EV-2026-000012
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    uploadedBy: { type: ObjectId, ref: "User", required: true },
    custodianId: { type: ObjectId, ref: "User", required: true },
    category: { type: String, enum: EVIDENCE_CATEGORIES, required: true, index: true },
    restrictedCategory: { type: String, enum: ["fir", "police_investigation", "charge_sheet", "witness_statement", "crime_scene_photo", "forensic_report"], index: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    description: { type: String, maxlength: 4000 },
    sourceInfo: { type: String, maxlength: 1000 },  // where/how obtained (as stated by the uploader)
    originalName: { type: String, required: true, maxlength: 300 },
    mimeType: { type: String, required: true },
    format: String,
    sizeBytes: { type: Number, required: true },
    sha256: { type: String, required: true, index: true }, // of the ORIGINAL (version 1); never changes
    currentVersion: { type: Number, default: 1 },
    tags: [{ type: String, maxlength: 40 }],
    status: { type: String, enum: ["queued", "processing", "analyzed", "failed", "stored"], default: "queued", index: true },
    analysisOptions: { describe: Boolean, transcribe: Boolean, analyzeFrames: Boolean, ocrLang: String },
    analysis: Schema.Types.Mixed,
    extractedText: { type: String, select: false },
    processingError: String,
    attempts: { type: Number, default: 0 },
    links: [new Schema({ type: { type: String, enum: ["fir", "charge_sheet", "statement", "judgment", "document"], required: true },
      documentId: { type: ObjectId, ref: "Document", required: true }, note: { type: String, maxlength: 500 }, linkedBy: { type: ObjectId, ref: "User" }, at: Date })],
    lastIntegrityCheck: { at: Date, ok: Boolean, by: { type: ObjectId, ref: "User" } },
  },
  opts,
);
evidenceSchema.index({ orgId: 1, caseId: 1, createdAt: -1 });

const evidenceVersionSchema = new Schema(
  {
    evidenceRef: { type: ObjectId, ref: "Evidence", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", required: true },
    version: { type: Number, required: true },
    sha256: { type: String, required: true },
    sizeBytes: Number,
    mimeType: String,
    originalName: String,
    storagePath: { type: String, required: true, select: false },
    uploadedBy: { type: ObjectId, ref: "User", required: true },
    reason: { type: String, maxlength: 1000 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
evidenceVersionSchema.index({ evidenceRef: 1, version: 1 }, { unique: true });

const evidenceAccessLogSchema = new Schema(
  {
    evidenceRef: { type: ObjectId, ref: "Evidence", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", required: true },
    userId: { type: ObjectId, ref: "User", required: true },
    action: { type: String, required: true },
    version: Number,
    ip: String,
    at: { type: Date, default: () => new Date(), index: true },
    meta: Schema.Types.Mixed,
  },
  { timestamps: false },
);

/** Append-only, hash-chained custody record. Each entry stores the SHA-256 of the previous entry, so any
 *  edit or deletion breaks the chain and is detected by verification. Update/delete operations are blocked. */
const custodySchema = new Schema(
  {
    evidenceRef: { type: ObjectId, ref: "Evidence", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", required: true },
    seq: { type: Number, required: true },
    action: { type: String, enum: ["uploaded", "accessed", "downloaded", "transferred", "integrity_verified", "version_added", "analyzed", "metadata_updated", "linked"], required: true },
    actorId: { type: ObjectId, ref: "User", required: true },
    actorName: String,
    fromCustodianId: { type: ObjectId, ref: "User" },
    toCustodianId: { type: ObjectId, ref: "User" },
    at: { type: Date, required: true },
    details: Schema.Types.Mixed,
    integrity: { ok: Boolean, expected: String, actual: String, version: Number },
    prevHash: { type: String, required: true },
    hash: { type: String, required: true },
  },
  { timestamps: false },
);
custodySchema.index({ evidenceRef: 1, seq: 1 }, { unique: true });
for (const op of ["updateOne", "updateMany", "findOneAndUpdate", "replaceOne", "deleteOne", "deleteMany", "findOneAndDelete", "findOneAndReplace"] as const) {
  custodySchema.pre(op, function () {
    throw new Error("chain_of_custody is append-only");
  });
}
custodySchema.pre("save", function () {
  if (!this.isNew) throw new Error("chain_of_custody is append-only");
});

/* ================= Judge Workspace ================= */
export const RESTRICTED_CATEGORIES = ["fir", "police_investigation", "charge_sheet", "witness_statement", "crime_scene_photo", "forensic_report"] as const;
export type RestrictedCategory = (typeof RESTRICTED_CATEGORIES)[number];

/** Court authorisation of a judge for a case. Case.judges mirrors the active assignments. */
const judgeAssignmentSchema = new Schema(
  {
    judgeId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    caseOrgId: { type: ObjectId, ref: "Organization", required: true },
    assignedBy: { type: ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["presiding", "bench_member"], default: "presiding" },
    court: { type: String, trim: true, maxlength: 200 },
    authorizationRef: { type: String, trim: true, maxlength: 300 }, // e.g. roster / allocation order reference
    authorizedCategories: [{ type: String, enum: RESTRICTED_CATEGORIES }],
    priority: { type: String, enum: ["normal", "high", "urgent"], default: "normal" },
    status: { type: String, enum: ["active", "revoked"], default: "active", index: true },
    validUntil: Date,
    revokedAt: Date,
    revokedBy: { type: ObjectId, ref: "User" },
    revokeReason: String,
  },
  opts,
);
judgeAssignmentSchema.index({ judgeId: 1, caseId: 1, status: 1 });

/** Private to the judge who created them: never returned to any other user, including administrators. */
const annotationSchema = new Schema(
  {
    judgeId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true },
    documentId: { type: ObjectId, ref: "Document", required: true, index: true },
    kind: { type: String, enum: ["highlight", "note", "bookmark"], required: true },
    page: { type: Number, required: true, min: 1 },
    quote: { type: String, maxlength: 2000 },
    note: { type: String, maxlength: 4000 },
    color: { type: String, enum: ["gold", "sage", "rose", "violet"], default: "gold" },
  },
  opts,
);
annotationSchema.index({ judgeId: 1, documentId: 1, page: 1 });

const judicialNoteSchema = new Schema(
  {
    judgeId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", index: true },
    hearingId: { type: ObjectId, ref: "Hearing" },
    kind: { type: String, enum: ["note", "observation", "draft_argument", "bookmark", "hearing_note"], default: "note" },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    body: { type: String, maxlength: 50000, default: "" },
    tags: [{ type: String, maxlength: 40 }],
    link: { url: { type: String, maxlength: 1000 }, documentId: { type: ObjectId, ref: "Document" }, page: Number },
    pinned: { type: Boolean, default: false },
  },
  opts,
);
judicialNoteSchema.index({ judgeId: 1, updatedAt: -1 });
judicialNoteSchema.index({ title: "text", body: "text", tags: "text" });

export const DRAFT_SECTIONS = ["case_details", "background", "procedural_history", "issues", "submissions", "evidence_considered",
  "legal_provisions", "analysis", "findings", "conclusion"] as const;
const judicialDraftSchema = new Schema(
  {
    judgeId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    kind: { type: String, enum: ["order", "judgment", "procedural_directions"], required: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    // never "signed" / "issued": signing and publication happen outside NyāyaMitra through the authorised process
    status: { type: String, enum: ["draft", "ready_for_review", "reviewed_by_judge"], default: "draft" },
    currentVersion: { type: Number, default: 0 },
    reviewedAt: Date,
  },
  opts,
);
const judicialDraftVersionSchema = new Schema(
  {
    draftId: { type: ObjectId, ref: "JudicialDraft", required: true, index: true },
    judgeId: { type: ObjectId, ref: "User", required: true },
    version: { type: Number, required: true },
    sections: { type: Map, of: String, default: {} },
    aiAssisted: [{ type: String }], // sections whose text started from an AI suggestion
    note: { type: String, maxlength: 500 },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
judicialDraftVersionSchema.index({ draftId: 1, version: 1 }, { unique: true });

/** Cached AI outputs for a judge (case brief, argument analysis, page summaries). Private to that judge. */
const judicialAnalysisSchema = new Schema(
  {
    judgeId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    kind: { type: String, enum: ["case_brief", "arguments", "page_summary"], required: true },
    documentId: { type: ObjectId, ref: "Document" },
    page: Number,
    documentsUsed: [{ _id: false, documentId: ObjectId, title: String, docType: String }],
    result: Schema.Types.Mixed,
    llm: Schema.Types.Mixed,
  },
  opts,
);
judicialAnalysisSchema.index({ judgeId: 1, caseId: 1, kind: 1, createdAt: -1 });

export const REQUEST_STATUSES = ["pending", "under_review", "approved", "partially_approved", "rejected", "expired", "revoked"] as const;
const restrictedRequestSchema = new Schema(
  {
    requesterId: { type: ObjectId, ref: "User", required: true, index: true },
    requesterOrgId: { type: ObjectId, ref: "Organization", required: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    categories: [{ type: String, enum: RESTRICTED_CATEGORIES, required: true }],
    reason: { type: String, required: true, maxlength: 2000 },
    lawfulBasis: { type: String, required: true, maxlength: 1000 }, // e.g. court order / certified copy reference
    status: { type: String, enum: REQUEST_STATUSES, default: "pending", index: true },
    decisions: [{ _id: false, category: { type: String, enum: RESTRICTED_CATEGORIES }, decision: { type: String, enum: ["approved", "rejected"] }, reason: String }],
    reviewerId: { type: ObjectId, ref: "User" },
    reviewNote: { type: String, maxlength: 2000 },
    reviewedAt: Date,
    expiresAt: Date,
  },
  opts,
);
const restrictedPermissionSchema = new Schema(
  {
    userId: { type: ObjectId, ref: "User", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case", required: true, index: true },
    category: { type: String, enum: RESTRICTED_CATEGORIES, required: true },
    requestId: { type: ObjectId, ref: "RestrictedAccessRequest", required: true },
    grantedBy: { type: ObjectId, ref: "User", required: true },
    expiresAt: Date,
    revokedAt: Date,
    revokedBy: { type: ObjectId, ref: "User" },
    revokeReason: String,
  },
  opts,
);
restrictedPermissionSchema.index({ userId: 1, caseId: 1, category: 1 });
const restrictedAuditSchema = new Schema(
  {
    at: { type: Date, default: () => new Date(), index: true },
    userId: { type: ObjectId, ref: "User", index: true },
    role: String,
    action: { type: String, required: true }, // request.create | request.review | permission.revoke | access.granted | access.denied
    caseId: { type: ObjectId, ref: "Case", index: true },
    category: String,
    resourceType: String,
    resourceId: String,
    requestId: { type: ObjectId, ref: "RestrictedAccessRequest" },
    basis: String,
    meta: Schema.Types.Mixed,
  },
  { timestamps: false },
);

/* ================= Knowledge exchange, anonymisation, sharing, conflicts, feedback ================= */
/** Anonymised derivative of a case document. The original file and text are never modified. */
const anonymizationSchema = new Schema(
  {
    orgId: { type: ObjectId, ref: "Organization", required: true, index: true },
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    documentId: { type: ObjectId, ref: "Document", required: true, index: true },
    caseId: { type: ObjectId, ref: "Case" },
    documentTitle: String,
    sourceSha256: String,                                   // hash of the original the anonymisation was made from
    status: { type: String, enum: ["draft", "approved", "superseded"], default: "draft", index: true },
    config: { maskTypes: [String], customTerms: [String] },
    keepValues: [String],                                   // reviewer: do not mask
    extraValues: [{ _id: false, text: String, type: { type: String } }], // reviewer: additionally mask
    originalPages: { type: [Schema.Types.Mixed], select: false },
    anonymizedPages: { type: [Schema.Types.Mixed], select: false },
    result: Schema.Types.Mixed,                             // entities, summary, confidence, residual identifiers, engine
    approvedBy: { type: ObjectId, ref: "User" },
    approvedAt: Date,
    history: [{ _id: false, at: Date, userId: { type: ObjectId, ref: "User" }, action: String, detail: Schema.Types.Mixed }],
  },
  opts,
);

export const CONTRIBUTION_KINDS = ["case_summary", "argument", "citation", "research_note", "document"] as const;
const contributionSchema = new Schema(
  {
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    orgId: { type: ObjectId, ref: "Organization", required: true },
    kind: { type: String, enum: CONTRIBUTION_KINDS, required: true },
    title: { type: String, required: true, trim: true, maxlength: 300 },
    summary: { type: String, maxlength: 4000, default: "" },
    body: { type: String, maxlength: 60000, default: "" },
    legalIssues: [{ type: String, maxlength: 300 }],
    statutes: [{ type: String, maxlength: 60 }],
    citations: [{ type: String, maxlength: 300 }],
    court: { type: String, maxlength: 200 },
    caseType: { type: String, maxlength: 40 },
    year: Number,
    anonymizationId: { type: ObjectId, ref: "Anonymization" }, // required for kind "document"
    // private to the contributor and the conflict engine; never returned to other users
    sourceCaseId: { type: ObjectId, ref: "Case", select: false },
    sourceParties: { type: { client: String, opposingParty: String, firNumber: String, caseNumber: String }, select: false },
    visibility: { type: String, enum: ["open", "restricted"], default: "restricted" },
    status: { type: String, enum: ["draft", "published", "withdrawn"], default: "draft", index: true },
    synthetic: { type: Boolean, default: false },
    piiCheck: { checkedAt: Date, detected: Number, residual: Number, engine: String },
    ownerConfirmation: { at: Date, text: String },
    publishedAt: Date,
    views: { type: Number, default: 0 },
  },
  opts,
);
contributionSchema.index({ title: "text", summary: "text", body: "text", legalIssues: "text", statutes: "text" });
contributionSchema.index({ status: 1, kind: 1, caseType: 1, court: 1 });

const shareRequestSchema = new Schema(
  {
    contributionId: { type: ObjectId, ref: "KnowledgeContribution", required: true, index: true },
    requesterId: { type: ObjectId, ref: "User", required: true, index: true },
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    reason: { type: String, required: true, maxlength: 2000 },
    status: { type: String, enum: ["pending", "needs_conflict_review", "blocked_conflict", "approved", "rejected", "withdrawn"], default: "pending", index: true },
    conflictCheckId: { type: ObjectId, ref: "ConflictCheck" },
    decisionNote: { type: String, maxlength: 2000 },
    decidedAt: Date,
    shareId: { type: ObjectId, ref: "DocumentShare" },
  },
  opts,
);

/** Time-limited, scoped access. The signed token only identifies the share; every use is re-validated here. */
const documentShareSchema = new Schema(
  {
    contributionId: { type: ObjectId, ref: "KnowledgeContribution", required: true, index: true },
    ownerId: { type: ObjectId, ref: "User", required: true, index: true },
    granteeId: { type: ObjectId, ref: "User", required: true, index: true },
    requestId: { type: ObjectId, ref: "ShareRequest" },
    jti: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    allowDownload: { type: Boolean, default: false },
    revokedAt: Date,
    revokedBy: { type: ObjectId, ref: "User" },
    revokeReason: String,
  },
  opts,
);
const shareAccessLogSchema = new Schema(
  {
    shareId: { type: ObjectId, ref: "DocumentShare", index: true },
    contributionId: { type: ObjectId, ref: "KnowledgeContribution", index: true },
    userId: { type: ObjectId, ref: "User" },
    action: { type: String, required: true }, // view | download | denied
    reason: String,
    ip: String,
    at: { type: Date, default: () => new Date(), index: true },
  },
  { timestamps: false },
);

const conflictCheckSchema = new Schema(
  {
    requesterId: { type: ObjectId, ref: "User", required: true, index: true },
    contributionId: { type: ObjectId, ref: "KnowledgeContribution" },
    purpose: { type: String, enum: ["self_check", "share_request"], required: true },
    input: Schema.Types.Mixed,
    result: { type: String, enum: ["clear", "possible", "conflict"], required: true },
    matches: [Schema.Types.Mixed],
    review: {
      status: { type: String, enum: ["none", "requested", "confirmed", "dismissed"], default: "none" },
      requestedNote: String, reviewerId: { type: ObjectId, ref: "User" }, note: String, at: Date,
    },
  },
  opts,
);

export const FEEDBACK_AREAS = ["search", "answer", "citation", "judgment_discovery", "document_processing", "error_report", "general"] as const;
const feedbackSchema = new Schema(
  {
    userId: { type: ObjectId, ref: "User", required: true, index: true },
    role: String,
    area: { type: String, enum: FEEDBACK_AREAS, required: true, index: true },
    rating: { type: Number, min: 1, max: 5 },
    foundRelevant: Boolean,
    minutesSpent: { type: Number, min: 0, max: 1440 },
    citationsCorrect: { type: String, enum: ["all", "some", "none", "not_checked"] },
    comment: { type: String, maxlength: 4000 },
    context: { path: String, resourceType: String, resourceId: String },
    status: { type: String, enum: ["new", "triaged", "resolved"], default: "new" },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

const counterSchema = new Schema({ _id: { type: String, required: true }, seq: { type: Number, default: 0 } }, { timestamps: false });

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
export const CaseEvent = mongoose.model("CaseEvent", caseEventSchema, "case_events");
export const Hearing = mongoose.model("Hearing", hearingSchema, "hearings");
export const CaseReminder = mongoose.model("CaseReminder", reminderSchema, "case_reminders");
export const DocumentComparison = mongoose.model("DocumentComparison", documentComparisonSchema, "document_comparisons");
export const ComparisonResult = mongoose.model("ComparisonResult", comparisonResultSchema, "comparison_results");
export const PrecedentRelationship = mongoose.model("PrecedentRelationship", precedentRelationshipSchema, "precedent_relationships");
export const CitationVerificationLog = mongoose.model("CitationVerificationLog", citationVerificationLogSchema, "citation_verification_logs");
export const Evidence = mongoose.model("Evidence", evidenceSchema, "evidence");
export const EvidenceVersion = mongoose.model("EvidenceVersion", evidenceVersionSchema, "evidence_versions");
export const EvidenceAccessLog = mongoose.model("EvidenceAccessLog", evidenceAccessLogSchema, "evidence_access_logs");
export const ChainOfCustody = mongoose.model("ChainOfCustody", custodySchema, "chain_of_custody");
export const Counter = mongoose.model("Counter", counterSchema, "counters");
export const JudgeAssignment = mongoose.model("JudgeAssignment", judgeAssignmentSchema, "judge_assignments");
export const DocumentAnnotation = mongoose.model("DocumentAnnotation", annotationSchema, "document_annotations");
export const JudicialNote = mongoose.model("JudicialNote", judicialNoteSchema, "judicial_notes");
export const JudicialDraft = mongoose.model("JudicialDraft", judicialDraftSchema, "judicial_drafts");
export const JudicialDraftVersion = mongoose.model("JudicialDraftVersion", judicialDraftVersionSchema, "judicial_draft_versions");
export const JudicialAnalysis = mongoose.model("JudicialAnalysis", judicialAnalysisSchema, "judicial_analyses");
export const RestrictedAccessRequest = mongoose.model("RestrictedAccessRequest", restrictedRequestSchema, "restricted_access_requests");
export const RestrictedPermission = mongoose.model("RestrictedPermission", restrictedPermissionSchema, "restricted_document_permissions");
export const Anonymization = mongoose.model("Anonymization", anonymizationSchema, "anonymizations");
export const KnowledgeContribution = mongoose.model("KnowledgeContribution", contributionSchema, "knowledge_contributions");
export const ShareRequest = mongoose.model("ShareRequest", shareRequestSchema, "share_requests");
export const DocumentShare = mongoose.model("DocumentShare", documentShareSchema, "document_shares");
export const ShareAccessLog = mongoose.model("ShareAccessLog", shareAccessLogSchema, "share_access_logs");
export const ConflictCheck = mongoose.model("ConflictCheck", conflictCheckSchema, "conflict_checks");
export const Feedback = mongoose.model("Feedback", feedbackSchema, "feedback");
export const RestrictedAuditLog = mongoose.model("RestrictedAuditLog", restrictedAuditSchema, "restricted_document_audit_logs");

export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const isValidId = (id: unknown): id is string => typeof id === "string" && Types.ObjectId.isValid(id);

export { Types };
