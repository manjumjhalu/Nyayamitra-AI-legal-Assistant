import { Router } from "express";
import { z } from "zod";
import { HttpError, requireAuth, requirePerm, type AuthUser } from "../middleware/auth.js";
import { aiLimiter, asyncH, parse } from "../middleware/common.js";
import { Conversation, Message, isValidId } from "../models/index.js";
import { accessiblePrivateDocIds, getCaseForUser, getDocForUser } from "../services/access.js";
import { aiJson, aiStream } from "../services/aiClient.js";
import { audit } from "../services/audit.js";

const r = Router();
r.use(requireAuth, requirePerm("ai:query"));

const convBody = z.object({
  mode: z.enum(["document", "case", "research"]).default("research"),
  caseId: z.string().optional(),
  documentIds: z.array(z.string()).max(20).optional(),
  includePublic: z.boolean().default(true),
  title: z.string().trim().max(200).optional(),
});

async function getConv(user: AuthUser, id: string) {
  if (!isValidId(id)) throw new HttpError(400, "invalid conversation id");
  const c = await Conversation.findOne({ _id: id, userId: user.id, orgId: user.orgId });
  if (!c) throw new HttpError(404, "conversation not found");
  return c;
}

/** Builds the retrieval scope for the AI service. Every private constraint is derived server-side. */
export async function buildScope(user: AuthUser, conv: { mode: string; caseId?: any; documentIds?: any[]; includePublic?: boolean | null }) {
  const scope: Record<string, unknown> = { include_public: conv.includePublic ?? true, include_private: true, org_id: user.orgId };
  if (conv.mode === "document" && conv.documentIds?.length) {
    const docs = await Promise.all(conv.documentIds.map((d) => getDocForUser(user, String(d))));
    scope.doc_ids = docs.map((d) => String(d._id));
    scope.include_public = docs.some((d) => d.repo === "public");
    scope.include_private = docs.some((d) => d.repo === "private");
  } else if (conv.mode === "case" && conv.caseId) {
    await getCaseForUser(user, String(conv.caseId));
    scope.case_id = String(conv.caseId);
  } else {
    // research mode: whole org for admin/judge/researcher; advocates only their own/case documents
    const ids = await accessiblePrivateDocIds(user);
    if (ids !== null) {
      if (ids.length) scope.private_doc_ids = ids;
      else scope.include_private = false;
    }
  }
  return scope;
}
r.get("/conversations", asyncH(async (req, res) => {
  const q = parse(z.object({ caseId: z.string().optional(), documentId: z.string().optional() }), req.query);
  const f: any = { userId: req.user!.id, orgId: req.user!.orgId };
  if (q.caseId) f.caseId = q.caseId;
  if (q.documentId) f.documentIds = q.documentId;
  res.json({ conversations: await Conversation.find(f).sort({ updatedAt: -1 }).limit(100).lean() });
}));

r.post("/conversations", asyncH(async (req, res) => {
  const body = parse(convBody, req.body);
  await buildScope(req.user!, body); // validates access to case / documents up front
  const c = await Conversation.create({ ...body, orgId: req.user!.orgId, userId: req.user!.id });
  res.status(201).json({ conversation: c });
}));

r.get("/conversations/:id", asyncH(async (req, res) => {
  const c = await getConv(req.user!, String(req.params.id));
  const messages = await Message.find({ conversationId: c._id }).sort({ createdAt: 1 }).lean();
  res.json({ conversation: c, messages });
}));

r.delete("/conversations/:id", asyncH(async (req, res) => {
  const c = await getConv(req.user!, String(req.params.id));
  await Message.deleteMany({ conversationId: c._id });
  await c.deleteOne();
  res.json({ ok: true });
}));

r.post("/messages/:id/feedback", asyncH(async (req, res) => {
  const { feedback } = parse(z.object({ feedback: z.enum(["up", "down"]).nullable() }), req.body);
  const m = await Message.findById(String(req.params.id));
  if (!m) throw new HttpError(404, "message not found");
  await getConv(req.user!, String(m.conversationId));
  m.feedback = feedback;
  await m.save();
  res.json({ ok: true });
}));

/** Ask a question. Responds with Server-Sent Events: sources | token | verification | done | saved | error */
r.post("/conversations/:id/ask", aiLimiter, asyncH(async (req, res) => {
  const { question } = parse(z.object({ question: z.string().trim().min(1, "type a question").max(2000, "questions are limited to 2000 characters") }), req.body);
  const conv = await getConv(req.user!, String(req.params.id));
  const scope = await buildScope(req.user!, conv);
  const history = (await Message.find({ conversationId: conv._id }).sort({ createdAt: -1 }).limit(6).lean())
    .reverse().map((m) => ({ role: m.role, content: m.content }));
  await Message.create({ conversationId: conv._id, role: "user", content: question });
  if (conv.title === "New conversation") { conv.title = question.slice(0, 80); await conv.save(); }

  res.setHeader("content-type", "text/event-stream");
  res.setHeader("cache-control", "no-cache, no-transform");
  res.setHeader("connection", "keep-alive");
  res.flushHeaders();
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

  let answer = "";
  let sources: any[] = [];
  let verification: any = null;
  let diagnostics: any = null;
  let llm: any = null;
  try {
    const stream = await aiStream("/query", { question, scope, history, stream: true });
    const reader = stream.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const evt = JSON.parse(line);
        if (evt.type === "token") answer += evt.text;
        if (evt.type === "sources") { sources = evt.sources; diagnostics = evt.diagnostics; }
        if (evt.type === "verification") verification = evt.verification;
        if (evt.type === "done") llm = evt;
        if (evt.type === "error") throw new Error(evt.error);
        send(evt.type, evt);
      }
    }
    const msg = await Message.create({ conversationId: conv._id, role: "assistant", content: answer || "(no answer)", sources, verification, diagnostics, llm });
    await Conversation.updateOne({ _id: conv._id }, { $set: { updatedAt: new Date() } });
    send("saved", { messageId: String(msg._id) });
    await audit(req, { action: "ai.query", resourceType: "conversation", resourceId: String(conv._id),
      meta: { mode: conv.mode, sources: sources.length, groundedness: verification?.groundedness, warnings: verification?.warnings?.length },
      ai: { model: llm?.model, promptTokens: llm?.prompt_tokens, completionTokens: llm?.completion_tokens, latencyMs: llm?.latency_ms } });
  } catch (e) {
    send("error", { error: (e as Error).message });
    await audit(req, { action: "ai.query", status: "error", resourceType: "conversation", resourceId: String(conv._id), meta: { error: (e as Error).message } });
  } finally {
    res.end();
  }
}));

/** Non-streaming variant (used by tests and integrations). */
r.post("/conversations/:id/ask-sync", aiLimiter, asyncH(async (req, res) => {
  const { question } = parse(z.object({ question: z.string().trim().min(1, "type a question").max(2000, "questions are limited to 2000 characters") }), req.body);
  const conv = await getConv(req.user!, String(req.params.id));
  const scope = await buildScope(req.user!, conv);
  await Message.create({ conversationId: conv._id, role: "user", content: question });
  const out = await aiJson("/query", { question, scope, stream: false });
  const msg = await Message.create({ conversationId: conv._id, role: "assistant", content: out.answer, sources: out.sources,
    verification: out.verification, diagnostics: out.diagnostics, llm: out.llm });
  await audit(req, { action: "ai.query", resourceType: "conversation", resourceId: String(conv._id),
    ai: { model: out.llm?.model, promptTokens: out.llm?.prompt_tokens, completionTokens: out.llm?.completion_tokens, latencyMs: out.llm?.latency_ms } });
  res.json({ ...out, messageId: String(msg._id) });
}));

export default r;
