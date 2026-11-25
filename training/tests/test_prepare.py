from nm_train import prepare


def test_dedupe_exact_and_near():
    a = "The petition under Section 482 of the Code is dismissed because disputed facts cannot be decided here at all."
    rows = [{"text": a}, {"text": a}, {"text": a.replace("here at all", "here at all.")}, {"text": "Completely different passage about bail conditions and sureties for the accused person."}]
    kept, st = prepare.dedupe(rows)
    assert len(kept) == 2 and st["exact_duplicates"] == 1 and st["near_duplicates"] == 1


def test_provision_labels_are_deterministic():
    ex = prepare.provision_example("Charged under Section 103(1) and Section 3(5) of the Bharatiya Nyaya Sanhita, 2023.")
    assert ex["gold"] == ["BNS 103(1)", "BNS 3(5)"]
    assert ex["completion"][0]["content"] == "BNS 103(1)\nBNS 3(5)"
    assert prepare.provision_example("No provisions here, only facts about the scene.")["completion"][0]["content"] == "NONE"


def test_pii_is_stripped():
    text, n = prepare.strip_pii("Complainant phone 9876543210 and PAN ABCPE1234F")
    assert n == 2 and "9876543210" not in text


def test_split_flags_leakage_with_few_documents():
    ex = [{"group": "d1", "i": i} for i in range(8)] + [{"group": "d2", "i": i} for i in range(8)]
    splits, leak = prepare.split(ex)
    assert leak is True and sum(len(v) for v in splits.values()) >= 16


def test_group_split_has_no_leakage():
    ex = [{"group": f"d{g}", "i": i} for g in range(20) for i in range(3)]
    splits, leak = prepare.split(ex)
    assert leak is False
    groups = {k: {e["group"] for e in v} for k, v in splits.items()}
    assert not (groups["train"] & groups["test"]) and not (groups["train"] & groups["val"])


def test_curated_rows_require_provenance(tmp_path):
    (tmp_path / "x.jsonl").write_text('{"prompt":"q","completion":"a","source":"S","license":"CC-BY"}\n{"prompt":"q","completion":"a"}\n', encoding="utf-8")
    rows, rejected = prepare.load_curated(tmp_path)
    assert len(rows) == 1 and rejected == 1


def test_only_public_approved_query():
    assert prepare.PUBLIC_ONLY["repo"] == "public" and prepare.PUBLIC_ONLY["approval"] == "approved"


def test_eval_parsing():
    from nm_train.evaluate import parse_provisions, prf

    assert parse_provisions("IPC 302\nBNS 103(1)") == ({"IPC 302", "BNS 103(1)"}, True)
    assert parse_provisions("NONE") == (set(), True)
    assert prf([{"IPC 302", "IPC 34"}], [{"IPC 302"}])["recall"] == 0.5
