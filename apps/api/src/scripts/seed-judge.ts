/**
 * Adds a local development judge account (and its court organisation) without touching existing accounts.
 * The password is random and appended to data/DEV_CREDENTIALS.local.md (gitignored).
 *   npm --prefix apps/api run seed:judge
 * The judge sees no cases until an administrator assigns cases under Administration → Judge assignments.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { config, ROOT_DIR } from "../config.js";
import { Organization, User } from "../models/index.js";

const email = "judge@nyayamitra.local";
await mongoose.connect(config.mongoUri);
await mongoose.syncIndexes();
const out = path.join(ROOT_DIR, "data", "DEV_CREDENTIALS.local.md");
if (await User.findOne({ email })) {
  console.log(`${email} already exists; nothing changed (credentials are in ${out}).`);
} else {
  const pw = crypto.randomBytes(9).toString("base64url") + "7a";
  const org = await Organization.create({ name: "Demo Sessions Court", kind: "court" });
  await User.create({ email, name: "Demo Judge", role: "judge", orgId: org._id, court: "Demo Sessions Court", passwordHash: await bcrypt.hash(pw, 12), status: "active" });
  const line = `| judge | ${email} | \`${pw}\` |\n`;
  if (fs.existsSync(out)) fs.appendFileSync(out, line);
  else fs.writeFileSync(out, `# Local development credentials (do not commit)\n\n| Role | Email | Password |\n|---|---|---|\n${line}`);
  console.log(`Created ${email}. Credentials appended to ${out}`);
}
await mongoose.disconnect();
