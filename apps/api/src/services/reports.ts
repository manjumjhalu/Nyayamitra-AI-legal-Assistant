import type { Response } from "express";
import { aiJson } from "./aiClient.js";

export interface ReportSection {
  heading?: string;
  paragraphs?: string[];
  bullets?: string[];
  table?: { columns: string[]; rows: unknown[][]; widths?: number[] };
}

/** Renders a PDF or DOCX through the AI service's report renderer and streams it as a download. */
export async function sendReport(res: Response, format: "pdf" | "docx", filename: string, rep: { title: string; subtitle?: string; sections: ReportSection[] }) {
  const out = await aiJson<{ base64: string }>("/modules/report", { title: rep.title.slice(0, 300), subtitle: (rep.subtitle ?? "").slice(0, 600), sections: rep.sections, format }, 120_000);
  const safe = filename.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
  res.setHeader("content-type", format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  res.setHeader("content-disposition", `attachment; filename="${safe}.${format}"`);
  res.setHeader("cache-control", "private, no-store");
  res.send(Buffer.from(out.base64, "base64"));
}
