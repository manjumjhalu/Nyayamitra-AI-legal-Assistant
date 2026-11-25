/**
 * Creates local development accounts (admin + advocate) with random passwords and writes them to
 * data/DEV_CREDENTIALS.local.md (gitignored). Safe to re-run: existing accounts get new passwords.
 *   npm --prefix apps/api run seed
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { config, ROOT_DIR } from "../config.js";
import { Organization, User } from "../models/index.js";

const accounts = [
  { email: "admin@nyayamitra.local", name: "Repository Administrator", role: "admin", org: "NyāyaMitra Administration" },
  { email: "advocate@nyayamitra.local", name: "Demo Advocate", role: "advocate", org: "Demo Chambers" },
] as const;

await mongoose.connect(config.mongoUri);
const lines = ["# Local development credentials (do not commit)", "", "| Role | Email | Password |", "|---|---|---|"];
for (const a of accounts) {
  const pw = crypto.randomBytes(9).toString("base64url") + "7a";
  let u = await User.findOne({ email: a.email });
  if (!u) {
    const org = await Organization.create({ name: a.org, kind: a.role === "admin" ? "institution" : "law_firm" });
    u = await User.create({ email: a.email, name: a.name, role: a.role, orgId: org._id, passwordHash: await bcrypt.hash(pw, 12), status: "active" });
  } else {
    await User.updateOne({ _id: u._id }, { $set: { passwordHash: await bcrypt.hash(pw, 12), status: "active", role: a.role } });
  }
  lines.push(`| ${a.role} | ${a.email} | \`${pw}\` |`);
}
const out = path.join(ROOT_DIR, "data", "DEV_CREDENTIALS.local.md");
fs.writeFileSync(out, lines.join("\n") + "\n");
console.log(`Seeded ${accounts.length} accounts. Credentials written to ${out}`);
await mongoose.disconnect();
