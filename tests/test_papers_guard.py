"""Offline publication tests. No credentials or external requests."""
import json
import os
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import fetch_papers as fp
import summary_guard as guard


def response(text, stop="end_turn"):
    return {"content":[{"type":"text","text":text}], "stop_reason":stop}


def candidate(summary):
    return response(json.dumps({"specialty":["마취/진통"], "summary_ko":summary}))


def verify(**changes):
    return response(json.dumps({**dict.fromkeys(guard.CHECKS,True),**changes}))


class GuardTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Synthetic fixture stays testable even if the live card is absent or held.
        cls.good=("[핵심 결론] 건강한 수컷 고양이의 중성화 수술 전 메데토미딘 비강 내(IN) 투여는 "
                  "근육 내(IM) 투여보다 진정 효과가 나타나는 시점이 늦고 지속시간이 짧았다.\n"
                  "[방법·수치] 26마리에게 40 µg/kg을 IN(16마리) 또는 IM(10마리)으로 투여했다. "
                  "최대 점수와 도달 시간은 IN군 14점·20분, IM군 16점·18분이었다.\n"
                  "[임상 적용·한계] 두 군 모두 심박수가 유의하게 감소했다. 비강 투여 직후 재채기·삼킴·구토가 "
                  "증가했다. 고위험군의 안전성은 평가하지 않았다.")
        cls.cat={"id":"111","type":"vet","title":"Medetomidine in healthy male cats before neutering",
                 "abstract":("26 healthy cats received 40 µg/kg intranasal IN (16 cats) or intramuscular IM (10 cats). "
                             "Maximum sedation score was higher and achieved earlier in cats in the IM group. "
                             "CSSmax 16 (range 13-17) at TCSSmax 18 min for IM vs 14 (range 9-17) at 20 min. "
                             "HR significantly decreased. Events included sneezing, swallowing and vomiting."),
                 "summary_ko":cls.good}

    def errors(self, note):
        return guard.issues(self.cat["title"],self.cat["abstract"],note)

    def test_published_cat_record(self):
        self.assertEqual(self.errors(self.good),[])
        self.assertNotIn("신경수술",self.good)
        for token in ("중성화","16마리","10마리","26마리","14점","20분","16점","18분","심박수","재채기","구토"):
            self.assertIn(token,self.good)

    def test_reject_neurosurgery(self):
        self.assertTrue(self.errors(self.good.replace("중성화 수술","신경외과 수술")))

    def test_reject_risk_expansion_and_allow_limitation(self):
        self.assertIn("population",self.errors(self.good+" 고위험 고양이에도 유용할 수 있다."))

    def test_units_and_translation(self):
        for u in ("μg/kg","mcg/kg","µg kg⁻¹","ug per kg"):
            self.assertEqual(self.errors(self.good.replace("µg/kg",u)),[],u)
        for bad in ("40 mg/kg","4 µg/kg","40 µg/kg/min","40 µg","40 ng/kg"):
            self.assertTrue(self.errors(self.good.replace("40 µg/kg",bad)),bad)

    def test_group_count_and_reversal(self):
        for a,b in (("비강 내(IN)","비강 내(IM)"),("16마리","10마리"),("26마리","25마리"),("심박수가 유의하게 감소","심박수가 유의하게 증가"),("구토","")):
            self.assertTrue(self.errors(self.good.replace(a,b)))

    def test_terms(self):
        for src,bad in (("atrial flutter","심방세동"),("stroke volume","뇌졸중용적"),
                        ("false-positive","위음성"),("continence","대륙성"),
                        ("MMVD","심근층판막질환"),("HCM","급성심근병")):
            self.assertTrue(any(x.startswith("term:") for x in guard.issues("",src,bad)))

    def test_numeric_boundaries(self):
        self.assertIn("percentage",guard.issues("","9%","19%"))
        self.assertIn("negative-sign",guard.issues("","[0.4-5.2%]","95% CI −0.4%~5.2%"))
        self.assertIn("risk-increment",guard.issues("","per 0.1 unit","1단위당 1.28"))
        self.assertIn("interval",guard.issues("","10 mg/kg IV q 24 h","10 mg/kg 8시간 간격"))
        self.assertIn("dose-unit-rate",guard.issues("","1 µg kg-1 minute-1","1 µg/kg/h"))

    def test_simulation_and_antibiotic_claims(self):
        self.assertIn("inference",guard.issues("","Monte Carlo simulations","신독성을 예방할 수 있다."))
        self.assertIn("prophylaxis",guard.issues("","culture positivity","예방적 항생제를 고려한다."))
        self.assertIn("drug-combination",guard.issues("","sacubitril","ACE 억제제와 병용한다."))

    def test_preserve_superscript(self):
        xml="<PubmedArticle><PMID>1</PMID><AbstractText>10<sup>-3</sup></AbstractText></PubmedArticle>"
        self.assertEqual(fp.parse_efetch(xml)["1"]["abstract"],"10^-3")

    def run_batch(self,*fake):
        p={**self.cat,"summary_ko":""}
        with patch.object(fp,"ANTHROPIC_API_KEY","mock"),patch.object(fp,"call_claude",side_effect=fake) as call:
            fp.summarize_papers([p])
            return p["summary_ko"],call.call_count

    def test_accept_only_two_pass(self):
        self.assertEqual(self.run_batch(candidate(self.good),verify()),(self.good,2))

    def test_reject_before_independent_review(self):
        bad = candidate(self.good.replace("중성화", "신경"))
        self.assertEqual(self.run_batch(bad, bad, bad), ("", 3))
        self.assertEqual(self.run_batch(bad, candidate(self.good), verify()), (self.good, 3))

    def test_no_publish_on_disagreement_or_service_error(self):
        for verdict in (verify(adverse_events="true"),response("{}"),
                        response("not-json"),response("{}","max_tokens"),TimeoutError()):
            self.assertEqual(self.run_batch(candidate(self.good),verdict,verdict,verdict),("",4))
        # A real negative vote must not be retried on the same note.
        same = candidate(self.good)
        self.assertEqual(self.run_batch(same,verify(numbers_groups=False),same,same),("",4))

    def test_keep_verified_summary_on_merge_without_api_calls(self):
        fresh={**self.cat,"summary_ko":"","specialty":[]}
        items,_=fp.merge_papers([fresh],[self.cat])
        with patch.object(fp,"call_claude") as call:
            fp.summarize_papers(items)
            call.assert_not_called()
        self.assertEqual(items[0]["summary_ko"],self.good)

    def test_no_auto_publish_on_repair(self):
        p={**self.cat,"summary_ko":json.dumps({"summary_ko":self.good})}
        fp.repair_paper_summaries([p],verbose=False,publish=True)
        self.assertEqual(p["summary_ko"],"")

    def test_cb_teaser_not_summarized(self):
        with patch.object(fp,"call_claude") as call:
            self.assertEqual(fp.checked_summary({"type":"cb","abstract":"Explore medication options."})[0],"")
            call.assert_not_called()

    def test_fixed_case_stays_guarded_in_real_archive(self):
        data=json.loads((ROOT/"papers.json").read_text(encoding="utf8"))
        p=next((p for p in data["papers"] if p["id"]=="42768427"), None)
        if p and p.get("summary_ko"):
            self.assertTrue(fp.current_note(p))
            self.assertNotIn("신경수술",p["summary_ko"].replace(" ",""))
            self.assertEqual(guard.issues(p["title"],p["abstract"],p["summary_ko"]),[])

    def test_dose_ranges_and_rates(self):
        for a,b in (("2 mg","20 mg"),("0.1–0.2 mg/kg","1–0.2 mg/kg"),
                    ("1 mL/kg/min","1 mL/kg/시간"), ("1 mL/kg/min","1 mL/kg/월"),
                    ("2 mg/kg","2 mg"), ("2 mg","2 µg"), ("2 U/kg","2 IU/kg")):
            with self.subTest(b=b):
                self.assertTrue({"dose-unit-rate","unparsed-dose"}.intersection(guard.issues("",a,b)))
        for a,b in (("1 mL/kg/min","1 mL/kg/분"),("1 µg/kg","1 ㎍/kg"),
                    ("0.1 to 0.2 mg/kg","0.1~0.2 mg/kg"),("0.3 mg/m^2","0.3 mg/m²")):
            self.assertEqual(guard.quantities(guard.norm(a)),guard.quantities(guard.norm(b)))

    def test_sizes_and_group_directions(self):
        self.assertIn("sample-size", guard.issues("","12 dogs","21마리"))
        self.assertNotIn("sample-size", guard.issues("","1,015 dogs","1,015마리"))
        self.assertIn("sedation-direction",self.errors(self.good.replace("시점이 늦고","시점이 빠르고")))
        self.assertIn("score-time:im",self.errors(self.good.replace("18분","20분")))
        self.assertIn("score-time:in",self.errors(self.good.replace("14점","16점")))

    def test_review_even_without_specialty(self):
        note="[핵심 결론] 자료를 분석했다.\n[방법·수치] 관찰 연구였다.\n[임상 적용·한계] 확증이 필요하다."
        row={"id":"99","title":"Observations","abstract":"An observational study.","specialty":[]}
        with patch.object(fp,"ANTHROPIC_API_KEY","mock"),patch.object(fp,"call_claude",
                side_effect=[response(json.dumps({"summary_ko":note})),verify(scope_limitations=False),
                             candidate(note),candidate(note)]) as call:
            fp.summarize_papers([row])
            self.assertEqual(call.call_count,4)
            self.assertEqual(row["summary_ko"],"")
            self.assertIn("scope_limitations",row["_qa"]["flags"])

    def test_excerpt_tail_is_bound(self):
        abstract="A study in cats. "*150+"Conclusion A."
        p=dict(self.cat,abstract=abstract)
        fp.stamp(p,"checked")
        edited=dict(p,abstract=abstract[:-2]+"B.")
        self.assertFalse(fp.current_note(edited))
        fp.trim_abstracts([p])
        self.assertTrue(fp.current_note(p))
        for value in (abstract[:-2]+"B.",p["abstract"]):
            items,_=fp.merge_papers([{"id":p["id"],"abstract":value}], [p])
            self.assertEqual(items[0]["summary_ko"],"")
        items,_=fp.merge_papers([{"id":p["id"],"abstract":abstract}], [p])
        self.assertEqual(items[0]["summary_ko"],self.good)

    def test_no_retry_using_partial_abstract(self):
        p=dict(self.cat,abstract="An observation. "*180+"Results.")
        fp.stamp(p,"checked")
        fp.trim_abstracts([p])
        p["summary_ko"]="수정된 요약"
        with patch.object(fp,"ANTHROPIC_API_KEY","mock"),patch.object(fp,"call_claude") as call:
            fp.summarize_papers([p])
            call.assert_not_called()
        self.assertEqual(p["summary_ko"],"")
        self.assertIn("full",p["_qa"])

    def test_publishing_stops_if_record_edited(self):
        p=dict(self.cat)
        fp.stamp(p,"edited")
        data={"papers":[p]}
        self.assertNotIn("_qa",fp.web_split(data)[0]["papers"][0])
        p["summary_ko"]="교체된 요약"
        self.assertRaises(ValueError,fp.web_split,data)
        p["summary_ko"]=self.good
        p["abstract"]+=" An updated conclusion."
        self.assertRaises(ValueError,fp.web_split,data)

    def test_exponents_cannot_be_ignored(self):
        self.assertNotEqual(fp._digest("10^-3"),fp._digest("10-3"))
        self.assertEqual(fp._digest("40   µg/kg"),fp._digest("40 µg/kg"))

    def test_cb_source_change_and_missing_key(self):
        old={"id":"cb_1","type":"cb","title":"T","url":"https://example.org/",
             "abstract":"Old details.","summary_ko":self.good}
        fp.stamp(old,"edited")
        rows,_=fp.merge_cb_articles([dict(old,abstract="Updated details.")],[old])
        with patch.object(fp,"ANTHROPIC_API_KEY",""),patch.object(fp,"call_claude") as call:
            fp.summarize_papers(rows)
            call.assert_not_called()
        self.assertEqual(rows[0]["summary_ko"],"")
        self.assertEqual(rows[0]["_qa"]["flags"],["source-changed"])

    def test_malformed_candidate_or_duplicate_votes(self):
        raw=json.dumps({"summary_ko":self.good})
        for broken in (response(raw[:-1]),response('{"summary_ko":"x",'+raw[1:])):
            self.assertEqual(self.run_batch(broken,broken,broken),("",3))
            self.assertEqual(self.run_batch(broken,candidate(self.good),verify()),(self.good,3))
        bad=verify()
        vote=bad["content"][0]
        vote["text"]='{"adverse_events":false,'+vote["text"][1:]
        self.assertEqual(self.run_batch(candidate(self.good),bad,bad,bad),("",4))

    def test_daily_recovery_even_after_three_failed_runs(self):
        row=dict(self.cat,summary_ko="")
        with patch.object(fp,"ANTHROPIC_API_KEY","mock"),patch.object(fp,"call_claude",
                return_value=candidate(self.good.replace("중성화","신경"))) as call:
            for i in range(3):
                fp.summarize_papers([row])
            self.assertEqual(call.call_count,9)
            self.assertEqual(row["_qa"]["attempts"],3)
            call.side_effect=[candidate(self.good),verify()]
            fp.summarize_papers([row])
            self.assertEqual(row["_qa"]["state"],"checked")
            self.assertEqual(row["summary_ko"],self.good)
            fp.summarize_papers([row])
            self.assertEqual(call.call_count,11)

    def test_service_failure_does_not_spend_clinical_retries(self):
        row=dict(self.cat,summary_ko="")
        with patch.object(fp,"ANTHROPIC_API_KEY","mock"),patch.object(fp,"call_claude",
                side_effect=[candidate(self.good),TimeoutError(),TimeoutError(),TimeoutError(),
                             candidate(self.good),verify()]):
            fp.summarize_papers([row])
            self.assertEqual(row["_qa"]["attempts"],0)
            self.assertFalse(row["summary_ko"])
            fp.summarize_papers([row])
            self.assertEqual(row["_qa"]["state"],"checked")

    def test_retry_only_interrupted_review_with_larger_limit(self):
        row = dict(self.cat, summary_ko="")
        with patch.object(fp, "ANTHROPIC_API_KEY", "mock"), patch.object(fp, "call_claude",
                side_effect=[candidate(self.good),response("{}", "max_tokens"),verify()]) as call:
            fp.summarize_papers([row])
        self.assertEqual(row["summary_ko"],self.good)
        self.assertEqual(row["_qa"]["state"],"checked")
        self.assertEqual(call.call_count,3)
        a,b=[json.loads(x.args[0]) for x in call.call_args_list[1:]]
        self.assertGreater(b["max_tokens"], a["max_tokens"])
        self.assertEqual(a["messages"],b["messages"])
        for glitch in (TimeoutError(),response("not-json"),verify(numbers_groups=1)):
            self.assertEqual(self.run_batch(candidate(self.good),glitch,verify()),(self.good,3))

    def test_percentage_regenerated_from_source_and_checked(self):
        row = dict(self.cat, summary_ko="")
        with patch.object(fp, "ANTHROPIC_API_KEY", "mock"), patch.object(fp, "call_claude",
                side_effect=[candidate(self.good+" 77%"),candidate(self.good),verify()]) as call:
            fp.summarize_papers([row])
        self.assertEqual(row["summary_ko"],self.good)
        followup=json.loads(call.call_args_list[1].args[0])["messages"][0]["content"]
        self.assertIn("percentage",followup)
        self.assertIn(row["abstract"],followup)
        self.assertNotIn("77%",followup)

    def test_failed_content_review_gets_rewrite_and_new_verdict(self):
        first = self.good.replace("IN군","피하군")
        self.assertEqual(self.run_batch(candidate(first),verify(numbers_groups=False),
                                        candidate(self.good),verify()),(self.good,4))

    def test_restore_only_matching_complete_abstract(self):
        full = self.cat["abstract"] * 15
        row = dict(self.cat, summary_ko="", abstract=full)
        fp.stamp(row,"held",["review-incomplete"])
        fp.trim_abstracts([row])
        short = row["abstract"]
        self.assertNotEqual(full,short)
        with patch.object(fp,"fetch_abstracts_by_pmids",
                side_effect=[{},{"111":{"abstract":full+" new tail"}},{"111":{"abstract":full}}]) as fetch:
            for expected in (short,short,full,full):
                fp.restore_held_abstracts([row])
                self.assertEqual(row["abstract"],expected)
            self.assertEqual(fetch.call_count,3)

    def test_issue_labels_do_not_expose_review_metadata(self):
        for reason, expected in (("percentage","numbers"),("review-incomplete","service"),
                                  ("source-incomplete","source"),("scope_limitations","verification")):
            row=dict(self.cat,summary_ko="")
            fp.stamp(row,"held",[reason])
            public=fp.web_split({"papers":[row]})[0]["papers"][0]
            self.assertEqual(public["summary_issue"],expected)
            self.assertNotIn("_qa",public)

    def test_missing_summary_warns_but_available_notes_do_not(self):
        row = dict(self.cat, summary_ko="  ")
        fp.stamp(row, "held", ["percentage"])
        with patch.dict(os.environ, {"GITHUB_ACTIONS": "true", "GITHUB_STEP_SUMMARY": ""}), patch("builtins.print") as log:
            fp.held_report({"papers":[row,self.cat], "clinicians_brief":[]})
            output = "\n".join(c.args[0] for c in log.call_args_list)
            self.assertIn("::warning", output)
            self.assertIn("누락 1건 / 전체 2건", output)
            self.assertIn("pubmed.ncbi.nlm.nih.gov/111/", output)
            self.assertIn("수치·단위", output)
            log.reset_mock()
            fp.held_report({"papers":[self.cat], "clinicians_brief":[]})
            self.assertNotIn("::warning", str(log.call_args_list))

    def test_web_matches_source(self):
        data=json.loads((ROOT/"papers.json").read_text(encoding="utf8"))
        index,abstracts=fp.web_split(data)
        self.assertEqual(index,json.loads((ROOT/"papers-index.json").read_text(encoding="utf8")))
        self.assertEqual(abstracts,json.loads((ROOT/"papers-abstracts.json").read_text(encoding="utf8")))

if __name__=="__main__":
    unittest.main()
