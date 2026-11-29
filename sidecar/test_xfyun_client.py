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
                use_saved_voiceprints=False,
            )

        self.assertEqual(sp_order, ["spk_1", "spk_2"])
        self.assertEqual(len(segs), 3)
        self.assertEqual(segs[0][2], "spk_1")
        self.assertEqual(segs[1][2], "spk_2")
        self.assertEqual(segs[2][2], "spk_1")
        self.assertEqual(len(by_sp["spk_1"]), 3)
        self.assertEqual(len(by_sp["spk_2"]), 2)
        self.assertEqual(calls[-1][0], "deleteGroup")

    def test_extract_best_speaker_sample_selects_voiced_region_and_concatenates_short_segments(self) -> None:
        sr = 16000
        samples = np.zeros(sr * 10, dtype=np.float32)
        t1 = np.linspace(0, 0.8, int(sr * 0.8), endpoint=False, dtype=np.float32)
        t2 = np.linspace(0, 0.9, int(sr * 0.9), endpoint=False, dtype=np.float32)
        samples[sr * 1 : sr * 1 + len(t1)] = 0.25 * np.sin(2 * np.pi * 220 * t1)
        samples[sr * 4 : sr * 4 + len(t2)] = 0.35 * np.sin(2 * np.pi * 330 * t2)

        b64, dur_ms = xfyun_client.extract_best_speaker_sample_pcm16_b64(
            samples,
            segments_ms=[(1000, 1800), (4000, 4900), (7000, 8000)],
        )
        self.assertTrue(len(b64) > 100)
        self.assertGreaterEqual(dur_ms, 1500)

    def test_extract_best_speaker_sample_raises_on_silence_or_too_short(self) -> None:
        silence = np.zeros(16000 * 5, dtype=np.float32)
        with self.assertRaises(RuntimeError):
            xfyun_client.extract_best_speaker_sample_pcm16_b64(silence)

        short_tone = 0.2 * np.sin(2 * np.pi * 200 * np.linspace(0, 0.5, 8000, dtype=np.float32))
        with self.assertRaises(RuntimeError):
            xfyun_client.extract_best_speaker_sample_pcm16_b64(short_tone)

    def test_diarize_reuses_saved_voiceprints_without_temp_group(self) -> None:
        samples = np.zeros(16000 * 10, dtype=np.float32)
        raw_tokens = [
            {"text": "哈喽", "startMs": 0, "endMs": 1000},
            {"text": "大家好", "startMs": 1000, "endMs": 2600},
            {"text": "谢谢", "startMs": 3600, "endMs": 4600},
            {"text": "邀请", "startMs": 4600, "endMs": 6200},
        ]
        saved_profiles = [
            {"id": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host"},
            {"id": "p2", "featureId": "vp_guest1", "speakerName": "李四", "role": "guest"},
        ]
        match_calls = 0

        def fake_match(*_args, **_kwargs):
            nonlocal match_calls
            match_calls += 1
            if match_calls == 1:
                return [{"profileId": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host", "score": 0.91}]
            return [{"profileId": "p2", "featureId": "vp_guest1", "speakerName": "李四", "role": "guest", "score": 0.87}]

        vp_calls = []

        def fake_vp(*_args, **_kwargs):
            vp_calls.append(True)
            return {"ok": True}

        speaker_meta = {}
        with (
            patch.object(xfyun_client, "fetch_saved_xfyun_voiceprints", return_value=saved_profiles),
            patch.object(xfyun_client, "match_xfyun_voiceprint_profiles", side_effect=fake_match),
            patch.object(xfyun_client, "call_xfyun_voiceprint", side_effect=fake_vp),
        ):
            sp_order, segs, _by_sp = xfyun_client.diarize_single_track_with_xfyun_voiceprint(
                samples,
                raw_tokens,
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok_1",
                speaker_meta_out=speaker_meta,
            )

        self.assertEqual(vp_calls, [])
        self.assertEqual(sp_order, ["vp_vp_host1", "vp_vp_guest1"])
        self.assertEqual(speaker_meta["vp_vp_host1"]["name"], "张三")
        self.assertEqual(speaker_meta["vp_vp_guest1"]["name"], "李四")
        self.assertEqual(len(segs), 2)

    def test_diarize_hybrid_saved_and_unknown_speakers(self) -> None:
        samples = np.zeros(16000 * 10, dtype=np.float32)
        raw_tokens = [
            {"text": "大家好", "startMs": 0, "endMs": 2600},
            {"text": "我是新嘉宾", "startMs": 3600, "endMs": 6200},
        ]
        saved_profiles = [
            {"id": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host"},
        ]
        match_calls = 0

        def fake_match(*_args, **_kwargs):
            nonlocal match_calls
            match_calls += 1
            if match_calls == 1:
                return [{"profileId": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host", "score": 0.9}]
            return [{"profileId": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host", "score": 0.2}]

        vp_funcs = []

        def fake_vp(_proxy, _token, func, payload, timeout_sec=15.0):
            vp_funcs.append(func)
            if func == "createFeature":
                return {"ok": True, "result": {"featureId": payload["featureId"]}}
            return {"ok": True, "result": {}}

        speaker_meta = {}
        with (
            patch.object(xfyun_client, "fetch_saved_xfyun_voiceprints", return_value=saved_profiles),
            patch.object(xfyun_client, "match_xfyun_voiceprint_profiles", side_effect=fake_match),
            patch.object(xfyun_client, "call_xfyun_voiceprint", side_effect=fake_vp),
        ):
            sp_order, _segs, _by_sp = xfyun_client.diarize_single_track_with_xfyun_voiceprint(
                samples,
                raw_tokens,
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok_1",
                speaker_meta_out=speaker_meta,
            )

        self.assertEqual(sp_order, ["vp_vp_host1", "spk_1"])
        self.assertEqual(vp_funcs, ["createGroup", "createFeature", "deleteGroup"])

    def test_identify_tracks_with_xfyun_voiceprint(self) -> None:
        sr = 16000
        t = np.linspace(0, 2.0, sr * 2, endpoint=False, dtype=np.float32)
        voiced = 0.3 * np.sin(2 * np.pi * 240 * t)
        saved_profiles = [
            {"id": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host"},
        ]
        with (
            patch.object(xfyun_client, "fetch_saved_xfyun_voiceprints", return_value=saved_profiles),
            patch.object(
                xfyun_client,
                "match_xfyun_voiceprint_profiles",
                return_value=[{"profileId": "p1", "featureId": "vp_host1", "speakerName": "张三", "role": "host", "score": 0.88}],
            ),
        ):
            res = xfyun_client.identify_tracks_with_xfyun_voiceprint(
                [{"trackId": "sp_1", "samples16k": voiced}],
                cloud_proxy_url="https://voxtrim.pages.dev",
                auth_token="tok_1",
            )
        self.assertIn("sp_1", res)
        self.assertEqual(res["sp_1"]["speakerName"], "张三")
        self.assertEqual(res["sp_1"]["score"], 0.88)


if __name__ == "__main__":
    unittest.main()
