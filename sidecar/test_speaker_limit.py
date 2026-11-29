import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(__file__))
import podcraft_ai


class TestSpeakerLimitConsolidation(unittest.TestCase):
    def test_consolidate_speakers_merges_overflow_into_closest_priority_speaker(self):
        sr = 16000
        total_sec = 8
        t = np.arange(sr * total_sec, dtype=np.float32) / sr
        # sp1: low pitch (~120Hz) at 0..3s (3s, priority 1)
        # sp2: high pitch (~240Hz) at 3..6s (3s, priority 2)
        # sp3: low pitch (~122Hz) at 6..7s (1s, overflow -> should merge into sp1)
        # sp4: high pitch (~238Hz) at 7..8s (1s, overflow -> should merge into sp2)
        audio = np.zeros(sr * total_sec, dtype=np.float32)
        audio[0 : 3 * sr] = 0.4 * np.sin(2 * np.pi * 120.0 * t[0 : 3 * sr])
        audio[3 * sr : 6 * sr] = 0.4 * np.sin(2 * np.pi * 240.0 * t[3 * sr : 6 * sr])
        audio[6 * sr : 7 * sr] = 0.4 * np.sin(2 * np.pi * 122.0 * t[6 * sr : 7 * sr])
        audio[7 * sr : 8 * sr] = 0.4 * np.sin(2 * np.pi * 238.0 * t[7 * sr : 8 * sr])

        speaker_order = ["sp1", "sp2", "sp3", "sp4"]
        segments = [
            (0, 3000, "sp1"),
            (3000, 6000, "sp2"),
            (6000, 7000, "sp3"),
            (7000, 8000, "sp4"),
        ]
        tokens_by_speaker = {
            "sp1": [{"id": "t1", "text": "你好", "startMs": 100, "endMs": 800, "speakerId": "sp1"}],
            "sp2": [{"id": "t2", "text": "欢迎", "startMs": 3100, "endMs": 3800, "speakerId": "sp2"}],
            "sp3": [{"id": "t3", "text": "是的", "startMs": 6100, "endMs": 6800, "speakerId": "sp3"}],
            "sp4": [{"id": "t4", "text": "没错", "startMs": 7100, "endMs": 7800, "speakerId": "sp4"}],
        }

        kept, new_segs, new_toks = podcraft_ai.consolidate_speakers_to_limit(
            speaker_order=speaker_order,
            segments=segments,
            tokens_by_speaker=tokens_by_speaker,
            max_speakers=2,
            samples_16k=audio,
        )

        self.assertEqual(kept, ["sp1", "sp2"])
        self.assertEqual([t["text"] for t in new_toks["sp1"]], ["你好", "是的"])
        self.assertEqual([t["text"] for t in new_toks["sp2"]], ["欢迎", "没错"])
        self.assertTrue(all(t["speakerId"] == "sp1" for t in new_toks["sp1"]))
        self.assertTrue(all(t["speakerId"] == "sp2" for t in new_toks["sp2"]))
        self.assertTrue(all(seg[2] in ("sp1", "sp2") for seg in new_segs))

    def test_voiceprint_matched_speaker_has_priority(self):
        speaker_order = ["sp1", "sp2", "sp3"]
        segments = [
            (0, 4000, "sp1"),
            (4000, 7000, "sp2"),
            (7000, 8000, "sp3"),
        ]
        tokens_by_speaker = {
            "sp1": [{"id": "t1", "text": "A", "startMs": 100, "endMs": 500}],
            "sp2": [{"id": "t2", "text": "B", "startMs": 4100, "endMs": 4500}],
            "sp3": [{"id": "t3", "text": "C", "startMs": 7100, "endMs": 7500}],
        }
        # sp3 is shortest, but matched in voiceprint library -> must be kept when max_speakers=2
        kept, _, _ = podcraft_ai.consolidate_speakers_to_limit(
            speaker_order=speaker_order,
            segments=segments,
            tokens_by_speaker=tokens_by_speaker,
            max_speakers=2,
            speaker_meta_map={"sp3": {"speakerName": "固定嘉宾"}},
        )
        self.assertEqual(kept, ["sp1", "sp3"])


if __name__ == "__main__":
    unittest.main()
