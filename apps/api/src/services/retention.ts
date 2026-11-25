/** Document retention policy: hard-removes stored originals + vectors of private documents older than the
 * organisation's retentionDays (or the global RETENTION_DAYS) and soft-deleted documents after 30 days. */
import { config } from "../config.js";
import { Doc, Organization } from "../models/index.js";
import { aiJson } from "./aiClient.js";
import { audit } from "./audit.js";
import { remove } from "./storage.js";

async function sweep() {
  const orgs = await Organization.find({ retentionDays: { $gt: 0 } }).lean();
  const targets: { filter: any; reason: string }[] = orgs.map((o) => ({
    filter: { repo: "private", orgId: o._id, createdAt: { $lt: new Date(Date.now() - o.retentionDays! * 86400_000) }, deletedAt: null },
    reason: `org retention ${o.retentionDays}d`,
  }));
  if (config.retentionDays > 0)
    targets.push({ filter: { repo: "private", createdAt: { $lt: new Date(Date.now() - config.retentionDays * 86400_000) }, deletedAt: null }, reason: `global retention ${config.retentionDays}d` });
  targets.push({ filter: { deletedAt: { $lt: new Date(Date.now() - 30 * 86400_000) }, storagePath: { $ne: "" } }, reason: "purge soft-deleted" });
  for (const t of targets) {
    const docs = await Doc.find(t.filter).select("+storagePath repo orgId").limit(200);
    for (const d of docs) {
      await aiJson("/documents/delete", { doc_id: String(d._id), repo: d.repo, org_id: d.orgId ? String(d.orgId) : null }).catch(() => null);
      if (d.storagePath) await remove(d.storagePath);
      await Doc.updateOne({ _id: d._id }, { $set: { deletedAt: d.deletedAt ?? new Date(), storagePath: "", extractedText: null, maskedText: null, pageTexts: [] } });
      await audit(null, { action: "retention.purge", resourceType: "document", resourceId: String(d._id), meta: { reason: t.reason } });
    }
  }
}

export function startRetentionJob() {
  setTimeout(() => void sweep().catch(console.error), 60_000);
  setInterval(() => void sweep().catch(console.error), 6 * 3600_000);
}
