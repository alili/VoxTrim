import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

SIDECAR_DIR = Path(__file__).resolve().parent
if str(SIDECAR_DIR) not in sys.path:
    sys.path.insert(0, str(SIDECAR_DIR))

import xfyun_client  # noqa: E402


class XfyunClientTests(unittest.TestCase):
    def test_wpgs_append_and_replace(self) -> None:
        pages = {}
        txt1 = xfyun_client.parse_xfyun_iat_wpgs(
            pages,
            {"sn": 1, "pgs": "apd", "ws": [{"cw": [{"w": "你好"}]}, {"cw": [{"w": "世界"}]}]},
        )
        self.assertEqual(txt1, "你好世界")

        txt2 = xfyun_client.parse_xfyun_iat_wpgs(
            pages,
            {"sn": 2, "pgs": "apd", "ws": [{"cw": [{"w": "测试"}]}]},
        )
        self.assertEqual(txt2, "你好世界测试")

        txt3 = xfyun_client.parse_xfyun_iat_wpgs(
            pages,
            {"sn": 3, "pgs": "rpl", "rg": [1, 2], "ws": [{"cw": [{"w": "你好，世界测试！"}]}]},
        )
        self.assertEqual(txt3, "你好，世界测试！")

    def test_voiceprint_diarization_clusters_two_speakers(self) -> None:
        samples = np.zeros(16000 * 10, dtype=np.float32)
        raw_tokens = [
            {"text": "哈喽", "startMs": 0, "endMs": 1000},
            {"text": "大家好", "startMs": 1000, "endMs": 2600},
            {"text": "谢谢", "startMs": 3600, "endMs": 4600},
            {"text": "邀请", "startMs": 4600, "endMs": 6200},
            {"text": "不客气", "startMs": 7200, "endMs": 9600},
        ]

        calls = []

        def fake_vp(_proxy, _token, func, payload, timeout_sec=15.0):
            calls.append((func, payload.get("featureId")))
            if func == "createGroup":
                return {"ok": True, "result": {}}
            if func == "createFeature":
                return {"ok": True, "result": {"featureId": payload["featureId"]}}
            if func == "searchFea":
                # 2nd segment differs (score 0.25 -> new spk_2), 3rd matches spk_1 (0.88)
                search_idx = sum(1 for f, _ in calls if f == "searchFea")
                if search_idx == 1:
                    return {"ok": True, "result": {"scoreList": [{"featureId": "spk_1", "score": 0.25}]}}
                return {"ok": True, "result": {"scoreList": [{"featureId": "spk_1", "score": 0.88}]}}
            if func == "deleteGroup":
                return {"ok": True, "result": {}}
            return {"ok": True, "result": {}}

        with patch.object(xfyun_client, "call_xfyun_voiceprint", side_effect=fake_vp):
            sp_order, segs, by_sp = xfyun_client.diarize_single_track_with_xfyun_voiceprint(
                samples,
                raw_tokens,
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok_1",
            )

        self.assertEqual(sp_order, ["spk_1", "spk_2"])
        self.assertEqual(len(segs), 3)
        self.assertEqual(segs[0][2], "spk_1")
        self.assertEqual(segs[1][2], "spk_2")
        self.assertEqual(segs[2][2], "spk_1")
        self.assertEqual(len(by_sp["spk_1"]), 3)
        self.assertEqual(len(by_sp["spk_2"]), 2)
        self.assertEqual(calls[-1][0], "deleteGroup")


if __name__ == "__main__":
    unittest.main()
