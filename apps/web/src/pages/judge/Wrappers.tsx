import CitationVerification from "../CitationVerification";
import EvidenceManagement from "../EvidenceManagement";

/** Evidence review: the evidence module in read-only mode; the API limits it to assigned cases and authorised restricted categories. */
export function JudgeEvidenceReview() {
  return (
    <div className="space-y-4">
      <p className="text-xs text-dim">Only evidence in your assigned cases is listed. Restricted categories (FIR, investigation records, charge sheet, witness statements, crime-scene photographs, forensic reports) open only when your assignment authorises them. Hashes, versions and the chain of custody are integrity records; they do not authenticate evidence, establish admissibility or assess credibility.</p>
      <EvidenceManagement />
    </div>
  );
}

/** Citation & precedent verification on the judge's authorised documents (records are kept separate from the parties'). */
export function JudgeCitationVerification() {
  return (
    <div className="space-y-4">
      <p className="text-xs text-dim">Treatment is shown only with the sentence that supports it; anything not supported by a source passage is marked as a mention or needs review. Your verification work is kept separate from the parties' work on the same documents.</p>
      <CitationVerification />
    </div>
  );
}
