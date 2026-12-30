"""Regression tests for the daily publisher. Only simulated API responses."""
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import fetch_papers as fp
import summary_guard as guard


def answer(obj, stop="end_turn"):
    return {"stop_reason": stop, "content": [{"type": "text", "text": json.dumps(obj)}]}


class RecoveryTests(unittest.TestCase):
    paper = {"id": "1", "type": "vet", "title": "Cats", "abstract": "Twenty-one of 24 cats improved."}
    fields = {"conclusion": "고양이에서 개선이 관찰됐다.", "methods_results": "24마리 중 21마리에서 개선됐다.",
              "clinical_limits": "장기 결과는 확인되지 않았다."}
    good = "\n".join(k + " " + v for k, v in zip(guard.LABELS, fields.values()))
    votes = dict.fromkeys(guard.CHECKS, True)

    def run_daily(self, *responses):
        row = dict(self.paper)
        with patch.object(fp, "call_claude", side_effect=responses) as send, patch.object(fp, "ANTHROPIC_API_KEY", "mock"):
            fp.summarize_papers([row], recover=True)
        self.assertEqual(send.call_count, len(responses))
        self.assertTrue(fp.current_note(row))
        return row, [json.loads(x.args[0]) for x in send.call_args_list]

    def test_number_words(self):
        for src, n in (("twenty-one", 21), ("forty", 40), ("ninety nine", 99)):
            self.assertFalse(guard.unsupported_counts(src, f"{n}마리"))
        self.assertEqual(guard.unsupported_counts("twenty-one cats", "20마리 1마리 22마리"), {"20", "1", "22"})

    def test_format_recovery_requires_independent_verdict(self):
        row, requests = self.run_daily(answer({"summary_ko": self.good}), *[answer({})]*3,
                                       answer(self.fields), answer(self.votes))
        self.assertEqual(row["summary_ko"], self.good)
        for req in requests:
            schema = req["output_config"]["format"]["schema"]
            self.assertFalse(schema["additionalProperties"])
            self.assertEqual(set(schema["required"]), set(schema["properties"]))
        self.assertEqual(set(requests[-2]["output_config"]["format"]["schema"]["required"]), set(self.fields))
        self.assertEqual(set(requests[-1]["output_config"]["format"]["schema"]["required"]), set(guard.CHECKS))

    def test_bad_count_regenerated_and_rechecked(self):
        bad = answer({"summary_ko": self.good.replace("21마리", "22마리")})
        row, _ = self.run_daily(bad, bad, bad, answer(self.fields), answer(self.votes))
        self.assertEqual(row["summary_ko"], self.good)
        for corrupt in (answer(self.fields, "max_tokens"), answer({}), answer(dict(self.fields, methods_results="22마리"))):
            row, _ = self.run_daily(bad, bad, bad, corrupt)
            self.assertFalse(row["summary_ko"])
        row, _ = self.run_daily(bad, bad, bad, answer(self.fields), answer(dict(self.votes, numbers_groups=False)))
        self.assertFalse(row["summary_ko"])

    def test_no_second_vote_on_rejected_note(self):
        note = answer({"summary_ko": self.good})
        row, _ = self.run_daily(note, answer(dict(self.votes, numbers_groups=False)), note, note, answer(self.fields))
        self.assertFalse(row["summary_ko"])

    def test_unsupported_schema_keeps_validators(self):
        error = HTTPError("test", 400, "unsupported", None, None)
        row, reqs = self.run_daily(error, answer({"summary_ko": self.good}), error, answer(self.votes))
        self.assertNotIn("output_config", reqs[1])
        self.assertNotIn("output_config", reqs[3])
        self.assertEqual(row["summary_ko"], self.good)

    def test_fence_is_only_accepted_around_single_complete_object(self):
        for obj, expected in ((self.votes, []), (dict(self.votes, adverse_events=False), ["adverse_events"]),
                              (dict(self.votes, numbers_groups="true"), ["review-format"])):
            response = answer(obj)
            block = response["content"][0]
            block["text"] = "```json\n" + block["text"] + "\n```"
            self.assertEqual(guard.review_issues(response), expected)
            block["text"] += " extra"
            self.assertEqual(guard.review_issues(response), ["review-format"])

    def test_non_korean_and_placeholder_not_publishable(self):
        for value in ("Pending", "한국어 요약 검토 대기"):
            note = "\n".join(label + " " + value for label in guard.LABELS)
            self.assertIn("format", guard.issues("", "", note))
