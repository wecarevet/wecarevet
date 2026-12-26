"""fetch_papers.py의 LLM 응답 파싱·복구 로직 테스트.

실행: python -m unittest discover -s tests   (또는 python tests/test_fetch_papers.py)
네트워크·API 호출 없이 돌아간다.
"""
import os
import sys
import unittest
from datetime import datetime, timedelta, timezone

import re

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import fetch_papers as fp  # noqa: E402

GOOD = (
    "[핵심 결론] 결론입니다.\n"
    "[방법·수치] 방법입니다.\n"
    "[임상 적용·한계] 적용입니다."
)


class ExtractJsonTest(unittest.TestCase):
    def test_plain_json(self):
        obj = fp.extract_json('{"specialty": ["심장"], "summary_ko": "요약"}')
        self.assertEqual(obj["summary_ko"], "요약")

    def test_fenced_json(self):
        text = '```json\n{\n  "specialty": ["심장"],\n  "summary_ko": "요약"\n}\n```'
        obj = fp.extract_json(text)
        self.assertEqual(obj["specialty"], ["심장"])

    def test_fence_with_preface_and_tail(self):
        text = (
            "다음과 같이 정리했습니다.\n\n"
            '```json\n{"specialty": ["영상"], "summary_ko": "요약"}\n```\n\n'
            "필요한 부분이 있으면 알려주세요."
        )
        obj = fp.extract_json(text)
        self.assertEqual(obj["summary_ko"], "요약")

    def test_json_with_raw_newlines_inside_string(self):
        text = '{"specialty": ["심장"], "summary_ko": "[핵심 결론] 결과.\n[방법·수치] 방법."}'
        obj = fp.extract_json(text)
        self.assertIsNotNone(obj)
        self.assertIn("[방법·수치]", obj["summary_ko"])

    def test_json_with_trailing_comma(self):
        text = '{"specialty": ["심장"], "summary_ko": "요약",}'
        obj = fp.extract_json(text)
        self.assertEqual(obj["summary_ko"], "요약")

    def test_truncated_json_returns_none(self):
        text = '```json\n{\n  "specialty": ["심장"],\n  "summary_ko": "[핵심 결론] 잘린 응답'
        self.assertIsNone(fp.extract_json(text))


class ParseSummaryResponseTest(unittest.TestCase):
    def test_normal_response(self):
        text = '{"specialty": ["심장", "영상"], "summary_ko": "%s"}' % GOOD.replace("\n", "\\n")
        summary, tags = fp.parse_summary_response(text)
        self.assertEqual(summary, GOOD)
        self.assertEqual(tags, ["심장", "영상"])

    def test_truncated_response_is_salvaged_without_fence(self):
        text = (
            '```json\n{\n  "specialty": ["마취/진통"],\n'
            '  "summary_ko": "[핵심 결론] 진정 효과가 있었다.\\n'
            '[방법·수치] 개 53마리, Z0.6-SC 4/11마리에 추가 진정.\\n'
            '[임상 적용·한계] 더 높은 용량이 필요할 수 있으'
        )
        summary, tags = fp.parse_summary_response(text)
        self.assertFalse(fp.looks_like_raw_json(summary))
        self.assertIn("[핵심 결론]", summary)
        self.assertIn("[방법·수치]", summary)
        self.assertIn("[임상 적용·한계]", summary)
        self.assertNotIn("```", summary)
        self.assertNotIn('"summary_ko"', summary)
        self.assertEqual(tags, ["마취/진통"])

    def test_fence_only_blob_is_never_returned(self):
        text = '```json\n{"specialty": ["심장"], "summary_ko": ""}\n```'
        summary, _ = fp.parse_summary_response(text)
        self.assertEqual(summary, "")

    def test_broken_json_without_summary_key_is_dropped(self):
        text = "```json\n{\n  \"specialty\": [\n```"
        summary, _ = fp.parse_summary_response(text)
        self.assertEqual(summary, "")

    def test_plain_prose_response_still_used(self):
        summary, tags = fp.parse_summary_response(GOOD)
        self.assertEqual(summary, GOOD)
        self.assertEqual(tags, [])

    def test_unknown_specialty_filtered(self):
        text = '{"specialty": ["존재하지않는태그", "심장"], "summary_ko": "요약"}'
        summary, tags = fp.parse_summary_response(text)
        self.assertEqual(summary, "요약")
        self.assertEqual(tags, ["심장"])


class RepairTest(unittest.TestCase):
    def test_repair_broken_entry(self):
        broken = (
            '```json\n{\n  "specialty": ["심장"],\n'
            '  "summary_ko": "[핵심 결론] 결론.\\n[방법·수치] 방법.\\n[임상 적용·한계] 적용'
        )
        papers = [{
            "id": "43002247", "title": "t", "abstract": "a",
            "summary_ko": broken, "specialty": ["기타"],
        }]
        fixed = fp.repair_paper_summaries(papers, verbose=False)
        self.assertEqual(fixed, 1)
        self.assertFalse(fp.looks_like_raw_json(papers[0]["summary_ko"]))
        self.assertTrue(papers[0]["summary_ko"].startswith("[핵심 결론]"))
        self.assertEqual(papers[0]["specialty"], ["심장"])

    def test_repair_leaves_clean_entry_alone(self):
        papers = [{"id": "1", "summary_ko": GOOD, "specialty": ["심장"]}]
        self.assertEqual(fp.repair_paper_summaries(papers, verbose=False), 0)
        self.assertEqual(papers[0]["summary_ko"], GOOD)


class SummarizeKoTest(unittest.TestCase):
    """API 응답을 가짜로 바꿔 summarize_ko가 원문 JSON을 저장하지 않는지 확인."""

    def _run(self, text, stop_reason="end_turn"):
        def fake_call(payload, attempts=1):
            return {"content": [{"type": "text", "text": text}], "stop_reason": stop_reason}
        old_key, old_call = fp.ANTHROPIC_API_KEY, fp.call_claude
        fp.ANTHROPIC_API_KEY = "test"
        fp.call_claude = fake_call
        try:
            return fp.summarize_ko("제목", "초록")
        finally:
            fp.ANTHROPIC_API_KEY, fp.call_claude = old_key, old_call

    def test_fenced_json_is_parsed(self):
        text = '```json\n{"specialty": ["신장/비뇨"], "summary_ko": "%s"}\n```' % GOOD.replace("\n", "\\n")
        summary, tags = self._run(text)
        self.assertEqual(summary, GOOD)
        self.assertEqual(tags, ["신장/비뇨"])

    def test_truncated_json_is_not_published(self):
        text = ('```json\n{\n  "specialty": ["심장"],\n  "summary_ko": "[핵심 결론] 결론.\\n'
                '[방법·수치] 방법.\\n[임상 적용·한계] 잘린 부')
        summary, tags = self._run(text, stop_reason="max_tokens")
        self.assertEqual(summary, "")
        self.assertEqual(tags, ["심장"])

    def test_empty_and_broken_returns_empty_summary(self):
        summary, tags = self._run('```json\n{"specialty": ["심장"]')
        self.assertEqual(summary, "")
        self.assertTrue(tags)  # 키워드 기반 대체 태그


class AbstractTrimTest(unittest.TestCase):
    """원문 초록 저장 길이(2,000자 상한)와 문장 경계 처리."""

    def test_limit_is_2000(self):
        self.assertEqual(fp.ABSTRACT_MAX_CHARS, 2000)

    def test_short_abstract_kept_as_is(self):
        text = "Dogs with lymphoma were treated. Median survival was 660 days."
        self.assertEqual(fp.truncate_abstract(text), text)

    def test_abstract_between_500_and_2000_is_not_cut(self):
        # 예전 500자 하드컷에서 잘려 나가던 길이의 초록은 그대로 저장돼야 한다
        text = ("To evaluate outcomes in dogs, medical records were reviewed. " * 12).strip()
        self.assertGreater(len(text), 500)
        self.assertLessEqual(len(text), 2000)
        self.assertEqual(fp.truncate_abstract(text), text)

    def test_exactly_at_limit_kept(self):
        text = "A" * 1999 + "."
        self.assertEqual(len(text), 2000)
        self.assertEqual(fp.truncate_abstract(text), text)

    def test_long_abstract_cut_at_sentence_boundary(self):
        text = ("The dog was treated and improved markedly after therapy. " * 60).strip()
        self.assertGreater(len(text), 2000)
        cut = fp.truncate_abstract(text)
        self.assertLessEqual(len(cut), 2000)
        self.assertTrue(cut.endswith("."))
        self.assertTrue(text.startswith(cut))
        # 문장 중간(단어 일부)에서 끊기지 않는다
        self.assertIn(cut[-1], ".!?")

    def test_no_sentence_end_falls_back_to_word_boundary(self):
        # 문장부호가 없이 긴 한 문장이면 단어 경계에서 자르고 말줄임표를 붙인다
        text = " ".join(["word"] * 600)
        cut = fp.truncate_abstract(text)
        self.assertLessEqual(len(cut), 2000)
        self.assertTrue(cut.endswith("…"))
        self.assertFalse(cut.endswith("wor…"))
        self.assertIn(cut[:-1][-1], "d")  # 마지막 단어가 온전히 남는다

    def test_short_last_sentence_uses_sentence_boundary(self):
        # 마지막 문장이 아주 길어도 그 앞 문장들이 상한 절반을 넘으면 문장 경계에서 자른다
        text = ("Short report. " * 200) + ("x" * 3000)
        cut = fp.truncate_abstract(text)
        self.assertLessEqual(len(cut), 2000)
        self.assertTrue(cut.endswith("report."))

    def test_decimal_numbers_do_not_end_sentence(self):
        text = ("Doses of 0.5 mg/kg were given. " * 80).strip()
        cut = fp.truncate_abstract(text)
        self.assertLessEqual(len(cut), 2000)
        self.assertNotIn("0.", cut[-6:])

    def test_trim_abstracts_applies_to_every_paper(self):
        long_text = ("Sentence about the study cohort. " * 100).strip()
        papers = [
            {"id": "1", "abstract": long_text},
            {"id": "2", "abstract": "Short one."},
            {"id": "3"},
        ]
        fp.trim_abstracts(papers)
        self.assertLessEqual(len(papers[0]["abstract"]), 2000)
        self.assertGreater(len(papers[0]["abstract"]), 500)
        self.assertEqual(papers[1]["abstract"], "Short one.")
        self.assertEqual(papers[2]["abstract"], "")


class EfetchParseTest(unittest.TestCase):
    """efetch XML에서 초록·PMC ID·DOI를 꺼내는지 확인(네트워크 없음)."""

    XML = """<PubmedArticleSet>
<PubmedArticle>
  <MedlineCitation><PMID Version="1">42833272</PMID><Article>
    <ELocationID EIdType="doi" ValidYN="Y">10.9999/fallback</ELocationID>
    <Abstract>
      <AbstractText Label="OBJECTIVE">To describe outcomes in 82 dogs.</AbstractText>
      <AbstractText Label="METHODS">Records were reviewed&#xa0;between 2017 and 2025 &amp; analyzed.</AbstractText>
    </Abstract>
  </Article></MedlineCitation>
  <PubmedData><ArticleIdList>
    <ArticleId IdType="pubmed">42833272</ArticleId>
    <ArticleId IdType="pmc">PMC1234567</ArticleId>
    <ArticleId IdType="doi">10.2460/ajvr.25.11.0407</ArticleId>
  </ArticleIdList></PubmedData>
</PubmedArticle>
<PubmedArticle>
  <MedlineCitation><PMID>111</PMID><Article>
    <ELocationID EIdType="doi">10.1/eloc</ELocationID>
    <Abstract><AbstractText>Short text without ids.</AbstractText></Abstract>
  </Article></MedlineCitation>
</PubmedArticle>
</PubmedArticleSet>"""

    def test_abstract_pmc_and_doi(self):
        parsed = fp.parse_efetch(self.XML)
        first = parsed["42833272"]
        self.assertIn("To describe outcomes in 82 dogs.", first["abstract"])
        self.assertIn("Records were reviewed", first["abstract"])
        self.assertNotIn("AbstractText", first["abstract"])
        # AbstractText 여러 섹션을 이어 붙이고 HTML 엔티티를 되돌린다
        self.assertNotIn("&#xa0;", first["abstract"])
        self.assertIn("& analyzed", first["abstract"])
        self.assertEqual(first["pmc_id"], "PMC1234567")
        self.assertEqual(first["doi"], "10.2460/ajvr.25.11.0407")

    def test_missing_pmc_is_empty_and_doi_falls_back_to_elocation(self):
        second = fp.parse_efetch(self.XML)["111"]
        self.assertEqual(second["pmc_id"], "")
        self.assertEqual(second["doi"], "10.1/eloc")

    def test_esummary_articleids(self):
        item = {"articleids": [{"idtype": "pubmed", "value": "1"},
                               {"idtype": "pmc", "value": "PMC99"},
                               {"idtype": "doi", "value": "10.5/y"}]}
        self.assertEqual(fp.esummary_pmc_id(item), "PMC99")
        self.assertEqual(fp.esummary_doi(item), "10.5/y")
        self.assertEqual(fp.esummary_pmc_id({}), "")


class BackfillTest(unittest.TestCase):
    """기존 papers.json 소급 채우기 — 초록이 바뀌면 요약을 재검수하고 다른 필드는 보존한다."""

    def _paper(self, **kw):
        base = {"id": "43000001", "title": "T", "journal": "AJVR", "type": "vet",
                "date": "2026 Nov 20", "url": "https://pubmed.ncbi.nlm.nih.gov/43000001/",
                "abstract": "Old cut abstract.", "summary_ko": "[핵심 결론] 요약.", "specialty": ["심장"]}
        base.update(kw)
        return base

    def test_extended_abstract_requires_new_review(self):
        paper = self._paper()
        long_abs = ("The study enrolled 82 dogs with lymphoma. " * 90).strip()
        stats = fp.apply_backfill([paper], {"43000001": {"abstract": long_abs, "pmc_id": "PMC42", "doi": "10.1/z"}})
        self.assertGreater(len(paper["abstract"]), 1500)
        self.assertLessEqual(len(paper["abstract"]), 2000)
        self.assertTrue(paper["abstract"].endswith("."))
        self.assertTrue(paper["abstract"].startswith("The study enrolled 82 dogs"))
        self.assertEqual(paper["summary_ko"], "")
        self.assertEqual(paper["_qa"]["flags"], ["source-changed"])
        self.assertEqual(paper["specialty"], ["심장"])
        self.assertEqual(paper["date"], "2026 Nov 20")
        self.assertEqual(paper["pmc_id"], "PMC42")
        self.assertEqual(paper["doi"], "10.1/z")
        self.assertEqual(stats, {"abstract": 1, "pmc": 1, "doi": 1, "missing": 0})

    def test_never_shortens_and_never_overwrites_ids(self):
        long_abs = "A" * 1200
        paper = self._paper(abstract=long_abs, pmc_id="PMC_OLD", doi="10.old/x")
        stats = fp.apply_backfill([paper], {"43000001": {"abstract": "Too short.",
                                                        "pmc_id": "PMC_NEW", "doi": "10.new/y"}})
        self.assertEqual(paper["abstract"], long_abs)
        self.assertEqual(paper["pmc_id"], "PMC_OLD")
        self.assertEqual(paper["doi"], "10.old/x")
        self.assertEqual(stats["abstract"], 0)

    def test_missing_pmid_is_counted(self):
        paper = self._paper()
        stats = fp.apply_backfill([paper], {})
        self.assertEqual(stats["missing"], 1)
        self.assertEqual(paper["abstract"], "Old cut abstract.")

    def test_merge_keeps_pmc_id_when_fresh_lacks_it(self):
        prev = [self._paper(pmc_id="PMC1", doi="10.1/a")]
        fresh = [{"id": "43000001", "title": "T2", "abstract": "new abs", "pmc_id": "", "doi": ""}]
        merged, added = fp.merge_papers(fresh, prev)
        self.assertEqual(added, 0)
        self.assertEqual(merged[0]["pmc_id"], "PMC1")
        self.assertEqual(merged[0]["doi"], "10.1/a")
        self.assertEqual(merged[0]["title"], "T2")
        self.assertEqual(merged[0]["summary_ko"], "")
        self.assertEqual(merged[0]["_qa"]["flags"], ["source-changed"])


class DedupTest(unittest.TestCase):
    """P-1: pmid가 달라도 제목+저자가 같은 중복 논문 제거."""

    TITLE = "Target-controlled infusion of propofol induces rapid hypertriglyceridemia in healthy cats."
    AUTHORS = "Arboit F, Mangini LT, Gasparotto JC, Griebeler LB, Oliveira JO"
    ABSTRACT = "To evaluate serum triglyceride concentrations during target-controlled infusion (TCI) of propofol in healthy cats."

    def _paper(self, pid, **kw):
        base = {"id": pid, "title": self.TITLE, "authors": self.AUTHORS,
                "journal": "AJVR", "type": "vet", "date": "2026 Dec 7",
                "url": f"https://pubmed.ncbi.nlm.nih.gov/{pid}/",
                "abstract": self.ABSTRACT, "summary_ko": "[핵심 결론] 요약.",
                "specialty": ["마취/진통", "고양이"], "added_at": "2026-11-17"}
        base.update(kw)
        return base

    def test_normalize_ignores_case_whitespace_punctuation(self):
        self.assertEqual(
            fp.normalize_content_text("  Target-Controlled  Infusion of Propofol! "),
            fp.normalize_content_text("target-controlled infusion of propofol"))
        self.assertEqual(fp.content_key(self._paper("1")),
                         fp.content_key(self._paper("2", title=self.TITLE.upper(),
                                                    authors=self.AUTHORS.lower())))

    def test_dedupe_keeps_doi_entry(self):
        with_doi = self._paper("42901211", doi="10.2460/ajvr.26.05.0217")
        without_doi = self._paper("42896600", date="2026 Oct 19")
        out = fp.dedupe_papers([with_doi, without_doi])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["id"], "42901211")
        self.assertEqual(out[0]["doi"], "10.2460/ajvr.26.05.0217")

    def test_dedupe_keeps_doi_entry_regardless_of_order(self):
        with_doi = self._paper("42901211", doi="10.2460/ajvr.26.05.0217")
        without_doi = self._paper("42896600", date="2026 Oct 19")
        out = fp.dedupe_papers([without_doi, with_doi])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0]["id"], "42901211")

    def test_dedupe_fills_missing_fields_from_loser(self):
        winner = self._paper("1", doi="10.1/x")
        loser = self._paper("2", pmc_id="PMC99")
        out = fp.dedupe_papers([winner, loser])
        self.assertEqual(out[0].get("pmc_id"), "PMC99")

    def test_dedupe_does_not_merge_different_titles(self):
        a = self._paper("1")
        b = self._paper("2", title="A completely different study in dogs.")
        self.assertEqual(len(fp.dedupe_papers([a, b])), 2)

    def test_merge_treats_same_title_authors_as_existing(self):
        prev = [self._paper("42896600", date="2026 Oct 19")]
        fresh = [self._paper("42901211", date="2026 Dec 7",
                             doi="10.2460/ajvr.26.05.0217")]
        merged, added = fp.merge_papers(fresh, prev)
        self.assertEqual(added, 0)
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["doi"], "10.2460/ajvr.26.05.0217")
        self.assertEqual(merged[0]["summary_ko"], "[핵심 결론] 요약.")
        self.assertEqual(merged[0]["added_at"], "2026-11-17")

    def test_merge_dedupes_preexisting_previous_duplicates(self):
        prev = [self._paper("42901211", doi="10.2460/ajvr.26.05.0217"),
                self._paper("42896600", date="2026 Oct 19")]
        merged, added = fp.merge_papers([], prev)
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["id"], "42901211")


class ParsePubDateTest(unittest.TestCase):
    """P-8: 일·월 없는 날짜는 해당 기간의 첫날로 정규화한다."""

    def test_full_date_unchanged(self):
        self.assertEqual(fp.parse_pub_date("2026-11-05"), (2026, 11, 5))
        self.assertEqual(fp.parse_pub_date("2026 Nov 5"), (2026, 11, 5))

    def test_month_range_uses_first_month_first_day(self):
        self.assertEqual(fp.parse_pub_date("2026 Nov-Dec"), (2026, 11, 1))

    def test_month_only_uses_first_day(self):
        self.assertEqual(fp.parse_pub_date("2026 Nov"), (2026, 11, 1))

    def test_year_only_uses_jan_first(self):
        self.assertEqual(fp.parse_pub_date("2026"), (2026, 1, 1))

    def test_unparseable_sorts_last(self):
        self.assertEqual(fp.parse_pub_date(""), (0, 0, 0))
        self.assertEqual(fp.parse_pub_date("unknown"), (0, 0, 0))

    def test_month_only_not_before_first_day_of_same_month(self):
        # '2026 Nov'은 이제 (2026,11,1)로, 같은 달 1일 논문과 동점으로 정렬된다
        self.assertEqual(fp.parse_pub_date("2026 Nov"),
                         fp.parse_pub_date("2026 Nov 1"))


class CbExcerptTest(unittest.TestCase):
    """P-2: meta description이 비어도 원문 본문에서 발췌한다. 없는 내용은 만들지 않는다."""

    PAGE = """<html><head>
<meta name="description" content="">
<meta property="og:description" content="">
<script type="application/ld+json">{"@type": "Article", "description": ""}</script>
</head><body><main>
<p>PostPostPostEmailPrint</p>
<p>This content is provided by IDEXX. Clinician's Brief does not endorse any product.</p>
<p>A dog seems fine. Playing, eating, wagging its tail at the door. Then, almost overnight, everything changes. Weakness and pale gums led to an emergency visit.</p>
<p>That is how canine hemangiosarcoma usually shows up: late and without warning. It is one of the most aggressive cancers in veterinary medicine.</p>
</main></body></html>"""

    def test_meta_description_used_when_present(self):
        page = '<html><head><meta name="description" content="A short summary here."></head></html>'
        self.assertEqual(fp.cb_extract_excerpt(page), "A short summary here.")

    def test_empty_meta_falls_back_to_main_paragraphs(self):
        text = fp.cb_extract_excerpt(self.PAGE)
        self.assertIn("A dog seems fine.", text)
        self.assertIn("hemangiosarcoma", text)
        self.assertNotIn("PostPost", text)
        self.assertNotIn("provided by IDEXX", text)

    def test_split_byline_fragments_skipped(self):
        page = ('<html><body><main>'
                '<p>Joseph Bisignano, DVM, DACVIM, Pacific Coast Veterinary Specialists, Calabasas, California</p>'
                '<p>Eva Furrow, VMD, PhD, DACVIM, DACVNU, University of Minnesota</p>'
                '<p>Urinary tract disease spans a spectrum from self-limiting cystitis to life-threatening obstruction, and the approach to diagnosis varies greatly.</p>'
                '</main></body></html>')
        text = fp.cb_extract_excerpt(page)
        self.assertIn("Urinary tract disease spans", text)
        self.assertNotIn("Bisignano", text)
        self.assertNotIn("Furrow", text)

    def test_credit_and_byline_paragraphs_skipped(self):
        page = ('<html><body><main>'
                '<p>LinkedIn: LinkedIn.com/showcase/CliniciansBrief/ Sarah Pate - Producer &amp; Project Manager, Brief Studio Taylor Argo - Podcast Producer and Sound Editing Specialist</p>'
                '<p>Joseph Bisignano, DVM, DACVIM, Pacific Coast Veterinary Specialists, Calabasas, California Eva Furrow, VMD, PhD, DACVIM, DACVNU, University of Minnesota Leslie Hancock, DVM, Hill\u2019s Pet Nutrition</p>'
                '<p>Urinary tract disease spans a spectrum from self-limiting cystitis to life-threatening obstruction, and the approach to diagnosis varies greatly.</p>'
                '</main></body></html>')
        text = fp.cb_extract_excerpt(page)
        self.assertIn("Urinary tract disease spans", text)
        self.assertNotIn("LinkedIn", text)
        self.assertNotIn("Bisignano", text)

    def test_share_buttons_and_sponsor_merged_paragraph_skipped(self):
        page = ('<html><body><main>'
                '<p>PostPostPostEmailPrintSponsored by Vetoquinol Osteoarthritis (OA) does not wait for patients to get old, so why are we waiting to look for it?</p>'
                '<p>In this episode, a specialist joins the host to unpack why OA begins far earlier than we may think and which puppies warrant the closest watch.</p>'
                '</main></body></html>')
        text = fp.cb_extract_excerpt(page)
        self.assertIn("In this episode, a specialist joins", text)
        self.assertNotIn("PostPost", text)
        self.assertNotIn("Sponsored by", text)

    def test_nothing_found_returns_empty_not_fabricated(self):
        self.assertEqual(fp.cb_extract_excerpt("<html><body><main></main></body></html>"), "")
        self.assertEqual(fp.cb_extract_excerpt(""), "")


class AddedAtTest(unittest.TestCase):
    """수집일(added_at) 기록·보존·정렬 (미래 호수 날짜 문제 수정)."""

    def test_kst_today_format(self):
        self.assertRegex(fp.kst_today(), r'^\d{4}-\d{2}-\d{2}$')

    def test_kst_today_uses_kst_not_runner_utc(self):
        expected = (datetime.now(timezone.utc) + timedelta(hours=9)).strftime("%Y-%m-%d")
        self.assertEqual(fp.kst_today(), expected)

    def test_get_papers_marks_added_at_today(self):
        """네트워크 없이: 새로 수집된 논문에 실행일(KST)이 붙는다."""
        def fake_fetch(url):
            if "esearch" in url:
                return {"esearchresult": {"idlist": ["43106145"]}}
            return {"result": {"43106145": {
                "title": "Cats with pyothorax <b>retrospective</b>",
                "authors": [{"name": "Allen-Deal AG"}],
                "pubdate": "2026 Nov 28", "articleids": [],
            }}}

        def fake_efetch(ids, timeout=30):
            return ('<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID>43106145</PMID>'
                    '<Article><Abstract><AbstractText>Thirty-seven cats were reviewed.'
                    '</AbstractText></Abstract></Article></MedlineCitation></PubmedArticle>'
                    '</PubmedArticleSet>')

        old = (fp.fetch, fp.fetch_efetch_xml, fp.time.sleep)
        fp.fetch, fp.fetch_efetch_xml, fp.time.sleep = fake_fetch, fake_efetch, lambda *a: None
        try:
            papers = fp.get_papers(fp.JOURNALS[0])
        finally:
            fp.fetch, fp.fetch_efetch_xml, fp.time.sleep = old
        self.assertEqual(len(papers), 1)
        self.assertEqual(papers[0]["added_at"], fp.kst_today())
        self.assertEqual(papers[0]["date"], "2026 Nov 28")

    def test_merge_keeps_existing_added_at(self):
        prev = [{"id": "43000001", "added_at": "2026-11-20", "title": "old",
                 "summary_ko": "[핵심 결론] 요약.", "specialty": ["심장"]}]
        fresh = [{"id": "43000001", "added_at": "2026-11-29", "title": "new"}]
        merged, added = fp.merge_papers(fresh, prev)
        self.assertEqual(added, 0)
        self.assertEqual(merged[0]["added_at"], "2026-11-20")
        self.assertEqual(merged[0]["title"], "new")
        self.assertEqual(merged[0]["summary_ko"], "")
        self.assertEqual(merged[0]["_qa"]["flags"], ["source-changed"])

    def test_merge_does_not_invent_added_at_for_legacy_entry(self):
        prev = [{"id": "43000002", "title": "legacy"}]
        fresh = [{"id": "43000002", "added_at": fp.kst_today(), "title": "legacy"}]
        merged, _ = fp.merge_papers(fresh, prev)
        self.assertEqual(merged[0]["added_at"], "")

    def test_merge_counts_new_paper(self):
        merged, added = fp.merge_papers([{"id": "9", "added_at": "2026-11-29"}], [])
        self.assertEqual(added, 1)
        self.assertEqual(merged[0]["added_at"], "2026-11-29")

    def test_sort_today_added_above_future_dated_old_paper(self):
        future = {"id": "42833272", "date": "2026 Dec 1", "added_at": "2026-11-17"}
        new = {"id": "43106145", "date": "2026 Nov 28", "added_at": "2026-11-29"}
        ordered = fp.sort_papers([future, new])
        self.assertEqual([p["id"] for p in ordered], ["43106145", "42833272"])

    def test_sort_same_added_day_uses_pub_date(self):
        older = {"id": "1", "date": "2026 Nov 25", "added_at": "2026-11-29"}
        newer = {"id": "2", "date": "2026 Nov 28", "added_at": "2026-11-29"}
        ordered = fp.sort_papers([older, newer])
        self.assertEqual([p["id"] for p in ordered], ["2", "1"])

    def test_sort_legacy_without_added_at_sinks_but_keeps_date_order(self):
        legacy_new = {"id": "a", "date": "2026 Dec 1"}
        legacy_old = {"id": "b", "date": "2026 Nov 1"}
        added = {"id": "c", "date": "2020 Jan 1", "added_at": "2026-11-29"}
        ordered = fp.sort_papers([legacy_old, added, legacy_new])
        self.assertEqual([p["id"] for p in ordered], ["c", "a", "b"])

    def test_sort_all_legacy_keeps_old_behaviour(self):
        a = {"id": "a", "date": "2026 Nov 1"}
        b = {"id": "b", "date": "2026 Dec 1"}
        self.assertEqual([p["id"] for p in fp.sort_papers([a, b])], ["b", "a"])

    def test_cb_merge_keeps_first_seen_added_at(self):
        prev = [{"url": "https://x/1", "date": "2026-11-20", "added_at": "2026-11-20",
                 "summary_ko": "[핵심 결론] 요약.", "specialty": ["심장"]}]
        fresh = [{"url": "https://x/1", "date": "2026-11-29", "added_at": "2026-11-29",
                  "title": "t"}]
        merged, added = fp.merge_cb_articles(fresh, prev)
        self.assertEqual(added, 0)
        self.assertEqual(merged[0]["added_at"], "2026-11-20")
        self.assertEqual(merged[0]["date"], "2026-11-20")

    def test_cb_legacy_item_gets_added_at_from_date(self):
        prev = [{"url": "https://x/2", "date": "2026-11-21"}]
        merged, _ = fp.merge_cb_articles([], prev)
        self.assertEqual(merged[0]["added_at"], "2026-11-21")


class PapersJsonAddedAtDataTest(unittest.TestCase):
    """저장된 papers.json 자체가 수집일을 갖고 그 순서로 정렬돼 있는지(파일이 있을 때만)."""

    def _data(self):
        import json
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "papers.json")
        if not os.path.exists(path):
            self.skipTest("papers.json 없음")
        with open(path, encoding="utf-8") as f:
            return json.load(f)

    def test_every_item_has_added_at(self):
        data = self._data()
        missing = [p.get("id") or p.get("url") for group in ("papers", "clinicians_brief")
                   for p in data.get(group, [])
                   if not re.match(r'^\d{4}-\d{2}-\d{2}$', str(p.get("added_at") or ""))]
        self.assertEqual(missing, [])

    def test_papers_are_sorted_by_added_at_then_date(self):
        data = self._data()
        keys = [fp.paper_sort_key(p) for p in data.get("papers", [])]
        self.assertEqual(keys, sorted(keys, reverse=True))

    def test_newest_added_papers_are_at_top_even_with_future_pub_date(self):
        data = self._data()
        papers = data.get("papers", [])
        if not papers:
            self.skipTest("논문 없음")
        latest = max(str(p.get("added_at") or "") for p in papers)
        first_older = next((i for i, p in enumerate(papers)
                            if str(p.get("added_at") or "") != latest), len(papers))
        self.assertTrue(all(str(p.get("added_at")) == latest for p in papers[:first_older]))
        # 미래 호수 날짜(발행일이 가장 미래) 논문이 최신 수집일 논문보다 위에 있으면 안 된다
        future = max(papers, key=lambda p: fp.parse_pub_date(p.get("date")))
        if str(future.get("added_at") or "") != latest:
            self.assertGreater(papers.index(future), 0)
            self.assertNotEqual(papers[0].get("id"), future.get("id"))


class PapersJsonTest(unittest.TestCase):
    """저장된 papers.json에 원문 JSON이 남아 있지 않은지 확인(파일이 있을 때만)."""

    def test_no_raw_json_in_papers_json(self):
        path = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "papers.json")
        if not os.path.exists(path):
            self.skipTest("papers.json 없음")
        import json
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        broken = [p.get("id") for p in data.get("papers", []) if fp.looks_like_raw_json(p.get("summary_ko"))]
        broken += [a.get("id") for a in data.get("clinicians_brief", []) if fp.looks_like_raw_json(a.get("summary_ko"))]
        self.assertEqual(broken, [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
