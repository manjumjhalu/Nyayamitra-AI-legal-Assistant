import mongoose from "mongoose";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { startIngestWorker } from "./services/ingestWorker.js";
import { startRetentionJob } from "./services/retention.js";
import { initialProbe } from "./routes/system.js";
import { startComparisonWorker } from "./routes/comparisons.js";
import { startEvidenceWorker } from "./routes/evidence.js";

async function main() {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000 });
  await mongoose.syncIndexes();
  const app = createApp();
  app.listen(config.port, config.bindHost, () => console.log(`NyayaMitra API listening on http://${config.bindHost}:${config.port}${config.serveWeb ? " (serving web build)" : ""}`));
  startIngestWorker();
  startComparisonWorker();
  startEvidenceWorker();
  startRetentionJob();
  if (process.env.NODE_ENV !== "test") void initialProbe();
}

main().catch((e) => {
  console.error("Failed to start API:", e.message);
  process.exit(1);
});
