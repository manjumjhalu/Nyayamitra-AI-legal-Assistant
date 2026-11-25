import mongoose from "mongoose";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { startIngestWorker } from "./services/ingestWorker.js";
import { startRetentionJob } from "./services/retention.js";

async function main() {
  await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 8000 });
  await mongoose.syncIndexes();
  const app = createApp();
  app.listen(config.port, "127.0.0.1", () => console.log(`NyayaMitra API listening on http://127.0.0.1:${config.port}`));
  startIngestWorker();
  startRetentionJob();
}

main().catch((e) => {
  console.error("Failed to start API:", e.message);
  process.exit(1);
});
