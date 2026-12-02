#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Persistent live-recording sidecar process (`python -u podcraft_ai.py live`).
Reads NDJSON commands on stdin, streams audio to Volcengine SAUC v3 WebSocket ASR,
resolves speakers (cloud speaker ID -> local voiceprint clustering -> manual override),
runs LiveCopilot LLM insights, writes 16kHz mono WAV + session.json, and emits NDJSON events.
"""

from __future__ import annotations

import base64
import collections
from datetime import datetime, timezone
import difflib
import hashlib
import json
import os
import queue
import re
import struct
import subprocess
import sys
import threading
import time
import urllib.request
import uuid
import wave
from typing import Any, Callable, Deque, Dict, Iterator, List, Optional, Tuple

import numpy as np  # type: ignore

SIDECAR_DIR = os.path.dirname(os.path.abspath(__file__))
if SIDECAR_DIR not in sys.path:
    sys.path.insert(0, SIDECAR_DIR)

import podcraft_ai  # noqa: E402
from live_ws import (  # noqa: E402
    SimpleWebSocket,
    WsClosed,
    WsHandshakeError,
    build_audio_frame,
    build_full_client_request,
    parse_volc_frame,
)


VOLC_SAUC_WS_URL = "wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async"
VOLC_STREAM_RESOURCE_CANDIDATES = [
    "volc.bigasr.sauc.duration",
    "volc.seedasr.sauc.duration",
]
LIVE_SAMPLE_RATE = 16000
LIVE_VOICEPRINT_NEW_CLUSTER_DIST = 0.22
LIVE_VOICEPRINT_PINNED_SPLIT_DIST = 0.38
LIVE_VOICEPRINT_PINNED_CLOUD_SPLIT_DIST = 0.30
LIVE_VOICEPRINT_PINNED_MIN_COS_SIM = 0.72
AUDIO_RING_MAX_SEC = 180
RECONNECT_BUFFER_MAX_BYTES = LIVE_SAMPLE_RATE * 2 * 30  # 30s of 16k Int16


def _format_mm_ss(ms: int) -> str:
    total_sec = max(0, int(ms // 1000))
    m, s = divmod(total_sec, 60)
    return f"{m:02d}:{s:02d}"


def _extract_json_obj(raw: str) -> Dict[str, Any]:
    txt = (raw or "").strip()
    if txt.startswith("```"):
        lines = txt.splitlines()
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        txt = "\n".join(lines).strip()
    try:
        obj = json.loads(txt)
        return obj if isinstance(obj, dict) else {}
    except Exception:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            try:
                obj = json.loads(txt[start : end + 1])
                return obj if isinstance(obj, dict) else {}
            except Exception:
                return {}
        return {}


class UtteranceTracker:
    """
    Tracks streaming ASR utterances for a single WS connection (with base time offset).
    Deduplicates definite finals and emits the latest non-definite text as partial.
    """

    def __init__(self, offset_ms: int = 0) -> None:
        self.offset_ms = max(0, int(offset_ms))
        self._committed_keys: set[Tuple[int, int, str]] = set()
        self._last_final_end_rel_ms = -1
        self._last_partial_key: Optional[Tuple[str, Optional[str]]] = None

    def process_payload(
        self, payload: Dict[str, Any]
    ) -> Tuple[List[Dict[str, Any]], Optional[Dict[str, Any]]]:
        result = payload.get("result")
        if not isinstance(result, dict):
            return [], None

        utterances = result.get("utterances")
        finals: List[Dict[str, Any]] = []
        latest_partial: Optional[Dict[str, Any]] = None

        if isinstance(utterances, list) and utterances:
            for utt in utterances:
                if not isinstance(utt, dict):
                    continue
                text = str(utt.get("text") or "").strip()
                if not text:
                    continue
                rel_start = int(utt.get("start_time") or 0)
                rel_end = int(utt.get("end_time") or rel_start)
                abs_start = self.offset_ms + max(0, rel_start)
                abs_end = self.offset_ms + max(rel_start, rel_end)

                additions = utt.get("additions") if isinstance(utt.get("additions"), dict) else {}
                raw_spk = (
                    utt.get("speaker_id")
                    if utt.get("speaker_id") not in (None, "")
                    else additions.get("speaker")
                    if additions.get("speaker") not in (None, "")
                    else utt.get("speaker")
                )
                cloud_spk = str(raw_spk).strip() if raw_spk not in (None, "") else None

                is_definite = bool(utt.get("definite"))
                if is_definite:
                    key = (rel_start, rel_end, text)
                    if key not in self._committed_keys and rel_end > self._last_final_end_rel_ms:
                        self._committed_keys.add(key)
                        self._last_final_end_rel_ms = rel_end
                        raw_words = utt.get("words")
                        mapped_words: List[Dict[str, Any]] = []
                        if isinstance(raw_words, list):
                            for w in raw_words:
                                if not isinstance(w, dict):
                                    continue
                                w_txt = str(w.get("text") or "")
                                if not w_txt:
                                    continue
                                w_rel_s = int(w.get("start_time") if w.get("start_time") is not None else rel_start)
                                w_rel_e = int(w.get("end_time") if w.get("end_time") is not None else w_rel_s)
                                w_abs_s = self.offset_ms + max(0, w_rel_s)
                                w_abs_e = self.offset_ms + max(w_rel_s, w_rel_e)
                                mapped_words.append(
                                    {
                                        "text": w_txt,
                                        "startMs": w_abs_s,
                                        "endMs": w_abs_e,
                                    }
                                )
                        fin_item: Dict[str, Any] = {
                            "text": text,
                            "startMs": abs_start,
                            "endMs": abs_end,
                            "cloudSpeakerId": cloud_spk,
                        }
                        if mapped_words:
                            fin_item["words"] = mapped_words
                        finals.append(fin_item)
                else:
                    latest_partial = {
                        "text": text,
                        "startMs": abs_start,
                        "endMs": abs_end,
                        "cloudSpeakerId": cloud_spk,
                    }
        else:
            full_text = str(result.get("text") or "").strip()
            if full_text:
                latest_partial = {
                    "text": full_text,
                    "startMs": self.offset_ms,
                    "endMs": self.offset_ms,
                    "cloudSpeakerId": None,
                }

        if finals:
            self._last_partial_key = None
        elif latest_partial is not None:
            p_key = (latest_partial["text"], latest_partial.get("cloudSpeakerId"))
            if p_key == self._last_partial_key:
                latest_partial = None
            else:
                self._last_partial_key = p_key

        return finals, latest_partial


class AudioRingBuffer:
    """Keeps up to `max_seconds` of recent 16kHz Int16 PCM indexed by session ms."""

    def __init__(self, max_seconds: int = AUDIO_RING_MAX_SEC, sample_rate: int = LIVE_SAMPLE_RATE) -> None:
        self._sr = sample_rate
        self._max_samples = max_seconds * sample_rate
        self._chunks: Deque[Tuple[int, np.ndarray]] = collections.deque()
        self._total_samples = 0

    def append(self, pcm_int16: np.ndarray) -> int:
        if pcm_int16.size == 0:
            return self.total_ms
        start_sample = self._total_samples
        self._chunks.append((start_sample, pcm_int16))
        self._total_samples += int(pcm_int16.size)
        cutoff = self._total_samples - self._max_samples
        while self._chunks and (self._chunks[0][0] + int(self._chunks[0][1].size)) < cutoff:
            self._chunks.popleft()
        return self.total_ms

    @property
    def total_ms(self) -> int:
        return int(round((self._total_samples / float(self._sr)) * 1000.0))

    def slice_int16(self, start_ms: int, end_ms: int) -> np.ndarray:
        s0 = max(0, int((start_ms / 1000.0) * self._sr))
        s1 = max(s0, int((end_ms / 1000.0) * self._sr))
        if s1 <= s0 or not self._chunks:
            return np.zeros(0, dtype="<i2")

        parts: List[np.ndarray] = []
        for chunk_start, arr in self._chunks:
            chunk_end = chunk_start + int(arr.size)
            if chunk_end <= s0 or chunk_start >= s1:
                continue
            lo = max(0, s0 - chunk_start)
            hi = min(int(arr.size), s1 - chunk_start)
            if hi > lo:
                parts.append(arr[lo:hi])
        if not parts:
            return np.zeros(0, dtype="<i2")
        return np.concatenate(parts)

    def slice_float32(self, start_ms: int, end_ms: int) -> np.ndarray:
        joined = self.slice_int16(start_ms, end_ms)
        if joined.size == 0:
            return np.zeros(0, dtype=np.float32)
        return joined.astype(np.float32) / 32768.0


VALID_SPEAKER_ANALYSIS_MODES = ("hybrid", "voiceprint", "content")

_INTRO_NAME_STOPWORDS = {
    "觉得", "说", "想", "做", "从", "在", "一个", "比较", "负责", "来自", "这边",
    "不是", "就是", "大家", "我们", "你们", "他们", "主持人", "嘉宾", "主讲人",
    "参与者", "发言人", "对方", "自己", "老师", "老板", "同学", "同事", "朋友",
    "真的", "其实", "应该", "可能", "已经", "现在", "今天", "刚才", "那个", "这个",
}
_INTRO_BAD_CHARS_RE = re.compile(r"[的了吗呢吧啊很都也就还和跟与或把被让给在]")
_GENERIC_SPEAKER_NAME_RE = re.compile(
    r"^(?:我|对方|嘉宾\d*|主持人|主讲人|参与者|发言人\s*\d*|提问/私下讨论)$"
)
_SELF_CALL_RE = re.compile(
    r"(?:大家好|各位好|哈喽|你好)?[,，、\s]*(?:我叫|我叫做|本人叫)\s*([\u4e00-\u9fa5]{2,4}|[A-Za-z][A-Za-z0-9_-]{1,14})"
)
_SELF_IAM_RE = re.compile(
    r"(?:大家好|各位好)[,，、\s]*我是\s*([\u4e00-\u9fa5]{2,4}|[A-Za-z][A-Za-z0-9_-]{1,14})"
)
_IDENTITY_ROLE_RE = re.compile(
    r"(?:担任|我是)\s*([\u4e00-\u9fa5A-Za-z0-9]{1,10}(?:负责人|经理|总监|工程师|架构师|设计师|创始人|合伙人|CEO|CTO|CPO|PM|主播|主持人|嘉宾|老师|顾问|销售))"
)
_IDENTITY_RESP_RE = re.compile(r"负责([\u4e00-\u9fa5A-Za-z0-9]{2,14})")
_IDENTITY_DO_RE = re.compile(r"(?:^|[，,。；;\s])(?:我是)?(?:做|搞)([\u4e00-\u9fa5A-Za-z0-9]{2,12})的")

_HANDOFF_CUE_RE = re.compile(r"[?？]|(?:呢|吗|怎么看|觉得|分享|说说|介绍|聊聊|请)")
_TURN_SWITCH_RE = re.compile(
    r"^(?:你刚才|您刚才|你刚刚|您刚刚|谢谢你的问题|感谢提问|回答一下刚才|关于你刚才|针对你刚才|我同意你|我赞同你|我补充一下你|不太同意你)"
)
_CONTINUATION_RE = re.compile(
    r"^(?:然后|而且|并且|另外|还有就是|其次|第二|第三|最后|所以说|也就是说|换句话说|举个例子|比如|比如说|但是我觉得|不过话说回来)"
)
_HOST_QUESTION_RE = re.compile(
    r"(?:请问|想请教|能不能(?:分享|聊聊|介绍)|您(?:怎么看|觉得)|你(?:怎么看|觉得)|下一个问题|接下来想问|欢迎来到|今天我们请到)"
)
_ANSWER_LEAD_RE = re.compile(
    r"^(?:其实我|我们当时|对我来说|我个人觉得|在我的经历里|当时我)"
)
_AUDIENCE_ASK_RE = re.compile(
    r"^(?:老师请问|请问老师|我想问一下|请问一下主讲人)"
)


_INTRO_NAME_STOP_PREFIXES = (
    "觉得", "认为", "说", "想", "做", "从", "在", "一个", "比较", "负责", "来自", "这边",
    "不是", "就是", "大家", "我们", "你们", "他们", "主持人", "嘉宾", "主讲人",
    "参与者", "发言人", "对方", "自己", "老师", "老板", "同学", "同事", "朋友",
    "真的", "其实", "应该", "可能", "已经", "现在", "今天", "刚才", "那个", "这个",
    "非常", "特别", "主要", "专门", "从事", "担任", "需要", "希望", "准备",
)


def _is_valid_extracted_name(cand: str) -> bool:
    name = str(cand or "").strip()
    if not name or len(name) < 2:
        return False
    if name in _INTRO_NAME_STOPWORDS:
        return False
    if any(name.startswith(p) for p in _INTRO_NAME_STOP_PREFIXES):
        return False
    if _GENERIC_SPEAKER_NAME_RE.match(name):
        return False
    if re.search(r"[\u4e00-\u9fa5]", name) and _INTRO_BAD_CHARS_RE.search(name):
        return False
    return True


class ContentSpeakerAnalyzer:
    """Zero-latency local heuristic analyzer for speaker attribution by utterance content."""

    def extract_self_intro(self, text: str) -> Tuple[Optional[str], Optional[str]]:
        txt = str(text or "").strip()
        if not txt:
            return None, None

        inferred_name: Optional[str] = None
        for pattern in (_SELF_CALL_RE, _SELF_IAM_RE):
            m = pattern.search(txt)
            if m:
                cand = m.group(1).strip()
                if _is_valid_extracted_name(cand):
                    inferred_name = cand
                    break

        inferred_identity: Optional[str] = None
        m_role = _IDENTITY_ROLE_RE.search(txt)
        if m_role:
            cand_id = m_role.group(1).strip()
            if len(cand_id) >= 2:
                inferred_identity = cand_id
        if not inferred_identity:
            m_resp = _IDENTITY_RESP_RE.search(txt)
            if m_resp:
                inferred_identity = f"负责{m_resp.group(1).strip()}"
        if not inferred_identity:
            m_do = _IDENTITY_DO_RE.search(txt)
            if m_do:
                inferred_identity = f"从事{m_do.group(1).strip()}"

        return inferred_name, inferred_identity

    def detect_addressed_speaker(
        self,
        prev_text: str,
        speakers: List[Dict[str, Any]],
        prev_speaker_id: Optional[str],
    ) -> Optional[Tuple[str, str]]:
        pt = str(prev_text or "").strip()
        if not pt or not _HANDOFF_CUE_RE.search(pt):
            return None
        for sp in speakers:
            sid = str(sp.get("id") or "")
            if not sid or sid == prev_speaker_id:
                continue
            names = [str(sp.get("name") or "").strip(), str(sp.get("inferredName") or "").strip()]
            for nm in names:
                if not nm or len(nm) < 2 or _GENERIC_SPEAKER_NAME_RE.match(nm):
                    continue
                if nm in pt:
                    return sid, nm
        return None

    def is_turn_switch_response(self, text: str) -> bool:
        return bool(_TURN_SWITCH_RE.search(str(text or "").strip()))

    def is_continuation_clause(self, text: str, gap_ms: int, prev_text: str = "") -> bool:
        if gap_ms > 4000:
            return False
        pt = str(prev_text or "").strip()
        if pt.endswith("?") or pt.endswith("？"):
            return False
        return bool(_CONTINUATION_RE.search(str(text or "").strip()))

    def is_host_question(self, text: str) -> bool:
        txt = str(text or "").strip()
        if not txt or len(txt) > 70:
            return False
        if not _HOST_QUESTION_RE.search(txt):
            return False
        return ("?" in txt or "？" in txt or "请问" in txt or "请教" in txt or "欢迎" in txt or "请到" in txt or "聊聊" in txt or "分享" in txt)

    def analyze_realtime(
        self,
        text: str,
        start_ms: int,
        end_ms: int,
        speakers: List[Dict[str, Any]],
        history: List[Dict[str, Any]],
        scenario: str = "interview",
        prep: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        txt = str(text or "").strip()
        inferred_name, inferred_identity = self.extract_self_intro(txt)
        result: Dict[str, Any] = {
            "speakerId": None,
            "confidence": 0.0,
            "reason": "",
            "switchFromPrev": False,
            "inferredName": inferred_name,
            "inferredIdentity": inferred_identity,
        }
        if not txt:
            return result

        # 1. Self-intro matching an existing speaker name
        if inferred_name:
            for sp in speakers:
                sp_name = str(sp.get("name") or "").strip()
                sp_inf = str(sp.get("inferredName") or "").strip()
                if inferred_name == sp_name or (sp_inf and inferred_name == sp_inf):
                    result["speakerId"] = str(sp["id"])
                    result["confidence"] = 0.92
                    result["reason"] = f"自我介绍匹配「{inferred_name}」"
                    return result

        prev = history[-1] if history else None
        prev_text = str(prev.get("text") or "") if prev else ""
        prev_spk = str(prev.get("speakerId") or "") if prev else ""
        prev_end = int(prev.get("endMs") or 0) if prev else 0
        gap_ms = max(0, int(start_ms) - prev_end) if prev else 0

        # 2. Previous utterance directly addressed another speaker
        if prev and gap_ms <= 15000:
            addressed = self.detect_addressed_speaker(prev_text, speakers, prev_spk)
            if addressed:
                target_sid, target_name = addressed
                result["speakerId"] = target_sid
                result["confidence"] = 0.88
                result["reason"] = f"承接前文点名「{target_name}」"
                result["switchFromPrev"] = True
                return result

        # 3. Listen mode audience question
        if scenario == "listen" and (prep or {}).get("captureAudience", True):
            if _AUDIENCE_ASK_RE.search(txt):
                aud = next((s for s in speakers if s.get("id") == "spk_audience" or s.get("speakerKind") == "audience"), None)
                if aud:
                    result["speakerId"] = str(aud["id"])
                    result["confidence"] = 0.86
                    result["reason"] = "现场听众提问语境"
                    result["switchFromPrev"] = bool(prev_spk and prev_spk != str(aud["id"]))
                    return result

        # 4. Explicit turn switch response
        if prev and self.is_turn_switch_response(txt):
            result["switchFromPrev"] = True
            other_speakers = [str(s["id"]) for s in speakers if str(s.get("id")) != prev_spk]
            if len(other_speakers) == 1:
                result["speakerId"] = other_speakers[0]
                result["confidence"] = 0.86
                result["reason"] = "明确回应前文发言"
                return result
            elif len(other_speakers) > 1:
                # Prefer self if prev was counterpart, else first counterpart
                prev_role = next((s.get("role") for s in speakers if str(s.get("id")) == prev_spk), "")
                pref = next((str(s["id"]) for s in speakers if str(s.get("id")) != prev_spk and s.get("role") != prev_role), other_speakers[0])
                result["speakerId"] = pref
                result["confidence"] = 0.78
                result["reason"] = "明确回应前文发言"
                return result
            else:
                result["confidence"] = 0.80
                result["reason"] = "检测到对话对象切换"
                return result

        # 5. Scenario-based Q&A heuristics
        has_host = bool((prep or {}).get("hasHost", True))
        if scenario in ("interview", "sales") or (scenario == "dialogue" and has_host):
            self_spk = next((s for s in speakers if s.get("role") == "self"), None)
            counterpart_spk = next((s for s in speakers if s.get("role") == "counterpart"), None)
            if self_spk and counterpart_spk:
                if self.is_host_question(txt):
                    result["speakerId"] = str(self_spk["id"])
                    result["confidence"] = 0.80
                    result["reason"] = "提问/主持引导语境"
                    result["switchFromPrev"] = bool(prev_spk and prev_spk != str(self_spk["id"]))
                    return result
                if prev and prev_spk == str(self_spk["id"]) and (
                    len(txt) >= 18 or _ANSWER_LEAD_RE.search(txt)
                ) and not (txt.endswith("?") or txt.endswith("？")):
                    result["speakerId"] = str(counterpart_spk["id"])
                    result["confidence"] = 0.82
                    result["reason"] = "回答前文提问"
                    result["switchFromPrev"] = True
                    return result

        # 6. Continuation clause from same speaker
        if prev and prev_spk and self.is_continuation_clause(txt, gap_ms, prev_text):
            result["speakerId"] = prev_spk
            result["confidence"] = 0.74
            result["reason"] = "语义连贯延续上文"
            return result

        return result


def analyze_speakers_by_local_rules(
    utterances: List[Dict[str, Any]],
    speakers: List[Dict[str, Any]],
    scenario: str = "interview",
    prep: Optional[Dict[str, Any]] = None,
    mode: str = "hybrid",
    allow_new_speakers: bool = False,
) -> Dict[str, Any]:
    """Offline fallback speaker content analyzer using deterministic dialogue heuristics."""
    analyzer = ContentSpeakerAnalyzer()
    working_speakers = [dict(s) for s in (speakers or [])]
    profiles_by_id: Dict[str, Dict[str, Any]] = {}
    reassignments: List[Dict[str, Any]] = []
    history: List[Dict[str, Any]] = []

    for u in utterances or []:
        uid = str(u.get("id") or "")
        text = str(u.get("text") or "").strip()
        cur_spk = str(u.get("speakerId") or "")
        src = str(u.get("speakerSource") or "")
        start_ms = int(u.get("startMs") or 0)
        end_ms = int(u.get("endMs") or start_ms)
        if not uid:
            continue

        hint = analyzer.analyze_realtime(
            text=text,
            start_ms=start_ms,
            end_ms=end_ms,
            speakers=working_speakers,
            history=history,
            scenario=scenario,
            prep=prep,
        )

        effective_spk = cur_spk
        if src not in ("manual", "track") and hint.get("speakerId"):
            pred_spk = str(hint["speakerId"])
            conf = float(hint.get("confidence") or 0.0)
            vp_conf = u.get("voiceprintConfidence")
            min_conf = 0.82 if (mode == "hybrid" and (src == "cloud" or (isinstance(vp_conf, (int, float)) and vp_conf >= 0.85))) else 0.70
            if pred_spk != cur_spk and conf >= min_conf:
                reassignments.append(
                    {
                        "utteranceId": uid,
                        "speakerId": pred_spk,
                        "speakerSource": "hybrid" if mode == "hybrid" and src in ("cloud", "voiceprint") else "content",
                        "contentConfidence": round(conf, 2),
                        "reason": str(hint.get("reason") or "内容上下文分析"),
                    }
                )
                effective_spk = pred_spk

        if effective_spk:
            inf_name = hint.get("inferredName")
            inf_id = hint.get("inferredIdentity")
            if inf_name or inf_id:
                prof = profiles_by_id.setdefault(effective_spk, {"speakerId": effective_spk})
                if inf_name and not prof.get("inferredName"):
                    prof["inferredName"] = inf_name
                    prof["evidence"] = f"[{_format_mm_ss(start_ms)}] {text[:36]}"
                    prof["confidence"] = 0.85
                if inf_id and not prof.get("inferredIdentity"):
                    prof["inferredIdentity"] = inf_id
                    if not prof.get("evidence"):
                        prof["evidence"] = f"[{_format_mm_ss(start_ms)}] {text[:36]}"
                    prof["confidence"] = max(float(prof.get("confidence") or 0.78), 0.78)

        history.append(
            {
                "id": uid,
                "text": text,
                "startMs": start_ms,
                "endMs": end_ms,
                "speakerId": effective_spk,
            }
        )

    # Detect duplicate speakers sharing the same inferredName
    duplicate_hints: List[Dict[str, Any]] = []
    name_owners: Dict[str, List[str]] = {}
    for sid, prof in profiles_by_id.items():
        nm = str(prof.get("inferredName") or "").strip()
        if nm:
            name_owners.setdefault(nm, []).append(sid)
    for nm, sids in name_owners.items():
        if len(sids) >= 2:
            for i in range(1, len(sids)):
                duplicate_hints.append(
                    {
                        "sourceSpeakerId": sids[i],
                        "targetSpeakerId": sids[0],
                        "confidence": 0.88,
                        "reason": f"内容自我介绍均指向「{nm}」",
                    }
                )

    speaker_profiles = list(profiles_by_id.values())
    summary = (
        f"本地内容规则分析完成：调整 {len(reassignments)} 段发言，提取 {len(speaker_profiles)} 项身份线索"
        if (reassignments or speaker_profiles)
        else "本地内容规则分析完成，当前发言归属与上下文基本一致"
    )
    return {
        "engine": "local_rules",
        "reassignments": reassignments,
        "speakerProfiles": speaker_profiles,
        "duplicateHints": duplicate_hints,
        "newSpeakers": [],
        "summary": summary,
    }


class SpeakerResolver:
    """
    Resolves utterance speakers via voiceprint + content fusion:
      1. Cloud speaker_id (`c<id>`)
      2. Online acoustic voiceprint clustering (`v<k>`) using podcraft_ai._extract_speaker_feature_vector
      3. Zero-latency local content heuristics (hybrid / content mode)
      4. Manual assignment (`assign`), optionally updating label_map & cluster centroid
    """

    def __init__(
        self,
        speakers: List[Dict[str, Any]],
        first_speaker_id: Optional[str] = None,
        auto_discover: bool = False,
        max_auto_speakers: int = 12,
        scenario: str = "interview",
        prep: Optional[Dict[str, Any]] = None,
        analysis_mode: str = "hybrid",
        pinned_speaker_id: Optional[str] = None,
    ) -> None:
        self.speakers = list(speakers) if speakers else [
            {"id": "spk_self", "name": "我", "role": "self"},
            {"id": "spk_other", "name": "对方", "role": "counterpart"},
        ]
        self.speaker_ids = [str(s["id"]) for s in self.speakers]
        self.first_speaker_id = (
            first_speaker_id if first_speaker_id in self.speaker_ids else self.speaker_ids[0]
        )
        self.auto_discover = bool(auto_discover)
        self.max_auto_speakers = max(2, int(max_auto_speakers))
        self._explicit_max_speakers: Optional[int] = None
        self.max_clusters = max(1, len(self.speaker_ids))
        self.scenario = scenario
        self.prep = dict(prep or {})
        self.analysis_mode = (
            analysis_mode if analysis_mode in VALID_SPEAKER_ANALYSIS_MODES else "hybrid"
        )
        pin_cand = str(pinned_speaker_id or "").strip()
        self.pinned_speaker_id: Optional[str] = (
            pin_cand if pin_cand and pin_cand in self.speaker_ids else None
        )
        self._content_analyzer = ContentSpeakerAnalyzer()
        self._newly_added_speakers: List[Dict[str, Any]] = []
        self.ring = AudioRingBuffer()
        self.label_map: Dict[str, str] = {}
        self.centroids: Dict[str, Tuple[np.ndarray, int]] = {}
        self._speaker_centroids: Dict[str, Tuple[np.ndarray, int]] = {}
        self._speaker_cloud_labels: Dict[str, str] = {}
        self._utterance_split_suggestions: Dict[str, Dict[str, Any]] = {}
        self._next_cluster_idx = 0
        self._last_speaker_id = self.first_speaker_id
        self._utterances: Dict[str, Dict[str, Any]] = {}
        self._utterance_labels: Dict[str, Optional[str]] = {}
        self._utterance_features: Dict[str, np.ndarray] = {}
        self._utterance_vp_meta: Dict[str, Dict[str, Any]] = {}
        self._utterance_content_meta: Dict[str, Dict[str, Any]] = {}
        self._history: List[Dict[str, Any]] = []
        self._last_cluster_dist: float = 0.0
        self._lock = threading.Lock()

    @staticmethod
    def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
        na = float(np.linalg.norm(a))
        nb = float(np.linalg.norm(b))
        if na <= 1e-6 or nb <= 1e-6:
            return 0.0
        return float(np.dot(a, b) / (na * nb))

    def _update_speaker_centroid_locked(
        self, spk_id: str, feat: np.ndarray, alpha: Optional[float] = None
    ) -> None:
        if not spk_id or feat is None:
            return
        entry = self._speaker_centroids.get(spk_id)
        if entry is None:
            self._speaker_centroids[spk_id] = (feat.copy(), 1)
            return
        centroid, cnt = entry
        rate = float(alpha) if alpha is not None else 1.0 / float(min(cnt + 1, 12))
        updated = (1.0 - rate) * centroid + rate * feat
        self._speaker_centroids[spk_id] = (updated, cnt + 1)

    def set_max_speakers(self, max_speakers: Optional[int]) -> Optional[int]:
        with self._lock:
            if max_speakers is None or int(max_speakers) <= 0:
                self._explicit_max_speakers = None
                self.max_auto_speakers = 12
                self.max_clusters = max(1, len(self.speaker_ids))
                return None
            limit = max(1, min(20, int(max_speakers)))
            self._explicit_max_speakers = limit
            self.max_auto_speakers = limit
            self.max_clusters = max(1, min(self.max_clusters, limit))
            return limit

    def set_pinned_speaker(self, speaker_id: Optional[str]) -> Optional[str]:
        clean = str(speaker_id or "").strip()
        with self._lock:
            if not clean or clean not in self.speaker_ids:
                self.pinned_speaker_id = None
                return None
            self.pinned_speaker_id = clean
            if clean not in self._speaker_centroids:
                feats = [
                    self._utterance_features[uid]
                    for uid, u in self._utterances.items()
                    if u.get("speakerId") == clean and uid in self._utterance_features
                ]
                if feats:
                    mean_feat = np.mean(np.stack(feats, axis=0), axis=0)
                    self._speaker_centroids[clean] = (mean_feat.astype(np.float32), len(feats))
            if clean not in self._speaker_cloud_labels:
                for uid, u in self._utterances.items():
                    if u.get("speakerId") == clean:
                        lbl = str(self._utterance_labels.get(uid) or u.get("voiceprintCluster") or "")
                        if lbl.startswith("c"):
                            self._speaker_cloud_labels[clean] = lbl
                            break
            return self.pinned_speaker_id

    def get_utterance_split_suggestion(self, utterance_id: str) -> Optional[Dict[str, Any]]:
        with self._lock:
            sug = self._utterance_split_suggestions.get(utterance_id)
            return dict(sug) if sug else None

    def _build_pinned_split_suggestion_locked(
        self, feat: np.ndarray, pin_dist: float, pin_cos: float
    ) -> Dict[str, Any]:
        pinned_id = self.pinned_speaker_id or ""
        best_other_id = ""
        best_other_name = ""
        best_other_dist = 999.0
        best_other_cos = -1.0
        spk_name_map = {str(s["id"]): str(s.get("name") or s["id"]) for s in self.speakers}

        for other_id, (other_centroid, _cnt) in self._speaker_centroids.items():
            if other_id == pinned_id or other_id not in spk_name_map:
                continue
            d = float(np.linalg.norm(feat - other_centroid))
            c = self._cosine_similarity(feat, other_centroid)
            if d < best_other_dist:
                best_other_dist = d
                best_other_cos = c
                best_other_id = other_id
                best_other_name = spk_name_map[other_id]

        sim_pct = int(round(max(0.0, min(1.0, pin_cos)) * 100))
        if best_other_id and best_other_dist < 0.26 and best_other_cos >= 0.85:
            return {
                "suggestedSpeakerId": best_other_id,
                "suggestedSpeakerName": best_other_name,
                "isNewSpeaker": False,
                "voiceprintDistance": round(pin_dist, 3),
                "voiceprintSimilarity": round(max(0.0, min(1.0, pin_cos)), 2),
                "reason": f"与固定发言人声纹差异过大（相似度 {sim_pct}%），建议分离为「{best_other_name}」",
            }

        existing_names = {str(s.get("name") or "").strip() for s in self.speakers}
        preset_names = [
            str(n).strip()
            for n in (self.prep.get("presetSpeakerNames") or [])
            if str(n).strip() and str(n).strip() not in existing_names
        ]
        sug_name = preset_names[0] if preset_names else f"发言人 {len(self.speakers) + 1}"
        return {
            "suggestedSpeakerName": sug_name,
            "isNewSpeaker": True,
            "voiceprintDistance": round(pin_dist, 3),
            "voiceprintSimilarity": round(max(0.0, min(1.0, pin_cos)), 2),
            "reason": f"与固定发言人声纹差异过大（相似度 {sim_pct}%），建议分离为「{sug_name}」",
        }

    def set_analysis_mode(self, mode: str) -> str:
        clean = mode if mode in VALID_SPEAKER_ANALYSIS_MODES else "hybrid"
        with self._lock:
            self.analysis_mode = clean
        return clean

    def append_audio(self, pcm_int16: np.ndarray) -> int:
        with self._lock:
            return self.ring.append(pcm_int16)

    def add_speaker(
        self, speaker_id: str, name: str, role: str = "counterpart"
    ) -> Dict[str, Any]:
        sid = str(speaker_id or "").strip()
        sname = str(name or "").strip() or "新发言人"
        srole = "self" if role == "self" else "counterpart"
        with self._lock:
            for existing in self.speakers:
                if str(existing.get("id")) == sid:
                    return dict(existing)
            speaker_obj = {"id": sid, "name": sname, "role": srole}
            self.speakers.append(speaker_obj)
            self.speaker_ids.append(sid)
            self.max_clusters = max(self.max_clusters, len(self.speaker_ids))
            return dict(speaker_obj)

    def rename_speaker(self, speaker_id: str, new_name: str) -> bool:
        sid = str(speaker_id or "").strip()
        sname = str(new_name or "").strip()
        if not sid or not sname:
            return False
        with self._lock:
            for existing in self.speakers:
                if str(existing.get("id")) == sid:
                    existing["name"] = sname
                    return True
            return False

    def pop_newly_added_speakers(self) -> List[Dict[str, Any]]:
        with self._lock:
            added = list(self._newly_added_speakers)
            self._newly_added_speakers.clear()
            return added

    def _allocate_speaker_for_label(self, label: str) -> str:
        if label in self.label_map:
            return self.label_map[label]
        if not self.label_map:
            chosen = self.first_speaker_id
        else:
            used = set(self.label_map.values())
            unused = [sid for sid in self.speaker_ids if sid not in used]
            if unused:
                chosen = unused[0]
            elif self.auto_discover and len(self.speakers) < self.max_auto_speakers:
                idx = len(self.speakers) + 1
                existing_ids = set(self.speaker_ids)
                while f"spk_{idx}" in existing_ids:
                    idx += 1
                chosen = f"spk_{idx}"
                speaker_obj = {
                    "id": chosen,
                    "name": f"发言人 {idx}",
                    "role": "counterpart",
                    "speakerKind": "guest",
                }
                self.speakers.append(speaker_obj)
                self.speaker_ids.append(chosen)
                self.max_clusters = max(self.max_clusters, len(self.speaker_ids))
                self._newly_added_speakers.append(dict(speaker_obj))
            else:
                chosen = self.speaker_ids[len(self.label_map) % len(self.speaker_ids)]
        self.label_map[label] = chosen
        return chosen

    def _cluster_feature(self, feat: np.ndarray) -> str:
        if not self.centroids:
            label = f"v{self._next_cluster_idx}"
            self._next_cluster_idx += 1
            self.centroids[label] = (feat.copy(), 1)
            self._last_cluster_dist = 0.0
            return label

        best_label = ""
        best_dist = 999.0
        for label, (centroid, _cnt) in self.centroids.items():
            dist = float(np.linalg.norm(feat - centroid))
            if dist < best_dist:
                best_dist = dist
                best_label = label

        cluster_limit = self.max_auto_speakers if self.auto_discover else self.max_clusters
        if best_dist < LIVE_VOICEPRINT_NEW_CLUSTER_DIST or len(self.centroids) >= cluster_limit:
            centroid, cnt = self.centroids[best_label]
            alpha = 1.0 / float(min(cnt + 1, 12))
            updated = (1.0 - alpha) * centroid + alpha * feat
            self.centroids[best_label] = (updated, cnt + 1)
            self._last_cluster_dist = best_dist
            return best_label

        label = f"v{self._next_cluster_idx}"
        self._next_cluster_idx += 1
        self.centroids[label] = (feat.copy(), 1)
        self._last_cluster_dist = 0.0
        return label

    def resolve(
        self,
        utterance_id: str,
        start_ms: int,
        end_ms: int,
        cloud_speaker_id: Optional[str] = None,
        text: str = "",
    ) -> Tuple[str, str, str]:
        """Returns (speaker_id, label, speaker_source)."""
        with self._lock:
            dur_ms = max(0, end_ms - start_ms)
            feat = None
            if dur_ms >= 800:
                seg = self.ring.slice_float32(start_ms, end_ms)
                if seg.size >= 1600:
                    feat = podcraft_ai._extract_speaker_feature_vector(seg)

            vp_cluster = ""
            vp_conf: Optional[float] = None
            pinned_reason = ""
            if feat is not None:
                self._utterance_features[utterance_id] = feat.copy()

            is_pinned_mode = bool(self.pinned_speaker_id and self.pinned_speaker_id in self.speaker_ids)
            if is_pinned_mode:
                pinned_id = str(self.pinned_speaker_id)
                spk_id = pinned_id
                label = f"c{cloud_speaker_id}" if cloud_speaker_id not in (None, "") else ""
                if feat is None:
                    source = "fallback"
                    pinned_reason = "固定发言人模式 · 保持当前发言人"
                else:
                    pinned_entry = self._speaker_centroids.get(pinned_id)
                    pinned_cloud_lbl = self._speaker_cloud_labels.get(pinned_id)
                    if pinned_entry is None:
                        self._speaker_centroids[pinned_id] = (feat.copy(), 1)
                        if cloud_speaker_id not in (None, ""):
                            self._speaker_cloud_labels[pinned_id] = f"c{cloud_speaker_id}"
                        if not label:
                            label = f"v{self._next_cluster_idx}"
                            self._next_cluster_idx += 1
                            self.centroids[label] = (feat.copy(), 1)
                        self.label_map[label] = pinned_id
                        vp_cluster = label
                        vp_conf = 0.95
                        source = "voiceprint"
                        pinned_reason = "固定发言人模式 · 已建立参考声纹"
                    else:
                        pinned_centroid, _cnt = pinned_entry
                        pin_dist = float(np.linalg.norm(feat - pinned_centroid))
                        pin_cos = self._cosine_similarity(feat, pinned_centroid)
                        cloud_disagrees = bool(
                            cloud_speaker_id not in (None, "")
                            and pinned_cloud_lbl
                            and f"c{cloud_speaker_id}" != pinned_cloud_lbl
                        )
                        is_strongly_divergent = (
                            pin_dist >= LIVE_VOICEPRINT_PINNED_SPLIT_DIST
                            or pin_cos < LIVE_VOICEPRINT_PINNED_MIN_COS_SIM
                            or (cloud_disagrees and pin_dist >= LIVE_VOICEPRINT_PINNED_CLOUD_SPLIT_DIST)
                        )
                        sim_pct = int(round(max(0.0, min(1.0, pin_cos)) * 100))
                        if not is_strongly_divergent:
                            if not label:
                                label = self._cluster_feature(feat)
                            vp_cluster = label
                            vp_conf = round(max(0.55, min(0.99, pin_cos)), 2)
                            source = "voiceprint"
                            pinned_reason = "固定发言人模式 · 声纹一致不切换"
                            if pin_dist < LIVE_VOICEPRINT_NEW_CLUSTER_DIST:
                                self._update_speaker_centroid_locked(pinned_id, feat, alpha=0.08)
                        else:
                            if not label:
                                label = f"v{self._next_cluster_idx}"
                                self._next_cluster_idx += 1
                                self.centroids[label] = (feat.copy(), 1)
                            vp_cluster = label
                            vp_conf = round(max(0.1, min(0.65, pin_cos)), 2)
                            source = "voiceprint"
                            pinned_reason = f"固定发言人模式 · 声纹差异过大（相似度 {sim_pct}%），建议分离"
                            self._utterance_split_suggestions[utterance_id] = (
                                self._build_pinned_split_suggestion_locked(feat, pin_dist, pin_cos)
                            )
            elif cloud_speaker_id not in (None, ""):
                label = f"c{cloud_speaker_id}"
                spk_id = self._allocate_speaker_for_label(label)
                source = "cloud"
                vp_cluster = label
                vp_conf = 0.95
            else:
                if feat is not None:
                    label = self._cluster_feature(feat)
                    if label not in self.label_map and self._speaker_centroids:
                        matched_known_sid = ""
                        matched_known_cos = 0.0
                        matched_known_dist = 999.0
                        best_score = -999.0
                        for cand_sid, (cand_cent, _cand_cnt) in self._speaker_centroids.items():
                            if cand_sid not in self.speaker_ids:
                                continue
                            c_dist = float(np.linalg.norm(feat - cand_cent))
                            c_cos = self._cosine_similarity(feat, cand_cent)
                            c_score = c_cos - 0.35 * c_dist
                            if c_score > best_score:
                                best_score = c_score
                                matched_known_sid = cand_sid
                                matched_known_cos = c_cos
                                matched_known_dist = c_dist
                        if (
                            matched_known_sid
                            and matched_known_cos >= 0.87
                            and matched_known_dist < LIVE_VOICEPRINT_NEW_CLUSTER_DIST
                        ):
                            self.label_map[label] = matched_known_sid
                    spk_id = self._allocate_speaker_for_label(label)
                    source = "voiceprint"
                    vp_cluster = label
                    denom = max(0.1, LIVE_VOICEPRINT_NEW_CLUSTER_DIST * 1.6)
                    vp_conf = round(max(0.45, min(0.99, 1.0 - self._last_cluster_dist / denom)), 2)
                else:
                    label = ""
                    spk_id = self._last_speaker_id
                    source = "fallback"

            if vp_cluster or feat is not None:
                vp_meta: Dict[str, Any] = {}
                if vp_cluster:
                    vp_meta["voiceprintCluster"] = vp_cluster
                if vp_conf is not None:
                    vp_meta["voiceprintConfidence"] = vp_conf
                if feat is not None:
                    vp_meta["voiceprintVector"] = [round(float(x), 4) for x in feat[:16]]
                self._utterance_vp_meta[utterance_id] = vp_meta

            # Content-based speaker analysis fusion (when text provided & mode != 'voiceprint')
            clean_text = str(text or "").strip()
            content_meta: Dict[str, Any] = {}
            if pinned_reason:
                content_meta["speakerReason"] = pinned_reason
            if clean_text and self.analysis_mode != "voiceprint" and not is_pinned_mode:
                hint = self._content_analyzer.analyze_realtime(
                    text=clean_text,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    speakers=self.speakers,
                    history=self._history,
                    scenario=self.scenario,
                    prep=self.prep,
                )
                c_spk = hint.get("speakerId")
                c_conf = float(hint.get("confidence") or 0.0)
                c_reason = str(hint.get("reason") or "").strip()

                # Auto-discover new speaker in content mode when explicit switch detected with 1 speaker
                if (
                    self.analysis_mode == "content"
                    and not c_spk
                    and (hint.get("switchFromPrev") or hint.get("inferredName"))
                    and self.auto_discover
                    and len(self.speakers) == 1
                    and len(self.speakers) < self.max_auto_speakers
                ):
                    idx = len(self.speakers) + 1
                    chosen = f"spk_{idx}"
                    nm = str(hint.get("inferredName") or f"发言人 {idx}")
                    speaker_obj = {
                        "id": chosen,
                        "name": nm,
                        "role": "counterpart",
                        "speakerKind": "guest",
                    }
                    self.speakers.append(speaker_obj)
                    self.speaker_ids.append(chosen)
                    self.max_clusters = max(self.max_clusters, len(self.speaker_ids))
                    self._newly_added_speakers.append(dict(speaker_obj))
                    c_spk = chosen
                    c_conf = max(c_conf, 0.80)
                    c_reason = c_reason or "内容识别出新发言人"

                if c_spk and c_spk in self.speaker_ids and c_conf > 0:
                    if self.analysis_mode == "content":
                        if c_conf >= 0.65:
                            source = "hybrid" if (c_spk == spk_id and source in ("cloud", "voiceprint")) else "content"
                            spk_id = str(c_spk)
                    else:  # hybrid
                        if source == "cloud":
                            if c_spk == spk_id and c_conf >= 0.72:
                                source = "hybrid"
                            elif c_spk != spk_id and c_conf >= 0.90:
                                spk_id = str(c_spk)
                                source = "content"
                        elif source == "voiceprint":
                            if c_spk == spk_id and c_conf >= 0.65:
                                source = "hybrid"
                            elif c_spk != spk_id and (
                                ((vp_conf or 0.0) < 0.72 and c_conf >= 0.65)
                                or ((vp_conf or 0.0) < 0.78 and c_conf >= 0.74)
                                or c_conf >= 0.88
                            ):
                                spk_id = str(c_spk)
                                source = "hybrid"
                        else:  # fallback
                            if c_conf >= 0.65:
                                spk_id = str(c_spk)
                                source = "content"

                    if source in ("content", "hybrid"):
                        content_meta["contentConfidence"] = round(c_conf, 2)
                        if c_reason:
                            content_meta["speakerReason"] = c_reason
                elif (
                    self.analysis_mode == "hybrid"
                    and source == "voiceprint"
                    and hint.get("switchFromPrev")
                    and spk_id == self._last_speaker_id
                    and (vp_conf or 0.0) < 0.72
                    and len(self.speaker_ids) >= 2
                ):
                    alt_candidates = [sid for sid in self.speaker_ids if sid != self._last_speaker_id]
                    if alt_candidates:
                        best_alt = alt_candidates[0]
                        if feat is not None and self._speaker_centroids:
                            best_alt_cos = -1.0
                            for cand_sid in alt_candidates:
                                entry = self._speaker_centroids.get(cand_sid)
                                if entry is not None:
                                    cand_cos = self._cosine_similarity(feat, entry[0])
                                    if cand_cos > best_alt_cos:
                                        best_alt_cos = cand_cos
                                        best_alt = cand_sid
                        spk_id = best_alt
                        source = "hybrid"
                        content_meta["contentConfidence"] = round(max(c_conf, 0.72), 2)
                        content_meta["speakerReason"] = c_reason or "声纹相近 · 结合问答/轮转切换发言人"

            if content_meta:
                self._utterance_content_meta[utterance_id] = content_meta

            if not is_pinned_mode:
                if feat is not None:
                    self._update_speaker_centroid_locked(spk_id, feat)
                if cloud_speaker_id not in (None, ""):
                    self._speaker_cloud_labels.setdefault(spk_id, f"c{cloud_speaker_id}")

            self._last_speaker_id = spk_id
            self._utterance_labels[utterance_id] = label or None
            self._utterances[utterance_id] = {
                "id": utterance_id,
                "startMs": start_ms,
                "endMs": end_ms,
                "speakerId": spk_id,
                "speakerLabel": label,
                "speakerSource": source,
                **self._utterance_vp_meta.get(utterance_id, {}),
                **content_meta,
            }
            if clean_text:
                self._history.append(
                    {
                        "id": utterance_id,
                        "text": clean_text,
                        "startMs": start_ms,
                        "endMs": end_ms,
                        "speakerId": spk_id,
                    }
                )
                if len(self._history) > 40:
                    self._history = self._history[-40:]
            return spk_id, label, source

    def register_track_utterance(
        self,
        utterance_id: str,
        start_ms: int,
        end_ms: int,
        speaker_id: str,
        label: str,
        text: str,
        reason: str = "",
        channel_index: Optional[int] = None,
        dominance_ratio: Optional[float] = None,
    ) -> None:
        """Registers a hardware-track attributed utterance so manual assign() and content history work."""
        with self._lock:
            self._last_speaker_id = speaker_id
            self._utterance_labels[utterance_id] = None
            meta: Dict[str, Any] = {}
            if reason:
                meta["speakerReason"] = reason
            if channel_index is not None:
                meta["trackChannelIndex"] = int(channel_index)
            if dominance_ratio is not None:
                meta["trackDominanceRatio"] = round(float(dominance_ratio), 2)
            if meta:
                self._utterance_content_meta[utterance_id] = meta
            self._utterances[utterance_id] = {
                "id": utterance_id,
                "startMs": int(start_ms),
                "endMs": int(end_ms),
                "speakerId": speaker_id,
                "speakerLabel": label,
                "speakerSource": "track",
                **meta,
            }
            clean_text = str(text or "").strip()
            if clean_text:
                self._history.append(
                    {
                        "id": utterance_id,
                        "text": clean_text,
                        "startMs": int(start_ms),
                        "endMs": int(end_ms),
                        "speakerId": speaker_id,
                    }
                )
                if len(self._history) > 40:
                    self._history = self._history[-40:]

    def get_utterance_voiceprint(self, utterance_id: str) -> Dict[str, Any]:
        with self._lock:
            return dict(self._utterance_vp_meta.get(utterance_id, {}))

    def get_utterance_content_meta(self, utterance_id: str) -> Dict[str, Any]:
        with self._lock:
            return dict(self._utterance_content_meta.get(utterance_id, {}))

    def preview_speaker_for_cloud(self, cloud_speaker_id: Optional[str]) -> Optional[str]:
        if cloud_speaker_id in (None, ""):
            return None
        with self._lock:
            label = f"c{cloud_speaker_id}"
            return self.label_map.get(label)

    def _find_similar_utterances_locked(
        self, utterance_id: str, target_speaker_id: str
    ) -> List[Dict[str, Any]]:
        src_utt = self._utterances.get(utterance_id)
        if not src_utt:
            return []
        src_label = self._utterance_labels.get(utterance_id) or src_utt.get("voiceprintCluster")
        src_feat = self._utterance_features.get(utterance_id)

        candidates: List[Dict[str, Any]] = []
        for uid, u in self._utterances.items():
            if uid == utterance_id:
                continue
            if u.get("speakerId") == target_speaker_id:
                continue
            if u.get("speakerSource") in ("manual", "track"):
                continue

            u_label = self._utterance_labels.get(uid) or u.get("voiceprintCluster")
            if src_label and u_label and src_label == u_label:
                candidates.append(
                    {
                        "utteranceId": uid,
                        "reason": f"相同声纹簇 ({src_label})",
                        "similarity": 0.95,
                    }
                )
                continue

            u_feat = self._utterance_features.get(uid)
            if src_feat is not None and u_feat is not None:
                norm_a = float(np.linalg.norm(src_feat))
                norm_b = float(np.linalg.norm(u_feat))
                if norm_a > 1e-6 and norm_b > 1e-6:
                    cos_sim = float(np.dot(src_feat, u_feat) / (norm_a * norm_b))
                    if cos_sim >= 0.86:
                        candidates.append(
                            {
                                "utteranceId": uid,
                                "reason": f"声纹特征相似 ({int(round(cos_sim * 100))}%)",
                                "similarity": round(cos_sim, 2),
                            }
                        )
        return candidates

    def assign(
        self, utterance_id: str, speaker_id: str, apply_to_label: bool = True
    ) -> Optional[Dict[str, Any]]:
        with self._lock:
            if speaker_id not in self.speaker_ids:
                return None
            utt = self._utterances.get(utterance_id)
            if utt is None:
                return None
            utt["speakerId"] = speaker_id
            utt["speakerSource"] = "manual"
            self._utterance_split_suggestions.pop(utterance_id, None)
            for h in self._history:
                if h.get("id") == utterance_id:
                    h["speakerId"] = speaker_id
                    break
            u_feat = self._utterance_features.get(utterance_id)
            if u_feat is not None:
                self._update_speaker_centroid_locked(speaker_id, u_feat, alpha=0.3)
            label = self._utterance_labels.get(utterance_id)
            if apply_to_label and label:
                self.label_map[label] = speaker_id
                if label.startswith("v"):
                    seg = self.ring.slice_float32(int(utt["startMs"]), int(utt["endMs"]))
                    if seg.size >= 1600:
                        feat = podcraft_ai._extract_speaker_feature_vector(seg)
                        if feat is not None:
                            if label in self.centroids:
                                old_c, cnt = self.centroids[label]
                                self.centroids[label] = (0.7 * old_c + 0.3 * feat, cnt + 1)
                            else:
                                self.centroids[label] = (feat.copy(), 1)
            suggested = self._find_similar_utterances_locked(utterance_id, speaker_id)
            result: Dict[str, Any] = {
                "utteranceId": utterance_id,
                "speakerId": speaker_id,
                "speakerSource": "manual",
            }
            if utt.get("voiceprintCluster"):
                result["voiceprintCluster"] = utt["voiceprintCluster"]
            if suggested:
                result["suggestedUtterances"] = suggested
            return result

    def apply_content_analysis(self, analysis_result: Dict[str, Any]) -> Dict[str, Any]:
        """Applies normalized content-based reassignments and profiles without overwriting manual anchors."""
        res = analysis_result if isinstance(analysis_result, dict) else {}
        with self._lock:
            applied_new_speakers: List[Dict[str, Any]] = []
            for nsp in res.get("newSpeakers") or []:
                if not isinstance(nsp, dict):
                    continue
                sid = str(nsp.get("id") or "").strip()
                if not sid or sid in self.speaker_ids:
                    continue
                if len(self.speakers) >= self.max_auto_speakers:
                    continue
                spk_obj = {
                    "id": sid,
                    "name": str(nsp.get("name") or "").strip() or f"发言人 {len(self.speakers) + 1}",
                    "role": "self" if nsp.get("role") == "self" else "counterpart",
                    "speakerKind": nsp.get("speakerKind") or "guest",
                }
                self.speakers.append(spk_obj)
                self.speaker_ids.append(sid)
                self.max_clusters = max(self.max_clusters, len(self.speaker_ids))
                applied_new_speakers.append(dict(spk_obj))

            applied_reassignments: List[Dict[str, Any]] = []
            for item in res.get("reassignments") or []:
                if not isinstance(item, dict):
                    continue
                uid = str(item.get("utteranceId") or "")
                target_spk = str(item.get("speakerId") or "")
                utt = self._utterances.get(uid)
                if utt is None or target_spk not in self.speaker_ids:
                    continue
                if utt.get("speakerSource") in ("manual", "track"):
                    continue
                if self.pinned_speaker_id and utt.get("speakerId") == self.pinned_speaker_id:
                    continue
                src_type = "hybrid" if item.get("speakerSource") == "hybrid" else "content"
                conf = float(item.get("contentConfidence") or 0.75)
                reason = str(item.get("reason") or "").strip()
                utt["speakerId"] = target_spk
                utt["speakerSource"] = src_type
                utt["contentConfidence"] = round(conf, 2)
                if reason:
                    utt["speakerReason"] = reason
                self._utterance_content_meta[uid] = {
                    "contentConfidence": round(conf, 2),
                    **({"speakerReason": reason} if reason else {}),
                }
                for h in self._history:
                    if h.get("id") == uid:
                        h["speakerId"] = target_spk
                        break
                applied_reassignments.append(
                    {
                        "utteranceId": uid,
                        "speakerId": target_spk,
                        "speakerSource": src_type,
                        "contentConfidence": round(conf, 2),
                        "reason": reason,
                    }
                )

            # Update speaker inferred profiles if available
            sp_map = {str(s["id"]): s for s in self.speakers}
            for prof in res.get("speakerProfiles") or []:
                if not isinstance(prof, dict):
                    continue
                sid = str(prof.get("speakerId") or "")
                sp = sp_map.get(sid)
                if not sp:
                    continue
                if prof.get("inferredName"):
                    sp["inferredName"] = str(prof["inferredName"])
                if prof.get("inferredIdentity"):
                    sp["inferredIdentity"] = str(prof["inferredIdentity"])
                if prof.get("evidence"):
                    sp["identityEvidence"] = str(prof["evidence"])
                if prof.get("confidence") is not None:
                    sp["identityConfidence"] = float(prof["confidence"])

            return {
                "engine": str(res.get("engine") or "local_rules"),
                "reassignments": applied_reassignments,
                "speakerProfiles": list(res.get("speakerProfiles") or []),
                "duplicateHints": list(res.get("duplicateHints") or []),
                "newSpeakers": applied_new_speakers,
                "summary": str(res.get("summary") or ""),
            }


# 多轨并行录入低电平门限：低于该电平（≈ -36.5 dBFS）或远低于本轨常态人声的弱信号不进入文字转录
MULTITRACK_LOW_LEVEL_RMS_FLOOR = 0.015        # ≈ -36.5 dBFS 绝对低电平门槛
MULTITRACK_LOW_LEVEL_NOISE_MULT = 3.2         # 至少高出本轨自适应底噪 3.2 倍 (~+10 dB)
MULTITRACK_LOW_LEVEL_SPEECH_REF_RATIO = 0.18  # 已校准人声轨时，低于常态说话电平 18% (~-15 dB) 视为低电平
MULTITRACK_SECONDARY_LOW_RATIO = 0.30         # 他轨主讲时，副轨归一化强度 <30% 且 RMS <0.045 视为低电平串音
MULTITRACK_ASR_MIN_ACTIVE_RMS = 0.015         # 多轨本地 VAD 段落送入解码前的最低有效 RMS
MULTITRACK_ASR_MIN_PEAK_ABS = 0.040           # 多轨本地 VAD 段落送入解码前的最低峰值幅度


class TrackEnergyTracker:
    """
    实时硬件多音轨 DSP 处理器：
    - 128-tap 滑动均值高通去直流/低切滤波（纯 NumPy）
    - 20ms 子帧自适应底噪估计与通道语音参考电平归一化
    - 帧级 FFT 归一化互相关 + TDOA 到达时间差防串音（支持副麦高增益场景）
    - 在线房间串音耦合系数 EMA 学习 + 160ms 释放保持与 5ms 斜坡门控
    - 输出 gatedChannels（分轨 ASR）、automix（单流兜底 ASR）、rawMixed（recording.wav）
    - 支持毫秒级主导通道查询、词级切分与串音比例检测
    """

    def __init__(
        self,
        track_mappings: Optional[List[Dict[str, Any]]] = None,
        sample_rate: int = LIVE_SAMPLE_RATE,
    ) -> None:
        self.sample_rate = max(8000, int(sample_rate))
        self.lock = threading.Lock()
        self.mappings: Dict[int, Dict[str, Any]] = {}
        # 20ms subframe timeline: (start_ms, end_ms, dominant_ch, active_chs, scores, bleed_chs)
        self.subframes: List[Tuple[int, int, Optional[int], Tuple[int, ...], Dict[int, float], Tuple[int, ...]]] = []
        self.total_samples = 0

        # Per-channel DSP state
        self._hpf_tails: Dict[int, np.ndarray] = {}
        self._noise_floor: Dict[int, float] = {}
        self._speech_ref: Dict[int, float] = {}
        self._speech_ref_calibrated: Dict[int, bool] = {}
        self._hold_subframes: Dict[int, int] = {}
        self._prev_gain: Dict[int, float] = {}
        self._bleed_gain: Dict[Tuple[int, int], float] = {}

        if track_mappings:
            self.update_mappings(track_mappings)

    @property
    def enabled(self) -> bool:
        with self.lock:
            return len(self.mappings) > 0

    def active_channels(self) -> List[int]:
        with self.lock:
            return sorted(self.mappings.keys())

    def resolve_channel_speaker(self, channel_index: int) -> Optional[Tuple[str, str]]:
        with self.lock:
            info = self.mappings.get(int(channel_index))
            if not info:
                return None
            return str(info["speakerId"]), str(info["label"])

    def update_mappings(self, track_mappings: List[Dict[str, Any]]) -> None:
        with self.lock:
            self.mappings.clear()
            for m in track_mappings or []:
                if not isinstance(m, dict):
                    continue
                if m.get("enabled") is False:
                    continue
                try:
                    ch = int(m.get("channelIndex"))
                except (TypeError, ValueError):
                    continue
                sid = str(m.get("speakerId") or "").strip()
                if not sid:
                    continue
                lbl = str(m.get("channelLabel") or m.get("label") or f"音轨 {ch + 1}").strip()
                role = "self" if m.get("role") == "self" else "counterpart"
                spk_name = str(m.get("speakerName") or "").strip() or lbl
                self.mappings[ch] = {
                    "speakerId": sid,
                    "label": lbl,
                    "speakerName": spk_name,
                    "role": role,
                }

    def _highpass_frame(self, ch: int, raw_f32: np.ndarray) -> np.ndarray:
        n = int(raw_f32.shape[0])
        if n == 0:
            return raw_f32
        win = 128  # 8ms @ 16kHz
        tail = self._hpf_tails.get(ch)
        if tail is not None and tail.size > 0:
            combined = np.concatenate([tail, raw_f32])
            tail_len = int(tail.size)
        else:
            combined = raw_f32
            tail_len = 0

        cs = np.concatenate([[0.0], np.cumsum(combined, dtype=np.float64)])
        idx = np.arange(tail_len, tail_len + n, dtype=np.int64)
        starts = np.maximum(0, idx - win + 1)
        counts = (idx + 1 - starts).astype(np.float64)
        means = (cs[idx + 1] - cs[starts]) / counts
        hp = (raw_f32.astype(np.float64) - means).astype(np.float32)

        keep = min(win - 1, int(combined.shape[0]))
        self._hpf_tails[ch] = combined[-keep:].astype(np.float32, copy=True)
        return hp

    def _analyze_frame_crosstalk(
        self,
        hp_map: Dict[int, np.ndarray],
        frame_rms: Dict[int, float],
        max_len: int,
    ) -> Tuple[Dict[Tuple[int, int], Tuple[float, int]], set[int]]:
        """
        Compute pairwise normalized cross-correlation (TDOA lag in [-160, +160] samples)
        for channels above noise floor.
        Returns:
          pair_corr[(a, b)] = (max_corr, lag_samples)  # positive lag => a leads b
          tdoa_bleed_chs: set of channels confirmed as acoustic bleed of another channel
        """
        cand_chs: List[int] = []
        for ch, rms in frame_rms.items():
            nf = self._noise_floor.get(ch, 0.002)
            if rms > max(0.002, nf * 1.8):
                cand_chs.append(ch)
        if len(cand_chs) < 2 or max_len < 64:
            return {}, set()

        fft_n = 1 << ((2 * max_len - 1).bit_length())
        max_lag = min(160, max_len // 2)
        specs: Dict[int, np.ndarray] = {}
        norms: Dict[int, float] = {}
        for ch in cand_chs:
            sig = hp_map[ch]
            norms[ch] = float(np.sqrt(np.sum(sig * sig, dtype=np.float64)))
            specs[ch] = np.fft.rfft(sig, n=fft_n)

        pair_corr: Dict[Tuple[int, int], Tuple[float, int]] = {}
        tdoa_bleed: set[int] = set()

        for i in range(len(cand_chs)):
            a = cand_chs[i]
            if norms[a] < 1e-6:
                continue
            for j in range(i + 1, len(cand_chs)):
                b = cand_chs[j]
                if norms[b] < 1e-6:
                    continue
                denom = norms[a] * norms[b] + 1e-9
                cc = np.fft.irfft(np.conj(specs[a]) * specs[b], n=fft_n) / denom
                pos_slice = cc[0 : max_lag + 1]
                neg_slice = cc[fft_n - max_lag : fft_n]
                pos_idx = int(np.argmax(pos_slice))
                pos_val = float(pos_slice[pos_idx])
                neg_idx = int(np.argmax(neg_slice))
                neg_val = float(neg_slice[neg_idx])
                if pos_val >= neg_val:
                    max_corr = pos_val
                    best_lag = pos_idx  # >0: signal arrives at `a` first, then `b`
                else:
                    max_corr = neg_val
                    best_lag = neg_idx - max_lag  # <0: signal arrives at `b` first, then `a`

                pair_corr[(a, b)] = (max_corr, best_lag)
                pair_corr[(b, a)] = (max_corr, -best_lag)

                if max_corr >= 0.40:
                    if best_lag >= 2 and frame_rms[b] <= frame_rms[a] * 3.5:
                        tdoa_bleed.add(b)
                        ratio = frame_rms[b] / max(frame_rms[a], 1e-6)
                        prev_bg = self._bleed_gain.get((a, b))
                        self._bleed_gain[(a, b)] = ratio if prev_bg is None else (0.85 * prev_bg + 0.15 * ratio)
                    elif best_lag <= -2 and frame_rms[a] <= frame_rms[b] * 3.5:
                        tdoa_bleed.add(a)
                        ratio = frame_rms[a] / max(frame_rms[b], 1e-6)
                        prev_bg = self._bleed_gain.get((b, a))
                        self._bleed_gain[(b, a)] = ratio if prev_bg is None else (0.85 * prev_bg + 0.15 * ratio)

        return pair_corr, tdoa_bleed

    def process_frame(self, channel_pcms: Dict[int, np.ndarray]) -> Dict[str, Any]:
        if not channel_pcms:
            empty = np.zeros(0, dtype="<i2")
            return {
                "startMs": int(self.total_samples * 1000 / self.sample_rate),
                "endMs": int(self.total_samples * 1000 / self.sample_rate),
                "rawMixed": empty,
                "automix": empty,
                "gatedChannels": {},
                "dominantChannel": None,
                "activeChannels": [],
                "bleedChannels": [],
                "lowLevelChannels": [],
            }
        max_len = max((len(arr) for arr in channel_pcms.values()), default=0)
        if max_len == 0:
            empty = np.zeros(0, dtype="<i2")
            return {
                "startMs": int(self.total_samples * 1000 / self.sample_rate),
                "endMs": int(self.total_samples * 1000 / self.sample_rate),
                "rawMixed": empty,
                "automix": empty,
                "gatedChannels": {},
                "dominantChannel": None,
                "activeChannels": [],
                "bleedChannels": [],
                "lowLevelChannels": [],
            }

        all_chs = sorted(channel_pcms.keys())
        with self.lock:
            if self.mappings:
                mapped_chs = [c for c in all_chs if c in self.mappings]
                chs = mapped_chs if mapped_chs else all_chs
            else:
                chs = all_chs
        raw_f32_map: Dict[int, np.ndarray] = {}
        mix_acc = np.zeros(max_len, dtype=np.float64)
        for ch in chs:
            arr = channel_pcms[ch]
            f_i16 = arr.astype(np.float64)
            if len(f_i16) < max_len:
                padded = np.zeros(max_len, dtype=np.float64)
                padded[: len(f_i16)] = f_i16
                f_i16 = padded
            mix_acc += f_i16
            raw_f32_map[ch] = (f_i16 / 32768.0).astype(np.float32)

        raw_mixed = np.clip(np.rint(mix_acc), -32768, 32767).astype("<i2")

        sub_len = max(160, min(320, max_len))  # 20ms @ 16kHz
        ramp_len = min(80, sub_len // 2)       # 5ms ramp

        with self.lock:
            frame_start_samples = self.total_samples
            frame_start_ms = int(frame_start_samples * 1000 / self.sample_rate)
            frame_end_ms = int((frame_start_samples + max_len) * 1000 / self.sample_rate)

            hp_map: Dict[int, np.ndarray] = {}
            ac_rms_map: Dict[int, float] = {}
            raw_rms_map: Dict[int, float] = {}
            for ch in chs:
                hp = self._highpass_frame(ch, raw_f32_map[ch])
                hp_map[ch] = hp
                ac_rms_map[ch] = float(np.sqrt(np.mean(hp * hp, dtype=np.float64) + 1e-12))
                raw_rms_map[ch] = float(np.sqrt(np.mean(raw_f32_map[ch] * raw_f32_map[ch], dtype=np.float64) + 1e-12))

            # Fallback to raw_f32 when input is pure DC (e.g. synthetic constant unit test waveforms)
            use_raw_dc_fallback = max(ac_rms_map.values(), default=0.0) < 5e-5
            sig_map = raw_f32_map if use_raw_dc_fallback else hp_map
            frame_rms_map = raw_rms_map if use_raw_dc_fallback else ac_rms_map

            pair_corr, tdoa_bleed = self._analyze_frame_crosstalk(sig_map, frame_rms_map, max_len)

            gated_f32: Dict[int, np.ndarray] = {ch: sig_map[ch].copy() for ch in chs}
            automix_f32 = np.zeros(max_len, dtype=np.float64)

            frame_dom_scores: Dict[int, float] = {ch: 0.0 for ch in chs}
            frame_active_set: set[int] = set()
            frame_bleed_set: set[int] = set()
            frame_low_level_set: set[int] = set()

            pos = 0
            while pos < max_len:
                end = min(max_len, pos + sub_len)
                sf_start_ms = int((frame_start_samples + pos) * 1000 / self.sample_rate)
                sf_end_ms = int((frame_start_samples + end) * 1000 / self.sample_rate)

                sf_rms: Dict[int, float] = {}
                sf_norm: Dict[int, float] = {}
                sf_voiced_thr: Dict[int, float] = {}
                sf_active: List[int] = []

                for ch in chs:
                    seg = sig_map[ch][pos:end]
                    r = float(np.sqrt(np.mean(seg * seg, dtype=np.float64) + 1e-12))
                    sf_rms[ch] = r
                    nf = self._noise_floor.get(ch, 0.002)
                    if r < nf:
                        nf = max(0.0003, 0.80 * nf + 0.20 * r)
                    elif r < nf * 2.5:
                        nf = min(0.03, 0.992 * nf + 0.008 * r)
                    self._noise_floor[ch] = nf

                    if use_raw_dc_fallback:
                        voiced_thr = MULTITRACK_LOW_LEVEL_RMS_FLOOR
                    else:
                        base_thr = max(
                            MULTITRACK_LOW_LEVEL_RMS_FLOOR,
                            nf * MULTITRACK_LOW_LEVEL_NOISE_MULT,
                        )
                        if self._speech_ref_calibrated.get(ch, False):
                            rel_thr = (
                                self._speech_ref.get(ch, 0.06)
                                * MULTITRACK_LOW_LEVEL_SPEECH_REF_RATIO
                            )
                            voiced_thr = max(base_thr, rel_thr)
                        else:
                            voiced_thr = base_thr
                    sf_voiced_thr[ch] = voiced_thr

                    excess = max(0.0, r - nf * 1.35)
                    if use_raw_dc_fallback:
                        norm_val = r
                    elif self._speech_ref_calibrated.get(ch, False):
                        sref = max(0.012, self._speech_ref.get(ch, 0.06))
                        norm_val = excess / sref
                    else:
                        snr_weight = min(1.0, excess / max(0.004, nf * 1.5))
                        norm_val = (excess / 0.06) * (0.5 + 0.5 * snr_weight)
                    sf_norm[ch] = norm_val

                    if r >= voiced_thr:
                        sf_active.append(ch)
                    elif r > 0.0015:
                        frame_low_level_set.add(ch)

                sf_bleed: set[int] = set()
                dom_ch: Optional[int] = None
                if sf_active:
                    # Pick candidate with highest normalized score (excluding TDOA-confirmed bleed unless all are bleed)
                    non_tdoa = [c for c in sf_active if c not in tdoa_bleed]
                    pool = non_tdoa if non_tdoa else sf_active
                    best_ch = max(pool, key=lambda c: sf_norm[c])
                    dom_ch = best_ch
                    best_norm = sf_norm[best_ch]
                    best_rms = sf_rms[best_ch]

                    for other in sf_active:
                        if other == best_ch:
                            continue
                        corr, lag = pair_corr.get((best_ch, other), (0.0, 0))
                        bg = self._bleed_gain.get((best_ch, other))
                        is_b = False
                        if other in tdoa_bleed and corr >= 0.40 and lag >= 2 and sf_rms[other] <= best_rms * 3.5:
                            is_b = True
                        elif corr >= 0.28 and sf_norm[other] < best_norm * 0.45:
                            is_b = True
                        elif bg is not None and sf_rms[other] <= best_rms * bg * 1.45 and sf_norm[other] < 0.35:
                            is_b = True
                        elif sf_norm[other] < best_norm * MULTITRACK_SECONDARY_LOW_RATIO and sf_rms[other] < 0.045:
                            is_b = True

                        if is_b:
                            sf_bleed.add(other)

                    # Update speech_ref only when best_ch is cleanly dominant
                    if not use_raw_dc_fallback and best_ch not in sf_bleed:
                        others_non_bleed = [c for c in sf_active if c != best_ch and c not in sf_bleed]
                        nf_best = self._noise_floor.get(best_ch, 0.002)
                        if not others_non_bleed and best_rms >= max(0.020, nf_best * 3.5):
                            prev_ref = self._speech_ref.get(best_ch, best_rms)
                            new_ref = max(0.012, min(0.50, 0.96 * prev_ref + 0.04 * best_rms))
                            self._speech_ref[best_ch] = new_ref
                            self._speech_ref_calibrated[best_ch] = True

                clean_active = [c for c in sf_active if c not in sf_bleed]
                for c in clean_active:
                    frame_dom_scores[c] += sf_norm[c]
                    frame_active_set.add(c)
                for b in sf_bleed:
                    frame_bleed_set.add(b)

                self.subframes.append(
                    (
                        sf_start_ms,
                        sf_end_ms,
                        dom_ch if dom_ch in clean_active else (clean_active[0] if clean_active else None),
                        tuple(clean_active),
                        {c: round(sf_norm[c], 5) for c in chs},
                        tuple(sorted(sf_bleed)),
                    )
                )

                # Apply smoothed gating + automix (zero out low-level & bleed for ASR)
                for ch in chs:
                    is_open = ch in clean_active
                    if is_open:
                        self._hold_subframes[ch] = 5  # 100ms hold
                        v_thr = sf_voiced_thr[ch]
                        knee_hi = v_thr * 1.4
                        r_val = sf_rms[ch]
                        if not use_raw_dc_fallback and r_val < knee_hi:
                            ratio = max(0.0, min(1.0, (r_val - v_thr) / max(1e-6, knee_hi - v_thr)))
                            target_gain = 0.35 + 0.65 * ratio
                        else:
                            target_gain = 1.0
                    else:
                        rem = self._hold_subframes.get(ch, 0)
                        if rem > 0 and ch not in sf_bleed:
                            self._hold_subframes[ch] = rem - 1
                            target_gain = 0.2 + 0.8 * (rem / 5.0)
                        else:
                            self._hold_subframes[ch] = 0
                            target_gain = 0.0

                    prev_g = self._prev_gain.get(ch, target_gain)
                    seg_len = end - pos
                    if abs(target_gain - prev_g) > 1e-4 and seg_len > 0:
                        r_len = min(ramp_len, seg_len)
                        ramp = np.linspace(prev_g, target_gain, r_len, dtype=np.float32)
                        gated_f32[ch][pos : pos + r_len] *= ramp
                        if seg_len > r_len:
                            gated_f32[ch][pos + r_len : end] *= target_gain
                    elif target_gain < 0.999:
                        gated_f32[ch][pos:end] *= target_gain
                    self._prev_gain[ch] = target_gain

                    if is_open:
                        # Compensate quiet dynamic mics moderately for automix ASR
                        sref = self._speech_ref.get(ch, 0.06)
                        comp = min(2.5, max(1.0, 0.08 / max(0.02, sref))) if self._speech_ref_calibrated.get(ch) else 1.0
                        automix_f32[pos:end] += gated_f32[ch][pos:end].astype(np.float64) * comp

                pos = end

            if len(self.subframes) > 180000:
                self.subframes = self.subframes[-150000:]
            self.total_samples += max_len

            gated_channels_i16: Dict[int, np.ndarray] = {
                ch: np.clip(np.rint(gated_f32[ch] * 32768.0), -32768, 32767).astype("<i2")
                for ch in chs
            }
            # Soft clip automix to avoid harsh harmonic distortion on overlapping speech
            automix_soft = np.tanh(automix_f32 * 0.9) / np.tanh(0.9)
            automix_i16 = np.clip(np.rint(automix_soft * 32767.0), -32768, 32767).astype("<i2")

            dominant_channel: Optional[int] = None
            if frame_active_set:
                dominant_channel = max(frame_active_set, key=lambda c: frame_dom_scores.get(c, 0.0))

            low_level_only = sorted(frame_low_level_set - frame_active_set - frame_bleed_set)

            return {
                "startMs": frame_start_ms,
                "endMs": frame_end_ms,
                "rawMixed": raw_mixed,
                "automix": automix_i16,
                "gatedChannels": gated_channels_i16,
                "dominantChannel": dominant_channel,
                "activeChannels": sorted(frame_active_set),
                "bleedChannels": sorted(frame_bleed_set),
                "lowLevelChannels": low_level_only,
            }

    def append_frame(self, channel_pcms: Dict[int, np.ndarray]) -> np.ndarray:
        res = self.process_frame(channel_pcms)
        return res["rawMixed"]

    def check_channel_bleed_ratio(
        self, channel_index: int, start_ms: int, end_ms: int
    ) -> Tuple[float, Optional[int], float]:
        """Returns (bleed_ratio, true_dominant_channel, dominant_score_ratio)."""
        with self.lock:
            if not self.subframes:
                return 0.0, None, 1.0
            q_start = max(0, int(start_ms))
            q_end = int(end_ms) if int(end_ms) > q_start else q_start + 1
            total_sf = 0
            bleed_sf = 0
            score_totals: Dict[int, float] = {}
            for sf_start, sf_end, dom_ch, active_chs, scores, bleed_chs in self.subframes:
                if sf_end <= q_start or sf_start >= q_end:
                    continue
                total_sf += 1
                if channel_index in bleed_chs:
                    bleed_sf += 1
                for c in active_chs:
                    score_totals[c] = score_totals.get(c, 0.0) + scores.get(c, 0.0)
            if total_sf == 0:
                return 0.0, None, 1.0
            bleed_ratio = bleed_sf / float(total_sf)
            if not score_totals:
                return bleed_ratio, None, 1.0
            best_ch = max(score_totals.keys(), key=lambda c: score_totals[c])
            ch_score = score_totals.get(channel_index, 0.0)
            ratio = score_totals[best_ch] / max(ch_score, 1e-6)
            return bleed_ratio, best_ch, ratio

    def has_channel_speech_activity(
        self, channel_index: int, start_ms: int, end_ms: int
    ) -> Tuple[bool, float]:
        """
        检查 channel_index 在 [start_ms - 200, end_ms + 200] 窗口内是否存在有效（高于低电平门槛且非串音）的语音活动。
        若窗口内无子帧覆盖，fail-open 返回 (True, 1.0)。
        """
        with self.lock:
            if not self.subframes:
                return True, 1.0
            q_start = max(0, int(start_ms) - 200)
            q_end = max(q_start + 1, int(end_ms) + 200)
            total_sf = 0
            active_sf = 0
            for sf_start, sf_end, _dom_ch, active_chs, _scores, _bleed_chs in self.subframes:
                if sf_end <= q_start or sf_start >= q_end:
                    continue
                total_sf += 1
                if channel_index in active_chs:
                    active_sf += 1
            if total_sf == 0:
                return True, 1.0
            return active_sf > 0, active_sf / float(total_sf)

    def resolve_speaker_detailed(
        self, start_ms: int, end_ms: int
    ) -> Optional[Dict[str, Any]]:
        with self.lock:
            if not self.mappings or not self.subframes:
                return None
            q_start = max(0, int(start_ms))
            q_end = int(end_ms) if int(end_ms) > q_start else q_start + 1
            totals: Dict[int, float] = {ch: 0.0 for ch in self.mappings}
            matched = 0
            for sf_start, sf_end, _dom_ch, active_chs, scores, _bleed in self.subframes:
                if sf_end <= q_start or sf_start >= q_end:
                    continue
                matched += 1
                for ch in active_chs:
                    if ch in totals:
                        totals[ch] += scores.get(ch, 0.0)
            if matched == 0:
                for _s, _e, _d, active_chs, scores, _b in self.subframes[-15:]:
                    for ch in active_chs:
                        if ch in totals:
                            totals[ch] += scores.get(ch, 0.0)

            sum_all = sum(totals.values())
            if sum_all <= 1e-8:
                return None
            best_ch = max(totals.keys(), key=lambda c: totals[c])
            best_score = totals[best_ch]
            if best_score <= 1e-8:
                return None
            dom_ratio = round(best_score / sum_all, 2)
            info = self.mappings[best_ch]
            return {
                "speakerId": info["speakerId"],
                "label": info["label"],
                "reason": f"硬件音轨 {info['label']} 主导",
                "channelIndex": best_ch,
                "dominanceRatio": dom_ratio,
            }

    def resolve_speaker(self, start_ms: int, end_ms: int) -> Optional[Tuple[str, str, str]]:
        det = self.resolve_speaker_detailed(start_ms, end_ms)
        if not det:
            return None
        return det["speakerId"], det["label"], det["reason"]

    def resolve_utterance_segments(
        self,
        text: str,
        start_ms: int,
        end_ms: int,
        words: Optional[List[Dict[str, Any]]] = None,
    ) -> List[Dict[str, Any]]:
        """
        For single-stream automix fallback ASR: splits a sentence across speakers when
        word-level timestamps show a mid-utterance mic/speaker transition.
        """
        clean_text = str(text or "").strip()
        if not clean_text:
            return []
        if not words or len(self.mappings) < 2:
            det = self.resolve_speaker_detailed(start_ms, end_ms)
            if not det:
                return []
            return [
                {
                    "text": clean_text,
                    "startMs": int(start_ms),
                    "endMs": int(end_ms),
                    **det,
                }
            ]

        word_items: List[Dict[str, Any]] = []
        for w in words:
            w_txt = str(w.get("text") or "")
            if not w_txt:
                continue
            ws = int(w.get("startMs") if w.get("startMs") is not None else start_ms)
            we = int(w.get("endMs") if w.get("endMs") is not None else ws)
            det = self.resolve_speaker_detailed(ws, max(ws + 1, we))
            ch = det["channelIndex"] if det else None
            word_items.append({"text": w_txt, "startMs": ws, "endMs": we, "ch": ch})

        if not word_items:
            det = self.resolve_speaker_detailed(start_ms, end_ms)
            if not det:
                return []
            return [{"text": clean_text, "startMs": int(start_ms), "endMs": int(end_ms), **det}]

        # Fill None channels from neighbors
        last_ch: Optional[int] = None
        for wi in word_items:
            if wi["ch"] is None and last_ch is not None:
                wi["ch"] = last_ch
            elif wi["ch"] is not None:
                last_ch = wi["ch"]
        next_ch: Optional[int] = None
        for wi in reversed(word_items):
            if wi["ch"] is None and next_ch is not None:
                wi["ch"] = next_ch
            elif wi["ch"] is not None:
                next_ch = wi["ch"]

        # 3-word median/majority smoothing to eliminate single-word jitter
        smoothed_chs: List[Optional[int]] = []
        for i in range(len(word_items)):
            window = [
                word_items[k]["ch"]
                for k in range(max(0, i - 1), min(len(word_items), i + 2))
                if word_items[k]["ch"] is not None
            ]
            if not window:
                smoothed_chs.append(word_items[i]["ch"])
            elif len(window) == 3 and window[0] == window[2] and window[1] != window[0]:
                smoothed_chs.append(window[0])
            else:
                smoothed_chs.append(word_items[i]["ch"])
        for i, ch in enumerate(smoothed_chs):
            word_items[i]["ch"] = ch

        # Group contiguous words by channel
        groups: List[Dict[str, Any]] = []
        for wi in word_items:
            ch = wi["ch"]
            if groups and groups[-1]["ch"] == ch:
                groups[-1]["words"].append(wi)
                groups[-1]["endMs"] = max(groups[-1]["endMs"], wi["endMs"])
            else:
                groups.append(
                    {
                        "ch": ch,
                        "startMs": wi["startMs"],
                        "endMs": wi["endMs"],
                        "words": [wi],
                    }
                )

        # Absorb tiny fragments (< 2 chars and < 250ms) into neighbor
        merged_groups: List[Dict[str, Any]] = []
        for g in groups:
            g_text = "".join(w["text"] for w in g["words"]).strip()
            g_dur = max(0, g["endMs"] - g["startMs"])
            if merged_groups and len(g_text) < 2 and g_dur < 250:
                merged_groups[-1]["words"].extend(g["words"])
                merged_groups[-1]["endMs"] = max(merged_groups[-1]["endMs"], g["endMs"])
            else:
                merged_groups.append(g)

        if len(merged_groups) <= 1:
            det = self.resolve_speaker_detailed(start_ms, end_ms)
            if not det:
                return []
            clean_words = [
                {
                    "text": str(w["text"]),
                    "startMs": int(w["startMs"]),
                    "endMs": int(w["endMs"]),
                }
                for w in word_items
            ]
            seg_obj: Dict[str, Any] = {
                "text": clean_text,
                "startMs": int(start_ms),
                "endMs": int(end_ms),
                **det,
            }
            if clean_words:
                seg_obj["words"] = clean_words
            return [seg_obj]

        segments: List[Dict[str, Any]] = []
        for g in merged_groups:
            seg_text = "".join(w["text"] for w in g["words"]).strip()
            if not seg_text:
                continue
            s_ms = int(g["startMs"])
            e_ms = int(max(s_ms + 1, g["endMs"]))
            det = self.resolve_speaker_detailed(s_ms, e_ms)
            if not det and g["ch"] is not None:
                ch_spk = self.resolve_channel_speaker(int(g["ch"]))
                if ch_spk:
                    det = {
                        "speakerId": ch_spk[0],
                        "label": ch_spk[1],
                        "reason": f"硬件音轨 {ch_spk[1]} 主导",
                        "channelIndex": int(g["ch"]),
                        "dominanceRatio": 1.0,
                    }
            if not det:
                continue
            clean_words = [
                {
                    "text": str(w["text"]),
                    "startMs": int(w["startMs"]),
                    "endMs": int(w["endMs"]),
                }
                for w in g["words"]
            ]
            seg_obj = {
                "text": seg_text,
                "startMs": s_ms,
                "endMs": e_ms,
                **det,
            }
            if clean_words:
                seg_obj["words"] = clean_words
            segments.append(seg_obj)
        return segments


def should_trigger_insight(
    now_sec: float,
    last_trigger_sec: float,
    chars_since_last: int,
    counterpart_turn_ended_chars: int,
    manual: bool = False,
) -> bool:
    if manual:
        return True
    elapsed = now_sec - last_trigger_sec
    if chars_since_last <= 0:
        return False
    if chars_since_last >= 120 and elapsed >= 15.0:
        return True
    if counterpart_turn_ended_chars >= 60 and elapsed >= 8.0:
        return True
    if elapsed >= 60.0 and chars_since_last >= 15:
        return True
    return False


SCENARIO_SYSTEM_PROMPTS: Dict[str, str] = {
    "chat": (
        "你是一位资深多人讨论与聊天动态分析助手（Live Copilot），正在实时辅助多人闲聊或研讨。"
        "你需要收集聊天中有用的信息（关键结论、背景事实、分歧与共识、行动项），追踪议题流转与相关性，"
        "并实时评估聊天过程中的四维动态指标：信任度（trust）、相关度（relevance）、主导权（dominance）与压力值（stress）。"
        "必须严格输出合法 JSON。"
    ),
    "interview": (
        "你是一位资深深度采访与沟通副驾（Live Copilot），正在实时辅助主提问人与受访嘉宾或沟通对象交流。"
        "你需要从最新对话中持续提炼对方的背景履历、经历故事、核心观点与真实诉求，并结合提纲和待采集信息给出能引出好故事、关键事实或推进沟通的下一步提问。"
        "必须严格输出合法 JSON。"
    ),
    "dialogue": (
        "你是一位专业播客节目制片人（Live Copilot），正在实时辅助主播与嘉宾进行播客录制。"
        "你需要结合核心主题、采访大纲与参考资料，准确跟踪大纲完成度，提炼嘉宾分享的背景、故事与核心观点，"
        "并给出能引爆深度对谈的追问建议与阶段性内容总结。"
        "必须严格输出合法 JSON。"
    ),
    "sales": (
        "你是一位顶级 B2B 顾问式销售教练（Live Copilot），正在实时辅助销售与客户沟通。"
        "你需要提炼客户背景、经历、观点，以及关键的痛点、需求、异议与决策信号，并给出推进成交或化解异议的口语化提问。"
        "必须严格输出合法 JSON。"
    ),
    "listen": (
        "你是一位资深演讲内容提炼与思维导图教练（Live Copilot），正在陪同用户聆听一场演讲或分享。"
        "你需要从主讲人的最新讲述中，持续提炼适合构建思维导图的分层论点、案例故事、因果/转折/递进逻辑支点，汇总实时核心总结，"
        "并站在听众视角给出有深度、适合在 Q&A 环节向主讲人请教的提问建议。"
        "必须严格输出合法 JSON。"
    ),
    "diary": (
        "你是一位温暖、敏锐的「声音日记」对话搭档与故事教练（Live Copilot），正在陪伴主播录制今天的个人声音日记。"
        "你需要结合主播录入的「今天的事情概要」和已经说出的内容，提炼核心事件、情绪体验与精彩金句，实时跟踪记录完成度（outlineCoverage），"
        "并给出能启发回忆细节、真实感受或升华感悟的口语化提问（<=40字），帮助主播轻松讲完今天的故事。"
        "必须严格输出合法 JSON。"
    ),
}


def build_live_insight_prompt(ctx: Dict[str, Any]) -> str:
    scenario = ctx.get("scenario", "interview")
    prep = ctx.get("prep") or {}
    speakers = ctx.get("speakers") or []
    speaker_by_id = {str(s["id"]): s for s in speakers}
    utterances = ctx.get("utterances") or []
    last_summarized_ms = int(ctx.get("lastSummarizedMs") or -1)
    prev_insight = ctx.get("prevInsight") or {}
    outline_items = prep.get("outline") or []
    adopted = ctx.get("adoptedQuestions") or []
    dismissed = ctx.get("dismissedQuestions") or []

    # Build speaker role tag helper according to scenario
    has_host = bool(prep.get("hasHost", True))

    def _speaker_role_tag(spk: Dict[str, Any]) -> str:
        kind = str(spk.get("speakerKind") or "").strip()
        if scenario == "listen":
            if kind == "audience" or spk.get("id") == "spk_audience" or spk.get("role") == "self":
                return "现场提问/私下讨论"
            return "主讲人"
        if scenario == "dialogue":
            if not has_host:
                return "对谈嘉宾"
            return "主持人/我" if spk.get("role") == "self" else "对谈嘉宾"
        if scenario == "chat":
            return "参与者/我" if spk.get("role") == "self" else "参与者"
        if scenario == "diary":
            return "日记讲述人/我"
        return "主提问人/我" if spk.get("role") == "self" else "回答人/对方"

    # Build recent transcript window up to 3500 chars from the end
    summarized_ids = set(str(x) for x in (ctx.get("summarizedIds") or []) if x)
    lines_rev: List[str] = []
    total_chars = 0
    for utt in reversed(utterances):
        spk_id = str(utt.get("speakerId") or "")
        spk = speaker_by_id.get(spk_id, {})
        name = spk.get("name") or "发言人"
        role_tag = _speaker_role_tag(spk)
        line = f"[{_format_mm_ss(int(utt.get('startMs') or 0))}][{name}({role_tag}) | speakerId={spk_id}]: {utt.get('text', '')}"
        if total_chars + len(line) > 3500 and lines_rev:
            break
        lines_rev.append(line)
        total_chars += len(line) + 1
    transcript_window = "\n".join(reversed(lines_rev))

    new_turn_lines: List[str] = []
    for utt in utterances:
        uid = str(utt.get("id") or "")
        is_new = (uid not in summarized_ids) if summarized_ids else (int(utt.get("startMs") or 0) > last_summarized_ms)
        if is_new:
            spk = speaker_by_id.get(str(utt.get("speakerId")), {})
            name = spk.get("name") or "发言人"
            new_turn_lines.append(
                f"[{_format_mm_ss(int(utt.get('startMs') or 0))}] speakerId={utt.get('speakerId')} ({name}): {utt.get('text', '')}"
            )

    sales_schema_hint = ""
    if scenario == "sales":
        sales_schema_hint = (
            ',\n    "sales": {\n'
            '      "painPoints": ["痛点描述"],\n'
            '      "needs": ["需求描述"],\n'
            '      "objections": [{"text": "异议内容", "handled": false, "evidenceMs": 0}],\n'
            '      "decisionSignals": [{"text": "信号描述", "polarity": "positive|negative", "evidenceMs": 0}]\n'
            "    }"
        )

    q_types = (
        "follow_up|deepen|pivot|handle_objection|advance"
        if scenario == "sales"
        else "follow_up|deepen|pivot"
    )

    outline_desc = "\n".join(
        f"- id={item.get('id')}: {item.get('text')} (当前状态: {item.get('status', 'not_started')})"
        for item in outline_items
    ) or "无预设提纲"

    prev_profile_json = json.dumps(prev_insight.get("profile") or {}, ensure_ascii=False)
    prev_keypoints_json = json.dumps(prev_insight.get("keyPoints") or [], ensure_ascii=False)

    is_listen = scenario == "listen"
    is_dialogue = scenario == "dialogue"
    is_chat = scenario == "chat"
    is_diary = scenario == "diary"
    counterpart_title = "主讲人/嘉宾" if is_listen else "参与人" if is_chat else "日记对象/事件" if is_diary else "回答人/对谈方"
    background_title = "主讲人背景/我的关注点" if is_listen else "参与方背景/讨论上下文" if is_chat else "今日事情概要" if is_diary else "对方背景资料"
    outline_title = "讲座议程 / 关注问题" if is_listen else "参考提纲 / 关注议题" if is_chat else "今日日记要点" if is_diary else "采访/沟通提纲"
    profile_heading = (
        "已有内容提炼（请在此基础上保留有效条目、去重合并并补充新发现，不要丢弃旧信息）"
        if is_listen
        else "已有画像（请在此基础上保留有效条目、去重合并并补充新发现，不要丢弃旧信息）"
    )
    if is_listen:
        mode_rule = (
            "- 模式适配（演讲模式·议题相对固定）：仅有 1 位主讲人，其余声道可能包含听众的【现场提问】或旁听人员的【私下讨论】。\n"
            "  * 主要提取主讲人的背景、案例、观点与核心结论；\n"
            "  * 若出现有效的现场提问，可结合主讲人的回答提炼 Q&A 要点；\n"
            "  * 严禁将旁听私下讨论、闲聊或低声议论误判为主讲人观点，自动过滤无关私下讨论。\n"
        )
    elif is_dialogue:
        if has_host:
            mode_rule = (
                f"- 模式适配（对谈模式·固定 {len(speakers) or 2} 人·有主持人·议题相对固定）："
                "辅助主持人把控节奏，综合提炼各位嘉宾的背景、故事与观点碰撞，推荐有助于深化思辨或自然转场的提问。\n"
            )
        else:
            mode_rule = (
                f"- 模式适配（对谈模式·固定 {len(speakers) or 2} 人·无主持人·议题相对固定）："
                "所有参与者为平等对谈方，无单一主持人；请综合提炼各方核心背景、故事与观点交锋，"
                "推荐面向全场的延展话题或深化讨论切入点。\n"
            )
    elif is_chat:
        participant_names = [str(s.get("name") or "发言人") for s in speakers]
        mode_rule = (
            f"- 模式适配（聊天讨论模式·不限人数自由讨论·议题动态流转·有用信息收集箱）："
            f"参与者（{', '.join(participant_names) or '自动识别发言人'}）可能多人自由穿插发言，议题会随对话自然流转。\n"
            "  * 请重点从聊天中提炼「有用信息收集箱」三类核心内容：故事/案例（`profile.stories`）、核心观点（`profile.viewpoints`）、精彩金句（`profile.quotes`，保留原汁原味的金句表达与亮点语境）；\n"
            "  * 同时识别当前正在讨论的议题（`currentTopic`），并维护完整的议题流转轨迹（`topicFlow`）；\n"
            "  * 当对话明显转向新话题时，将前一个议题标记为 `ended`，新增 `active` 议题并填写 `transitionFrom`（从哪个议题转入）；\n"
            "  * 评估每个议题与核心主题/参考提纲的相关性（`high` 高度相关 / `medium` 延伸相关 / `off_topic` 偏离主线），给出简短说明。\n"
        )
    elif is_diary:
        diary_sum = str(prep.get("diarySummary") or "").strip()
        mode_rule = (
            "- 模式适配（声音日记模式·单人自述与 AI 对话陪伴）：主播正在对着麦克风记录今天的经历与感受。\n"
            + (f"  * 主播录入的今日事情概要：{diary_sum}\n" if diary_sum else "")
            + "  * 请结合今日事情概要准确更新每个日记要点的覆盖度（`outlineCoverage`），提炼经历故事（`profile.stories`）、感悟观点（`profile.viewpoints`）与金句（`profile.quotes`）；\n"
            "  * 给出温暖、有画面感的引导提问（`questions`），引导主播补充细节、情绪转折或内心感悟。\n"
        )
    else:
        respondent_names = [
            str(s.get("name") or "回答人")
            for s in speakers
            if s.get("role") != "self"
        ]
        mode_rule = (
            f"- 模式适配（{'销售' if scenario == 'sales' else '访谈'}模式·1位主提问人 + {max(1, len(respondent_names))}位回答人/讲述人）："
            f"主提问人负责引导与发问；`profile` 重点从回答人（{', '.join(respondent_names) or '对方'}）的发言中提炼背景、故事与观点"
            "（若有多位回答人，请在条目中简注发言人姓名），`questions` 供主提问人下一步追问或推进。\n"
        )

    target_fields = prep.get("targetFields") or []
    has_target_fields = (not is_listen) and (not is_dialogue) and len(target_fields) > 0
    prev_tf_map = {
        str(tf.get("id")): tf
        for tf in (prev_insight.get("targetFieldUpdates") or [])
        if isinstance(tf, dict) and tf.get("id")
    }
    target_fields_section = ""
    target_fields_schema = ""
    if has_target_fields:
        tf_lines = []
        for tf in target_fields:
            tf_id = str(tf.get("id") or "")
            tf_label = str(tf.get("label") or "").strip()
            if not tf_id or not tf_label:
                continue
            prev_tf = prev_tf_map.get(tf_id) or {}
            st = prev_tf.get("status") or "missing"
            val = prev_tf.get("value") or ""
            st_desc = f"已获取: {val}" if st == "captured" and val else ("部分提及" if st == "partial" else "尚未获取")
            tf_lines.append(f"- id={tf_id}: {tf_label} (当前状态: {st_desc})")
        if tf_lines:
            target_fields_section = "# 希望获取的关键信息 / 字段清单\n" + "\n".join(tf_lines) + "\n\n"
            target_fields_schema = ',\n  "targetFieldUpdates": [{"id": "字段id", "status": "captured|partial|missing", "value": "提取到的信息<=60字(未获取留空)", "evidenceMs": 0}]'

    question_rule = (
        f"2. `questions` 固定给出 3 条站在听众视角、适合在 Q&A 环节向主讲人请教的提问建议（type 从 {q_types} 中选择：follow_up=延伸追问, deepen=原理深挖, pivot=跨界/应用拓展），并为每条提问填写 `evidenceMs`（触发该提问的对话原文毫秒时间戳，例如 `[01:25]` 对应 `85000`）。\n"
        if is_listen
        else (
            f"2. `questions` 固定给出 3 条最值得此刻发问的建议（type 从 {q_types} 中选择），并为每条提问填写 `evidenceMs`（触发该提问的对话原文毫秒时间戳，例如 `[01:25]` 对应 `85000`）。"
            + (
                "若上述「希望获取的关键信息/字段清单」中仍有未获取（missing/partial）的字段，请优先围绕这些缺失字段设计可直接套出信息的提问，并在 `targetField` 中写明对应的字段名称（如无对应则留空）。\n"
                if has_target_fields
                else "\n"
            )
        )
    )
    keypoints_rule = (
        '  "keyPoints": ["主讲人核心总结/关键收获<=80字"],\n'
        if is_listen
        else '  "keyPoints": ["全场关键要点<=80字"],\n'
    )

    prev_tf_json = json.dumps(prev_insight.get("topicFlow") or [], ensure_ascii=False)
    prev_topic_flow_section = (
        f"# 已有议题流转轨迹（请根据最新实际发言内容动态识别当前议题；若焦点转向新话题或进入新章节，请将上一议题置为 ended 并新增 active 议题）\n"
        f"- 上次识别议题: {prev_insight.get('currentTopic') or '尚未识别'}\n"
        f"- 轨迹: {prev_tf_json}\n\n"
    )
    topic_flow_schema = (
        ',\n  "currentTopic": "根据最近发言内容动态提炼的当前议题(6~24字，切勿一直照搬宽泛总主题)",'
        '\n  "topicFlow": [{"id": "tf_topic_1", "topic": "议题名称<=30字", "status": "active|ended", '
        '"relevance": "high|medium|off_topic", "relevanceNote": "相关性或转向说明<=50字", '
        '"transitionFrom": "上一个议题名称(可选)", "startMs": 0, "speakers": ["发言人"]}]'
    )

    prev_logic_map = prev_insight.get("logicMap")
    prev_logic_map_section = ""
    if isinstance(prev_logic_map, dict) and prev_logic_map.get("nodes"):
        compact_prev_lm = {
            "rootTopic": prev_logic_map.get("rootTopic") or "",
            "nodes": [
                {
                    "id": n.get("id"),
                    "parentId": n.get("parentId") or "root",
                    "kind": n.get("kind"),
                    "relation": n.get("relation"),
                    "headline": n.get("headline"),
                    "evidenceMs": n.get("evidenceMs", 0),
                }
                for n in (prev_logic_map.get("nodes") or [])[:12]
                if isinstance(n, dict)
            ],
            "edges": (prev_logic_map.get("edges") or [])[:12],
        }
        prev_logic_map_section = (
            "# 已有逻辑连接导图（请在此基础上保留有效主脉络并增量补充新论点/因果/转折/案例与跨支呼应，不要随意丢弃早期核心分支）\n"
            f"{json.dumps(compact_prev_lm, ensure_ascii=False)}\n\n"
        )

    ref_materials = str(prep.get("referenceMaterials") or "").strip()
    ref_section = (
        f"# 参考资料（供核对事实、挖掘深度追问与对照大纲）\n{ref_materials[:1800]}\n\n"
        if ref_materials
        else ""
    )

    speech_slides_section = ""
    if is_listen and isinstance(prep.get("speechSlides"), list) and prep.get("speechSlides"):
        slide_lines: List[str] = []
        for sl in prep.get("speechSlides") or []:
            if not isinstance(sl, dict):
                continue
            pg = sl.get("pageNumber") or (len(slide_lines) + 1)
            sl_title = str(sl.get("title") or "").strip()
            bullets = [str(b).strip() for b in (sl.get("bullets") or []) if str(b).strip()]
            notes = str(sl.get("speakerNotes") or "").strip()
            line = f"P{pg}. {sl_title}"
            if bullets:
                line += " | 要点：" + "；".join(bullets[:5])
            if notes:
                line += f" | 备注：{notes[:120]}"
            slide_lines.append(line)
        if slide_lines:
            slides_text = "\n".join(slide_lines)[:2000]
            speech_slides_section = (
                "# 演讲 PPT / 提词大纲（供对照进度、生成分节总结与延伸提问）\n"
                f"{slides_text}\n\n"
            )

    return (
        f"# 会前准备\n"
        f"- 场景: {scenario}\n"
        f"{mode_rule}"
        f"- 话题: {prep.get('topic') or '未填写'}\n"
        f"- 目标: {prep.get('goals') or '未填写'}\n"
        f"- {counterpart_title}: {', '.join(prep.get('counterpartNames') or []) or prep.get('counterpartName') or ('主讲人' if is_listen else '自由参与（自动识别发言人）' if is_chat else '对方')}\n"
        f"- {background_title}: {prep.get('counterpartBackground') or '无'}\n\n"
        f"{speech_slides_section}"
        f"{ref_section}"
        f"{target_fields_section}"
        f"# {outline_title}\n{outline_desc}\n\n"
        f"{prev_topic_flow_section}"
        f"{prev_logic_map_section}"
        f"# {profile_heading}\n{prev_profile_json}\n\n"
        f"# 已有全场要点\n{prev_keypoints_json}\n\n"
        f"# 已问过或已忽略的问题（严禁重复推荐相同意思的问题）\n"
        f"- 已问: {json.dumps(adopted, ensure_ascii=False)}\n"
        f"- 已忽略: {json.dumps(dismissed, ensure_ascii=False)}\n\n"
        f"# 最近对话原文（含毫秒时间戳换算的 mm:ss）\n{transcript_window}\n\n"
        f"# 需要补充段落小结的新发言\n" + ("\n".join(new_turn_lines[-12:]) if new_turn_lines else "无") + "\n\n"
        f"# 输出要求（严格输出合法 JSON）\n"
        f"1. 基于原文事实提炼，严禁编造对话中未出现的信息；每条建议问题口语化、自然、不超过40字。\n"
        f"{question_rule}"
        f"3. `turnSummaries` 只针对上面列出的新发言，按语义聚合成 1~4 条简短小结（每条 <=50 字）。\n"
        f"4. `logicMap` 用于绘制「逻辑连接导图」：请直接从对话语义中提炼 3~12 个精炼逻辑节点（`headline` 8~18字概括结论，`summary` <=60字去口语化阐述，`parentId` 设为 `\"root\"` 或某个父节点 `id`，层级最多 3 层），并用 `edges` 标出节点间的真实语义逻辑连接（`causal`=因果, `contrast`=转折, `progression`=递进, `example`=举例佐证, `conclusion`=归纳总结, `echo`=跨支呼应），`evidenceMs` 与 `speakerId` 需对应原文。\n"
        f"5. Output JSON Schema:\n"
        f"{{\n"
        f'  "profile": {{\n'
        f'    "background": [{{"text": "不超过80字", "evidenceMs": 0, "speakerId": "发言人speakerId"}}],\n'
        f'    "stories": [{{"title": "短标题", "gist": "不超过80字", "evidenceMs": 0, "speakerId": "发言人speakerId"}}],\n'
        f'    "viewpoints": [{{"title": "核心短标题8~16字", "claim": "核心观点<=80字", "support": "论据<=80字", "evidenceMs": 0, "speakerId": "发言人speakerId"}}],\n'
        f'    "quotes": [{{"text": "原汁原味的精彩金句<=80字", "context": "金句亮点或语境<=40字(可选)", "evidenceMs": 0, "speakerId": "发言人speakerId"}}]'
        f"{sales_schema_hint}\n"
        f"  }},\n"
        f'  "questions": [{{"type": "{q_types.split("|")[0]}", "text": "口语化问题<=40字", "why": "提问意图<=40字", "relatedTo": "关联要点", "targetField": "可获取的目标字段名(可选)", "evidenceMs": 0}}],\n'
        f'  "turnSummaries": [{{"speakerId": "speakerId", "startMs": 0, "summary": "发言小结<=50字"}}],\n'
        f"{keypoints_rule}"
        f'  "outlineCoverage": [{{"id": "提纲id", "status": "covered|partial|not_started", "note": "简要依据<=40字"}}],\n'
        f'  "logicMap": {{\n'
        f'    "rootTopic": "核心主题<=24字",\n'
        f'    "nodes": [{{"id": "n1", "parentId": "root", "kind": "viewpoint|story|utterance|outline", "relation": "viewpoint|story|causal|contrast|progression|example|conclusion|outline", "relationLabel": "关系标签<=8字", "headline": "精炼短标题8~18字", "summary": "去口语完整摘要<=60字", "support": "论据或数据支撑(可选)", "evidenceMs": 0, "speakerId": "发言人speakerId", "isRecurring": false, "questionHint": "可追问方向(可选)", "questionReason": "追问理由<=12字(可选)"}}],\n'
        f'    "edges": [{{"source": "n1", "target": "n2", "relation": "causal|contrast|progression|example|conclusion|echo", "label": "连接词<=8字", "dashed": false}}]\n'
        f"  }}"
        f"{target_fields_schema}"
        f"{topic_flow_schema}\n"
        f"}}"
    )


def _clip_str(val: Any, max_len: int = 80) -> str:
    s = str(val or "").strip()
    return s[:max_len]


VALID_LOGIC_RELATIONS = {
    "viewpoint",
    "story",
    "causal",
    "contrast",
    "progression",
    "example",
    "conclusion",
    "outline",
}
VALID_LOGIC_NODE_KINDS = {"viewpoint", "story", "utterance", "support", "outline"}
VALID_LOGIC_EDGE_RELATIONS = {
    "causal",
    "contrast",
    "progression",
    "example",
    "conclusion",
    "echo",
    "support_of",
}
LOGIC_RELATION_DEFAULT_LABELS: Dict[str, str] = {
    "viewpoint": "核心观点",
    "story": "案例/经历",
    "causal": "因果推导",
    "contrast": "观点转折",
    "progression": "递进延伸",
    "example": "举例佐证",
    "conclusion": "归纳总结",
    "outline": "提纲议题",
}
LOGIC_EDGE_DEFAULT_LABELS: Dict[str, str] = {
    "causal": "因果推导",
    "contrast": "观点转折",
    "progression": "递进延伸",
    "example": "案例佐证",
    "conclusion": "归纳总结",
    "echo": "跨支呼应",
    "support_of": "论据支撑",
}


def _safe_nonneg_int(val: Any, default: int = 0) -> int:
    try:
        if val is None or isinstance(val, bool):
            return default
        return max(0, int(round(float(val))))
    except (TypeError, ValueError):
        return default


def _parse_evidence_ms(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, (int, float)):
        return max(0, int(round(float(val))))
    s = str(val).strip()
    if not s:
        return None
    s = s.strip("[]()【】")
    if re.fullmatch(r"\d+(?:\.\d+)?", s):
        return max(0, int(round(float(s))))
    m = re.fullmatch(r"(?:(\d{1,2}):)?(\d{1,2}):(\d{1,2})", s)
    if m:
        hh = int(m.group(1) or 0)
        mm = int(m.group(2))
        ss = int(m.group(3))
        return max(0, (hh * 3600 + mm * 60 + ss) * 1000)
    return None


def _text_overlap_score(query: str, target: str) -> int:
    q_clean = re.sub(r"[\s，。？！、；：,.?!;:「」『』“”\"'`（）()]+", "", query or "").lower()
    t_clean = re.sub(r"[\s，。？！、；：,.?!;:「」『』“”\"'`（）()]+", "", target or "").lower()
    if not q_clean or not t_clean:
        return 0
    if len(q_clean) >= 2 and q_clean in t_clean:
        return len(q_clean) * 3
    q_bigrams = {q_clean[i : i + 2] for i in range(len(q_clean) - 1)}
    t_bigrams = {t_clean[i : i + 2] for i in range(len(t_clean) - 1)}
    overlap = len(q_bigrams & t_bigrams)
    if overlap >= 1:
        return overlap * 2
    return 0


def _resolve_question_evidence_ms(
    raw_val: Any,
    related_to: str,
    q_text: str,
    profile: Dict[str, Any],
    utterances: Optional[List[Dict[str, Any]]],
) -> Optional[int]:
    parsed = _parse_evidence_ms(raw_val)
    if parsed is not None and parsed > 0:
        return parsed
    if parsed == 0 and utterances:
        first_ms = max(0, int(utterances[0].get("startMs") or 0))
        if first_ms <= 2000:
            return 0

    # 1. 优先在当前 profile 条目中查找与 relatedTo 或问题文本最匹配的条目
    best_profile_score = 0
    best_profile_ms: Optional[int] = None
    for bucket in ("viewpoints", "stories", "quotes", "background"):
        for item in profile.get(bucket) or []:
            if not isinstance(item, dict):
                continue
            ev_ms = _safe_nonneg_int(item.get("evidenceMs"), 0)
            if ev_ms <= 0:
                continue
            item_txt = " ".join(
                str(item.get(k) or "")
                for k in ("title", "claim", "support", "gist", "text", "context")
            )
            rel_score = _text_overlap_score(related_to, item_txt) * 2
            q_score = _text_overlap_score(q_text, item_txt)
            score = rel_score + q_score
            if score >= 2 and score > best_profile_score:
                best_profile_score = score
                best_profile_ms = ev_ms
    if best_profile_ms is not None:
        return best_profile_ms

    # 2. 其次在 utterances 中从最新往最早查找最匹配的语句
    if utterances:
        best_utt_score = 0
        best_utt_ms: Optional[int] = None
        for utt in reversed(utterances):
            u_txt = str(utt.get("text") or "")
            rel_score = _text_overlap_score(related_to, u_txt) * 2
            q_score = _text_overlap_score(q_text, u_txt)
            score = rel_score + q_score
            if score >= 2 and score > best_utt_score:
                best_utt_score = score
                best_utt_ms = max(0, int(utt.get("startMs") or 0))
        if best_utt_ms is not None:
            return best_utt_ms
        # 3. 仍未命中时回落到最近一句的时间戳
        return max(0, int(utterances[-1].get("startMs") or 0))

    return parsed


def normalize_ai_logic_map(
    raw_logic_map: Any,
    prev_logic_map: Optional[Dict[str, Any]] = None,
    root_topic_fallback: str = "",
    valid_speaker_ids: Optional[List[str]] = None,
    utterances: Optional[List[Dict[str, Any]]] = None,
    engine: str = "llm",
) -> Optional[Dict[str, Any]]:
    if not isinstance(raw_logic_map, dict):
        if isinstance(prev_logic_map, dict) and prev_logic_map.get("nodes"):
            return dict(prev_logic_map)
        return None

    raw_nodes = raw_logic_map.get("nodes")
    if not isinstance(raw_nodes, list) or len(raw_nodes) == 0:
        if isinstance(prev_logic_map, dict) and prev_logic_map.get("nodes"):
            return dict(prev_logic_map)
        return None

    nodes: List[Dict[str, Any]] = []
    used_ids: set[str] = set()
    id_remap: Dict[str, str] = {}

    for idx, item in enumerate(raw_nodes[:16]):
        if not isinstance(item, dict):
            continue
        headline = _clip_str(item.get("headline") or item.get("title") or "", 24)
        summary = _clip_str(item.get("summary") or item.get("detail") or headline, 80)
        if not headline and not summary:
            continue
        if not headline:
            headline = _clip_str(summary, 24)

        raw_id = _clip_str(item.get("id") or f"n{idx + 1}", 32)
        if raw_id in ("root", "node-topic", ""):
            cand_id = f"n_{idx + 1}"
        else:
            cand_id = raw_id
        nid = cand_id
        suffix = 2
        while nid in used_ids:
            nid = f"{cand_id}_{suffix}"
            suffix += 1
        used_ids.add(nid)
        if raw_id and raw_id not in id_remap:
            id_remap[raw_id] = nid

        raw_parent = _clip_str(item.get("parentId") or "root", 32) or "root"
        raw_relation = str(item.get("relation") or "").strip().lower()
        if raw_relation not in VALID_LOGIC_RELATIONS:
            raw_relation = "viewpoint" if raw_parent in ("root", "node-topic") else "progression"

        raw_kind = str(item.get("kind") or "").strip().lower()
        if raw_kind not in VALID_LOGIC_NODE_KINDS:
            if raw_relation == "story":
                raw_kind = "story"
            elif raw_relation == "outline":
                raw_kind = "outline"
            elif raw_parent in ("root", "node-topic"):
                raw_kind = "viewpoint"
            else:
                raw_kind = "utterance"

        rel_label = _clip_str(
            item.get("relationLabel") or LOGIC_RELATION_DEFAULT_LABELS.get(raw_relation, "逻辑节点"),
            14,
        )
        ev_ms = _safe_nonneg_int(item.get("evidenceMs"), 0)
        spk_id = _resolve_item_speaker_id(
            item.get("speakerId"), ev_ms, valid_speaker_ids, utterances
        )

        node_obj: Dict[str, Any] = {
            "id": nid,
            "parentId": raw_parent,
            "kind": raw_kind,
            "relation": raw_relation,
            "relationLabel": rel_label,
            "headline": headline,
            "summary": summary,
            "evidenceMs": ev_ms,
        }
        support_txt = _clip_str(item.get("support"), 80)
        if support_txt:
            node_obj["support"] = support_txt
        if spk_id:
            node_obj["speakerId"] = spk_id
        if bool(item.get("isRecurring")):
            node_obj["isRecurring"] = True
        q_hint = _clip_str(item.get("questionHint"), 50)
        if q_hint:
            node_obj["questionHint"] = q_hint
            q_reason = _clip_str(item.get("questionReason"), 16)
            if q_reason:
                node_obj["questionReason"] = q_reason

        nodes.append(node_obj)

    if not nodes:
        if isinstance(prev_logic_map, dict) and prev_logic_map.get("nodes"):
            return dict(prev_logic_map)
        return None

    node_by_id = {n["id"]: n for n in nodes}

    # Sanitize parentId: valid reference, no self-loop
    for n in nodes:
        raw_p = n.get("parentId") or "root"
        if raw_p in ("root", "node-topic", ""):
            n["parentId"] = "root"
            continue
        mapped_p = id_remap.get(raw_p, raw_p)
        if mapped_p == n["id"] or mapped_p not in node_by_id:
            n["parentId"] = "root"
        else:
            n["parentId"] = mapped_p

    # Break cycles and cap max depth <= 3 (root=0, L1=1, L2=2, L3=3)
    for n in nodes:
        chain: List[str] = []
        seen_chain: set[str] = set()
        cur_id = n["id"]
        while cur_id != "root" and cur_id in node_by_id:
            if cur_id in seen_chain:
                # Cycle detected: detach current node back to root
                n["parentId"] = "root"
                chain = [n["id"]]
                break
            seen_chain.add(cur_id)
            chain.append(cur_id)
            cur_id = node_by_id[cur_id].get("parentId") or "root"

        # chain is [n, parent, ..., L1] (length = depth)
        if len(chain) > 3:
            # Ancestor at depth 2 is chain[-2]
            n["parentId"] = chain[-2]

    # Normalize edges
    edges: List[Dict[str, Any]] = []
    seen_edges: set[Tuple[str, str, str]] = set()
    for e in (raw_logic_map.get("edges") or [])[:24]:
        if not isinstance(e, dict):
            continue
        src_raw = _clip_str(e.get("source"), 32)
        dst_raw = _clip_str(e.get("target"), 32)
        src = id_remap.get(src_raw, src_raw)
        dst = id_remap.get(dst_raw, dst_raw)
        if not src or not dst or src == dst:
            continue
        if src not in node_by_id or dst not in node_by_id:
            continue
        rel = str(e.get("relation") or "echo").strip().lower()
        if rel not in VALID_LOGIC_EDGE_RELATIONS:
            rel = "echo"
        ekey = (src, dst, rel)
        if ekey in seen_edges:
            continue
        seen_edges.add(ekey)
        label = _clip_str(
            e.get("label") or LOGIC_EDGE_DEFAULT_LABELS.get(rel, "关联"),
            12,
        )
        dashed = bool(e.get("dashed")) if "dashed" in e else (rel in ("contrast", "echo"))
        edges.append(
            {
                "source": src,
                "target": dst,
                "relation": rel,
                "label": label,
                "dashed": dashed,
            }
        )

    root_topic = _clip_str(
        raw_logic_map.get("rootTopic")
        or (prev_logic_map.get("rootTopic") if isinstance(prev_logic_map, dict) else "")
        or root_topic_fallback
        or "实时对话主题",
        36,
    )

    return {
        "rootTopic": root_topic,
        "nodes": nodes,
        "edges": edges,
        "generatedAt": int(time.time() * 1000),
        "engine": engine,
        "basedOnUtteranceCount": len(utterances) if utterances is not None else 0,
    }


def _resolve_item_speaker_id(
    raw_spk: Any,
    evidence_ms: int,
    valid_speaker_ids: Optional[List[str]],
    utterances: Optional[List[Dict[str, Any]]],
) -> Optional[str]:
    valid_set = set(valid_speaker_ids or [])
    cand = str(raw_spk or "").strip()
    if cand and (not valid_set or cand in valid_set):
        return cand
    if utterances and evidence_ms >= 0:
        # 1. Exact/covering match
        for u in utterances:
            st = int(u.get("startMs") or 0)
            en = int(u.get("endMs") or st)
            if st <= evidence_ms <= en:
                uid_spk = str(u.get("speakerId") or "").strip()
                if uid_spk and (not valid_set or uid_spk in valid_set):
                    return uid_spk
        # 2. Nearest utterance within 5000ms
        best_spk: Optional[str] = None
        best_dist = 5001
        for u in utterances:
            st = int(u.get("startMs") or 0)
            en = int(u.get("endMs") or st)
            dist = 0 if st <= evidence_ms <= en else min(abs(evidence_ms - st), abs(evidence_ms - en))
            if dist < best_dist:
                uid_spk = str(u.get("speakerId") or "").strip()
                if uid_spk and (not valid_set or uid_spk in valid_set):
                    best_dist = dist
                    best_spk = uid_spk
        if best_spk:
            return best_spk
    return None


def normalize_live_insight(
    raw: Dict[str, Any],
    scenario: str,
    prev: Optional[Dict[str, Any]] = None,
    dismissed_texts: Optional[List[str]] = None,
    last_summarized_ms: int = -1,
    valid_speaker_ids: Optional[List[str]] = None,
    outline_items: Optional[List[Dict[str, Any]]] = None,
    target_fields: Optional[List[Dict[str, Any]]] = None,
    utterances: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    raw_profile = raw.get("profile") if isinstance(raw.get("profile"), dict) else {}

    bg_list = []
    for item in (raw_profile.get("background") or [])[:8]:
        if isinstance(item, dict) and str(item.get("text") or "").strip():
            ev_ms = max(0, int(item.get("evidenceMs") or 0))
            bg_obj: Dict[str, Any] = {"text": _clip_str(item.get("text"), 80), "evidenceMs": ev_ms}
            spk_id = _resolve_item_speaker_id(item.get("speakerId"), ev_ms, valid_speaker_ids, utterances)
            if spk_id:
                bg_obj["speakerId"] = spk_id
            bg_list.append(bg_obj)

    stories_list = []
    for item in (raw_profile.get("stories") or [])[:8]:
        if isinstance(item, dict) and (str(item.get("title") or "").strip() or str(item.get("gist") or "").strip()):
            ev_ms = max(0, int(item.get("evidenceMs") or 0))
            st_obj: Dict[str, Any] = {
                "title": _clip_str(item.get("title") or "故事片段", 40),
                "gist": _clip_str(item.get("gist"), 80),
                "evidenceMs": ev_ms,
            }
            spk_id = _resolve_item_speaker_id(item.get("speakerId"), ev_ms, valid_speaker_ids, utterances)
            if spk_id:
                st_obj["speakerId"] = spk_id
            stories_list.append(st_obj)

    viewpoints_list = []
    for item in (raw_profile.get("viewpoints") or [])[:8]:
        if isinstance(item, dict) and str(item.get("claim") or "").strip():
            ev_ms = max(0, int(item.get("evidenceMs") or 0))
            vp_item: Dict[str, Any] = {
                "claim": _clip_str(item.get("claim"), 80),
                "support": _clip_str(item.get("support"), 80),
                "evidenceMs": ev_ms,
            }
            vp_title = _clip_str(item.get("title"), 24)
            if vp_title:
                vp_item["title"] = vp_title
            spk_id = _resolve_item_speaker_id(item.get("speakerId"), ev_ms, valid_speaker_ids, utterances)
            if spk_id:
                vp_item["speakerId"] = spk_id
            viewpoints_list.append(vp_item)

    quotes_list = []
    seen_quotes: set = set()
    for item in (raw_profile.get("quotes") or [])[:10]:
        if isinstance(item, dict) and str(item.get("text") or "").strip():
            q_text = _clip_str(item.get("text"), 100)
            norm_key = "".join(q_text.split())
            if not norm_key or norm_key in seen_quotes:
                continue
            seen_quotes.add(norm_key)
            ev_ms = max(0, int(item.get("evidenceMs") or 0))
            q_obj: Dict[str, Any] = {
                "text": q_text,
                "evidenceMs": ev_ms,
            }
            q_ctx = _clip_str(item.get("context"), 50)
            if q_ctx:
                q_obj["context"] = q_ctx
            spk_id = _resolve_item_speaker_id(item.get("speakerId"), ev_ms, valid_speaker_ids, utterances)
            if spk_id:
                q_obj["speakerId"] = spk_id
            quotes_list.append(q_obj)

    profile: Dict[str, Any] = {
        "background": bg_list,
        "stories": stories_list,
        "viewpoints": viewpoints_list,
        "quotes": quotes_list,
    }

    if scenario == "sales":
        raw_sales = raw_profile.get("sales") if isinstance(raw_profile.get("sales"), dict) else {}
        pain_points = [_clip_str(x, 80) for x in (raw_sales.get("painPoints") or [])[:8] if str(x or "").strip()]
        needs = [_clip_str(x, 80) for x in (raw_sales.get("needs") or [])[:8] if str(x or "").strip()]
        objections = []
        for obj in (raw_sales.get("objections") or [])[:8]:
            if isinstance(obj, dict) and str(obj.get("text") or "").strip():
                objections.append(
                    {
                        "text": _clip_str(obj.get("text"), 80),
                        "handled": bool(obj.get("handled")),
                        "evidenceMs": max(0, int(obj.get("evidenceMs") or 0)),
                    }
                )
        signals = []
        for sig in (raw_sales.get("decisionSignals") or [])[:8]:
            if isinstance(sig, dict) and str(sig.get("text") or "").strip():
                pol = "negative" if sig.get("polarity") == "negative" else "positive"
                signals.append(
                    {
                        "text": _clip_str(sig.get("text"), 80),
                        "polarity": pol,
                        "evidenceMs": max(0, int(sig.get("evidenceMs") or 0)),
                    }
                )
        profile["sales"] = {
            "painPoints": pain_points,
            "needs": needs,
            "objections": objections,
            "decisionSignals": signals,
        }

    allowed_q_types = (
        {"follow_up", "deepen", "pivot", "handle_objection", "advance"}
        if scenario == "sales"
        else {"follow_up", "deepen", "pivot"}
    )
    dismissed_set = {t.strip() for t in (dismissed_texts or []) if t and t.strip()}
    questions = []
    for q in raw.get("questions") or []:
        if not isinstance(q, dict):
            continue
        q_text = _clip_str(q.get("text"), 60)
        if not q_text or q_text in dismissed_set:
            continue
        q_type = str(q.get("type") or "follow_up")
        if q_type not in allowed_q_types:
            q_type = "follow_up"
        qid = "q_" + hashlib.sha1(q_text.encode("utf-8")).hexdigest()[:10]
        q_why = _clip_str(q.get("why"), 60)
        q_related = _clip_str(q.get("relatedTo"), 40)
        q_item: Dict[str, Any] = {
            "id": qid,
            "type": q_type,
            "text": q_text,
            "why": q_why,
            "relatedTo": q_related,
        }
        tf_name = _clip_str(q.get("targetField"), 30)
        if tf_name:
            q_item["targetField"] = tf_name
        resolved_ev_ms = _resolve_question_evidence_ms(
            q.get("evidenceMs"),
            q_related,
            q_text,
            profile,
            utterances,
        )
        if resolved_ev_ms is not None:
            q_item["evidenceMs"] = resolved_ev_ms
        questions.append(q_item)
        if len(questions) >= 4:
            break

    turn_summaries = []
    default_spk = (valid_speaker_ids[0] if valid_speaker_ids else "")
    for ts in raw.get("turnSummaries") or []:
        if not isinstance(ts, dict):
            continue
        sm = _clip_str(ts.get("summary"), 80)
        if not sm:
            continue
        st_ms = max(0, int(ts.get("startMs") or 0))
        if st_ms <= last_summarized_ms:
            continue
        spk_id = str(ts.get("speakerId") or default_spk)
        if valid_speaker_ids and spk_id not in valid_speaker_ids:
            spk_id = default_spk
        turn_summaries.append({"speakerId": spk_id, "startMs": st_ms, "summary": sm})

    key_points = [_clip_str(x, 80) for x in (raw.get("keyPoints") or [])[:8] if str(x or "").strip()]

    valid_outline_ids = {str(o.get("id")) for o in (outline_items or []) if o.get("id")}
    outline_coverage = []
    for oc in raw.get("outlineCoverage") or []:
        if not isinstance(oc, dict):
            continue
        oid = str(oc.get("id") or "")
        if valid_outline_ids and oid not in valid_outline_ids:
            continue
        st = str(oc.get("status") or "not_started")
        if st not in ("covered", "partial", "not_started"):
            st = "not_started"
        outline_coverage.append(
            {"id": oid, "status": st, "note": _clip_str(oc.get("note"), 60)}
        )

    valid_tf_ids = {str(tf.get("id")) for tf in (target_fields or []) if tf.get("id")}
    prev_tf_by_id = {
        str(tf.get("id")): tf
        for tf in ((prev or {}).get("targetFieldUpdates") or [])
        if isinstance(tf, dict) and tf.get("id")
    }
    target_field_updates = []
    seen_tf_ids = set()
    for tfu in raw.get("targetFieldUpdates") or []:
        if not isinstance(tfu, dict):
            continue
        tf_id = str(tfu.get("id") or "")
        if not tf_id or (valid_tf_ids and tf_id not in valid_tf_ids):
            continue
        st = str(tfu.get("status") or "missing")
        if st not in ("captured", "partial", "missing"):
            st = "missing"
        val = _clip_str(tfu.get("value"), 80)
        ev_ms = max(0, int(tfu.get("evidenceMs") or 0))
        prev_tf = prev_tf_by_id.get(tf_id)
        if prev_tf and prev_tf.get("status") == "captured" and st != "captured":
            target_field_updates.append(prev_tf)
        else:
            target_field_updates.append(
                {"id": tf_id, "status": st, "value": val, "evidenceMs": ev_ms}
            )
        seen_tf_ids.add(tf_id)
    for tf_id, prev_tf in prev_tf_by_id.items():
        if tf_id not in seen_tf_ids and (not valid_tf_ids or tf_id in valid_tf_ids):
            target_field_updates.append(prev_tf)

    result: Dict[str, Any] = {
        "profile": profile,
        "questions": questions,
        "turnSummaries": turn_summaries,
        "keyPoints": key_points,
        "outlineCoverage": outline_coverage,
        "targetFieldUpdates": target_field_updates,
    }
    raw_flow = raw.get("topicFlow") or []
    norm_flow: List[Dict[str, Any]] = []
    seen_topics: set = set()
    latest_utt_start_ms = (
        max(0, int(utterances[-1].get("startMs") or 0))
        if utterances
        else max(0, last_summarized_ms)
    )
    for idx, tf in enumerate(raw_flow[:16]):
        if not isinstance(tf, dict):
            continue
        t_name = _clip_str(tf.get("topic"), 30)
        if not t_name or t_name in seen_topics:
            continue
        seen_topics.add(t_name)
        rel = str(tf.get("relevance") or "high")
        if rel not in ("high", "medium", "off_topic"):
            rel = "medium"
        st = "active" if tf.get("status") == "active" else "ended"
        tf_start_ms = max(0, int(tf.get("startMs") or 0))
        if tf_start_ms == 0 and norm_flow:
            prev_st_ms = int(norm_flow[-1].get("startMs") or 0)
            tf_start_ms = max(prev_st_ms, latest_utt_start_ms)
        item: Dict[str, Any] = {
            "id": str(tf.get("id") or f"topic_{idx + 1}"),
            "topic": t_name,
            "status": st,
            "relevance": rel,
            "relevanceNote": _clip_str(tf.get("relevanceNote"), 50),
            "transitionFrom": _clip_str(tf.get("transitionFrom"), 30),
            "startMs": tf_start_ms,
        }
        spks = [_clip_str(s, 20) for s in (tf.get("speakers") or [])[:6] if str(s or "").strip()]
        if spks:
            item["speakers"] = spks
        norm_flow.append(item)

    if not norm_flow and isinstance(prev, dict) and prev.get("topicFlow"):
        norm_flow = list(prev["topicFlow"])

    cur_topic = _clip_str(raw.get("currentTopic"), 30)
    if not cur_topic:
        active_items = [x for x in norm_flow if x.get("status") == "active"]
        if active_items:
            cur_topic = active_items[-1]["topic"]
        elif norm_flow:
            cur_topic = norm_flow[-1]["topic"]
            norm_flow[-1]["status"] = "active"
        elif isinstance(prev, dict):
            cur_topic = _clip_str(prev.get("currentTopic"), 30)
    elif norm_flow:
        # Ensure only the latest matching or last topic is active
        matched = False
        for item in norm_flow:
            if item["topic"] == cur_topic:
                item["status"] = "active"
                matched = True
            else:
                item["status"] = "ended"
        if not matched:
            for item in norm_flow:
                item["status"] = "ended"
            prev_st_ms = int(norm_flow[-1].get("startMs") or 0) if norm_flow else 0
            norm_flow.append(
                {
                    "id": f"topic_{len(norm_flow) + 1}",
                    "topic": cur_topic,
                    "status": "active",
                    "relevance": "high",
                    "relevanceNote": "",
                    "transitionFrom": norm_flow[-1]["topic"] if norm_flow else "",
                    "startMs": max(prev_st_ms, latest_utt_start_ms, last_summarized_ms),
                }
            )
    else:
        norm_flow.append(
            {
                "id": "topic_1",
                "topic": cur_topic,
                "status": "active",
                "relevance": "high",
                "relevanceNote": "",
                "transitionFrom": "",
                "startMs": max(0, int(utterances[0].get("startMs") or 0)) if utterances else 0,
            }
        )

    result["currentTopic"] = cur_topic
    result["topicFlow"] = norm_flow

    if scenario == "chat":
        raw_dyn = raw.get("chatDynamics")
        if isinstance(raw_dyn, dict):
            def _norm_dim(dim_raw: Any, extra_dom: bool = False) -> Optional[Dict[str, Any]]:
                if not isinstance(dim_raw, dict):
                    return None
                try:
                    sc = int(round(float(dim_raw.get("score") or 50)))
                except (TypeError, ValueError):
                    sc = 50
                sc = max(0, min(100, sc))
                out: Dict[str, Any] = {
                    "score": sc,
                    "reason": _clip_str(dim_raw.get("reason"), 50),
                }
                if extra_dom:
                    dom_spk = _clip_str(dim_raw.get("dominantSpeaker"), 24)
                    if dom_spk:
                        out["dominantSpeaker"] = dom_spk
                return out

            norm_dyn: Dict[str, Any] = {}
            for key, is_dom in (("trust", False), ("relevance", False), ("dominance", True), ("stress", False)):
                dim_val = _norm_dim(raw_dyn.get(key), extra_dom=is_dom)
                if dim_val is not None:
                    norm_dyn[key] = dim_val
            dyn_summary = _clip_str(raw_dyn.get("summary"), 60)
            if dyn_summary:
                norm_dyn["summary"] = dyn_summary
            if norm_dyn:
                result["chatDynamics"] = norm_dyn

    prev_logic_map = prev.get("logicMap") if isinstance(prev, dict) else None
    norm_logic_map = normalize_ai_logic_map(
        raw.get("logicMap"),
        prev_logic_map=prev_logic_map if isinstance(prev_logic_map, dict) else None,
        root_topic_fallback="",
        valid_speaker_ids=valid_speaker_ids,
        utterances=utterances,
        engine="live_insight",
    )
    if norm_logic_map is not None:
        result["logicMap"] = norm_logic_map

    return result


def build_logic_map_prompt(ctx: Dict[str, Any]) -> str:
    scenario = str(ctx.get("scenario") or "interview")
    prep = ctx.get("prep") or {}
    title = str(ctx.get("title") or prep.get("topic") or "实时对话主题").strip()
    speakers = ctx.get("speakers") or []
    speaker_by_id = {str(s.get("id") or ""): s for s in speakers if isinstance(s, dict)}
    utterances = list(ctx.get("utterances") or [])
    profile = ctx.get("profile") or {}
    outline_items = ctx.get("outline") or []
    key_points = ctx.get("keyPoints") or []
    prev_logic_map = ctx.get("prevLogicMap")

    # Evenly sample up to 140 utterances if recording is very long, keeping chronological order
    if len(utterances) > 140:
        step = (len(utterances) - 1) / 139.0
        sampled_indices = sorted({int(round(i * step)) for i in range(140)})
        sampled = [utterances[i] for i in sampled_indices]
    else:
        sampled = utterances

    lines: List[str] = []
    total_chars = 0
    for utt in sampled:
        spk_id = str(utt.get("speakerId") or "")
        spk = speaker_by_id.get(spk_id, {})
        name = spk.get("name") or "发言人"
        ev_ms = _safe_nonneg_int(utt.get("startMs"), 0)
        line = f"[{_format_mm_ss(ev_ms)} | ms={ev_ms}][{name} | speakerId={spk_id}]: {utt.get('text', '')}"
        if total_chars + len(line) > 14000 and lines:
            break
        lines.append(line)
        total_chars += len(line) + 1
    transcript_block = "\n".join(lines) or "无"

    outline_block = "\n".join(
        f"- {o.get('text', '')} ({o.get('status', 'not_started')})"
        for o in outline_items
        if isinstance(o, dict) and o.get("text")
    ) or "无"

    prev_lm_block = (
        json.dumps(prev_logic_map, ensure_ascii=False)[:2400]
        if isinstance(prev_logic_map, dict) and prev_logic_map.get("nodes")
        else "无"
    )

    return (
        "你是一位资深内容结构化分析师与思维导图架构师。请基于以下完整对话/演讲逐字稿与提炼信息，生成一张高可读、逻辑脉络清晰的「逻辑连接导图」JSON。\n\n"
        f"# 会话信息\n"
        f"- 场景: {scenario}\n"
        f"- 主题: {title}\n"
        f"- 目标: {prep.get('goals') or '未填写'}\n"
        f"- 提纲:\n{outline_block}\n\n"
        f"# 已有要点与画像参考\n"
        f"- 核心要点: {json.dumps(key_points[:8], ensure_ascii=False)}\n"
        f"- 画像观点/案例: {json.dumps({'viewpoints': (profile.get('viewpoints') or [])[:6], 'stories': (profile.get('stories') or [])[:4]}, ensure_ascii=False)[:2000]}\n\n"
        f"# 上一版逻辑连接导图（可在此基础上深化、合并冗余或修正层级）\n{prev_lm_block}\n\n"
        f"# 对话/演讲逐字稿（含毫秒时间戳 ms 与 speakerId）\n{transcript_block}\n\n"
        f"# 生成要求（严格输出合法 JSON，不要包含 Markdown 代码块之外的多余解释）\n"
        f"1. 提炼 4~14 个核心逻辑节点（`nodes`），覆盖核心论点（viewpoint）、支撑案例（story）、因果/转折/递进/结论节点（causal/contrast/progression/conclusion），去口语化、直击本质。\n"
        f"2. 使用 `parentId` 组织成最多 3 层的树状脉络：一级主分支 `parentId` 设为 `\"root\"`，子论点/案例/延伸的 `parentId` 指向所属父节点的 `id`。\n"
        f"3. `headline` 为 8~18 字精炼短标题；`summary` 为 <=60 字完整概括；若有数据/事实支撑可填 `support`；若某节点存在信息缺口或值得追问，可填写 `questionHint` 与 `questionReason`。\n"
        f"4. 用 `edges` 补充跨分支或相邻节点间的语义逻辑连接（`causal`=因果, `contrast`=转折, `progression`=递进, `example`=案例佐证, `conclusion`=归纳总结, `echo`=跨支呼应）。\n"
        f"5. `evidenceMs` 与 `speakerId` 必须来自上方原文。\n"
        f"6. Output JSON Schema:\n"
        f"{{\n"
        f'  "rootTopic": "{title[:24]}",\n'
        f'  "nodes": [{{"id": "n1", "parentId": "root", "kind": "viewpoint|story|utterance|outline", "relation": "viewpoint|story|causal|contrast|progression|example|conclusion|outline", "relationLabel": "关系标签<=8字", "headline": "精炼短标题8~18字", "summary": "去口语完整摘要<=60字", "support": "论据或数据支撑(可选)", "evidenceMs": 0, "speakerId": "发言人speakerId", "isRecurring": false, "questionHint": "可追问方向(可选)", "questionReason": "追问理由<=12字(可选)"}}],\n'
        f'  "edges": [{{"source": "n1", "target": "n2", "relation": "causal|contrast|progression|example|conclusion|echo", "label": "连接词<=8字", "dashed": false}}]\n'
        f"}}"
    )


def generate_logic_map_with_ai(payload: Dict[str, Any]) -> Dict[str, Any]:
    llm_cfg = payload.get("llmConfig") or {}
    if not _has_cloud_llm_backend(llm_cfg):
        return {
            "ok": False,
            "error": "当前 AI 路由已设为「仅本地离线」或未配置大模型，请在右上角「AI 配置」中启用 DeepSeek / Gemini / OpenAI 等模型后重试",
        }

    utterances = list(payload.get("utterances") or [])
    if not utterances:
        return {"ok": False, "error": "暂无足够发言内容可生成逻辑连接导图"}

    speakers = list(payload.get("speakers") or [])
    valid_speaker_ids = [str(s.get("id")) for s in speakers if isinstance(s, dict) and s.get("id")]
    prep = payload.get("prep") or {}
    title = str(payload.get("title") or prep.get("topic") or "实时对话主题").strip()
    provider = str(llm_cfg.get("provider") or "llm").strip()
    model = str(llm_cfg.get("model") or "").strip()
    engine_label = f"{provider}:{model}".rstrip(":") if model else provider

    try:
        prompt = build_logic_map_prompt(payload)
        raw_text = podcraft_ai.call_cloud_llm(
            prompt,
            llm_cfg,
            system_prompt="你是一位精通逻辑分析与信息架构的 AI 助手，擅长将播客/访谈/演讲逐字稿提炼为结构化的逻辑连接导图。严格输出合法 JSON。",
            timeout=45,
            temperature=0.2,
            feature="live_insight",
        )
        parsed = _extract_json_obj(raw_text)
        raw_lm = parsed.get("logicMap") if isinstance(parsed.get("logicMap"), dict) else parsed
        norm = normalize_ai_logic_map(
            raw_lm,
            prev_logic_map=payload.get("prevLogicMap") if isinstance(payload.get("prevLogicMap"), dict) else None,
            root_topic_fallback=title,
            valid_speaker_ids=valid_speaker_ids,
            utterances=utterances,
            engine=engine_label,
        )
        if not norm or not norm.get("nodes"):
            return {"ok": False, "error": "AI 未能提炼出有效的逻辑节点，请稍后重试"}
        return {"ok": True, "logicMap": norm, "engine": engine_label}
    except Exception as exc:
        return {"ok": False, "error": f"AI 生成逻辑连接导图失败: {exc}"}


def chat_diary_with_ai(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Conversational AI companion for Voice Diary mode or AI participant in Discussion mode."""
    llm_cfg = payload.get("llmConfig") or {}
    prep = payload.get("prep") or {}
    scenario = str(prep.get("scenario") or "").strip()
    is_discussion = scenario == "chat" or payload.get("mode") == "discussion_role"
    diary_summary = str(prep.get("diarySummary") or payload.get("diarySummary") or "").strip()
    title = str(payload.get("title") or prep.get("topic") or ("主题讨论" if is_discussion else "今日声音日记")).strip()
    utterances = list(payload.get("utterances") or [])
    chat_history = list(payload.get("chatHistory") or [])
    user_message = str(payload.get("userMessage") or "").strip()
    outline = list(payload.get("outline") or [])
    elapsed_ms = int(payload.get("elapsedMs") or 0)

    if not user_message:
        return {"ok": False, "error": "请输入想对 AI 角色说的话或引导词"}

    transcript_tail = "\n".join(
        f"[{_format_mm_ss(int(u.get('startMs') or 0))}] {str(u.get('text') or '').strip()}"
        for u in utterances[-24:]
        if str(u.get("text") or "").strip()
    )
    outline_lines = "\n".join(
        f"- [{o.get('status', 'not_started')}] {o.get('text', '')}"
        for o in outline
        if isinstance(o, dict) and o.get("text")
    )

    if is_discussion:
        role_name = str(prep.get("aiParticipantRoleName") or "头脑风暴伙伴").strip()
        role_persona = str(
            prep.get("aiParticipantPersona")
            or "围绕主题提供发散创意、补充反方视角并帮助沉淀关键结论与待收集信息。"
        ).strip()
        topic = str(prep.get("topic") or title).strip()
        history_lines = "\n".join(
            f"{'参与者' if m.get('role') == 'user' else role_name}: {str(m.get('text') or '').strip()}"
            for m in chat_history[-8:]
            if isinstance(m, dict) and m.get("text")
        )
        if not _has_cloud_llm_backend(llm_cfg):
            reply = (
                f"【{role_name}】围绕「{topic}」，我建议从两个角度延展："
                f"1) 先明确当前最核心的瓶颈或假设；2) 针对「{user_message[:30]}」列出 1 个可立即验证的切入点。"
            )
            return {
                "ok": True,
                "reply": reply,
                "storyAdvice": ["可进一步追问具体案例或量化指标以沉淀到信息收集箱"],
                "engine": "local_discussion_role",
            }
        prompt = (
            f"# 讨论主题\n{topic}\n\n"
            f"# 你的参会角色\n角色名称：{role_name}\n角色定位：{role_persona}\n\n"
            f"# 讨论提纲/目标\n{outline_lines or '（自由头脑风暴）'}\n\n"
            f"# 近期讨论发言（节选）\n{transcript_tail or '（刚刚开始讨论）'}\n\n"
            f"# 近期 AI 角色互动记录\n{history_lines or '（首次发言）'}\n\n"
            f"# 现场参与者提问/引导\n{user_message}\n\n"
            f"# 输出要求（严格输出合法 JSON）\n"
            f"请完全以「{role_name}」的身份口语化参与讨论：先直接回应现场讨论或引导，再提出 1 个具体新观点/反例/发散建议，最后给出 1 条可记录到信息收集箱的要点。\n"
            f'{{"reply": "角色化讨论发言<=160字", "storyAdvice": ["建议沉淀的关键信息<=40字"]}}'
        )
        provider = str(llm_cfg.get("provider") or "llm").strip()
        model = str(llm_cfg.get("model") or "").strip()
        engine_label = f"{provider}:{model}".rstrip(":") if model else provider
        try:
            raw_text = podcraft_ai.call_cloud_llm(
                prompt,
                llm_cfg,
                system_prompt=f"你正在作为「{role_name}」参与一场主题头脑风暴与信息收集讨论。人设：{role_persona}。严格输出合法 JSON。",
                timeout=30,
                temperature=0.7,
                feature="live_insight",
            )
            parsed = _extract_json_obj(raw_text)
            reply = str(parsed.get("reply") or "").strip() or raw_text.strip()
            raw_adv = parsed.get("storyAdvice")
            advice = [str(x).strip() for x in raw_adv if str(x).strip()][:3] if isinstance(raw_adv, list) else []
            return {"ok": True, "reply": reply, "storyAdvice": advice, "engine": engine_label}
        except Exception as exc:
            return {"ok": False, "error": f"AI 角色发言失败: {exc}"}
    history_lines = "\n".join(
        f"{'主播' if m.get('role') == 'user' else 'AI搭档'}: {str(m.get('text') or '').strip()}"
        for m in chat_history[-8:]
        if isinstance(m, dict) and m.get("text")
    )

    if not _has_cloud_llm_backend(llm_cfg):
        pending = [
            o.get("text", "")
            for o in outline
            if isinstance(o, dict) and o.get("status") != "covered" and o.get("text")
        ]
        next_hint = f"接下来可以聊聊「{pending[0]}」。" if pending else "今天概要里的要点已经基本聊到了。"
        advice = [
            "多用具体时间、地点或一两句当时的对话，画面感会更强。",
            "讲完经过后，停顿半秒补充一下你当时真实的心情变化。",
        ]
        if len(utterances) == 0:
            reply = f"我已记住你今天的概要。{next_hint}试着像和朋友聊天一样，先说说今天最让你印象深刻的那一瞬间吧！"
        else:
            reply = f"收到！你已经记录了 {len(utterances)} 段内容（{_format_mm_ss(elapsed_ms)}）。{next_hint}如果刚才那件事还有后续或你的感受变化，可以接着展开说说。"
        return {"ok": True, "reply": reply, "storyAdvice": advice, "engine": "local_diary_coach"}

    prompt = (
        f"# 声音日记主题\n{title}\n\n"
        f"# 主播录入的今日事情概要\n{diary_summary or '（未录入概要）'}\n\n"
        f"# 记录要点与完成状态\n{outline_lines or '（暂无拆解要点）'}\n\n"
        f"# 已录制时长\n{_format_mm_ss(elapsed_ms)}（共 {len(utterances)} 段已定稿发言）\n\n"
        f"# 主播刚刚讲过的内容（节选）\n{transcript_tail or '（尚未开口录制）'}\n\n"
        f"# 近期对话上下文\n{history_lines or '（首次对话）'}\n\n"
        f"# 主播当前对你说\n{user_message}\n\n"
        f"# 输出要求（严格输出合法 JSON）\n"
        f"请作为温暖、懂倾听的声音日记搭档回复主播：先共情或回应主播的问题，再结合今日事情概要与已讲内容给出1个具体的引导追问或展开方向，并给出1~2条简短的故事讲述建议。\n"
        f'{{"reply": "温暖口语化的回复与引导<=140字", "storyAdvice": ["具体讲述建议<=36字"]}}'
    )
    provider = str(llm_cfg.get("provider") or "llm").strip()
    model = str(llm_cfg.get("model") or "").strip()
    engine_label = f"{provider}:{model}".rstrip(":") if model else provider
    try:
        raw_text = podcraft_ai.call_cloud_llm(
            prompt,
            llm_cfg,
            system_prompt="你是一位温暖、共情力强的声音日记 AI 搭档与故事教练。严格输出合法 JSON。",
            timeout=30,
            temperature=0.6,
            feature="live_insight",
        )
        parsed = _extract_json_obj(raw_text)
        reply = str(parsed.get("reply") or "").strip() or raw_text.strip()
        raw_adv = parsed.get("storyAdvice")
        advice = [str(x).strip() for x in raw_adv if str(x).strip()][:3] if isinstance(raw_adv, list) else []
        return {"ok": True, "reply": reply, "storyAdvice": advice, "engine": engine_label}
    except Exception as exc:
        return {"ok": False, "error": f"AI 对话失败: {exc}"}


class VolcStreamingAsr:
    """Manages Volcengine SAUC v3 WebSocket streaming ASR with reconnect and parameter fallback."""

    def __init__(
        self,
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
        enable_speaker_params: bool = True,
    ) -> None:
        self.asr_config = dict(asr_config or {})
        self.hotwords = [str(w).strip() for w in (hotwords or []) if str(w).strip()]
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.get_session_ms = get_session_ms

        self._ws_url = os.environ.get("TAPWAVE_LIVE_WS_URL") or VOLC_SAUC_WS_URL
        explicit_res = str(self.asr_config.get("volcStreamResourceId") or "").strip()
        self._resource_candidates = (
            [explicit_res] if explicit_res else list(VOLC_STREAM_RESOURCE_CANDIDATES)
        )
        self._res_idx = 0
        self._enable_speaker_params = bool(enable_speaker_params)
        self._enable_hotwords = bool(self.hotwords)

        self._audio_q: "queue.Queue[Optional[Tuple[int, bytes]]]" = queue.Queue()
        self._backlog: Deque[Tuple[int, bytes]] = collections.deque()
        self._backlog_bytes = 0
        self._paused = False
        self._stopping = False
        self._closed = False
        self._ws: Optional[SimpleWebSocket] = None
        self._ws_lock = threading.Lock()
        self._pause_event = threading.Event()
        self._pause_event.set()
        self._finished_event = threading.Event()
        self._thread = threading.Thread(target=self._run_loop, name="VolcStreamingAsr", daemon=True)
        self._creds: Optional[Dict[str, str]] = None
        self.fatal_reason: Optional[str] = None
        self.stop_timeout_sec = 2.0

    def start(self) -> None:
        self._thread.start()

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        if self._stopping or self._closed or self._paused or not pcm_bytes:
            return
        if start_ms is None:
            dur_ms = int(len(pcm_bytes) * 1000 // (LIVE_SAMPLE_RATE * 2))
            chunk_start_ms = max(0, int(self.get_session_ms()) - dur_ms)
        else:
            chunk_start_ms = max(0, int(start_ms))
        self._audio_q.put((chunk_start_ms, pcm_bytes))

    def pause(self) -> None:
        self._paused = True
        self._pause_event.clear()
        self.on_status("paused", None)
        with self._ws_lock:
            ws = self._ws
            self._ws = None
        if ws is not None:
            try:
                ws.send_binary(build_audio_frame(b"", is_last=True))
            except Exception:
                pass
            ws.close()

    def resume(self) -> None:
        if self._stopping or self._closed:
            return
        self._paused = False
        self._pause_event.set()

    def stop(self, timeout_sec: float = 2.0) -> None:
        self._stopping = True
        self._paused = False
        self._pause_event.set()
        # Drain stale backlog beyond the last 8 chunks so stop never stalls flushing old audio
        kept: List[Tuple[int, bytes]] = []
        while True:
            try:
                item = self._audio_q.get_nowait()
                if item is not None:
                    kept.append(item)
            except queue.Empty:
                break
        for item in kept[-8:]:
            self._audio_q.put(item)
        self._audio_q.put(None)
        self._finished_event.wait(timeout=timeout_sec)
        self._closed = True
        with self._ws_lock:
            ws = self._ws
            self._ws = None
        if ws is not None:
            ws.close()

    def _build_headers(self, resource_id: str) -> Dict[str, str]:
        if self._creds is None:
            self._creds = podcraft_ai.resolve_volcengine_speech_apikey(self.asr_config)
        headers: Dict[str, str] = {
            "X-Api-Resource-Id": resource_id,
            "X-Api-Connect-Id": str(uuid.uuid4()),
        }
        if self._creds.get("mode") == "api_key":
            headers["X-Api-Key"] = self._creds["api_key"]
        else:
            headers["X-Api-App-Key"] = self._creds.get("app_id", "")
            headers["X-Api-Access-Key"] = self._creds.get("access_token", "")
        return headers

    def _build_init_payload(self) -> Dict[str, Any]:
        uid = str(
            self.asr_config.get("volcAccountId")
            or os.environ.get("VOLC_ACCOUNT_ID")
            or "podcraft_user"
        ).strip()
        req_obj: Dict[str, Any] = {
            "model_name": "bigmodel",
            "enable_itn": True,
            "enable_punc": True,
            "show_utterances": True,
            "result_type": "single",
            "end_window_size": 800,
        }
        if self._enable_speaker_params:
            req_obj["enable_nonstream"] = True
            req_obj["enable_speaker_info"] = True
            req_obj["ssd_version"] = "200"
        if self._enable_hotwords and self.hotwords:
            req_obj["corpus"] = {
                "context": json.dumps(
                    {"hotwords": [{"word": w} for w in self.hotwords[:50]]},
                    ensure_ascii=False,
                )
            }
        return {
            "user": {"uid": uid},
            "audio": {
                "format": "pcm",
                "codec": "raw",
                "rate": LIVE_SAMPLE_RATE,
                "bits": 16,
                "channel": 1,
            },
            "request": req_obj,
        }

    def _enqueue_backlog(self, item: Tuple[int, bytes]) -> None:
        _, chunk = item
        self._backlog.append(item)
        self._backlog_bytes += len(chunk)
        while self._backlog_bytes > RECONNECT_BUFFER_MAX_BYTES and self._backlog:
            _, dropped = self._backlog.popleft()
            self._backlog_bytes -= len(dropped)

    def _run_loop(self) -> None:
        backoff_idx = 0
        backoffs = [1.0, 2.0, 4.0, 8.0]

        if self._creds is None:
            try:
                self._creds = podcraft_ai.resolve_volcengine_speech_apikey(self.asr_config)
            except Exception as exc:
                reason = f"火山引擎凭证无效或未配置: {exc}"
                self.fatal_reason = reason
                self.on_status("error", reason)
                self.on_error(reason, True)
                self._finished_event.set()
                return

        while not self._closed:
            self._pause_event.wait()
            if self._closed or (self._stopping and self._audio_q.empty() and not self._backlog):
                break

            res_id = self._resource_candidates[min(self._res_idx, len(self._resource_candidates) - 1)]
            self.on_status("connecting" if backoff_idx == 0 else "reconnecting", None)

            try:
                headers = self._build_headers(res_id)
                ws = SimpleWebSocket.connect(self._ws_url, headers=headers, timeout=10.0)
            except WsHandshakeError as exc:
                msg = str(exc)
                if (exc.status in (401, 403) or "resource" in msg.lower() or "授权" in msg or "not granted" in msg.lower()) and (
                    self._res_idx + 1 < len(self._resource_candidates)
                ):
                    self._res_idx += 1
                    continue
                if exc.status in (401, 403) or "not granted" in msg.lower():
                    reason = f"火山引擎流式语音鉴权/资源失败: {msg}"
                    self.fatal_reason = reason
                    self.on_status("error", reason)
                    self.on_error(reason, True)
                    break
                self.on_status("reconnecting", msg)
                time.sleep(backoffs[min(backoff_idx, len(backoffs) - 1)])
                backoff_idx += 1
                continue
            except Exception as exc:
                self.on_status("reconnecting", str(exc))
                if self._stopping:
                    break
                time.sleep(backoffs[min(backoff_idx, len(backoffs) - 1)])
                backoff_idx += 1
                continue

            tracker_lock = threading.Lock()
            tracker_ref: List[Optional[UtteranceTracker]] = [None]

            def _ensure_tracker(start_ms_hint: Optional[int] = None) -> UtteranceTracker:
                with tracker_lock:
                    if tracker_ref[0] is None:
                        off = (
                            max(0, int(start_ms_hint))
                            if start_ms_hint is not None
                            else max(0, int(self.get_session_ms()))
                        )
                        tracker_ref[0] = UtteranceTracker(offset_ms=off)
                    return tracker_ref[0]

            with self._ws_lock:
                self._ws = ws

            try:
                ws.send_binary(build_full_client_request(self._build_init_payload()))
            except Exception as exc:
                ws.close()
                self.on_status("reconnecting", str(exc))
                time.sleep(backoffs[min(backoff_idx, len(backoffs) - 1)])
                backoff_idx += 1
                continue

            backoff_idx = 0
            self.on_status("connected", None)

            # Flush buffered audio from reconnect window
            while self._backlog:
                b_item = self._backlog.popleft()
                b_start_ms, chunk = b_item
                self._backlog_bytes -= len(chunk)
                _ensure_tracker(b_start_ms)
                try:
                    ws.send_binary(build_audio_frame(chunk, is_last=False))
                except Exception:
                    self._enqueue_backlog(b_item)
                    break

            param_rejected = threading.Event()
            recv_done = threading.Event()
            got_valid_response = threading.Event()

            def _recv_worker() -> None:
                try:
                    while not self._closed:
                        _op, data = ws.recv()
                        frame = parse_volc_frame(data)
                        if frame["kind"] == "error":
                            err_msg = str(frame.get("message") or "")
                            err_code = frame.get("code")
                            if not got_valid_response.is_set() and (
                                self._enable_speaker_params or self._enable_hotwords
                            ):
                                param_rejected.set()
                                self.on_status(
                                    "reconnecting",
                                    f"流式参数不兼容({err_code})，自动降级重连: {err_msg}",
                                )
                            else:
                                self.on_status("error", f"ASR 错误 ({err_code}): {err_msg}")
                            break

                        if frame["kind"] == "response":
                            got_valid_response.set()
                            cur_tracker = _ensure_tracker(None)
                            finals, partial = cur_tracker.process_payload(frame.get("payload") or {})
                            for fin in finals:
                                self.on_final(fin)
                            if partial is not None:
                                self.on_partial(partial)
                            if frame.get("isLast"):
                                break
                except WsClosed:
                    pass
                except Exception as exc:
                    if not self._paused and not self._stopping and not self._closed:
                        self.on_status("reconnecting", str(exc))
                finally:
                    recv_done.set()

            recv_thread = threading.Thread(target=_recv_worker, name="VolcAsrRecv", daemon=True)
            recv_thread.start()

            while not self._closed and not self._paused and not recv_done.is_set():
                try:
                    item = self._audio_q.get(timeout=0.1)
                except queue.Empty:
                    if self._stopping:
                        break
                    continue

                if item is None:
                    try:
                        ws.send_binary(build_audio_frame(b"", is_last=True))
                    except Exception:
                        pass
                    break

                c_start_ms, c_bytes = item
                _ensure_tracker(c_start_ms)
                try:
                    ws.send_binary(build_audio_frame(c_bytes, is_last=False))
                except Exception:
                    self._enqueue_backlog(item)
                    break

            if self._stopping:
                recv_done.wait(timeout=2.5)
                break

            recv_done.wait(timeout=0.5)
            with self._ws_lock:
                if self._ws is ws:
                    self._ws = None
            ws.close()

            if param_rejected.is_set():
                self._enable_speaker_params = False
                self._enable_hotwords = False
                continue

            if not self._paused and not self._closed and not self._stopping:
                time.sleep(backoffs[min(backoff_idx, len(backoffs) - 1)])
                backoff_idx += 1

        self._finished_event.set()


def _has_volcengine_credentials(asr_config: Dict[str, Any]) -> bool:
    if str(asr_config.get("volcApiKey") or os.environ.get("VOLC_API_KEY") or "").strip():
        return True
    app_id = str(asr_config.get("volcAppId") or os.environ.get("VOLC_APP_ID") or "").strip()
    token = str(asr_config.get("volcAccessToken") or os.environ.get("VOLC_ACCESS_TOKEN") or "").strip()
    if app_id and token:
        return True
    ak = str(asr_config.get("volcAccessKeyId") or os.environ.get("VOLC_ACCESS_KEY_ID") or "").strip()
    sk = str(asr_config.get("volcSecretAccessKey") or os.environ.get("VOLC_SECRET_ACCESS_KEY") or "").strip()
    return bool(ak and sk)


def _decode_samples_with_words(
    rec: Any,
    punct: Any,
    samples_f32: np.ndarray,
    seg_start_ms: int,
    seg_end_ms: int,
) -> Tuple[str, List[Dict[str, Any]]]:
    if samples_f32.size < 1600:
        return "", []
    stream = rec.create_stream()
    stream.accept_waveform(LIVE_SAMPLE_RATE, samples_f32)
    rec.decode_stream(stream)
    res = getattr(stream, "result", None)
    text = str(getattr(res, "text", "") or "").strip()
    if punct is not None and text:
        try:
            text = str(punct.add_punctuation(text) or text).strip()
        except Exception:
            pass
    words: List[Dict[str, Any]] = []
    try:
        raw_tokens = getattr(res, "tokens", None)
        rel_ts = getattr(res, "timestamps", None)
        event_tag = str(getattr(res, "event", "") or "")
        if raw_tokens:
            words = podcraft_ai.postprocess_asr_tokens(
                list(raw_tokens),
                list(rel_ts or []),
                int(seg_start_ms),
                int(max(seg_start_ms + 120, seg_end_ms)),
                event_tag,
            )
    except Exception:
        words = []
    return text, words


class LocalStreamingAsr:
    """Near-real-time offline ASR using Silero VAD + SenseVoice/Paraformer (sherpa-onnx)."""

    def __init__(
        self,
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
        prefill_pcm: Optional[np.ndarray] = None,
        base_ms: int = 0,
    ) -> None:
        self.asr_config = dict(asr_config or {})
        self.hotwords = [str(w).strip() for w in (hotwords or []) if str(w).strip()]
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.get_session_ms = get_session_ms
        self._prefill_pcm = prefill_pcm
        self._base_ms = max(0, int(base_ms))
        self.stop_timeout_sec = 3.0
        self.fatal_reason: Optional[str] = None

        self._q: "queue.Queue[Optional[Tuple[str, Any]]]" = queue.Queue()
        self._paused = False
        self._stopping = False
        self._finished = threading.Event()
        self._thread = threading.Thread(target=self._run_loop, name="LocalStreamingAsr", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        if self._stopping or self._paused or not pcm_bytes:
            return
        self._q.put(("audio", (start_ms, pcm_bytes)))

    def pause(self) -> None:
        if self._stopping or self._paused:
            return
        self._paused = True
        self._q.put(("pause", None))

    def resume(self) -> None:
        if self._stopping or not self._paused:
            return
        self._paused = False
        self._q.put(("resume", None))

    def stop(self, timeout_sec: float = 5.0) -> None:
        self._stopping = True
        self._paused = False
        self._q.put(None)
        self._finished.wait(timeout=timeout_sec)

    def _decode_samples(self, rec: Any, punct: Any, samples_f32: np.ndarray) -> str:
        if samples_f32.size < 1600:
            return ""
        stream = rec.create_stream()
        stream.accept_waveform(LIVE_SAMPLE_RATE, samples_f32)
        rec.decode_stream(stream)
        text = str(getattr(stream.result, "text", "") or "").strip()
        if punct is not None and text:
            try:
                text = str(punct.add_punctuation(text) or text).strip()
            except Exception:
                pass
        return text

    def _drain_vad_finals(
        self, vad: Any, rec: Any, punct: Any, vad_base_samples: int
    ) -> None:
        while not vad.empty():
            seg = vad.front
            seg_start = int(seg.start)
            seg_samples = np.array(seg.samples, dtype=np.float32)
            vad.pop()
            start_samples = vad_base_samples + seg_start
            end_samples = start_samples + int(seg_samples.size)
            s_ms = int(start_samples * 1000 // LIVE_SAMPLE_RATE)
            e_ms = int(end_samples * 1000 // LIVE_SAMPLE_RATE)
            text, words = _decode_samples_with_words(rec, punct, seg_samples, s_ms, e_ms)
            if text:
                fin_ev: Dict[str, Any] = {
                    "text": text,
                    "startMs": s_ms,
                    "endMs": e_ms,
                    "cloudSpeakerId": None,
                }
                if words:
                    fin_ev["words"] = words
                self.on_final(fin_ev)

    def _run_loop(self) -> None:
        self.on_status("connecting", "正在加载本地离线语音模型...")
        try:
            import sherpa_onnx  # type: ignore

            if not os.path.isfile(podcraft_ai.SILERO_VAD_PATH):
                raise RuntimeError("未找到 silero_vad.onnx")
            rec, punct, _engine_name = podcraft_ai.build_local_sherpa_recognizer()

            vad_cfg = sherpa_onnx.VadModelConfig()
            vad_cfg.silero_vad.model = podcraft_ai.SILERO_VAD_PATH
            vad_cfg.silero_vad.threshold = 0.35
            vad_cfg.silero_vad.min_silence_duration = 0.4
            vad_cfg.silero_vad.min_speech_duration = 0.16
            vad_cfg.silero_vad.max_speech_duration = 15.0
            vad_cfg.silero_vad.window_size = 512
            vad_cfg.sample_rate = LIVE_SAMPLE_RATE
            vad = sherpa_onnx.VoiceActivityDetector(vad_cfg, buffer_size_in_seconds=60)
        except Exception:
            reason = "本地语音识别模型缺失（需要 SenseVoice/Paraformer + silero_vad.onnx），请在依赖向导中下载"
            self.fatal_reason = reason
            self.on_status("error", reason)
            self.on_error(reason, True)
            self._finished.set()
            return

        self.on_status("connected", None)

        vad_base_samples = int(self._base_ms * LIVE_SAMPLE_RATE // 1000)
        need_base_anchor = self._base_ms == 0 and (self._prefill_pcm is None or self._prefill_pcm.size == 0)
        leftover = np.zeros(0, dtype=np.float32)
        last_partial_at = 0.0
        last_partial_text = ""

        def _feed_float32(samples_f32: np.ndarray) -> None:
            nonlocal leftover, last_partial_at, last_partial_text
            if samples_f32.size == 0:
                return
            buf = np.concatenate([leftover, samples_f32]) if leftover.size else samples_f32
            win = 512
            usable = (int(buf.size) // win) * win
            for idx in range(0, usable, win):
                vad.accept_waveform(buf[idx : idx + win])
            leftover = buf[usable:]
            self._drain_vad_finals(vad, rec, punct, vad_base_samples)

            now = time.monotonic()
            if not self._stopping and (now - last_partial_at) >= 0.35:
                cur_seg = getattr(vad, "current_segment", None)
                if cur_seg is not None:
                    cur_samples = np.asarray(getattr(cur_seg, "samples", []) or [], dtype=np.float32)
                    if cur_samples.size >= int(0.32 * LIVE_SAMPLE_RATE):
                        tail = cur_samples[-10 * LIVE_SAMPLE_RATE :]
                        p_text = self._decode_samples(rec, punct, tail)
                        if p_text and p_text != last_partial_text:
                            last_partial_text = p_text
                            st_samp = vad_base_samples + int(getattr(cur_seg, "start", 0))
                            en_samp = st_samp + int(cur_samples.size)
                            self.on_partial(
                                {
                                    "text": p_text,
                                    "startMs": int(st_samp * 1000 // LIVE_SAMPLE_RATE),
                                    "endMs": int(en_samp * 1000 // LIVE_SAMPLE_RATE),
                                    "cloudSpeakerId": None,
                                }
                            )
                        last_partial_at = now

        if self._prefill_pcm is not None and self._prefill_pcm.size > 0:
            _feed_float32(self._prefill_pcm.astype(np.float32) / 32768.0)

        while True:
            item = self._q.get()
            if item is None:
                if leftover.size > 0:
                    padded = np.pad(leftover, (0, 512 - int(leftover.size)))
                    vad.accept_waveform(padded)
                    leftover = np.zeros(0, dtype=np.float32)
                vad.flush()
                self._drain_vad_finals(vad, rec, punct, vad_base_samples)
                break

            kind, val = item
            if kind == "audio":
                chunk_start_ms, pcm_val = val if isinstance(val, tuple) else (None, val)
                if need_base_anchor:
                    if chunk_start_ms is not None:
                        vad_base_samples = int(max(0, int(chunk_start_ms)) * LIVE_SAMPLE_RATE // 1000)
                    need_base_anchor = False
                arr = np.frombuffer(pcm_val, dtype="<i2").astype(np.float32) / 32768.0
                _feed_float32(arr)
            elif kind == "pause":
                vad.flush()
                self._drain_vad_finals(vad, rec, punct, vad_base_samples)
                leftover = np.zeros(0, dtype=np.float32)
                last_partial_text = ""
                self.on_status("paused", None)
            elif kind == "resume":
                vad.reset()
                leftover = np.zeros(0, dtype=np.float32)
                last_partial_text = ""
                vad_base_samples = int(self.get_session_ms() * LIVE_SAMPLE_RATE // 1000)
                need_base_anchor = True
                self.on_status("connected", None)

        self._finished.set()


MAX_CONCURRENT_VOLC_TRACKS = 4
_GHOST_PUNCT_RE = re.compile(r"[\s，。？！、；：,.?!;:…~～—\-()（）「」『』“”\"'`]+")


class MultitrackGhostFilter:
    """
    Filters residual cross-mic acoustic bleed transcripts when two tracks emit near-identical
    text around the same time window while one track is clearly dominant.
    """

    def __init__(self, maxlen: int = 24) -> None:
        self._lock = threading.Lock()
        self._recent: Deque[Tuple[int, int, int, str]] = collections.deque(maxlen=maxlen)

    @staticmethod
    def _norm(text: str) -> str:
        return _GHOST_PUNCT_RE.sub("", str(text or "")).strip().lower()

    def should_drop(
        self,
        channel_index: int,
        start_ms: int,
        end_ms: int,
        text: str,
        track_tracker: Optional[TrackEnergyTracker],
    ) -> bool:
        norm_txt = self._norm(text)
        if not norm_txt:
            return False

        is_bleed_window = False
        dom_ch: Optional[int] = None
        if track_tracker is not None and track_tracker.enabled:
            bleed_ratio, dom_ch, score_ratio = track_tracker.check_channel_bleed_ratio(
                channel_index, start_ms, end_ms
            )
            if bleed_ratio >= 0.70 or (dom_ch is not None and dom_ch != channel_index and score_ratio > 2.5):
                is_bleed_window = True

        with self._lock:
            if is_bleed_window:
                for o_start, o_end, o_ch, o_norm in self._recent:
                    if o_ch == channel_index:
                        continue
                    if dom_ch is not None and o_ch != dom_ch:
                        continue
                    overlaps = not (o_end < start_ms - 1800 or o_start > end_ms + 1800)
                    if not overlaps:
                        continue
                    sim = difflib.SequenceMatcher(None, norm_txt, o_norm).ratio()
                    if sim >= 0.60 or (len(norm_txt) >= 3 and norm_txt in o_norm):
                        return True
            self._recent.append((int(start_ms), int(end_ms), int(channel_index), norm_txt))
        return False


class MultitrackLocalStreamingAsr:
    """
    Shares a single SenseVoice/Paraformer recognizer + Punctuation instance across N hardware tracks,
    running an independent lightweight Silero VAD per track so speaker switches & overlaps stay clean.
    """

    def __init__(
        self,
        channels: List[int],
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
    ) -> None:
        self.channels = sorted(set(int(c) for c in channels)) or [0]
        self.asr_config = dict(asr_config or {})
        self.hotwords = list(hotwords or [])
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.get_session_ms = get_session_ms
        self.stop_timeout_sec = 6.0
        self.fatal_reason: Optional[str] = None

        self._q: "queue.Queue[Optional[Tuple[str, Any]]]" = queue.Queue()
        self._paused = False
        self._stopping = False
        self._finished = threading.Event()
        self._thread = threading.Thread(
            target=self._run_loop, name="MultitrackLocalStreamingAsr", daemon=True
        )

    def start(self) -> None:
        self._thread.start()

    def push_multitrack(self, frame_res: Dict[str, Any]) -> None:
        if self._stopping or self._paused:
            return
        gated = frame_res.get("gatedChannels") or {}
        if not gated:
            return
        self._q.put(("frame", (int(frame_res.get("startMs") or 0), gated)))

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        if self._stopping or self._paused or not pcm_bytes:
            return
        arr = np.frombuffer(pcm_bytes, dtype="<i2")
        ch0 = self.channels[0] if self.channels else 0
        s_ms = int(start_ms) if start_ms is not None else max(0, int(self.get_session_ms()))
        self._q.put(("frame", (s_ms, {ch0: arr})))

    def update_active_channels(self, channels: List[int]) -> None:
        clean = sorted(set(int(c) for c in channels))
        if clean:
            self._q.put(("channels", clean))

    def pause(self) -> None:
        if self._stopping or self._paused:
            return
        self._paused = True
        self._q.put(("pause", None))

    def resume(self) -> None:
        if self._stopping or not self._paused:
            return
        self._paused = False
        self._q.put(("resume", None))

    def stop(self, timeout_sec: float = 3.0) -> None:
        self._stopping = True
        self._paused = False
        self._q.put(None)
        self._finished.wait(timeout=timeout_sec)

    @staticmethod
    def _has_sufficient_speech_energy(samples_f32: np.ndarray) -> bool:
        """多轨并行录入时过滤低电平音频段，避免底噪或弱杂音触发本地文字转录。"""
        if samples_f32 is None or samples_f32.size < 320:
            return False
        peak_abs = float(np.max(np.abs(samples_f32)))
        if peak_abs < MULTITRACK_ASR_MIN_PEAK_ABS:
            return False
        win = 320  # 20ms @ 16kHz
        n_wins = int(samples_f32.size) // win
        if n_wins <= 0:
            rms = float(np.sqrt(np.mean(samples_f32 * samples_f32, dtype=np.float64) + 1e-12))
            return rms >= MULTITRACK_ASR_MIN_ACTIVE_RMS
        reshaped = samples_f32[: n_wins * win].reshape(n_wins, win)
        win_rms = np.sqrt(np.mean(reshaped * reshaped, axis=1, dtype=np.float64) + 1e-12)
        active_rms = float(np.percentile(win_rms, 90))
        return active_rms >= MULTITRACK_ASR_MIN_ACTIVE_RMS

    @staticmethod
    def _decode_samples(rec: Any, punct: Any, samples_f32: np.ndarray) -> str:
        if samples_f32.size < 1600:
            return ""
        stream = rec.create_stream()
        stream.accept_waveform(LIVE_SAMPLE_RATE, samples_f32)
        rec.decode_stream(stream)
        text = str(getattr(stream.result, "text", "") or "").strip()
        if punct is not None and text:
            try:
                text = str(punct.add_punctuation(text) or text).strip()
            except Exception:
                pass
        return text

    def _run_loop(self) -> None:
        self.on_status("connecting", "正在加载多路离线语音模型...")
        try:
            import sherpa_onnx  # type: ignore

            if not os.path.isfile(podcraft_ai.SILERO_VAD_PATH):
                raise RuntimeError("未找到 silero_vad.onnx")
            rec, punct, _engine_name = podcraft_ai.build_local_sherpa_recognizer()

            def _make_vad() -> Any:
                vad_cfg = sherpa_onnx.VadModelConfig()
                vad_cfg.silero_vad.model = podcraft_ai.SILERO_VAD_PATH
                vad_cfg.silero_vad.threshold = 0.35
                vad_cfg.silero_vad.min_silence_duration = 0.35
                vad_cfg.silero_vad.min_speech_duration = 0.16
                vad_cfg.silero_vad.max_speech_duration = 15.0
                vad_cfg.silero_vad.window_size = 512
                vad_cfg.sample_rate = LIVE_SAMPLE_RATE
                return sherpa_onnx.VoiceActivityDetector(vad_cfg, buffer_size_in_seconds=60)

            vads: Dict[int, Any] = {ch: _make_vad() for ch in self.channels}
        except Exception:
            reason = "本地语音识别模型缺失（需要 SenseVoice/Paraformer + silero_vad.onnx），请在依赖向导中下载"
            self.fatal_reason = reason
            self.on_status("error", reason)
            self.on_error(reason, True)
            self._finished.set()
            return

        self.on_status("connected", None)

        base_samples: Dict[int, Optional[int]] = {ch: None for ch in self.channels}
        leftovers: Dict[int, np.ndarray] = {ch: np.zeros(0, dtype=np.float32) for ch in self.channels}
        last_partial_at: Dict[int, float] = {}
        last_partial_text: Dict[int, str] = {}

        def _drain_ch(ch: int) -> None:
            vad = vads.get(ch)
            b_samp = base_samples.get(ch)
            if vad is None or b_samp is None:
                return
            while not vad.empty():
                seg = vad.front
                seg_start = int(seg.start)
                seg_samples = np.array(seg.samples, dtype=np.float32)
                vad.pop()
                start_samp = b_samp + seg_start
                end_samp = start_samp + int(seg_samples.size)
                s_ms = int(start_samp * 1000 // LIVE_SAMPLE_RATE)
                e_ms = int(end_samp * 1000 // LIVE_SAMPLE_RATE)
                if not self._has_sufficient_speech_energy(seg_samples):
                    had_partial = bool(last_partial_text.get(ch))
                    last_partial_text[ch] = ""
                    if had_partial:
                        self.on_partial(
                            {
                                "text": "",
                                "startMs": s_ms,
                                "endMs": e_ms,
                                "channelIndex": ch,
                                "cloudSpeakerId": None,
                            }
                        )
                    continue
                text, words = _decode_samples_with_words(rec, punct, seg_samples, s_ms, e_ms)
                had_partial = bool(last_partial_text.get(ch))
                last_partial_text[ch] = ""
                if text:
                    fin_ev: Dict[str, Any] = {
                        "text": text,
                        "startMs": s_ms,
                        "endMs": e_ms,
                        "channelIndex": ch,
                        "cloudSpeakerId": None,
                    }
                    if words:
                        fin_ev["words"] = words
                    self.on_final(fin_ev)
                elif had_partial:
                    self.on_partial(
                        {
                            "text": "",
                            "startMs": s_ms,
                            "endMs": e_ms,
                            "channelIndex": ch,
                            "cloudSpeakerId": None,
                        }
                    )

        while True:
            item = self._q.get()
            if item is None:
                for ch in list(vads.keys()):
                    lo = leftovers.get(ch)
                    if lo is not None and lo.size > 0:
                        padded = np.pad(lo, (0, 512 - int(lo.size)))
                        vads[ch].accept_waveform(padded)
                        leftovers[ch] = np.zeros(0, dtype=np.float32)
                    vads[ch].flush()
                    _drain_ch(ch)
                break

            kind, val = item
            if kind == "frame":
                frame_start_ms, gated_map = val
                now = time.monotonic()
                for ch, arr_i16 in gated_map.items():
                    if ch not in vads:
                        vads[ch] = _make_vad()
                        leftovers[ch] = np.zeros(0, dtype=np.float32)
                        base_samples[ch] = None
                    if base_samples.get(ch) is None:
                        base_samples[ch] = int(max(0, frame_start_ms) * LIVE_SAMPLE_RATE // 1000)

                    samples_f32 = arr_i16.astype(np.float32) / 32768.0
                    lo = leftovers.get(ch, np.zeros(0, dtype=np.float32))
                    buf = np.concatenate([lo, samples_f32]) if lo.size else samples_f32
                    win = 512
                    usable = (int(buf.size) // win) * win
                    vad = vads[ch]
                    for idx in range(0, usable, win):
                        vad.accept_waveform(buf[idx : idx + win])
                    leftovers[ch] = buf[usable:]
                    _drain_ch(ch)

                    if not self._stopping and (now - last_partial_at.get(ch, 0.0)) >= 0.35:
                        cur_seg = getattr(vad, "current_segment", None)
                        if cur_seg is not None:
                            cur_samples = np.asarray(getattr(cur_seg, "samples", []) or [], dtype=np.float32)
                            if cur_samples.size >= int(0.32 * LIVE_SAMPLE_RATE):
                                tail = cur_samples[-10 * LIVE_SAMPLE_RATE :]
                                if not self._has_sufficient_speech_energy(tail):
                                    continue
                                p_text = self._decode_samples(rec, punct, tail)
                                if p_text and p_text != last_partial_text.get(ch, ""):
                                    last_partial_text[ch] = p_text
                                    st_samp = int(base_samples[ch] or 0) + int(getattr(cur_seg, "start", 0))
                                    en_samp = st_samp + int(cur_samples.size)
                                    self.on_partial(
                                        {
                                            "text": p_text,
                                            "startMs": int(st_samp * 1000 // LIVE_SAMPLE_RATE),
                                            "endMs": int(en_samp * 1000 // LIVE_SAMPLE_RATE),
                                            "channelIndex": ch,
                                            "cloudSpeakerId": None,
                                        }
                                    )
                                last_partial_at[ch] = now
                        elif last_partial_text.get(ch) and (now - last_partial_at.get(ch, 0.0)) >= 1.5:
                            last_partial_text[ch] = ""
                            last_partial_at[ch] = now
                            self.on_partial(
                                {
                                    "text": "",
                                    "startMs": frame_start_ms,
                                    "endMs": frame_start_ms,
                                    "channelIndex": ch,
                                    "cloudSpeakerId": None,
                                }
                            )
            elif kind == "channels":
                new_chs = list(val)
                for ch in new_chs:
                    if ch not in vads:
                        vads[ch] = _make_vad()
                        leftovers[ch] = np.zeros(0, dtype=np.float32)
                        base_samples[ch] = None
            elif kind == "pause":
                for ch in list(vads.keys()):
                    vads[ch].flush()
                    _drain_ch(ch)
                    leftovers[ch] = np.zeros(0, dtype=np.float32)
                    last_partial_text[ch] = ""
                self.on_status("paused", None)
            elif kind == "resume":
                for ch in list(vads.keys()):
                    vads[ch].reset()
                    leftovers[ch] = np.zeros(0, dtype=np.float32)
                    last_partial_text[ch] = ""
                    base_samples[ch] = None
                self.on_status("connected", None)

        self._finished.set()


class MultitrackVolcStreamingAsr:
    """
    Per-track Volcengine SAUC streaming ASR with:
      - Immediate primary track connection (status & credential check)
      - Lazy secondary track wake-up with 600ms ring pre-roll (avoids billing silent/unplugged mics)
      - 45s idle hibernation for secondary tracks
      - Automatic fallback to single-stream automix + word-level segmentation if quota/concurrency hits limit
    """

    def __init__(
        self,
        channels: List[int],
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
    ) -> None:
        self.channels = sorted(set(int(c) for c in channels)) or [0]
        self.asr_config = dict(asr_config or {})
        self.hotwords = list(hotwords or [])
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.get_session_ms = get_session_ms
        self.stop_timeout_sec = 2.0

        self._lock = threading.Lock()
        self._primary_ch = self.channels[0]
        self._streams: Dict[int, VolcStreamingAsr] = {}
        self._prerolls: Dict[int, Deque[Tuple[int, bytes]]] = {
            ch: collections.deque(maxlen=10) for ch in self.channels
        }
        self._active_streak: Dict[int, int] = {ch: 0 for ch in self.channels}
        self._last_active_at: Dict[int, float] = {ch: time.monotonic() for ch in self.channels}
        self._automix_fallback = False
        self._paused = False
        self._stopped = False

    def _spawn_stream(self, ch: int, prefill: Optional[List[Tuple[int, bytes]]] = None) -> VolcStreamingAsr:
        def _on_st(st: str, msg: Optional[str]) -> None:
            if ch == self._primary_ch:
                self.on_status(st, msg)

        def _on_p(p: Dict[str, Any]) -> None:
            ev = dict(p)
            with self._lock:
                is_fallback = self._automix_fallback
            if not is_fallback:
                ev["channelIndex"] = ch
            self.on_partial(ev)

        def _on_f(f: Dict[str, Any]) -> None:
            ev = dict(f)
            with self._lock:
                is_fallback = self._automix_fallback
            if not is_fallback:
                ev["channelIndex"] = ch
            self.on_final(ev)

        def _on_err(msg: str, fatal: bool) -> None:
            if ch == self._primary_ch:
                self.on_error(msg, fatal)
                return
            # Secondary track quota/concurrency limit -> gracefully degrade to single-stream automix
            with self._lock:
                already_fb = self._automix_fallback
                self._automix_fallback = True
                secs_to_stop = [
                    self._streams.pop(k)
                    for k in list(self._streams.keys())
                    if k != self._primary_ch
                ]
            for old_sec in secs_to_stop:
                threading.Thread(target=old_sec.stop, kwargs={"timeout_sec": 1.0}, daemon=True).start()
            if not already_fb:
                self.on_error(
                    f"副音轨云端并发受限（{msg}），已自动切换为单流混音+词级分人模式",
                    False,
                )

        eng = VolcStreamingAsr(
            asr_config=self.asr_config,
            hotwords=self.hotwords,
            on_status=_on_st,
            on_partial=_on_p,
            on_final=_on_f,
            on_error=_on_err,
            get_session_ms=self.get_session_ms,
            enable_speaker_params=False,
        )
        if prefill:
            for s_ms, b in prefill[-6:]:
                eng.push_audio(b, start_ms=s_ms)
        eng.start()
        return eng

    def start(self) -> None:
        with self._lock:
            if self._stopped:
                return
            self._streams[self._primary_ch] = self._spawn_stream(self._primary_ch)

    def push_multitrack(self, frame_res: Dict[str, Any]) -> None:
        with self._lock:
            if self._stopped or self._paused:
                return
            is_fb = self._automix_fallback
            primary_ch = self._primary_ch

        if is_fb:
            automix = frame_res.get("automix")
            if automix is not None and len(automix) > 0:
                p_eng = self._streams.get(primary_ch)
                if p_eng is not None:
                    p_eng.push_audio(automix.tobytes(), start_ms=int(frame_res.get("startMs") or 0))
            return

        gated = frame_res.get("gatedChannels") or {}
        active_set = set(frame_res.get("activeChannels") or [])
        start_ms = int(frame_res.get("startMs") or 0)
        now = time.monotonic()

        to_stop: List[VolcStreamingAsr] = []
        with self._lock:
            for ch, arr in gated.items():
                if ch not in self._prerolls:
                    self._prerolls[ch] = collections.deque(maxlen=10)
                    self._active_streak[ch] = 0
                    self._last_active_at[ch] = now
                pcm_bytes = arr.tobytes()
                self._prerolls[ch].append((start_ms, pcm_bytes))

                is_act = ch in active_set
                if is_act:
                    self._active_streak[ch] = self._active_streak.get(ch, 0) + 1
                    self._last_active_at[ch] = now
                else:
                    self._active_streak[ch] = 0

                eng = self._streams.get(ch)
                if eng is not None:
                    eng.push_audio(pcm_bytes, start_ms=start_ms)
                    if (
                        ch != primary_ch
                        and not is_act
                        and (now - self._last_active_at.get(ch, now)) >= 45.0
                    ):
                        self._streams.pop(ch, None)
                        to_stop.append(eng)
                        self.on_partial(
                            {
                                "text": "",
                                "startMs": start_ms,
                                "endMs": start_ms,
                                "channelIndex": ch,
                            }
                        )
                else:
                    if ch != primary_ch and self._active_streak.get(ch, 0) >= 2:
                        if len(self._streams) >= MAX_CONCURRENT_VOLC_TRACKS:
                            idle_candidates = [
                                k
                                for k in self._streams
                                if k != primary_ch and (now - self._last_active_at.get(k, now)) >= 8.0
                            ]
                            if idle_candidates:
                                oldest = min(idle_candidates, key=lambda k: self._last_active_at.get(k, now))
                                to_stop.append(self._streams.pop(oldest))
                        if len(self._streams) < MAX_CONCURRENT_VOLC_TRACKS:
                            prefill = list(self._prerolls[ch])
                            self._streams[ch] = self._spawn_stream(ch, prefill=prefill)
                        else:
                            # All MAX_CONCURRENT_VOLC_TRACKS are actively speaking concurrently -> automix fallback
                            self._automix_fallback = True
                            for k in list(self._streams.keys()):
                                if k != primary_ch:
                                    to_stop.append(self._streams.pop(k))
                            break

        for eng in to_stop:
            threading.Thread(target=eng.stop, kwargs={"timeout_sec": 1.5}, daemon=True).start()

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        with self._lock:
            eng = self._streams.get(self._primary_ch)
        if eng is not None:
            eng.push_audio(pcm_bytes, start_ms=start_ms)

    def update_active_channels(self, channels: List[int]) -> None:
        clean = sorted(set(int(c) for c in channels))
        if not clean:
            return
        with self._lock:
            self.channels = clean
            for ch in clean:
                self._prerolls.setdefault(ch, collections.deque(maxlen=10))

    def pause(self) -> None:
        with self._lock:
            self._paused = True
            streams = list(self._streams.values())
        for eng in streams:
            eng.pause()

    def resume(self) -> None:
        with self._lock:
            self._paused = False
            streams = list(self._streams.values())
        for eng in streams:
            eng.resume()

    def stop(self, timeout_sec: float = 2.0) -> None:
        with self._lock:
            self._stopped = True
            streams = list(self._streams.values())
            self._streams.clear()
        if not streams:
            return
        if len(streams) == 1:
            streams[0].stop(timeout_sec=timeout_sec)
            return
        deadline = time.monotonic() + timeout_sec
        threads: List[threading.Thread] = []
        for eng in streams:
            t = threading.Thread(target=eng.stop, kwargs={"timeout_sec": timeout_sec}, daemon=True)
            t.start()
            threads.append(t)
        for t in threads:
            rem = max(0.05, deadline - time.monotonic())
            t.join(timeout=rem)


class XfyunStreamingAsr:
    """
    Real-time streaming IAT v2 ASR over iFLYTEK WebSocket (`wss://iat-api.xfyun.cn/v2/iat`).
    Automatically rolls over every 50 seconds (iFLYTEK IAT single-session hard limit is 60s)
    and fetches short-lived signed URLs from backend `/api/ai/xfyun/iat-auth`.
    """

    def __init__(
        self,
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
        channel_index: Optional[int] = None,
    ) -> None:
        self.asr_config = dict(asr_config or {})
        self.hotwords = list(hotwords or [])
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.get_session_ms = get_session_ms
        self.channel_index = channel_index

        self._audio_q: "queue.Queue[Optional[Tuple[int, bytes]]]" = queue.Queue(maxsize=400)
        self._pause_event = threading.Event()
        self._pause_event.set()
        self._paused = False
        self._stopping = False
        self._closed = False
        self._finished_event = threading.Event()
        self._ws_lock = threading.Lock()
        self._ws: Optional[SimpleWebSocket] = None
        self._utt_seq = 0
        self._thread = threading.Thread(target=self._run_loop, name="XfyunStreamingAsr", daemon=True)

    def start(self) -> None:
        self._thread.start()

    def push_pcm16(self, pcm16_bytes: bytes, start_ms: int) -> None:
        if self._stopping or self._closed or self._paused:
            return
        try:
            self._audio_q.put_nowait((int(start_ms), pcm16_bytes))
        except queue.Full:
            pass

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        if self._stopping or self._closed or self._paused or not pcm_bytes:
            return
        if start_ms is None:
            dur_ms = int(len(pcm_bytes) * 1000 // (LIVE_SAMPLE_RATE * 2))
            chunk_start_ms = max(0, int(self.get_session_ms()) - dur_ms)
        else:
            chunk_start_ms = max(0, int(start_ms))
        self.push_pcm16(pcm_bytes, chunk_start_ms)

    def pause(self) -> None:
        self._paused = True
        self._pause_event.clear()

    def resume(self) -> None:
        if self._stopping or self._closed:
            return
        self._paused = False
        self._pause_event.set()

    def stop(self, timeout_sec: float = 2.0) -> None:
        self._stopping = True
        self._paused = False
        self._pause_event.set()
        self._audio_q.put(None)
        self._finished_event.wait(timeout=timeout_sec)
        self._closed = True
        with self._ws_lock:
            ws = self._ws
            self._ws = None
        if ws is not None:
            ws.close()

    def _run_loop(self) -> None:
        import xfyun_client

        proxy_url = str(
            self.asr_config.get("cloudProxyUrl")
            or os.environ.get("VOXTRIM_CLOUD_URL")
            or ""
        ).strip().rstrip("/")
        auth_token = str(self.asr_config.get("authToken") or "").strip()
        accent = str(self.asr_config.get("xfyunAccent") or "mandarin").strip() or "mandarin"
        language = "en_us" if accent == "en_us" else "zh_cn"

        init_app_id = str(self.asr_config.get("xfyunAppId") or "").strip()
        init_ws_url = str(self.asr_config.get("xfyunIatWsUrl") or "").strip()

        backoff_idx = 0
        backoffs = [1.0, 2.0, 4.0]
        first_connect = True

        while not self._closed:
            self._pause_event.wait()
            if self._closed or (self._stopping and self._audio_q.empty()):
                break

            self.on_status("connecting" if backoff_idx == 0 else "reconnecting", None)
            try:
                if first_connect and init_app_id and init_ws_url:
                    app_id, ws_url = init_app_id, init_ws_url
                    first_connect = False
                else:
                    app_id, ws_url = xfyun_client.request_xfyun_iat_auth(proxy_url, auth_token)
                ws = SimpleWebSocket.connect(ws_url, timeout=10.0)
            except Exception as exc:
                msg = str(exc)
                if "401" in msg or "403" in msg or "503" in msg:
                    self.on_status("error", msg)
                    self.on_error(msg, True)
                    break
                self.on_status("reconnecting", msg)
                time.sleep(backoffs[min(backoff_idx, len(backoffs) - 1)])
                backoff_idx += 1
                continue

            with self._ws_lock:
                self._ws = ws

            backoff_idx = 0
            self.on_status("connected", None)

            pages: Dict[int, str] = {}
            session_start_ms_holder: List[Optional[int]] = [None]
            last_text_holder: List[str] = [""]
            session_done = threading.Event()
            session_start_mono = time.monotonic()

            def _emit_utt(text: str, is_final: bool) -> None:
                clean = text.strip()
                if not clean:
                    return
                s_ms = session_start_ms_holder[0]
                if s_ms is None:
                    s_ms = max(0, int(self.get_session_ms()))
                    session_start_ms_holder[0] = s_ms
                e_ms = max(s_ms + 80, int(self.get_session_ms()))
                if is_final:
                    self._utt_seq += 1
                    uid = f"xf_{self._utt_seq}"
                else:
                    uid = f"xf_cur_{self._utt_seq + 1}"
                ev: Dict[str, Any] = {
                    "utteranceId": uid,
                    "text": clean,
                    "startMs": s_ms,
                    "endMs": e_ms,
                    "words": [],
                }
                if self.channel_index is not None:
                    ev["channelIndex"] = self.channel_index
                if is_final:
                    self.on_final(ev)
                else:
                    self.on_partial(ev)

            def _recv_loop() -> None:
                try:
                    while not self._closed and not session_done.is_set():
                        opcode, raw_payload = ws.recv()
                        if opcode != 0x1 or not raw_payload:
                            continue
                        resp = json.loads(raw_payload.decode("utf-8", errors="replace"))
                        code = int(resp.get("code") or 0)
                        if code != 0:
                            err_msg = f"讯飞流式听写返回错误 (code={code}): {resp.get('message')}"
                            if code in (10163, 11200, 11201):
                                self.on_error(err_msg, True)
                            session_done.set()
                            return
                        data = resp.get("data") or {}
                        result = data.get("result")
                        if result:
                            full_txt = xfyun_client.parse_xfyun_iat_wpgs(pages, result)
                            last_text_holder[0] = full_txt
                            is_end = int(data.get("status") or 0) == 2
                            _emit_utt(full_txt, is_final=is_end)
                            if is_end:
                                last_text_holder[0] = ""
                                session_done.set()
                                return
                        elif int(data.get("status") or 0) == 2:
                            if last_text_holder[0]:
                                _emit_utt(last_text_holder[0], is_final=True)
                                last_text_holder[0] = ""
                            session_done.set()
                            return
                except Exception:
                    session_done.set()

            recv_thread = threading.Thread(target=_recv_loop, name="XfyunRecv", daemon=True)
            recv_thread.start()

            sent_first = False
            try:
                while not self._closed and not session_done.is_set():
                    if time.monotonic() - session_start_mono >= 50.0:
                        # Roll over cleanly before 60s iFLYTEK IAT limit
                        break
                    try:
                        item = self._audio_q.get(timeout=0.25)
                    except queue.Empty:
                        if self._stopping:
                            break
                        continue
                    if item is None:
                        break
                    start_ms, chunk = item
                    if self.channel_index is not None and not sent_first:
                        pcm_view = np.frombuffer(chunk, dtype="<i2")
                        if pcm_view.size == 0 or not np.any(pcm_view):
                            continue
                    if session_start_ms_holder[0] is None:
                        session_start_ms_holder[0] = max(0, int(start_ms))
                    audio_b64 = base64.b64encode(chunk).decode("ascii")
                    if not sent_first:
                        business: Dict[str, Any] = {
                            "domain": "iat",
                            "language": language,
                            "vad_eos": 5000,
                            "dwa": "wpgs",
                        }
                        if language == "zh_cn" and accent:
                            business["accent"] = accent
                        frame = {
                            "common": {"app_id": app_id},
                            "business": business,
                            "data": {
                                "status": 0,
                                "format": "audio/L16;rate=16000",
                                "encoding": "raw",
                                "audio": audio_b64,
                            },
                        }
                        sent_first = True
                    else:
                        frame = {
                            "data": {
                                "status": 1,
                                "format": "audio/L16;rate=16000",
                                "encoding": "raw",
                                "audio": audio_b64,
                            }
                        }
                    ws.send_text(json.dumps(frame, ensure_ascii=False))

                if sent_first:
                    try:
                        ws.send_text(
                            json.dumps(
                                {
                                    "data": {
                                        "status": 2,
                                        "format": "audio/L16;rate=16000",
                                        "encoding": "raw",
                                        "audio": "",
                                    }
                                }
                            )
                        )
                    except Exception:
                        pass
                recv_thread.join(timeout=2.5)
                if last_text_holder[0]:
                    _emit_utt(last_text_holder[0], is_final=True)
            except Exception as exc:
                self.on_status("reconnecting", str(exc))
            finally:
                session_done.set()
                with self._ws_lock:
                    if self._ws is ws:
                        self._ws = None
                ws.close()

            if self._stopping:
                break

        self._finished_event.set()


class MultitrackXfyunStreamingAsr:
    """Routes per-channel PCM16 chunks to independent XfyunStreamingAsr instances."""

    def __init__(
        self,
        channels: List[int],
        asr_config: Dict[str, Any],
        hotwords: List[str],
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        get_session_ms: Callable[[], int],
    ) -> None:
        self._workers: Dict[int, XfyunStreamingAsr] = {}
        for ch in channels:
            self._workers[ch] = XfyunStreamingAsr(
                asr_config=asr_config,
                hotwords=hotwords,
                on_status=on_status if ch == channels[0] else (lambda _s, _m: None),
                on_partial=on_partial,
                on_final=on_final,
                on_error=on_error,
                get_session_ms=get_session_ms,
                channel_index=ch,
            )

    def start(self) -> None:
        for w in self._workers.values():
            w.start()

    def push_channel_pcm16(self, channel_index: int, pcm16_bytes: bytes, start_ms: int) -> None:
        w = self._workers.get(channel_index)
        if w is not None:
            w.push_pcm16(pcm16_bytes, start_ms)

    def push_multitrack(self, frame_res: Dict[str, Any]) -> None:
        gated = frame_res.get("gatedChannels") or {}
        if not gated:
            return
        start_ms = int(frame_res.get("startMs") or 0)
        for ch, arr in gated.items():
            if arr is None or len(arr) == 0:
                continue
            self.push_channel_pcm16(int(ch), arr.tobytes(), start_ms)

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        if not pcm_bytes or not self._workers:
            return
        primary_worker = next(iter(self._workers.values()))
        primary_worker.push_audio(pcm_bytes, start_ms=start_ms)

    def update_active_channels(self, channels: List[int]) -> None:
        _ = sorted(set(int(c) for c in (channels or [])))

    def pause(self) -> None:
        for w in self._workers.values():
            w.pause()

    def resume(self) -> None:
        for w in self._workers.values():
            w.resume()

    def stop(self, timeout_sec: float = 2.0) -> None:
        for w in self._workers.values():
            w.stop(timeout_sec=timeout_sec)


class AsrRouter:
    """Routes live audio to Volcengine streaming ASR or LocalStreamingAsr, with auto fallback."""

    def __init__(
        self,
        mode: str,
        asr_config: Dict[str, Any],
        hotwords: List[str],
        ring: AudioRingBuffer,
        on_status: Callable[[str, Optional[str]], None],
        on_partial: Callable[[Dict[str, Any]], None],
        on_final: Callable[[Dict[str, Any]], None],
        on_error: Callable[[str, bool], None],
        on_engine_switch: Callable[[str, str], None],
        track_channels: Optional[List[int]] = None,
    ) -> None:
        self.mode = mode if mode in ("auto", "hybrid", "volcengine", "xfyun", "local") else "auto"
        self.asr_config = dict(asr_config or {})
        self.hotwords = list(hotwords or [])
        self.ring = ring
        self.on_status = on_status
        self.on_partial = on_partial
        self.on_final = on_final
        self.on_error = on_error
        self.on_engine_switch = on_engine_switch
        self.track_channels = sorted(set(int(c) for c in (track_channels or [])))
        self.is_multitrack = len(self.track_channels) >= 2

        self._lock = threading.Lock()
        self._switched = False
        self.initial_engine_name, self._active = self._build_engine(self.mode, self.asr_config)

    def _build_engine(
        self,
        mode: str,
        asr_config: Dict[str, Any],
        is_switch: bool = False,
    ) -> Tuple[str, Any]:
        cfg_provider = str(asr_config.get("provider") or "").strip()
        has_xfyun_proxy = bool(
            str(asr_config.get("cloudProxyUrl") or os.environ.get("VOXTRIM_CLOUD_URL") or "").strip()
            or str(asr_config.get("xfyunIatWsUrl") or "").strip()
        )
        use_xfyun = False
        if mode in ("local", "hybrid"):
            use_local = True
        elif mode == "xfyun" or (mode == "auto" and cfg_provider == "xfyun" and has_xfyun_proxy):
            use_local = False
            use_xfyun = True
        elif mode == "volcengine":
            use_local = False
        else:
            use_local = not _has_volcengine_credentials(asr_config)

        self._use_local = use_local
        self._use_xfyun = use_xfyun

        if use_local:
            engine_name = "local_hybrid" if mode == "hybrid" else "local_sensevoice"
            if self.is_multitrack:
                eng: Any = MultitrackLocalStreamingAsr(
                    channels=self.track_channels,
                    asr_config=asr_config,
                    hotwords=self.hotwords,
                    on_status=self.on_status,
                    on_partial=self.on_partial,
                    on_final=self.on_final,
                    on_error=self.on_error,
                    get_session_ms=lambda: self.ring.total_ms,
                )
            else:
                total_ms = self.ring.total_ms if is_switch else 0
                eng = LocalStreamingAsr(
                    asr_config=asr_config,
                    hotwords=self.hotwords,
                    on_status=self.on_status,
                    on_partial=self.on_partial,
                    on_final=self.on_final,
                    on_error=self.on_error,
                    get_session_ms=lambda: self.ring.total_ms,
                    base_ms=total_ms,
                )
            return engine_name, eng

        if use_xfyun:
            engine_name = "xfyun_iat"
            if self.is_multitrack:
                eng = MultitrackXfyunStreamingAsr(
                    channels=self.track_channels,
                    asr_config=asr_config,
                    hotwords=self.hotwords,
                    on_status=self._wrap_volc_status,
                    on_partial=self.on_partial,
                    on_final=self.on_final,
                    on_error=self._wrap_volc_error,
                    get_session_ms=lambda: self.ring.total_ms,
                )
            else:
                eng = XfyunStreamingAsr(
                    asr_config=asr_config,
                    hotwords=self.hotwords,
                    on_status=self._wrap_volc_status,
                    on_partial=self.on_partial,
                    on_final=self.on_final,
                    on_error=self._wrap_volc_error,
                    get_session_ms=lambda: self.ring.total_ms,
                )
            return engine_name, eng

        engine_name = "volcengine_sauc_bigmodel"
        if self.is_multitrack:
            eng = MultitrackVolcStreamingAsr(
                channels=self.track_channels,
                asr_config=asr_config,
                hotwords=self.hotwords,
                on_status=self._wrap_volc_status,
                on_partial=self.on_partial,
                on_final=self.on_final,
                on_error=self._wrap_volc_error,
                get_session_ms=lambda: self.ring.total_ms,
            )
        else:
            eng = VolcStreamingAsr(
                asr_config=asr_config,
                hotwords=self.hotwords,
                on_status=self._wrap_volc_status,
                on_partial=self.on_partial,
                on_final=self.on_final,
                on_error=self._wrap_volc_error,
                get_session_ms=lambda: self.ring.total_ms,
            )
        return engine_name, eng

    def switch_mode(
        self,
        mode: str,
        asr_config: Optional[Dict[str, Any]] = None,
        paused: bool = False,
    ) -> str:
        next_mode = mode if mode in ("auto", "hybrid", "volcengine", "xfyun", "local") else "auto"
        next_cfg = dict(asr_config) if asr_config is not None else dict(self.asr_config)
        engine_name, new_eng = self._build_engine(next_mode, next_cfg, is_switch=True)
        with self._lock:
            old_eng = self._active
            self.mode = next_mode
            self.asr_config = next_cfg
            self._switched = False
            self._active = new_eng

        try:
            old_eng.stop(timeout_sec=1.5)
        except Exception:
            pass
        new_eng.start()
        if paused:
            try:
                new_eng.pause()
            except Exception:
                pass
        self.on_engine_switch(engine_name, f"已切换识别引擎为 {engine_name}")
        return engine_name

    def _wrap_volc_status(self, st: str, msg: Optional[str]) -> None:
        if self.mode == "auto" and st == "error":
            return
        self.on_status(st, msg)

    def _wrap_volc_error(self, msg: str, fatal: bool) -> None:
        if not fatal or self.mode != "auto":
            self.on_error(msg, fatal)
            return

        with self._lock:
            if self._switched:
                return
            self._switched = True

        self.on_engine_switch("local_sensevoice", msg)
        self.on_error(f"火山流式识别不可用，已自动切换到本地离线识别：{msg}", False)

        if self.is_multitrack:
            local_asr: Any = MultitrackLocalStreamingAsr(
                channels=self.track_channels,
                asr_config=self.asr_config,
                hotwords=self.hotwords,
                on_status=self.on_status,
                on_partial=self.on_partial,
                on_final=self.on_final,
                on_error=self.on_error,
                get_session_ms=lambda: self.ring.total_ms,
            )
        else:
            total_ms = self.ring.total_ms
            base_ms = max(0, total_ms - 170000) if total_ms > 180000 else 0
            prefill = self.ring.slice_int16(base_ms, total_ms)
            local_asr = LocalStreamingAsr(
                asr_config=self.asr_config,
                hotwords=self.hotwords,
                on_status=self.on_status,
                on_partial=self.on_partial,
                on_final=self.on_final,
                on_error=self.on_error,
                get_session_ms=lambda: self.ring.total_ms,
                prefill_pcm=prefill,
                base_ms=base_ms,
            )
        with self._lock:
            self._active = local_asr
        local_asr.start()

    def start(self) -> None:
        with self._lock:
            eng = self._active
        eng.start()

    def push_audio(self, pcm_bytes: bytes, start_ms: Optional[int] = None) -> None:
        with self._lock:
            eng = self._active
        eng.push_audio(pcm_bytes, start_ms=start_ms)

    def push_multitrack(self, frame_res: Dict[str, Any]) -> None:
        with self._lock:
            eng = self._active
        if hasattr(eng, "push_multitrack"):
            eng.push_multitrack(frame_res)
        else:
            automix = frame_res.get("automix")
            if automix is not None and len(automix) > 0:
                eng.push_audio(automix.tobytes(), start_ms=int(frame_res.get("startMs") or 0))

    def update_active_channels(self, channels: List[int]) -> None:
        clean = sorted(set(int(c) for c in channels))
        self.track_channels = clean
        with self._lock:
            eng = self._active
        if hasattr(eng, "update_active_channels"):
            eng.update_active_channels(clean)

    def pause(self) -> None:
        with self._lock:
            eng = self._active
        eng.pause()

    def resume(self) -> None:
        with self._lock:
            eng = self._active
        eng.resume()

    def stop(self) -> None:
        with self._lock:
            eng = self._active
        eng.stop(timeout_sec=getattr(eng, "stop_timeout_sec", 3.0))


def _has_cloud_llm_backend(llm_config: Dict[str, Any]) -> bool:
    if not isinstance(llm_config, dict):
        return False
    if llm_config.get("forceLocalOnly") or llm_config.get("provider") == "local_only":
        return False
    return bool(
        llm_config.get("preferCloudProxy")
        or str(llm_config.get("cloudProxyUrl") or "").strip()
        or str(llm_config.get("apiKey") or "").strip()
    )


class LiveCopilot:
    """Single-flight background LLM copilot generating profile, questions, summaries & outline coverage."""

    def __init__(
        self,
        scenario: str,
        prep: Dict[str, Any],
        speakers: List[Dict[str, Any]],
        llm_config: Dict[str, Any],
        on_status: Callable[[str, Optional[str]], None],
        on_insight: Callable[[Dict[str, Any]], None],
        on_request: Optional[Callable[[str], None]] = None,
        on_billing_downgrade: Optional[Callable[[str], None]] = None,
    ) -> None:
        self.scenario = scenario if scenario in SCENARIO_SYSTEM_PROMPTS else "interview"
        self.prep = dict(prep or {})
        self.speakers = list(speakers or [])
        self.llm_config = dict(llm_config or {})
        self.on_status = on_status
        self.on_insight = on_insight
        self.on_request = on_request
        self.on_billing_downgrade = on_billing_downgrade

        self.enabled = _has_cloud_llm_backend(self.llm_config)
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._pending = False
        self._stopping = False
        self._in_flight = False
        self._seq = 0
        self._last_trigger_sec = 0.0
        self._chars_since_last = 0
        self._counterpart_turn_chars = 0
        self._last_speaker_role: Optional[str] = None
        self._last_summarized_ms = -1
        self._summarized_ids: set[str] = set()
        self._utterances: List[Dict[str, Any]] = []
        self._prev_insight: Dict[str, Any] = {
            "profile": {"background": [], "stories": [], "viewpoints": [], "quotes": []},
            "questions": [],
            "turnSummaries": [],
            "keyPoints": [],
            "outlineCoverage": [],
        }
        self._adopted_questions: List[str] = []
        self._dismissed_questions: List[str] = []
        self._question_text_by_id: Dict[str, str] = {}
        self._outline_overrides: Dict[str, str] = {}
        self._thread_started = False
        self._thread = threading.Thread(target=self._worker_loop, name="LiveCopilot", daemon=True)

    def start(self) -> None:
        if not self.enabled:
            self.on_status("disabled", "未配置大模型 API Key，仅执行实时转写")
            return
        self.on_status("idle", None)
        with self._cond:
            if not self._thread_started and not self._stopping:
                self._thread_started = True
                self._thread.start()

    def update_llm_config(self, llm_config: Dict[str, Any]) -> bool:
        with self._cond:
            self.llm_config = dict(llm_config or {})
            self.enabled = _has_cloud_llm_backend(self.llm_config)
            if self.enabled and not self._thread_started and not self._stopping:
                self._thread_started = True
                self._thread.start()
            elif not self.enabled:
                self._pending = False
            self._cond.notify_all()
        if self.enabled:
            self.on_status("idle", None)
        else:
            self.on_status("disabled", "已切换为纯本地模式，仅执行实时转写")
        return self.enabled

    def on_final_utterance(self, utt: Dict[str, Any]) -> None:
        speaker_map = {str(s["id"]): s for s in self.speakers}
        role = str((speaker_map.get(str(utt.get("speakerId"))) or {}).get("role") or "counterpart")
        text_len = len(str(utt.get("text") or ""))

        with self._cond:
            self._utterances.append(dict(utt))
            if len(self._utterances) >= 2 and int(utt.get("startMs") or 0) < int(self._utterances[-2].get("startMs") or 0):
                self._utterances.sort(key=lambda x: (int(x.get("startMs") or 0), int(x.get("endMs") or 0)))
            self._chars_since_last += text_len
            counterpart_ended = 0
            if role == "counterpart":
                self._counterpart_turn_chars += text_len
            elif role == "self" and self._last_speaker_role == "counterpart":
                counterpart_ended = self._counterpart_turn_chars
                self._counterpart_turn_chars = 0
            self._last_speaker_role = role

            if self.enabled and should_trigger_insight(
                time.monotonic(),
                self._last_trigger_sec,
                self._chars_since_last,
                counterpart_ended,
                manual=False,
            ):
                self._pending = True
                self._cond.notify()

    def update_utterance_speaker(self, utterance_id: str, speaker_id: str) -> None:
        with self._lock:
            for u in self._utterances:
                if u.get("id") == utterance_id:
                    u["speakerId"] = speaker_id
                    break

    def update_utterance_text(self, utterance_id: str, new_text: str) -> None:
        with self._lock:
            for u in self._utterances:
                if u.get("id") == utterance_id:
                    u["text"] = new_text
                    break

    def add_speaker(self, speaker: Dict[str, Any]) -> None:
        sid = str(speaker.get("id") or "")
        if not sid:
            return
        with self._lock:
            if any(str(s.get("id")) == sid for s in self.speakers):
                return
            self.speakers.append(dict(speaker))

    def rename_speaker(self, speaker_id: str, new_name: str) -> None:
        sid = str(speaker_id or "").strip()
        sname = str(new_name or "").strip()
        if not sid or not sname:
            return
        with self._lock:
            old_name = ""
            for s in self.speakers:
                if str(s.get("id")) == sid:
                    old_name = str(s.get("name") or "").strip()
                    s["name"] = sname
                    break
            prev_insight = getattr(self, "_prev_insight", None)
            if old_name and old_name != sname and isinstance(prev_insight, dict):
                pattern = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(old_name)}(?![A-Za-z0-9_])")
                prev_kps = prev_insight.get("keyPoints")
                if isinstance(prev_kps, list):
                    prev_insight["keyPoints"] = [
                        pattern.sub(sname, kp) if isinstance(kp, str) else kp
                        for kp in prev_kps
                    ]
                prev_flow = prev_insight.get("topicFlow")
                if isinstance(prev_flow, list):
                    for tf in prev_flow:
                        if isinstance(tf, dict) and isinstance(tf.get("speakers"), list):
                            tf["speakers"] = [
                                sname if n == old_name else n for n in tf["speakers"]
                            ]

    def trigger_manual(self) -> None:
        if not self.enabled:
            self.on_status("disabled", "当前未启用云端 AI 大模型，无法生成提问建议")
            return
        with self._cond:
            if not self._utterances:
                self.on_status("idle", "暂无已定稿的对话内容，请先说话后再生成建议")
                return
            self._pending = True
            self._cond.notify()

    def record_question_feedback(self, question_id: str, action: str) -> None:
        with self._lock:
            q_text = ""
            for q in self._prev_insight.get("questions") or []:
                if q.get("id") == question_id:
                    q_text = str(q.get("text") or "")
                    break
            if not q_text:
                q_text = str(self._question_text_by_id.get(question_id) or "")
            if not q_text:
                return
            if action == "adopted" and q_text not in self._adopted_questions:
                self._adopted_questions.append(q_text)
            elif action == "dismissed" and q_text not in self._dismissed_questions:
                self._dismissed_questions.append(q_text)

    def set_outline_override(self, item_id: str, status: str) -> None:
        with self._lock:
            self._outline_overrides[item_id] = status

    def signal_stop(self) -> None:
        with self._cond:
            self._stopping = True
            self._pending = False
            self._cond.notify_all()

    def join_stop(self, timeout_sec: float = 2.5) -> None:
        if self._thread.is_alive():
            self._thread.join(timeout=timeout_sec)

    def wait_current_and_stop(self, timeout_sec: float = 25.0) -> None:
        self.signal_stop()
        self.join_stop(timeout_sec=timeout_sec)

    def _run_once(self) -> None:
        with self._lock:
            utterances_snap = [dict(u) for u in self._utterances]
            if not utterances_snap:
                return
            based_on_id = str(utterances_snap[-1].get("id") or "")
            last_sum_ms = self._last_summarized_ms
            ctx = {
                "scenario": self.scenario,
                "prep": self.prep,
                "speakers": self.speakers,
                "utterances": utterances_snap,
                "lastSummarizedMs": last_sum_ms,
                "summarizedIds": list(self._summarized_ids),
                "prevInsight": self._prev_insight,
                "adoptedQuestions": list(self._adopted_questions),
                "dismissedQuestions": list(self._dismissed_questions),
            }
            self._last_trigger_sec = time.monotonic()
            self._chars_since_last = 0

        if self.on_request is not None:
            self.on_request(based_on_id)
        self.on_status("thinking", None)
        try:
            prompt = build_live_insight_prompt(ctx)
            sys_prompt = SCENARIO_SYSTEM_PROMPTS.get(self.scenario, SCENARIO_SYSTEM_PROMPTS["interview"])
            raw_text = podcraft_ai.call_cloud_llm(
                prompt,
                self.llm_config,
                system_prompt=sys_prompt,
                timeout=35,
                temperature=0.2,
                feature="live_insight",
            )
            parsed = _extract_json_obj(raw_text)
            if not parsed:
                raise RuntimeError("AI 返回格式异常（非合法 JSON），请重试")
            norm = normalize_live_insight(
                parsed,
                scenario=self.scenario,
                prev=self._prev_insight,
                dismissed_texts=self._dismissed_questions,
                last_summarized_ms=last_sum_ms,
                valid_speaker_ids=[str(s["id"]) for s in self.speakers],
                outline_items=self.prep.get("outline") or [],
                target_fields=self.prep.get("targetFields") or [],
                utterances=utterances_snap,
            )
            with self._lock:
                self._seq += 1
                seq = self._seq
                for q in norm.get("questions") or []:
                    qid = str(q.get("id") or "")
                    qtxt = str(q.get("text") or "")
                    if qid and qtxt:
                        self._question_text_by_id[qid] = qtxt
                for u_snap in utterances_snap:
                    uid = str(u_snap.get("id") or "")
                    if uid:
                        self._summarized_ids.add(uid)
                if norm["turnSummaries"]:
                    self._last_summarized_ms = max(
                        self._last_summarized_ms,
                        max(int(ts["startMs"]) for ts in norm["turnSummaries"]),
                    )
                for oc in norm["outlineCoverage"]:
                    if oc["id"] in self._outline_overrides:
                        oc["status"] = self._outline_overrides[oc["id"]]
                self._prev_insight = norm
            self.on_status("idle", None)
            self.on_insight(
                {
                    "seq": seq,
                    **norm,
                    "basedOnUtteranceId": based_on_id,
                    "generatedAt": int(time.time() * 1000),
                }
            )
        except Exception as exc:
            err_msg = str(exc)
            if any(k in err_msg for k in ("BILLING_402", "AUTH_401", "ENTITLEMENT_403")):
                self.enabled = False
                self.on_status("disabled", err_msg)
                if self.on_billing_downgrade is not None:
                    self.on_billing_downgrade(err_msg)
            else:
                self.on_status("error", f"AI 洞察生成失败: {err_msg}")

    def _worker_loop(self) -> None:
        while True:
            with self._cond:
                while not self._pending and not self._stopping:
                    # Periodic 60s check
                    self._cond.wait(timeout=15.0)
                    if self._stopping:
                        break
                    if (
                        not self._pending
                        and self.enabled
                        and should_trigger_insight(
                            time.monotonic(),
                            self._last_trigger_sec,
                            self._chars_since_last,
                            0,
                            manual=False,
                        )
                    ):
                        self._pending = True
                if self._stopping and not self._pending:
                    break
                self._pending = False
                self._in_flight = True

            try:
                self._run_once()
            finally:
                with self._cond:
                    self._in_flight = False
                    if self._stopping:
                        break

    def generate_final_summary(self, timeout_sec: float = 30.0) -> Optional[Dict[str, Any]]:
        if not self.enabled:
            return None
        with self._lock:
            utterances_snap = [dict(u) for u in self._utterances]
            if not utterances_snap:
                return None
            speaker_by_id = {str(s["id"]): s for s in self.speakers}
            lines = [
                f"[{_format_mm_ss(int(u.get('startMs') or 0))}] {speaker_by_id.get(str(u.get('speakerId')), {}).get('name', '发言人')}: {u.get('text', '')}"
                for u in utterances_snap
            ]
            context_txt = "\n".join(lines[-120:])[:10000]
            key_points = list(self._prev_insight.get("keyPoints") or [])

        is_listen = self.scenario == "listen"
        summary_intro = (
            "请基于以下完整演讲/分享文字稿和已提炼要点，主要聚焦主讲人的核心内容与有效 Q&A 回答（自动过滤旁听人员的私下讨论与闲聊），生成最终演讲总结与收获笔记，严格输出合法 JSON：\n"
            if is_listen
            else f"请基于以下完整{self.scenario}对话记录和已提炼要点，生成最终会议总结，严格输出合法 JSON：\n"
        )
        next_step_hint = (
            '"nextSteps": ["延伸思考或可落地实践1"]'
            if is_listen
            else '"nextSteps": ["后续行动1"]'
        )
        prompt = (
            f"{summary_intro}"
            f"已有要点: {json.dumps(key_points, ensure_ascii=False)}\n\n"
            f"内容记录:\n{context_txt}\n\n"
            f"输出 JSON 格式：\n"
            f'{{"overview": "150~250字全场总结", "keyTakeaways": ["关键结论1", "关键结论2"], {next_step_hint}}}'
        )
        try:
            raw_text = podcraft_ai.call_cloud_llm(
                prompt,
                self.llm_config,
                system_prompt="你是一位专业对话总结编辑，请严格输出合法 JSON。",
                timeout=timeout_sec,
                temperature=0.2,
                feature="live_summary",
            )
            obj = _extract_json_obj(raw_text)
            overview = str(obj.get("overview") or "").strip()
            takeaways = [str(x).strip() for x in (obj.get("keyTakeaways") or []) if str(x).strip()][:8]
            next_steps = [str(x).strip() for x in (obj.get("nextSteps") or []) if str(x).strip()][:6]
            if not overview and not takeaways:
                return None
            return {
                "overview": overview,
                "keyTakeaways": takeaways,
                "nextSteps": next_steps,
            }
        except Exception:
            return None


def build_speaker_content_analysis_prompt(ctx: Dict[str, Any]) -> str:
    scenario = str(ctx.get("scenario") or "interview")
    prep = ctx.get("prep") or {}
    speakers = ctx.get("speakers") or []
    utterances = ctx.get("utterances") or []
    mode = str(ctx.get("mode") or "hybrid")
    allow_new = bool(ctx.get("allowNewSpeakers", False))
    raw_max_spk = ctx.get("maxSpeakers")
    try:
        max_speakers = int(raw_max_spk) if raw_max_spk is not None else 0
    except (TypeError, ValueError):
        max_speakers = 0
    if max_speakers <= 0 and scenario == "chat" and prep.get("chatParticipantMode") == "fixed":
        try:
            max_speakers = int(prep.get("speakerCount") or 0)
        except (TypeError, ValueError):
            max_speakers = 0
    speaker_by_id = {str(s.get("id")): s for s in speakers}

    speaker_lines = [
        f"- speakerId={s.get('id')}, name={s.get('name')}, role={s.get('role')}, kind={s.get('speakerKind') or 'unknown'}"
        for s in speakers
    ]

    utt_lines: List[str] = []
    for u in utterances:
        uid = str(u.get("id") or "")
        st_ms = int(u.get("startMs") or 0)
        spk_id = str(u.get("speakerId") or "")
        spk_name = str(speaker_by_id.get(spk_id, {}).get("name") or spk_id or "发言人")
        src = str(u.get("speakerSource") or "fallback")
        vp_conf = u.get("voiceprintConfidence")
        vp_cluster = str(u.get("voiceprintCluster") or "")
        if src == "manual":
            src_tag = "已人工确认锚点(严禁修改)"
        elif src == "track":
            src_tag = f"独立硬件音轨锚点({u.get('speakerLabel') or 'track'}, 严禁修改归属)"
        elif src == "cloud":
            src_tag = f"云端声纹({vp_cluster or 'c'})"
        elif src == "voiceprint":
            pct = f"{int(round(float(vp_conf) * 100))}%" if isinstance(vp_conf, (int, float)) else "未知"
            src_tag = f"本地声纹({vp_cluster or 'v'}, {pct})"
        elif src == "hybrid":
            src_tag = f"声纹+内容({vp_cluster or 'h'})"
        elif src == "content":
            src_tag = "内容识别"
        else:
            src_tag = "待定(fallback)"
        utt_lines.append(
            f"[{uid}][{_format_mm_ss(st_ms)}] speakerId={spk_id}({spk_name}) [{src_tag}]: {u.get('text', '')}"
        )

    mode_desc = (
        "内容优先模式：当声纹与上下文语义/对话逻辑冲突时，优先采信内容逻辑。"
        if mode == "content"
        else "声纹+内容协同模式：尊重「已人工确认锚点」与高置信度声纹(>=85%)，重点修正低置信度声纹、短句fallback、以及明显违背问答逻辑或自我介绍的归属。"
    )
    new_spk_rule = (
        "如确实发现现有席位无法涵盖的新增人物（如新自我介绍的嘉宾），可在 newSpeakers 中补充最多 4 位（id 用 spk_ai_<序号>）。"
        if allow_new
        else "严禁新增发言人，reassignments 中的 speakerId 必须严格来自上方现有席位列表。"
    )
    chat_fixed_rule = (
        f"7. 【讨论模式给定人数={max_speakers}人·内容聚合与身份猜测】：本次讨论明确给定参与人数为 {max_speakers} 人，"
        f"请积极通过 reassignments 与 duplicateHints 将零散或立场/声纹相近的发言聚合归并到这 {max_speakers} 个席位中（避免碎片发言人）；"
        f"同时务必结合各成员的专业术语、立场视角与自述，在 speakerProfiles 中积极为每位发言人猜测最贴近的身份/职能（inferredIdentity）与姓名（inferredName，若有称呼/自述）。\n"
        if (scenario == "chat" and max_speakers > 0)
        else ""
    )

    return (
        f"# 发言人内容分析任务\n"
        f"- 场景: {scenario}\n"
        f"- 主题: {prep.get('topic') or '未填写'}\n"
        f"- 背景: {prep.get('counterpartBackground') or '无'}\n"
        f"- 分析模式: {mode_desc}\n\n"
        f"# 现有发言人席位\n" + ("\n".join(speaker_lines) if speaker_lines else "无") + "\n\n"
        f"# 请综合以下维度分析每句真实发言人：\n"
        f"1. 问答交替与对话承接（提问句后紧跟回答、回应“你刚才/谢谢提问”通常发生发言人切换）。\n"
        f"2. 称呼与点名交接（如“接下来请张总说说…”后一句通常归属张总）。\n"
        f"3. 语义连贯与断句粘连（如“另外/而且/所以说”开头的连续阐述不应中途跳变发言人）。\n"
        f"4. 角色身份、第一人称自述与立场视角一致性（从中提取发言人真实姓名 inferredName 与身份定位 inferredIdentity）。\n"
        f"5. 绝对保护规则：任何标注为「已人工确认锚点」或「独立硬件音轨锚点」的句子严禁出现在 reassignments 中，也严禁将不同独立硬件音轨席位列为 duplicateHints，请将它们作为判断上下文的基准锚点。\n"
        f"6. {new_spk_rule}\n"
        f"{chat_fixed_rule}\n"
        f"# 对话逐句列表\n" + "\n".join(utt_lines) + "\n\n"
        f"# 严格输出合法 JSON（仅包含确实需要修正或提取出的信息，无把握不要硬改）：\n"
        f"{{\n"
        f'  "reassignments": [{{"utteranceId": "u_2", "speakerId": "spk_other_1", "confidence": 0.88, "reason": "<=30字依据"}}],\n'
        f'  "speakerProfiles": [{{"speakerId": "spk_other_1", "inferredName": "仅确定姓名时填写否则留空", "inferredIdentity": "身份/职责/视角<=30字", "evidence": "<=35字依据", "confidence": 0.85}}],\n'
        f'  "duplicateHints": [{{"sourceSpeakerId": "spk_3", "targetSpeakerId": "spk_2", "confidence": 0.86, "reason": "相同自我介绍/立场一致<=35字"}}],\n'
        f'  "newSpeakers": [],\n'
        f'  "summary": "<=60字本次内容辨人总结"\n'
        f"}}"
    )


def normalize_speaker_content_analysis(
    raw: Dict[str, Any],
    utterances: List[Dict[str, Any]],
    speakers: List[Dict[str, Any]],
    mode: str = "hybrid",
    allow_new_speakers: bool = False,
    max_auto_speakers: int = 12,
) -> Dict[str, Any]:
    raw = raw if isinstance(raw, dict) else {}
    utt_by_id = {str(u.get("id")): u for u in utterances if u.get("id")}
    existing_spk_ids = {str(s.get("id")) for s in speakers if s.get("id")}

    new_speakers: List[Dict[str, Any]] = []
    new_spk_ids: set[str] = set()
    if allow_new_speakers:
        for idx, nsp in enumerate((raw.get("newSpeakers") or [])[:4]):
            if not isinstance(nsp, dict):
                continue
            if len(existing_spk_ids) + len(new_speakers) >= max_auto_speakers:
                break
            sid = _clip_str(nsp.get("id") or f"spk_ai_{idx + 1}", 32)
            name = _clip_str(nsp.get("name"), 24)
            if not sid or sid in existing_spk_ids or sid in new_spk_ids or not name:
                continue
            role = "self" if nsp.get("role") == "self" else "counterpart"
            new_speakers.append(
                {
                    "id": sid,
                    "name": name,
                    "role": role,
                    "speakerKind": "host" if role == "self" else "guest",
                }
            )
            new_spk_ids.add(sid)

    all_valid_spk_ids = existing_spk_ids | new_spk_ids

    reassignments: List[Dict[str, Any]] = []
    seen_uids: set[str] = set()
    for item in raw.get("reassignments") or []:
        if not isinstance(item, dict):
            continue
        uid = str(item.get("utteranceId") or "")
        target_spk = str(item.get("speakerId") or "")
        if not uid or uid in seen_uids or uid not in utt_by_id or target_spk not in all_valid_spk_ids:
            continue
        utt = utt_by_id[uid]
        if utt.get("speakerSource") in ("manual", "track"):
            continue
        if target_spk == str(utt.get("speakerId") or ""):
            continue
        try:
            conf = float(item.get("confidence") or 0.0)
        except Exception:
            conf = 0.0
        conf = max(0.0, min(1.0, conf))

        src = str(utt.get("speakerSource") or "")
        vp_conf = utt.get("voiceprintConfidence")
        if mode == "content":
            min_conf = 0.65
        else:
            if src == "cloud" or (isinstance(vp_conf, (int, float)) and float(vp_conf) >= 0.85):
                min_conf = 0.80
            else:
                min_conf = 0.68
        if conf < min_conf:
            continue

        seen_uids.add(uid)
        reassignments.append(
            {
                "utteranceId": uid,
                "speakerId": target_spk,
                "speakerSource": "hybrid" if mode == "hybrid" and src in ("cloud", "voiceprint") else "content",
                "contentConfidence": round(conf, 2),
                "reason": _clip_str(item.get("reason") or "内容语义分析", 40),
            }
        )

    speaker_profiles: List[Dict[str, Any]] = []
    seen_prof_sids: set[str] = set()
    for prof in raw.get("speakerProfiles") or []:
        if not isinstance(prof, dict):
            continue
        sid = str(prof.get("speakerId") or "")
        if not sid or sid in seen_prof_sids or sid not in all_valid_spk_ids:
            continue
        inf_name = _clip_str(prof.get("inferredName"), 24)
        if inf_name and not _is_valid_extracted_name(inf_name):
            inf_name = ""
        inf_id = _clip_str(prof.get("inferredIdentity"), 40)
        evidence = _clip_str(prof.get("evidence"), 50)
        if not inf_name and not inf_id:
            continue
        try:
            pconf = float(prof.get("confidence") or 0.8)
        except Exception:
            pconf = 0.8
        seen_prof_sids.add(sid)
        p_obj: Dict[str, Any] = {"speakerId": sid, "confidence": round(max(0.0, min(1.0, pconf)), 2)}
        if inf_name:
            p_obj["inferredName"] = inf_name
        if inf_id:
            p_obj["inferredIdentity"] = inf_id
        if evidence:
            p_obj["evidence"] = evidence
        speaker_profiles.append(p_obj)

    duplicate_hints: List[Dict[str, Any]] = []
    seen_pairs: set[Tuple[str, str]] = set()
    for dh in raw.get("duplicateHints") or []:
        if not isinstance(dh, dict):
            continue
        s_id = str(dh.get("sourceSpeakerId") or "")
        t_id = str(dh.get("targetSpeakerId") or "")
        if not s_id or not t_id or s_id == t_id:
            continue
        if s_id not in existing_spk_ids or t_id not in existing_spk_ids:
            continue
        pair_key = (min(s_id, t_id), max(s_id, t_id))
        if pair_key in seen_pairs:
            continue
        try:
            dconf = float(dh.get("confidence") or 0.0)
        except Exception:
            dconf = 0.0
        if dconf < 0.72:
            continue
        seen_pairs.add(pair_key)
        duplicate_hints.append(
            {
                "sourceSpeakerId": s_id,
                "targetSpeakerId": t_id,
                "confidence": round(max(0.0, min(1.0, dconf)), 2),
                "reason": _clip_str(dh.get("reason") or "内容角色与表达一致", 50),
            }
        )

    summary = _clip_str(raw.get("summary"), 80)
    if not summary:
        summary = (
            f"内容分析完成：优化 {len(reassignments)} 段发言归属，提取 {len(speaker_profiles)} 项身份画像"
            if (reassignments or speaker_profiles)
            else "内容分析完成，当前发言归属与语义一致"
        )

    return {
        "reassignments": reassignments,
        "speakerProfiles": speaker_profiles,
        "duplicateHints": duplicate_hints,
        "newSpeakers": new_speakers,
        "summary": summary,
    }


def analyze_speakers_by_content(payload: Dict[str, Any]) -> Dict[str, Any]:
    """
    Analyzes utterance speaker attribution, speaker profiles, and duplicate hints by transcript content.
    Uses Cloud LLM when configured, with automatic fallback to deterministic local rules.
    """
    scenario = str(payload.get("scenario") or "interview")
    prep = payload.get("prep") or {}
    speakers = list(payload.get("speakers") or [])
    utterances = list(payload.get("utterances") or [])
    mode = str(payload.get("mode") or "hybrid")
    if mode not in VALID_SPEAKER_ANALYSIS_MODES:
        mode = "hybrid"
    allow_new = bool(payload.get("allowNewSpeakers", scenario == "chat"))
    llm_cfg = payload.get("llmConfig") or {}

    if not utterances or not speakers:
        return {
            "engine": "local_rules",
            "reassignments": [],
            "speakerProfiles": [],
            "duplicateHints": [],
            "newSpeakers": [],
            "summary": "暂无足够发言内容可供分析",
        }

    has_llm = _has_cloud_llm_backend(llm_cfg)

    if not has_llm:
        return analyze_speakers_by_local_rules(
            utterances=utterances,
            speakers=speakers,
            scenario=scenario,
            prep=prep,
            mode=mode,
            allow_new_speakers=allow_new,
        )

    # Batch up to 3 chunks (100 utterances each) so long recordings stay within token & timeout budgets
    chunk_size = 100
    chunks: List[List[Dict[str, Any]]] = []
    if len(utterances) <= 120:
        chunks = [utterances]
    else:
        for i in range(0, min(len(utterances), chunk_size * 3), chunk_size):
            chunks.append(utterances[i : i + chunk_size])

    merged_reassignments: List[Dict[str, Any]] = []
    seen_re_uids: set[str] = set()
    merged_profiles_map: Dict[str, Dict[str, Any]] = {}
    merged_dups: List[Dict[str, Any]] = []
    seen_dup_pairs: set[Tuple[str, str]] = set()
    merged_new_spks: List[Dict[str, Any]] = []
    seen_new_ids: set[str] = set()
    last_summary = ""

    try:
        for chunk in chunks:
            prompt = build_speaker_content_analysis_prompt(
                {
                    "scenario": scenario,
                    "prep": prep,
                    "speakers": speakers + merged_new_spks,
                    "utterances": chunk,
                    "mode": mode,
                    "allowNewSpeakers": allow_new,
                }
            )
            raw_text = podcraft_ai.call_cloud_llm(
                prompt,
                llm_cfg,
                system_prompt="你是资深对话记录校对与说话人分析专家。请严格输出合法 JSON，绝对不要修改已人工确认锚点。",
                timeout=35,
                temperature=0.15,
                feature="live_minutes",
            )
            parsed = _extract_json_obj(raw_text)
            norm = normalize_speaker_content_analysis(
                parsed,
                utterances=chunk,
                speakers=speakers + merged_new_spks,
                mode=mode,
                allow_new_speakers=allow_new,
            )
            for nsp in norm["newSpeakers"]:
                if nsp["id"] not in seen_new_ids:
                    seen_new_ids.add(nsp["id"])
                    merged_new_spks.append(nsp)
            for r in norm["reassignments"]:
                if r["utteranceId"] not in seen_re_uids:
                    seen_re_uids.add(r["utteranceId"])
                    merged_reassignments.append(r)
            for p in norm["speakerProfiles"]:
                sid = p["speakerId"]
                cur = merged_profiles_map.setdefault(sid, {"speakerId": sid})
                for k in ("inferredName", "inferredIdentity", "evidence", "confidence"):
                    if p.get(k) and not cur.get(k):
                        cur[k] = p[k]
            for dh in norm["duplicateHints"]:
                pk = (min(dh["sourceSpeakerId"], dh["targetSpeakerId"]), max(dh["sourceSpeakerId"], dh["targetSpeakerId"]))
                if pk not in seen_dup_pairs:
                    seen_dup_pairs.add(pk)
                    merged_dups.append(dh)
            if norm.get("summary"):
                last_summary = norm["summary"]

        # Supplement missing self-intro profiles via deterministic local rules
        local_res = analyze_speakers_by_local_rules(
            utterances=utterances,
            speakers=speakers,
            scenario=scenario,
            prep=prep,
            mode=mode,
            allow_new_speakers=False,
        )
        for lp in local_res.get("speakerProfiles") or []:
            sid = lp["speakerId"]
            cur = merged_profiles_map.setdefault(sid, {"speakerId": sid})
            for k in ("inferredName", "inferredIdentity", "evidence", "confidence"):
                if lp.get(k) and not cur.get(k):
                    cur[k] = lp[k]

        return {
            "engine": f"cloud_llm_{llm_cfg.get('provider', 'deepseek')}",
            "reassignments": merged_reassignments,
            "speakerProfiles": list(merged_profiles_map.values()),
            "duplicateHints": merged_dups,
            "newSpeakers": merged_new_spks,
            "summary": last_summary or "大模型内容辨人分析完成",
        }
    except Exception as exc:
        fallback_res = analyze_speakers_by_local_rules(
            utterances=utterances,
            speakers=speakers,
            scenario=scenario,
            prep=prep,
            mode=mode,
            allow_new_speakers=allow_new,
        )
        fallback_res["fallbackReason"] = str(exc)
        return fallback_res


class LiveSpeakerContentAnalyzer:
    """Single-flight background worker that periodically refines speakers using transcript content."""

    def __init__(
        self,
        scenario: str,
        prep: Dict[str, Any],
        speakers: List[Dict[str, Any]],
        llm_config: Dict[str, Any],
        mode: str = "hybrid",
        on_result: Optional[Callable[[Dict[str, Any], str], None]] = None,
        allow_new_speakers: Optional[bool] = None,
        pinned_speaker_id: Optional[str] = None,
        max_speakers: Optional[int] = None,
    ) -> None:
        self.scenario = scenario
        self.prep = dict(prep or {})
        self.speakers = [dict(s) for s in (speakers or [])]
        self.llm_config = dict(llm_config or {})
        self.mode = mode if mode in VALID_SPEAKER_ANALYSIS_MODES else "hybrid"
        self.on_result = on_result
        self.max_speakers: Optional[int] = (
            int(max_speakers) if max_speakers is not None and int(max_speakers) > 0 else None
        )
        self.allow_new_speakers = (
            bool(allow_new_speakers)
            if allow_new_speakers is not None
            else (scenario == "chat" and self.max_speakers is None)
        )
        self.pinned_speaker_id = str(pinned_speaker_id or "").strip() or None

        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._utterances: List[Dict[str, Any]] = []
        self._pending = False
        self._manual_mode_override: Optional[str] = None
        self._pending_trigger_kind = "realtime"
        self._stopping = False
        self._new_utts_since_last = 0
        self._new_chars_since_last = 0
        self._last_run_sec = 0.0
        self._thread = threading.Thread(
            target=self._worker_loop, name="LiveSpeakerContentAnalyzer", daemon=True
        )

    def start(self) -> None:
        self._thread.start()

    def update_llm_config(self, llm_config: Dict[str, Any]) -> None:
        with self._lock:
            self.llm_config = dict(llm_config or {})

    def set_mode(self, mode: str) -> None:
        if mode not in VALID_SPEAKER_ANALYSIS_MODES:
            return
        with self._lock:
            self.mode = mode

    def set_pinned_speaker(self, speaker_id: Optional[str]) -> None:
        clean = str(speaker_id or "").strip() or None
        with self._lock:
            self.pinned_speaker_id = clean

    def add_speaker(self, speaker: Dict[str, Any]) -> None:
        sid = str(speaker.get("id") or "")
        if not sid:
            return
        with self._lock:
            if any(str(s.get("id")) == sid for s in self.speakers):
                return
            self.speakers.append(dict(speaker))

    def rename_speaker(self, speaker_id: str, new_name: str) -> None:
        sid = str(speaker_id or "").strip()
        sname = str(new_name or "").strip()
        if not sid or not sname:
            return
        with self._lock:
            old_name = ""
            for s in self.speakers:
                if str(s.get("id")) == sid:
                    old_name = str(s.get("name") or "").strip()
                    s["name"] = sname
                    break
            prev_insight = getattr(self, "_prev_insight", None)
            if old_name and old_name != sname and isinstance(prev_insight, dict):
                pattern = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(old_name)}(?![A-Za-z0-9_])")
                prev_kps = prev_insight.get("keyPoints")
                if isinstance(prev_kps, list):
                    prev_insight["keyPoints"] = [
                        pattern.sub(sname, kp) if isinstance(kp, str) else kp
                        for kp in prev_kps
                    ]
                prev_flow = prev_insight.get("topicFlow")
                if isinstance(prev_flow, list):
                    for tf in prev_flow:
                        if isinstance(tf, dict) and isinstance(tf.get("speakers"), list):
                            tf["speakers"] = [
                                sname if n == old_name else n for n in tf["speakers"]
                            ]

    def update_utterance_speaker(self, utterance_id: str, speaker_id: str, source: str = "manual") -> None:
        with self._lock:
            for u in self._utterances:
                if u.get("id") == utterance_id:
                    u["speakerId"] = speaker_id
                    u["speakerSource"] = source
                    break

    def update_utterance_text(self, utterance_id: str, new_text: str) -> None:
        with self._lock:
            for u in self._utterances:
                if u.get("id") == utterance_id:
                    u["text"] = new_text
                    break

    def on_final_utterance(self, utt: Dict[str, Any]) -> None:
        txt_len = len(str(utt.get("text") or ""))
        with self._cond:
            self._utterances.append(dict(utt))
            self._new_utts_since_last += 1
            self._new_chars_since_last += txt_len
            if self.mode != "voiceprint" and len(self._utterances) >= 2:
                elapsed = time.monotonic() - self._last_run_sec
                if elapsed >= 18.0 and (self._new_utts_since_last >= 4 or self._new_chars_since_last >= 120):
                    self._pending = True
                    self._pending_trigger_kind = "realtime"
                    self._cond.notify()

    def trigger_manual(self, mode_override: Optional[str] = None) -> None:
        with self._cond:
            if mode_override in VALID_SPEAKER_ANALYSIS_MODES:
                self._manual_mode_override = mode_override
            self._pending = True
            self._pending_trigger_kind = "manual"
            self._cond.notify()

    def signal_stop(self) -> None:
        with self._cond:
            self._stopping = True
            self._pending = False
            self._cond.notify_all()

    def join_stop(self, timeout_sec: float = 2.5) -> None:
        if self._thread.is_alive():
            self._thread.join(timeout=timeout_sec)

    def stop(self, timeout_sec: float = 4.0) -> None:
        self.signal_stop()
        self.join_stop(timeout_sec=timeout_sec)

    def _run_once(self, trigger_kind: str, mode_to_use: str) -> None:
        with self._lock:
            utts_snap = [dict(u) for u in self._utterances]
            spks_snap = [dict(s) for s in self.speakers]
            pinned_id = self.pinned_speaker_id
            self._new_utts_since_last = 0
            self._new_chars_since_last = 0
            self._last_run_sec = time.monotonic()
        if not utts_snap:
            return
        res = analyze_speakers_by_content(
            {
                "scenario": self.scenario,
                "prep": self.prep,
                "speakers": spks_snap,
                "utterances": utts_snap,
                "mode": mode_to_use,
                "allowNewSpeakers": self.allow_new_speakers and not bool(pinned_id),
                "maxSpeakers": self.max_speakers,
                "llmConfig": self.llm_config,
            }
        )
        if pinned_id and isinstance(res, dict) and res.get("reassignments"):
            pinned_uids = {
                str(u.get("id") or "")
                for u in utts_snap
                if str(u.get("speakerId") or "") == pinned_id
            }
            res["reassignments"] = [
                r for r in res["reassignments"]
                if str(r.get("utteranceId") or "") not in pinned_uids
            ]
        if self.on_result is not None:
            self.on_result(res, trigger_kind)

    def _worker_loop(self) -> None:
        while True:
            with self._cond:
                while not self._pending and not self._stopping:
                    self._cond.wait(timeout=10.0)
                if self._stopping and not self._pending:
                    break
                self._pending = False
                trigger_kind = self._pending_trigger_kind
                mode_to_use = self._manual_mode_override or self.mode
                self._manual_mode_override = None
                self._pending_trigger_kind = "realtime"
            try:
                self._run_once(trigger_kind, mode_to_use)
            except Exception:
                pass


def stream_cloud_llm(
    prompt: str,
    llm_config: Dict[str, Any],
    system_prompt: str = "",
    timeout: float = 20.0,
    feature: str = "live_correction",
) -> Iterator[str]:
    """Stream text chunks from unified backend proxy, Gemini, or OpenAI-compatible SSE endpoints."""
    provider = str(llm_config.get("provider") or "deepseek").strip()
    explicit_forbid_byok = "allowByok" in llm_config and not bool(llm_config.get("allowByok"))
    prefer_proxy = bool(llm_config.get("preferCloudProxy")) or explicit_forbid_byok
    cloud_proxy_url = str(llm_config.get("cloudProxyUrl") or "").strip()
    api_key = "" if prefer_proxy else str(llm_config.get("apiKey") or "").strip()

    if (prefer_proxy or not api_key) and cloud_proxy_url:
        out = podcraft_ai.call_cloud_llm(
            prompt=prompt,
            llm_config=llm_config,
            system_prompt=system_prompt or None,
            timeout=int(timeout),
            temperature=0.1,
            feature=feature,
            response_format="text",
        )
        if out:
            yield out
        return

    if not api_key:
        return

    t0 = time.monotonic()
    resolved_model = ""
    acc_chunks: List[str] = []
    usage_p = 0
    usage_c = 0
    usage_t = 0
    has_real_usage = False
    err_msg = ""

    try:
        if provider == "gemini":
            model = str(llm_config.get("model") or "gemini-2.5-flash").strip()
            resolved_model = model
            raw_gemini_base = str(
                llm_config.get("baseUrl") or "https://generativelanguage.googleapis.com/v1beta"
            ).strip().rstrip("/")
            if not raw_gemini_base:
                raw_gemini_base = "https://generativelanguage.googleapis.com/v1beta"
            elif not (raw_gemini_base.endswith("/v1beta") or raw_gemini_base.endswith("/v1")):
                raw_gemini_base = f"{raw_gemini_base}/v1beta"
            url = (
                f"{raw_gemini_base}/models/"
                f"{model}:streamGenerateContent?alt=sse&key={api_key}"
            )
            full_prompt = f"{system_prompt}\n\n{prompt}" if system_prompt else prompt
            payload: Dict[str, Any] = {
                "contents": [{"parts": [{"text": full_prompt}]}],
                "generationConfig": {"temperature": 0.1},
            }
            req = urllib.request.Request(
                url,
                data=json.dumps(payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                for raw_line in resp:
                    line = raw_line.decode("utf-8", errors="ignore").strip()
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if not data_str or data_str == "[DONE]":
                        continue
                    try:
                        chunk_obj = json.loads(data_str)
                        um = chunk_obj.get("usageMetadata")
                        if isinstance(um, dict):
                            usage_p = int(um.get("promptTokenCount") or usage_p)
                            usage_c = int(um.get("candidatesTokenCount") or usage_c)
                            usage_t = int(um.get("totalTokenCount") or (usage_p + usage_c))
                            if usage_t > 0 or usage_p > 0 or usage_c > 0:
                                has_real_usage = True
                        candidates = chunk_obj.get("candidates") or []
                        if candidates:
                            parts = (candidates[0].get("content") or {}).get("parts") or []
                            for part in parts:
                                txt = part.get("text")
                                if txt:
                                    s_txt = str(txt)
                                    acc_chunks.append(s_txt)
                                    yield s_txt
                    except Exception:
                        continue
            return

        if provider == "anthropic":
            out = podcraft_ai.call_cloud_llm(
                prompt=prompt,
                llm_config=llm_config,
                system_prompt=system_prompt or None,
                timeout=int(timeout),
                temperature=0.1,
                feature=feature,
                response_format="text",
            )
            if out:
                yield out
            return

        default_base = (
            "https://api.deepseek.com/v1"
            if provider == "deepseek"
            else "https://api.openai.com/v1"
        )
        default_model = "deepseek-chat" if provider == "deepseek" else "gpt-4o-mini"
        base_url = str(llm_config.get("baseUrl") or default_base).rstrip("/")
        model = str(llm_config.get("model") or default_model).strip()
        resolved_model = model
        url = f"{base_url}/chat/completions"
        messages = []
        if system_prompt:
            messages.append({"role": "system", "content": system_prompt})
        messages.append({"role": "user", "content": prompt})
        payload = {
            "model": model,
            "messages": messages,
            "stream": True,
            "temperature": 0.1,
        }
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {api_key}",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            for raw_line in resp:
                line = raw_line.decode("utf-8", errors="ignore").strip()
                if not line.startswith("data:"):
                    continue
                data_str = line[5:].strip()
                if not data_str or data_str == "[DONE]":
                    break
                try:
                    chunk_obj = json.loads(data_str)
                    u = chunk_obj.get("usage")
                    if isinstance(u, dict):
                        usage_p = int(u.get("prompt_tokens") or usage_p)
                        usage_c = int(u.get("completion_tokens") or usage_c)
                        usage_t = int(u.get("total_tokens") or (usage_p + usage_c))
                        if usage_t > 0 or usage_p > 0 or usage_c > 0:
                            has_real_usage = True
                    choices = chunk_obj.get("choices") or []
                    if choices:
                        delta = choices[0].get("delta") or {}
                        content = delta.get("content")
                        if content:
                            s_txt = str(content)
                            acc_chunks.append(s_txt)
                            yield s_txt
                except Exception:
                    continue
    except Exception as exc:
        err_msg = str(exc)
        raise
    finally:
        out_str = "".join(acc_chunks)
        if err_msg or out_str:
            if not has_real_usage:
                usage_p = podcraft_ai.estimate_text_tokens(f"{system_prompt}\n{prompt}")
                usage_c = podcraft_ai.estimate_text_tokens(out_str)
                usage_t = usage_p + usage_c
            podcraft_ai.record_ai_usage(
                category="llm",
                feature=feature,
                provider=provider,
                model=resolved_model,
                prompt_tokens=usage_p,
                completion_tokens=usage_c,
                total_tokens=usage_t,
                latency_ms=int((time.monotonic() - t0) * 1000),
                status="error" if err_msg else "success",
                error_message=err_msg,
                estimated=not has_real_usage,
                points_spent=0,
                project_name=str(llm_config.get("projectName") or "").strip(),
            )


class LiveTranscriptCorrector:
    """
    Background streaming LLM corrector that refines fast local ASR utterances
    (fixing homophones, technical terms/hotwords, and punctuation) without blocking live display.
    """

    def __init__(
        self,
        llm_config: Dict[str, Any],
        topic: str,
        hotwords: List[str],
        enabled: bool,
        on_correction: Callable[[str, str, str, str], None],
        on_billing_downgrade: Optional[Callable[[str], None]] = None,
    ) -> None:
        self.llm_config = dict(llm_config or {})
        self.topic = str(topic or "").strip()
        self.hotwords = [str(w).strip() for w in (hotwords or []) if str(w).strip()]
        self._base_enabled = bool(enabled)
        self.has_key = _has_cloud_llm_backend(self.llm_config)
        self.enabled = bool(self._base_enabled and self.has_key)
        self.on_correction = on_correction
        self.on_billing_downgrade = on_billing_downgrade
        self._queue: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue()
        self._context_history: Deque[str] = collections.deque(maxlen=4)
        self._stopping = False
        self._thread_started = False
        self._thread = threading.Thread(
            target=self._worker_loop, name="LiveTranscriptCorrector", daemon=True
        )

    def start(self) -> None:
        if self.enabled and not self._thread_started and not self._stopping:
            self._thread_started = True
            self._thread.start()

    def update_llm_config(
        self,
        llm_config: Dict[str, Any],
        enable_stream_correction: Optional[bool] = None,
    ) -> bool:
        self.llm_config = dict(llm_config or {})
        if enable_stream_correction is not None:
            self._base_enabled = bool(enable_stream_correction)
        self.has_key = _has_cloud_llm_backend(self.llm_config)
        self.enabled = bool(self._base_enabled and self.has_key)
        if self.enabled and not self._thread_started and not self._stopping:
            self._thread_started = True
            self._thread.start()
        return self.enabled

    def enqueue(self, utt: Dict[str, Any]) -> None:
        if not self.enabled or self._stopping:
            return
        text = str(utt.get("text") or "").strip()
        if len(text) < 2:
            return
        self._queue.put(dict(utt))

    def signal_stop(self) -> None:
        self._stopping = True
        if self._thread_started:
            self._queue.put(None)

    def join_stop(self, timeout_sec: float = 2.5) -> None:
        if self._thread_started and self._thread.is_alive():
            self._thread.join(timeout=timeout_sec)

    def stop(self, timeout_sec: float = 4.0) -> None:
        self.signal_stop()
        self.join_stop(timeout_sec=timeout_sec)

    def _build_prompt(self, raw_text: str) -> Tuple[str, str]:
        system_prompt = (
            "你是实时语音识别流式纠错助手。任务：结合上下文和专有词库，修正语音识别文本中的同音错字、"
            "英文/专有名词拼写和断句标点。规则：1) 仅输出纠正后的纯文本，不要任何解释、引号或前缀；"
            "2) 严禁改变原意、严禁扩写或删减说话内容；3) 如果原句已准确，请原样输出。"
        )
        parts: List[str] = []
        if self.topic:
            parts.append(f"对话主题：{self.topic}")
        if self.hotwords:
            parts.append(f"参考专有名词/热词：{', '.join(self.hotwords[:30])}")
        if self._context_history:
            parts.append("前文上下文：\n" + "\n".join(self._context_history))
        parts.append(f"待纠正识别句：{raw_text}")
        return system_prompt, "\n\n".join(parts)

    def _clean_output(self, text: str) -> str:
        cleaned = text.strip()
        if len(cleaned) >= 2 and (
            (cleaned.startswith("“") and cleaned.endswith("”"))
            or (cleaned.startswith('"') and cleaned.endswith('"'))
        ):
            cleaned = cleaned[1:-1].strip()
        return cleaned

    def _correct_one(self, utt: Dict[str, Any]) -> None:
        uid = str(utt.get("id") or "")
        raw_text = str(utt.get("text") or "").strip()
        if not uid or not raw_text:
            return
        system_prompt, prompt = self._build_prompt(raw_text)
        acc = ""
        last_emit_ts = 0.0
        try:
            for chunk in stream_cloud_llm(
                prompt, self.llm_config, system_prompt=system_prompt, timeout=18.0, feature="live_correction"
            ):
                acc += chunk
                now = time.monotonic()
                if now - last_emit_ts >= 0.06:
                    preview = self._clean_output(acc)
                    if preview:
                        self.on_correction(uid, "streaming", preview, raw_text)
                        last_emit_ts = now

            final_text = self._clean_output(acc)
            # Sanity guard against empty output or hallucinated expansion
            if (
                not final_text
                or final_text == raw_text
                or len(final_text) > max(len(raw_text) * 2.2, len(raw_text) + 25)
                or len(final_text) < len(raw_text) * 0.35
            ):
                self._context_history.append(raw_text)
                self.on_correction(uid, "unchanged", raw_text, raw_text)
            else:
                self._context_history.append(final_text)
                self.on_correction(uid, "done", final_text, raw_text)
        except Exception as exc:
            err_msg = str(exc)
            if any(k in err_msg for k in ("BILLING_402", "AUTH_401", "ENTITLEMENT_403")):
                self.enabled = False
                if self.on_billing_downgrade is not None:
                    self.on_billing_downgrade(err_msg)
            self._context_history.append(raw_text)
            self.on_correction(uid, "unchanged", raw_text, raw_text)

    def _worker_loop(self) -> None:
        while True:
            item = self._queue.get()
            if item is None:
                break
            if self._stopping and self._queue.qsize() > 3:
                # Drain quickly on stop
                continue
            self._correct_one(item)


def _atomic_write_json(path: str, data: Dict[str, Any]) -> None:
    tmp_path = f"{path}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def _sanitize_track_filename_part(raw: str, fallback: str = "track") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|\s]+', "_", str(raw or "").strip())
    cleaned = re.sub(r"_+", "_", cleaned).strip("._-")
    if not cleaned:
        return fallback
    return cleaned[:24]


def _normalize_audio_format(raw: Any) -> str:
    val = str(raw or "").strip().lower()
    if val in ("m4a", "aac"):
        return "m4a"
    if val == "mp3":
        return "mp3"
    return "wav"


def _replace_ext(file_path: str, ext: str) -> str:
    root, _ = os.path.splitext(file_path)
    return f"{root}.{ext}"


def _build_track_audio_filename(
    order_idx: int,
    speaker_name: str,
    channel_label: str,
    channel_index: int,
    audio_format: str = "wav",
) -> str:
    ext = _normalize_audio_format(audio_format)
    spk_part = _sanitize_track_filename_part(speaker_name, f"发言人{channel_index + 1}")
    ch_part = _sanitize_track_filename_part(channel_label, f"Ch{channel_index + 1}")
    if spk_part == ch_part:
        return f"{order_idx + 1:02d}_{spk_part}.{ext}"
    return f"{order_idx + 1:02d}_{spk_part}_{ch_part}.{ext}"


def _build_track_wav_filename(
    order_idx: int,
    speaker_name: str,
    channel_label: str,
    channel_index: int,
) -> str:
    return _build_track_audio_filename(
        order_idx, speaker_name, channel_label, channel_index, audio_format="wav"
    )


class StreamingAudioWriter:
    """Real-time PCM16 audio writer supporting compressed M4A/MP3 via FFmpeg pipe or lossless WAV."""

    def __init__(
        self,
        file_path: str,
        sample_rate: int = LIVE_SAMPLE_RATE,
        audio_format: str = "wav",
        bitrate_kbps: Optional[int] = None,
    ) -> None:
        self.sample_rate = max(8000, int(sample_rate))
        self.requested_format = _normalize_audio_format(audio_format)
        self.actual_format = self.requested_format
        self.actual_path = _replace_ext(file_path, self.actual_format)
        self.bitrate_kbps: Optional[int] = (
            int(bitrate_kbps)
            if bitrate_kbps is not None
            else (48 if self.requested_format in ("m4a", "mp3") else None)
        )
        self._bytes_written = 0
        self._bytes_since_flush = 0
        self._wav_fp: Optional[Any] = None
        self._proc: Optional[subprocess.Popen[bytes]] = None
        self._broken_pipe = False

        parent = os.path.dirname(self.actual_path)
        if parent:
            os.makedirs(parent, exist_ok=True)

        if self.requested_format in ("m4a", "mp3"):
            br = f"{self.bitrate_kbps or 48}k"
            args: List[str] = [
                podcraft_ai.find_ffmpeg_bin(),
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-f",
                "s16le",
                "-ar",
                str(self.sample_rate),
                "-ac",
                "1",
                "-i",
                "pipe:0",
            ]
            if self.requested_format == "m4a":
                args.extend(
                    [
                        "-c:a",
                        "aac",
                        "-b:a",
                        br,
                        "-movflags",
                        "+frag_keyframe+empty_moov+default_base_moof",
                        "-f",
                        "mp4",
                        self.actual_path,
                    ]
                )
            else:
                args.extend(
                    [
                        "-c:a",
                        "libmp3lame",
                        "-b:a",
                        br,
                        "-f",
                        "mp3",
                        self.actual_path,
                    ]
                )
            try:
                self._proc = subprocess.Popen(
                    args,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                return
            except OSError:
                self._proc = None
                self.actual_format = "wav"
                self.actual_path = _replace_ext(file_path, "wav")
                self.bitrate_kbps = None

        fp = open(self.actual_path, "wb")
        # Write standard 44-byte 16-bit mono PCM WAV header; updated incrementally on flush
        byte_rate = self.sample_rate * 2
        header = struct.pack(
            "<4sI4s4sIHHIIHH4sI",
            b"RIFF",
            36,
            b"WAVE",
            b"fmt ",
            16,
            1,
            1,
            self.sample_rate,
            byte_rate,
            2,
            16,
            b"data",
            0,
        )
        fp.write(header)
        fp.flush()
        self._wav_fp = fp

    def _patch_wav_header_and_flush(self) -> None:
        if self._wav_fp is None:
            return
        try:
            data_size = min(0xFFFFFFFF - 36, max(0, int(self._bytes_written)))
            riff_size = 36 + data_size
            self._wav_fp.flush()
            self._wav_fp.seek(4)
            self._wav_fp.write(struct.pack("<I", riff_size))
            self._wav_fp.seek(40)
            self._wav_fp.write(struct.pack("<I", data_size))
            self._wav_fp.seek(0, os.SEEK_END)
            self._wav_fp.flush()
        except Exception:
            pass

    def write_pcm(self, pcm_bytes: bytes) -> None:
        if not pcm_bytes:
            return
        if self._wav_fp is not None:
            self._wav_fp.write(pcm_bytes)
            n = len(pcm_bytes)
            self._bytes_written += n
            self._bytes_since_flush += n
            if self._bytes_since_flush >= self.sample_rate * 2 * 2:
                self._patch_wav_header_and_flush()
                self._bytes_since_flush = 0
            return
        if self._proc is not None and self._proc.stdin is not None and not self._broken_pipe:
            try:
                self._proc.stdin.write(pcm_bytes)
                n = len(pcm_bytes)
                self._bytes_written += n
                self._bytes_since_flush += n
                if self._bytes_since_flush >= self.sample_rate * 2:
                    self._proc.stdin.flush()
                    self._bytes_since_flush = 0
            except (BrokenPipeError, OSError):
                self._broken_pipe = True
                try:
                    self._proc.stdin.close()
                except Exception:
                    pass

    def close_input(self) -> None:
        if self._wav_fp is not None:
            try:
                self._patch_wav_header_and_flush()
                self._wav_fp.close()
            except Exception:
                pass
            self._wav_fp = None
            return
        if self._proc is not None and self._proc.stdin is not None:
            try:
                if not self._broken_pipe and self._bytes_written == 0:
                    silence_samples = max(800, self.sample_rate // 10)
                    self._proc.stdin.write(b"\x00" * (silence_samples * 2))
                self._proc.stdin.flush()
            except Exception:
                pass
            try:
                self._proc.stdin.close()
            except Exception:
                pass

    def wait_closed(self, timeout_sec: float = 10.0) -> None:
        if self._proc is None:
            return
        try:
            self._proc.wait(timeout=max(0.1, float(timeout_sec)))
        except subprocess.TimeoutExpired:
            try:
                self._proc.kill()
                self._proc.wait(timeout=1.0)
            except Exception:
                pass
        finally:
            self._proc = None

    def close(self, timeout_sec: float = 10.0) -> None:
        self.close_input()
        self.wait_closed(timeout_sec=timeout_sec)


_PODCRAFT_TRACK_COLORS = ["#3b82f6", "#10b981", "#a855f7", "#f59e0b", "#ec4899", "#06b6d4"]
_PODCRAFT_MULTI_CHAR_FILLERS = [
    "怎么说呢",
    "怎么讲呢",
    "就是说",
    "其实吧",
    "然后呢",
    "所以说",
    "那个",
    "就是",
    "其实",
    "然后",
]
_PODCRAFT_PURE_FILLERS = {"呃", "啊", "嗯", "额", "唔", "诶", "嘶", "就是说", "怎么说呢"}


def _sanitize_project_base_name(title: str) -> str:
    cleaned = re.sub(r'[/\\?%*:|"<>]', "_", (title or "").strip()).rstrip(".").strip()
    return cleaned or "未命名播客工程"


def _format_srt_ms(ms: int) -> str:
    safe_ms = max(0, int(round(ms)))
    hrs = safe_ms // 3_600_000
    mins = (safe_ms % 3_600_000) // 60_000
    secs = (safe_ms % 60_000) // 1000
    rem = safe_ms % 1000
    return f"{hrs:02d}:{mins:02d}:{secs:02d},{rem:03d}"


def _compute_subtitle_content_hash(raw_text: str) -> str:
    """Deterministic UTF-8 FNV-1a 32-bit hash matching TypeScript computeSubtitleContentHash."""
    normalized = (
        (raw_text or "")
        .lstrip("\ufeff")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .strip()
    )
    data = normalized.encode("utf-8")
    h = 0x811C9DC5
    for b in data:
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return f"fnv1a_{h:08x}_{len(data)}"


def _atomic_write_text(path: str, content: str) -> None:
    tmp_path = f"{path}.tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        fh.write(content)
    os.replace(tmp_path, path)


def _compute_rel_path(base_dir: str, target_path: Optional[str]) -> Optional[str]:
    if not base_dir or not target_path:
        return None
    try:
        rel = os.path.relpath(target_path, base_dir)
    except ValueError:
        return None
    if rel.startswith(".."):
        return None
    return rel.replace("\\", "/")


def _build_srt_from_live_utterances(
    utterances: List[Dict[str, Any]],
    speakers: List[Dict[str, Any]],
    track_files: Optional[List[Dict[str, Any]]] = None,
    track_mappings: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[str, int]:
    spk_name_by_id = {
        str(s.get("id") or ""): str(s.get("name") or "")
        for s in (speakers or [])
        if s.get("id")
    }
    spk_name_by_ch: Dict[int, str] = {}
    for tf in track_files or []:
        if tf.get("speakerName") and tf.get("channelIndex") is not None:
            spk_name_by_ch[int(tf["channelIndex"])] = str(tf["speakerName"])
    for tm in track_mappings or []:
        if tm.get("speakerName") and tm.get("channelIndex") is not None:
            ch_i = int(tm["channelIndex"])
            if ch_i not in spk_name_by_ch:
                spk_name_by_ch[ch_i] = str(tm["speakerName"])

    ordered = sorted(
        [u for u in (utterances or []) if str(u.get("text") or "").strip()],
        key=lambda u: (int(u.get("startMs") or 0), int(u.get("endMs") or 0)),
    )
    if not ordered:
        return "", 0

    cues: List[str] = []
    for idx, u in enumerate(ordered, start=1):
        start_ms = max(0, int(round(u.get("startMs") or 0)))
        end_ms = max(start_ms + 120, int(round(u.get("endMs") or start_ms + 120)))
        spk_id = str(u.get("speakerId") or "")
        ch_idx = u.get("trackChannelIndex")
        spk_name = spk_name_by_id.get(spk_id)
        if not spk_name and ch_idx is not None:
            try:
                spk_name = spk_name_by_ch.get(int(ch_idx))
            except (TypeError, ValueError):
                spk_name = None
        spk_name = (spk_name or "发言人").strip()
        clean_text = re.sub(r"\r?\n+", " ", str(u.get("text") or "")).strip()
        cues.append(
            f"{idx}\n{_format_srt_ms(start_ms)} --> {_format_srt_ms(end_ms)}\n[{spk_name}]: {clean_text}"
        )

    return "\n\n".join(cues) + "\n", len(cues)


def _tokenize_live_text_with_timings(text: str, start_ms: int, end_ms: int) -> List[Dict[str, Any]]:
    raw = text or ""
    if not raw.strip():
        return []
    pieces: List[str] = []
    i = 0
    n = len(raw)
    punct_set = set("，。？！、；：,.?!;:…~～—）」』”’)]")
    while i < n:
        ch = raw[i]
        if ch.isspace():
            i += 1
            continue
        matched_filler = ""
        for f in _PODCRAFT_MULTI_CHAR_FILLERS:
            if raw.startswith(f, i):
                matched_filler = f
                break
        if matched_filler:
            pieces.append(matched_filler)
            i += len(matched_filler)
            continue
        if re.match(r"[A-Za-z0-9_]", ch):
            j = i + 1
            while j < n and re.match(r"[A-Za-z0-9_.-]", raw[j]):
                j += 1
            pieces.append(raw[i:j])
            i = j
            continue
        if ch in punct_set and pieces:
            pieces[-1] += ch
            i += 1
            continue
        pieces.append(ch)
        i += 1

    if not pieces:
        return []
    safe_start = max(0, int(start_ms))
    safe_end = max(safe_start + len(pieces) * 60, int(end_ms))
    total_dur = safe_end - safe_start
    total_weight = sum(max(1, len(p)) for p in pieces) or 1
    cursor = safe_start
    out: List[Dict[str, Any]] = []
    for idx, p in enumerate(pieces):
        w = max(1, len(p))
        slice_ms = max(60, int(round((w / total_weight) * total_dur)))
        t_start = cursor
        t_end = max(t_start + 60, safe_end) if idx == len(pieces) - 1 else t_start + slice_ms
        cursor = t_end
        out.append({"text": p, "startMs": t_start, "endMs": t_end, "type": "word"})
    return out


def _build_podcraft_project_envelope(
    *,
    title: str,
    output_dir: str,
    project_file_path: str,
    srt_path: str,
    srt_hash: str,
    wav_path: Optional[str],
    track_files: Optional[List[Dict[str, Any]]],
    track_wav_paths: Optional[Dict[int, str]],
    track_mappings: Optional[List[Dict[str, Any]]],
    speakers: List[Dict[str, Any]],
    utterances: List[Dict[str, Any]],
    edit_suggestions: List[Dict[str, Any]],
    golden_quotes: List[Dict[str, Any]],
    final_summary: Optional[Dict[str, Any]],
    duration_ms: int,
) -> Dict[str, Any]:
    saved_at = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    spk_by_id = {str(s.get("id") or ""): s for s in (speakers or []) if s.get("id")}

    tracks: List[Dict[str, Any]] = []
    track_by_spk_id: Dict[str, Dict[str, Any]] = {}
    track_by_ch: Dict[int, Dict[str, Any]] = {}

    if track_files:
        sorted_tf = sorted(track_files, key=lambda x: int(x.get("channelIndex") or 0))
        for idx, tf in enumerate(sorted_tf):
            ch_idx = int(tf.get("channelIndex") or idx)
            spk_id = str(tf.get("speakerId") or f"trk_{ch_idx + 1}")
            sp = spk_by_id.get(spk_id)
            role = "host" if (sp or {}).get("role") == "self" else "guest"
            name = (
                (sp or {}).get("name")
                or tf.get("speakerName")
                or tf.get("channelLabel")
                or f"音轨 {ch_idx + 1}"
            )
            fpath = str(tf.get("filePath") or "")
            tr_obj = {
                "id": spk_id,
                "name": str(name),
                "role": role,
                "roleLabel": "主持人 Host" if role == "host" else "飞行嘉宾 Guest",
                "color": _PODCRAFT_TRACK_COLORS[idx % len(_PODCRAFT_TRACK_COLORS)],
                "sourceFileName": os.path.basename(fpath) if fpath else None,
                "sourceFilePath": fpath or None,
                "filePath": fpath or None,
                "relativeFilePath": _compute_rel_path(output_dir, fpath),
                "durationMs": max(1000, int(duration_ms or 0)),
                "rawLufs": -18,
                "autoGainDb": 0,
                "syncOffsetMs": 0,
                "roomToneStartMs": 0,
                "roomToneEndMs": 500,
                "peaks": [],
                "solo": False,
                "muted": False,
                "isRef": False,
            }
            tracks.append(tr_obj)
            track_by_spk_id[spk_id] = tr_obj
            track_by_ch[ch_idx] = tr_obj
    elif track_wav_paths:
        for idx, ch_idx in enumerate(sorted(track_wav_paths.keys())):
            fpath = track_wav_paths[ch_idx]
            if not fpath:
                continue
            mapping = next(
                (m for m in (track_mappings or []) if int(m.get("channelIndex", -1)) == ch_idx),
                None,
            )
            spk_id = str((mapping or {}).get("speakerId") or f"trk_{ch_idx + 1}")
            sp = spk_by_id.get(spk_id)
            role = "host" if ((sp or {}).get("role") or (mapping or {}).get("role")) == "self" else "guest"
            name = (
                (sp or {}).get("name")
                or (mapping or {}).get("speakerName")
                or (mapping or {}).get("channelLabel")
                or f"音轨 {ch_idx + 1}"
            )
            tr_obj = {
                "id": spk_id,
                "name": str(name),
                "role": role,
                "roleLabel": "主持人 Host" if role == "host" else "飞行嘉宾 Guest",
                "color": _PODCRAFT_TRACK_COLORS[idx % len(_PODCRAFT_TRACK_COLORS)],
                "sourceFileName": os.path.basename(fpath),
                "sourceFilePath": fpath,
                "filePath": fpath,
                "relativeFilePath": _compute_rel_path(output_dir, fpath),
                "durationMs": max(1000, int(duration_ms or 0)),
                "rawLufs": -18,
                "autoGainDb": 0,
                "syncOffsetMs": 0,
                "roomToneStartMs": 0,
                "roomToneEndMs": 500,
                "peaks": [],
                "solo": False,
                "muted": False,
                "isRef": False,
            }
            tracks.append(tr_obj)
            track_by_spk_id[spk_id] = tr_obj
            track_by_ch[ch_idx] = tr_obj
    elif wav_path:
        primary_sp = speakers[0] if speakers else None
        spk_id = str((primary_sp or {}).get("id") or "trk_1")
        role = "host" if (primary_sp or {}).get("role") == "self" else "guest"
        tr_obj = {
            "id": spk_id,
            "name": str((primary_sp or {}).get("name") or title or "主音轨"),
            "role": role,
            "roleLabel": "主持人 Host" if role == "host" else "飞行嘉宾 Guest",
            "color": _PODCRAFT_TRACK_COLORS[0],
            "sourceFileName": os.path.basename(wav_path),
            "sourceFilePath": wav_path,
            "filePath": wav_path,
            "relativeFilePath": _compute_rel_path(output_dir, wav_path),
            "durationMs": max(1000, int(duration_ms or 0)),
            "rawLufs": -18,
            "autoGainDb": 0,
            "syncOffsetMs": 0,
            "roomToneStartMs": 0,
            "roomToneEndMs": 500,
            "peaks": [],
            "solo": False,
            "muted": False,
            "isRef": False,
        }
        tracks.append(tr_obj)
        track_by_spk_id[spk_id] = tr_obj

    fallback_track = tracks[0] if tracks else None

    filler_spans_by_utt: Dict[str, List[Tuple[int, int]]] = {}
    retake_by_rep_utt: Dict[str, Dict[str, Any]] = {}
    for sug in edit_suggestions or []:
        if sug.get("status") == "dismissed":
            continue
        kind = sug.get("kind")
        if kind == "retake" and sug.get("replacementUtteranceId"):
            retake_by_rep_utt[str(sug["replacementUtteranceId"])] = sug
        elif kind in ("filler", "stutter"):
            for sp_item in sug.get("spans") or []:
                uid = str(sp_item.get("utteranceId") or "")
                if uid:
                    filler_spans_by_utt.setdefault(uid, []).append(
                        (int(sp_item.get("startMs") or 0), int(sp_item.get("endMs") or 0))
                    )

    ordered_utts = sorted(
        list(utterances or []),
        key=lambda u: (int(u.get("startMs") or 0), int(u.get("endMs") or 0)),
    )
    blocks: List[Dict[str, Any]] = []
    token_seq = 1
    global_cursor_ms = 0

    for u_idx, utt in enumerate(ordered_utts):
        utt_text = str(utt.get("text") or "").strip()
        if not utt_text:
            continue
        ch_idx = utt.get("trackChannelIndex")
        tr = None
        if ch_idx is not None:
            try:
                tr = track_by_ch.get(int(ch_idx))
            except (TypeError, ValueError):
                tr = None
        if tr is None:
            tr = track_by_spk_id.get(str(utt.get("speakerId") or "")) or fallback_track

        track_id = (tr or {}).get("id") or str(utt.get("speakerId") or "trk_1")
        spk_name = (
            (tr or {}).get("name")
            or (spk_by_id.get(str(utt.get("speakerId") or "")) or {}).get("name")
            or "发言人"
        )

        raw_words = utt.get("words") or []
        use_raw = False
        if raw_words:
            joined = "".join(str(w.get("text") or "").strip() for w in raw_words)
            clean_txt = re.sub(r"\s+", "", utt_text)
            if joined and abs(len(joined) - len(clean_txt)) <= max(3, int(len(clean_txt) * 0.25)):
                use_raw = True
        words = (
            raw_words
            if use_raw
            else _tokenize_live_text_with_timings(
                utt_text, int(utt.get("startMs") or 0), int(utt.get("endMs") or 0)
            )
        )
        if not words:
            continue

        tokens: List[Dict[str, Any]] = []
        first_start_ms = max(global_cursor_ms, int(words[0].get("startMs") or 0))
        if first_start_ms - global_cursor_ms >= 450:
            sil_dur = round((first_start_ms - global_cursor_ms) / 1000.0, 3)
            tokens.append(
                {
                    "id": f"tok_{token_seq}",
                    "type": "silence",
                    "text": "",
                    "sourceStartMs": global_cursor_ms,
                    "sourceEndMs": first_start_ms,
                    "durationSec": sil_dur,
                    "origDurationSec": sil_dur,
                }
            )
            token_seq += 1
            global_cursor_ms = first_start_ms

        word_cursor_ms = global_cursor_ms
        filler_ranges = filler_spans_by_utt.get(str(utt.get("id") or ""), [])
        for w in words:
            w_text = str(w.get("text") or "")
            if not w_text:
                continue
            w_start = max(word_cursor_ms, int(w.get("startMs") or word_cursor_ms))
            w_end = max(w_start + 45, int(w.get("endMs") or w_start + 45))
            if w_start - word_cursor_ms >= 450:
                gap_dur = round((w_start - word_cursor_ms) / 1000.0, 3)
                tokens.append(
                    {
                        "id": f"tok_{token_seq}",
                        "type": "silence",
                        "text": "",
                        "sourceStartMs": word_cursor_ms,
                        "sourceEndMs": w_start,
                        "durationSec": gap_dur,
                        "origDurationSec": gap_dur,
                    }
                )
                token_seq += 1
            dur_sec = max(0.04, round((w_end - w_start) / 1000.0, 3))
            mid_ms = (w_start + w_end) / 2.0
            matched_filler = any(s - 25 <= mid_ms <= e + 25 for s, e in filler_ranges)
            plain_word = re.sub(r"[，。？！、；：,.?!\s]+$", "", w_text)
            is_filler = matched_filler or (plain_word in _PODCRAFT_PURE_FILLERS)
            tok_obj: Dict[str, Any] = {
                "id": f"tok_{token_seq}",
                "type": "laughter" if w.get("type") == "laughter" else "word",
                "text": w_text,
                "origAsrText": w_text,
                "sourceStartMs": w_start,
                "sourceEndMs": w_end,
                "durationSec": dur_sec,
                "origDurationSec": dur_sec,
            }
            if is_filler:
                tok_obj["fillerTag"] = "pure"
            tokens.append(tok_obj)
            token_seq += 1
            word_cursor_ms = max(word_cursor_ms, w_end)

        global_cursor_ms = max(global_cursor_ms, word_cursor_ms)
        chapter_title = (
            f"{spk_name}: {utt_text[:18]}{'…' if len(utt_text) > 18 else ''}"
            if utt_text
            else f"{spk_name} 发言 #{u_idx + 1}"
        )
        blk_obj: Dict[str, Any] = {
            "blockId": f"blk_{len(blocks) + 1}",
            "speakerId": track_id,
            "chapterTitle": chapter_title,
            "tokens": tokens,
        }
        retake_sug = retake_by_rep_utt.get(str(utt.get("id") or ""))
        if retake_sug:
            bad_start = int(retake_sug.get("startMs") or 0)
            bad_end = int(retake_sug.get("endMs") or bad_start + 200)
            utt_start = int(utt.get("startMs") or 0)
            utt_end = int(utt.get("endMs") or utt_start + 200)
            blk_obj["retakeAttempts"] = [
                {
                    "id": f"{retake_sug.get('id')}_bad",
                    "label": f"误说建议（待剪 · {retake_sug.get('triggerWord') or '重说'}）",
                    "text": retake_sug.get("cutPreview") or "口误片段",
                    "durationSec": max(0.2, round((bad_end - bad_start) / 1000.0, 2)),
                    "sourceStartMs": bad_start,
                    "sourceEndMs": bad_end,
                },
                {
                    "id": f"{retake_sug.get('id')}_good",
                    "label": "重说保留版",
                    "text": retake_sug.get("replacementPreview") or utt_text,
                    "durationSec": max(0.2, round((utt_end - utt_start) / 1000.0, 2)),
                    "sourceStartMs": utt_start,
                    "sourceEndMs": utt_end,
                },
            ]
            blk_obj["selectedRetakeIndex"] = 1
        blocks.append(blk_obj)

    highlights: List[Dict[str, Any]] = []
    for idx, gq in enumerate(golden_quotes or []):
        if gq.get("pendingBind"):
            continue
        g_text = str(gq.get("text") or "").strip()
        g_start = int(gq.get("startMs") or 0)
        g_end = int(gq.get("endMs") or 0)
        if not g_text or g_end <= g_start:
            continue
        g_ch = gq.get("trackChannelIndex")
        tr = track_by_ch.get(int(g_ch)) if isinstance(g_ch, int) else None
        if tr is None:
            tr = track_by_spk_id.get(str(gq.get("speakerId") or "")) or fallback_track
        note = str(gq.get("note") or "").strip()
        highlights.append(
            {
                "id": str(gq.get("id") or f"hl_live_{idx + 1}"),
                "speakerId": (tr or {}).get("id") or str(gq.get("speakerId") or "trk_1"),
                "speakerName": (tr or {}).get("name") or str(gq.get("speakerName") or "发言人"),
                "text": f"{g_text}（备注：{note}）" if note else g_text,
                "sourceStartMs": g_start,
                "sourceEndMs": g_end,
                "durationSec": max(0.5, round((g_end - g_start) / 1000.0, 2)),
                "selectionSource": "manual_pick",
            }
        )

    project_obj: Dict[str, Any] = {
        "projectTitle": (title or "").strip() or "实时录制工程",
        "projectFilePath": project_file_path,
        "lastSavedAt": saved_at,
        "savedPlayheadSec": 0,
        "recordingMode": "same_room_sync",
        "workspaceLayout": "multitrack",
        "subtitleFilePath": srt_path,
        "subtitleRelativePath": _compute_rel_path(output_dir, srt_path),
        "subtitleContentHash": srt_hash,
        "subtitleSyncedAt": saved_at,
        "mergedAudioPath": wav_path,
        "mergedAudioRelativePath": _compute_rel_path(output_dir, wav_path),
        "coldOpenEnabled": len(highlights) > 0,
        "aiEpisodeSummary": (final_summary or {}).get("overview") or None,
        "tracks": tracks,
        "blocks": blocks,
        "highlights": highlights,
        "trackMuteRanges": [],
        "glossary": [],
        "emotionCurve": [],
    }

    return {
        "format": "podcraft-project",
        "version": "2.2",
        "savedAt": saved_at,
        "project": project_obj,
    }


def run_live_session() -> None:
    """Main entry point for `python -u podcraft_ai.py live`."""
    podcraft_ai.load_dotenv_local()
    emit_lock = threading.Lock()

    def emit(event: Dict[str, Any]) -> None:
        line = json.dumps(event, ensure_ascii=False)
        with emit_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    first_line = sys.stdin.readline()
    if not first_line:
        emit({"type": "error", "message": "未收到 start 初始化指令", "fatal": True})
        return
    try:
        start_cmd = json.loads(first_line)
    except Exception as exc:
        emit({"type": "error", "message": f"start JSON 解析失败: {exc}", "fatal": True})
        return

    if start_cmd.get("type") != "start":
        emit({"type": "error", "message": "首行指令必须为 start", "fatal": True})
        return

    session_id = str(start_cmd.get("sessionId") or uuid.uuid4().hex[:12])
    output_dir = str(start_cmd.get("outputDir") or "").strip()
    if not output_dir:
        output_dir = os.path.join(
            os.path.expanduser("~"),
            "TapWave Recordings",
            time.strftime("%Y%m%d-%H%M%S"),
        )
    os.makedirs(output_dir, exist_ok=True)
    requested_audio_format = _normalize_audio_format(start_cmd.get("audioFormat") or "wav")
    raw_wav_path = os.path.join(output_dir, f"recording.{requested_audio_format}")
    session_json_path = os.path.join(output_dir, "session.json")

    scenario = str(start_cmd.get("scenario") or "interview")
    title = str(start_cmd.get("title") or "未命名录制")
    prep = start_cmd.get("prep") or {}
    speakers = start_cmd.get("speakers") or []
    first_speaker_id = start_cmd.get("firstSpeakerId")
    asr_config = dict(start_cmd.get("asrConfig") or {})
    hotwords = start_cmd.get("hotwords") or []
    auth_token = str(start_cmd.get("authToken") or asr_config.get("authToken") or "").strip()
    explicit_forbid_byok = ("allowByok" in start_cmd and not bool(start_cmd.get("allowByok"))) or (
        "allowByok" in asr_config and not bool(asr_config.get("allowByok"))
    )
    allow_byok = not explicit_forbid_byok
    budget_points_cap = max(0, int(start_cmd.get("budgetPointsCap") or 3000))
    llm_cfg = podcraft_ai.resolve_effective_llm_config(
        {"llmConfig": start_cmd.get("llmConfig") or {}, "asrConfig": asr_config}
    )
    if auth_token and not llm_cfg.get("authToken"):
        llm_cfg["authToken"] = auth_token
    llm_cfg["allowByok"] = allow_byok
    if title and not llm_cfg.get("projectName"):
        llm_cfg["projectName"] = title
    correction_llm_cfg = podcraft_ai.resolve_effective_llm_config(
        {
            "llmConfig": start_cmd.get("correctionLlmConfig")
            or start_cmd.get("llmConfig")
            or {},
            "asrConfig": asr_config,
        }
    )
    if auth_token and not correction_llm_cfg.get("authToken"):
        correction_llm_cfg["authToken"] = auth_token
    correction_llm_cfg["allowByok"] = allow_byok
    if title and not correction_llm_cfg.get("projectName"):
        correction_llm_cfg["projectName"] = title
    enable_stream_correction = bool(start_cmd.get("enableStreamCorrection", True))
    speaker_analysis_mode = str(
        start_cmd.get("speakerAnalysisMode")
        or prep.get("speakerAnalysisMode")
        or "hybrid"
    ).strip()
    if speaker_analysis_mode not in VALID_SPEAKER_ANALYSIS_MODES:
        speaker_analysis_mode = "hybrid"

    audio_writer = StreamingAudioWriter(
        raw_wav_path,
        sample_rate=LIVE_SAMPLE_RATE,
        audio_format=requested_audio_format,
    )
    wav_path = audio_writer.actual_path
    actual_audio_format = audio_writer.actual_format
    wav_lock = threading.Lock()

    track_mappings_cmd = start_cmd.get("trackMappings") or []
    native_track_recording = bool(start_cmd.get("nativeTrackRecording", False))
    track_tracker = TrackEnergyTracker(track_mappings_cmd, sample_rate=LIVE_SAMPLE_RATE)
    tracks_dir = os.path.join(output_dir, "tracks")
    track_audio_writers: Dict[int, StreamingAudioWriter] = {}
    track_wav_paths: Dict[int, str] = {}
    track_files: Dict[int, Dict[str, Any]] = {}

    def _open_sidecar_track_audio(ch_idx: int, order_idx: int, mapping_info: Dict[str, Any], prefill_ms: int = 0) -> None:
        if ch_idx in track_audio_writers:
            return
        os.makedirs(tracks_dir, exist_ok=True)
        spk_name = str(mapping_info.get("speakerName") or "").strip() or str(mapping_info.get("label") or f"发言人 {ch_idx + 1}")
        ch_label = str(mapping_info.get("label") or f"Ch {ch_idx + 1}")
        fname = _build_track_audio_filename(order_idx, spk_name, ch_label, ch_idx, audio_format=actual_audio_format)
        t_path = os.path.join(tracks_dir, fname)
        tw = StreamingAudioWriter(
            t_path,
            sample_rate=LIVE_SAMPLE_RATE,
            audio_format=actual_audio_format,
        )
        if prefill_ms > 0:
            zero_samples = int((prefill_ms / 1000.0) * LIVE_SAMPLE_RATE)
            if zero_samples > 0:
                tw.write_pcm(b"\x00" * (zero_samples * 2))
        track_audio_writers[ch_idx] = tw
        track_wav_paths[ch_idx] = tw.actual_path
        t_info: Dict[str, Any] = {
            "channelIndex": ch_idx,
            "channelLabel": ch_label,
            "speakerId": str(mapping_info.get("speakerId") or f"spk_track_{ch_idx + 1}"),
            "speakerName": spk_name,
            "fileName": os.path.basename(tw.actual_path),
            "filePath": tw.actual_path,
            "sampleRate": LIVE_SAMPLE_RATE,
            "bitDepth": 16,
            "channels": 1,
            "format": tw.actual_format,
            "recorder": "sidecar",
            "status": "recording",
        }
        if tw.bitrate_kbps is not None:
            t_info["bitrateKbps"] = tw.bitrate_kbps
        track_files[ch_idx] = t_info

    def _apply_registered_track_files(items: List[Dict[str, Any]]) -> None:
        for item in items or []:
            if not isinstance(item, dict):
                continue
            try:
                ch_idx = int(item.get("channelIndex"))
            except (TypeError, ValueError):
                continue
            fpath = str(item.get("filePath") or "").strip()
            if not fpath:
                continue
            fname = str(item.get("fileName") or os.path.basename(fpath))
            track_wav_paths[ch_idx] = fpath
            fmt_val = _normalize_audio_format(item.get("format") or os.path.splitext(fpath)[1].lstrip("."))
            t_info: Dict[str, Any] = {
                "channelIndex": ch_idx,
                "channelLabel": str(item.get("channelLabel") or f"Ch {ch_idx + 1}"),
                "speakerId": str(item.get("speakerId") or f"spk_track_{ch_idx + 1}"),
                "speakerName": str(item.get("speakerName") or f"发言人 {ch_idx + 1}"),
                "fileName": fname,
                "filePath": fpath,
                "sampleRate": int(item.get("sampleRate") or LIVE_SAMPLE_RATE),
                "bitDepth": int(item.get("bitDepth") or 16),
                "channels": int(item.get("channels") or 1),
                "format": fmt_val,
                "recorder": str(item.get("recorder") or "native"),
                "status": str(item.get("status") or "recording"),
            }
            if item.get("bitrateKbps") is not None:
                t_info["bitrateKbps"] = int(item["bitrateKbps"])
            track_files[ch_idx] = t_info

    if track_tracker.enabled:
        if native_track_recording:
            _apply_registered_track_files(start_cmd.get("trackFiles") or [])
        else:
            for order_i, ch_idx in enumerate(track_tracker.active_channels()):
                m_info = track_tracker.mappings.get(ch_idx, {})
                _open_sidecar_track_audio(ch_idx, order_i, m_info)

    state_lock = threading.Lock()
    utterances: List[Dict[str, Any]] = []
    edit_suggestions: List[Dict[str, Any]] = []
    golden_quotes: List[Dict[str, Any]] = []
    latest_insight: Optional[Dict[str, Any]] = None
    final_summary: Optional[Dict[str, Any]] = None
    project_file_path: Optional[str] = None
    srt_path: Optional[str] = None
    utt_counter = 0

    is_multitrack_mode = track_tracker.enabled
    ghost_filter = MultitrackGhostFilter()
    initial_pinned_speaker_id = (
        None
        if is_multitrack_mode
        else (
            str(start_cmd.get("pinnedSpeakerId") or "").strip()
            or (str(first_speaker_id or "").strip() if (scenario == "chat" and prep.get("pinFirstSpeaker")) else "")
            or None
        )
    )

    raw_init_max = start_cmd.get("maxSpeakers")
    try:
        initial_max_speakers: Optional[int] = int(raw_init_max) if raw_init_max is not None else None
    except (TypeError, ValueError):
        initial_max_speakers = None
    if initial_max_speakers is not None and initial_max_speakers <= 0:
        initial_max_speakers = None
    if initial_max_speakers is None and scenario == "chat" and prep.get("chatParticipantMode") == "fixed":
        try:
            sc_cnt = int(prep.get("speakerCount") or 0)
            if sc_cnt > 0:
                initial_max_speakers = max(1, min(20, sc_cnt))
        except (TypeError, ValueError):
            pass

    resolver = SpeakerResolver(
        speakers=speakers,
        first_speaker_id=first_speaker_id,
        auto_discover=(scenario == "chat" and not is_multitrack_mode and initial_max_speakers is None),
        scenario=scenario,
        prep=prep,
        analysis_mode=speaker_analysis_mode,
        pinned_speaker_id=initial_pinned_speaker_id,
    )
    if initial_max_speakers is not None:
        resolver.set_max_speakers(initial_max_speakers)

    def _build_session_doc() -> Dict[str, Any]:
        with state_lock:
            ordered_track_files = [track_files[k] for k in sorted(track_files.keys())] if track_files else None
            return {
                "sessionId": session_id,
                "scenario": scenario,
                "title": title,
                "prep": prep,
                "captureMode": "multitrack" if is_multitrack_mode else "mono",
                "trackMappings": track_mappings_cmd if is_multitrack_mode else None,
                "speakers": resolver.speakers,
                "utterances": list(utterances),
                "editSuggestions": list(edit_suggestions),
                "goldenQuotes": list(golden_quotes),
                "latestInsight": latest_insight,
                "finalSummary": final_summary,
                "durationMs": resolver.ring.total_ms,
                "audioFormat": actual_audio_format,
                "wavPath": wav_path,
                "trackWavPaths": {str(k): v for k, v in track_wav_paths.items()} if track_wav_paths else None,
                "trackFiles": ordered_track_files,
                "projectFilePath": project_file_path,
                "srtPath": srt_path,
                "updatedAt": int(time.time() * 1000),
            }

    def _on_asr_status(asr_status: str, msg: Optional[str]) -> None:
        ev: Dict[str, Any] = {"type": "status", "asr": asr_status}
        if msg:
            ev["message"] = msg
        emit(ev)

    def _on_llm_status(llm_status: str, msg: Optional[str]) -> None:
        ev: Dict[str, Any] = {"type": "status", "llm": llm_status}
        if msg:
            ev["message"] = msg
        emit(ev)

    def _on_insight(insight_obj: Dict[str, Any]) -> None:
        nonlocal latest_insight
        with state_lock:
            latest_insight = insight_obj
        emit({"type": "insight", **insight_obj})
        _mark_autosave_dirty()

    billing_downgraded = False

    def _on_billing_downgrade(reason: str) -> None:
        nonlocal billing_downgraded
        if billing_downgraded:
            return
        billing_downgraded = True
        corrector.enabled = False
        copilot.enabled = False
        emit({"type": "billing_downgrade", "message": reason, "budgetPointsCap": budget_points_cap})

    copilot = LiveCopilot(
        scenario=scenario,
        prep=prep,
        speakers=resolver.speakers,
        llm_config=llm_cfg,
        on_status=_on_llm_status,
        on_insight=_on_insight,
        on_request=lambda uid: emit({"type": "insight_request", "upToUtteranceId": uid}),
        on_billing_downgrade=_on_billing_downgrade,
    )

    def _on_speaker_analysis_result(res: Dict[str, Any], trigger_kind: str) -> None:
        applied = resolver.apply_content_analysis(res)
        for nsp in applied.get("newSpeakers") or []:
            copilot.add_speaker(nsp)
        reassigned = applied.get("reassignments") or []
        if reassigned:
            re_map = {r["utteranceId"]: r for r in reassigned}
            with state_lock:
                for u in utterances:
                    hit = re_map.get(u.get("id"))
                    if hit and u.get("speakerSource") not in ("manual", "track"):
                        u["speakerId"] = hit["speakerId"]
                        u["speakerSource"] = hit["speakerSource"]
                        u["contentConfidence"] = hit["contentConfidence"]
                        if hit.get("reason"):
                            u["speakerReason"] = hit["reason"]
            for r in reassigned:
                copilot.update_utterance_speaker(r["utteranceId"], r["speakerId"])

        has_changes = bool(
            reassigned
            or applied.get("speakerProfiles")
            or applied.get("duplicateHints")
            or applied.get("newSpeakers")
        )
        if trigger_kind == "manual" or has_changes:
            emit(
                {
                    "type": "speaker_analysis",
                    "mode": trigger_kind,
                    **applied,
                }
            )

    is_single_speaker_session = (scenario == "diary") or (
        scenario == "listen" and not prep.get("captureAudience", True)
    )

    content_analyzer = LiveSpeakerContentAnalyzer(
        scenario=scenario,
        prep=prep,
        speakers=resolver.speakers,
        llm_config=llm_cfg,
        mode=speaker_analysis_mode,
        on_result=_on_speaker_analysis_result,
        allow_new_speakers=(scenario == "chat" and not is_multitrack_mode and initial_max_speakers is None),
        pinned_speaker_id=initial_pinned_speaker_id,
        max_speakers=initial_max_speakers,
    )

    def _on_correction(uid: str, status: str, corrected_text: str, raw_text: str) -> None:
        if status == "done":
            with state_lock:
                for u in utterances:
                    if u.get("id") == uid:
                        u["rawText"] = raw_text
                        u["text"] = corrected_text
                        break
            copilot.update_utterance_text(uid, corrected_text)
            content_analyzer.update_utterance_text(uid, corrected_text)
        emit(
            {
                "type": "utterance_correction",
                "utteranceId": uid,
                "status": status,
                "correctedText": corrected_text,
                "rawText": raw_text,
            }
        )

    corrector = LiveTranscriptCorrector(
        llm_config=correction_llm_cfg,
        topic=str(prep.get("topic") or title),
        hotwords=hotwords,
        enabled=enable_stream_correction,
        on_correction=_on_correction,
        on_billing_downgrade=_on_billing_downgrade,
    )

    def _on_partial(p: Dict[str, Any]) -> None:
        spk_id = None
        ch_idx = p.get("channelIndex")
        if ch_idx is not None and track_tracker.enabled and str(p.get("text") or "").strip():
            has_speech, _ = track_tracker.has_channel_speech_activity(
                int(ch_idx),
                int(p.get("startMs") or 0),
                int(p.get("endMs") or 0),
            )
            if not has_speech:
                return
        if ch_idx is not None and track_tracker.enabled:
            ch_hit = track_tracker.resolve_channel_speaker(int(ch_idx))
            if ch_hit:
                spk_id = ch_hit[0]
        if not spk_id and track_tracker.enabled:
            resolved = track_tracker.resolve_speaker(
                max(0, int(p.get("endMs") or 0) - 600),
                int(p.get("endMs") or 0),
            )
            if resolved:
                spk_id = resolved[0]
        if not spk_id and not track_tracker.enabled and resolver.pinned_speaker_id:
            spk_id = resolver.pinned_speaker_id
        if not spk_id:
            spk_id = resolver.preview_speaker_for_cloud(p.get("cloudSpeakerId"))
        ev: Dict[str, Any] = {
            "type": "partial",
            "text": p["text"],
            "startMs": p["startMs"],
            "endMs": p["endMs"],
        }
        if ch_idx is not None:
            ev["trackChannelIndex"] = int(ch_idx)
        if spk_id:
            ev["speakerId"] = spk_id
        emit(ev)

    def _emit_track_utterance(
        text: str,
        start_ms: int,
        end_ms: int,
        spk_id: str,
        label: str,
        track_reason: str,
        channel_index: Optional[int] = None,
        dominance_ratio: Optional[float] = None,
        words: Optional[List[Dict[str, Any]]] = None,
    ) -> None:
        nonlocal utt_counter
        with state_lock:
            utt_counter += 1
            uid = f"u_{utt_counter}"
        resolver.register_track_utterance(
            uid,
            start_ms,
            end_ms,
            spk_id,
            label,
            text,
            reason=track_reason,
            channel_index=channel_index,
            dominance_ratio=dominance_ratio,
        )
        utt_obj: Dict[str, Any] = {
            "id": uid,
            "text": text,
            "startMs": start_ms,
            "endMs": end_ms,
            "speakerId": spk_id,
            "speakerLabel": label,
            "speakerSource": "track",
            "speakerReason": track_reason,
        }
        if channel_index is not None:
            utt_obj["trackChannelIndex"] = int(channel_index)
        if dominance_ratio is not None:
            utt_obj["trackDominanceRatio"] = round(float(dominance_ratio), 2)
        if words:
            utt_obj["words"] = words
        with state_lock:
            utterances.append(utt_obj)
            if len(utterances) >= 2 and start_ms < int(utterances[-2].get("startMs") or 0):
                utterances.sort(key=lambda x: (int(x.get("startMs") or 0), int(x.get("endMs") or 0)))
        emit({"type": "final", "utterance": utt_obj})
        _mark_autosave_dirty()
        _maybe_schedule_cloud_refine(utt_obj)
        copilot.on_final_utterance(utt_obj)
        if not is_single_speaker_session:
            content_analyzer.on_final_utterance(utt_obj)
        corrector.enqueue(utt_obj)

    def _on_final(f: Dict[str, Any]) -> None:
        nonlocal utt_counter
        start_ms = int(f["startMs"])
        end_ms = int(f["endMs"])
        text = str(f.get("text") or "").strip()
        if not text:
            return

        ch_idx = f.get("channelIndex")
        if ch_idx is not None and track_tracker.enabled:
            ch_int = int(ch_idx)
            ch_hit = track_tracker.resolve_channel_speaker(ch_int)
            has_speech, _ = track_tracker.has_channel_speech_activity(ch_int, start_ms, end_ms)
            if not has_speech or ghost_filter.should_drop(ch_int, start_ms, end_ms, text, track_tracker):
                clear_ev: Dict[str, Any] = {
                    "type": "partial",
                    "text": "",
                    "startMs": start_ms,
                    "endMs": end_ms,
                    "trackChannelIndex": ch_int,
                }
                if ch_hit:
                    clear_ev["speakerId"] = ch_hit[0]
                emit(clear_ev)
                return
            if ch_hit:
                spk_id, label = ch_hit
                _, dom_ch, score_ratio = track_tracker.check_channel_bleed_ratio(ch_int, start_ms, end_ms)
                dom_ratio = 1.0 if (dom_ch is None or dom_ch == ch_int) else round(1.0 / max(1.0, score_ratio), 2)
                _emit_track_utterance(
                    text=text,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    spk_id=spk_id,
                    label=label,
                    track_reason=f"独立硬件音轨 {label}",
                    channel_index=ch_int,
                    dominance_ratio=dom_ratio,
                    words=f.get("words"),
                )
                return

        if track_tracker.enabled:
            segs = track_tracker.resolve_utterance_segments(
                text, start_ms, end_ms, words=f.get("words")
            )
            if segs:
                for seg in segs:
                    _emit_track_utterance(
                        text=str(seg["text"]),
                        start_ms=int(seg["startMs"]),
                        end_ms=int(seg["endMs"]),
                        spk_id=str(seg["speakerId"]),
                        label=str(seg["label"]),
                        track_reason=str(seg.get("reason") or f"硬件音轨 {seg['label']} 主导"),
                        channel_index=seg.get("channelIndex"),
                        dominance_ratio=seg.get("dominanceRatio"),
                        words=seg.get("words"),
                    )
                return

        with state_lock:
            utt_counter += 1
            uid = f"u_{utt_counter}"
        spk_id, label, source = resolver.resolve(
            uid,
            start_ms,
            end_ms,
            cloud_speaker_id=f.get("cloudSpeakerId"),
            text=text,
        )
        for added_spk in resolver.pop_newly_added_speakers():
            copilot.add_speaker(added_spk)
            content_analyzer.add_speaker(added_spk)
            emit({"type": "speaker_added", "speaker": added_spk})
        vp_meta = resolver.get_utterance_voiceprint(uid)
        content_meta = resolver.get_utterance_content_meta(uid)
        split_sug = resolver.get_utterance_split_suggestion(uid)
        utt_obj = {
            "id": uid,
            "text": text,
            "startMs": start_ms,
            "endMs": end_ms,
            "speakerId": spk_id,
            "speakerLabel": label,
            "speakerSource": source,
            **vp_meta,
            **content_meta,
        }
        if split_sug:
            utt_obj["splitSuggestion"] = split_sug
        if f.get("words"):
            utt_obj["words"] = f.get("words")
        with state_lock:
            utterances.append(utt_obj)
        emit({"type": "final", "utterance": utt_obj})
        _mark_autosave_dirty()
        _maybe_schedule_cloud_refine(utt_obj)
        _maybe_schedule_live_vp_match(utt_obj)
        copilot.on_final_utterance(utt_obj)
        if not is_single_speaker_session:
            content_analyzer.on_final_utterance(utt_obj)
        corrector.enqueue(utt_obj)

    def _on_asr_error(msg: str, fatal: bool) -> None:
        emit({"type": "error", "message": msg, "fatal": fatal})

    def _on_engine_switch(engine_name: str, reason: str) -> None:
        emit({"type": "engine", "asrEngine": engine_name, "reason": reason})

    asr_mode = str(start_cmd.get("asrEngine") or "auto").strip()
    live_asr_ticket_id = ""
    live_cloud_proxy = str(
        asr_config.get("cloudProxyUrl")
        or llm_cfg.get("cloudProxyUrl")
        or os.environ.get("VOXTRIM_CLOUD_URL")
        or ""
    ).strip().rstrip("/")
    want_xfyun_live = asr_mode == "xfyun" or (
        asr_mode == "auto" and str(asr_config.get("provider") or "") == "xfyun"
    )
    want_volc_live = asr_mode == "volcengine" or str(asr_config.get("provider") or "") == "volcengine_doubao"
    use_saved_xfyun_vp = bool(
        start_cmd.get("useSavedXfyunVoiceprints", asr_config.get("useSavedXfyunVoiceprints", True))
    )
    saved_vp_profiles: List[Dict[str, Any]] = []
    vp_matched_clusters: set[str] = set()
    vp_match_queue: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue(maxsize=32)

    # Hybrid mode: local streaming ASR for fast partial/final, plus async online API accurate refinement
    use_hybrid_cloud_refine = asr_mode == "hybrid"

    def _resolve_hybrid_refine_provider(
        cfg_obj: Dict[str, Any], requested_provider: str = ""
    ) -> str:
        req = str(requested_provider or "").strip()
        if req == "xfyun" and live_cloud_proxy and auth_token:
            return "xfyun"
        if req in ("volcengine", "volcengine_doubao") and (
            _has_volcengine_credentials(cfg_obj) or (live_cloud_proxy and auth_token)
        ):
            return "volcengine_doubao"
        cfg_asr_provider = str(cfg_obj.get("provider") or "").strip()
        if cfg_asr_provider in ("volcengine_doubao", "xfyun", "deepseek"):
            return cfg_asr_provider
        if _has_volcengine_credentials(cfg_obj):
            return "volcengine_doubao"
        if live_cloud_proxy and auth_token:
            return "xfyun"
        return ""

    hybrid_refine_provider = _resolve_hybrid_refine_provider(
        asr_config, str(start_cmd.get("hybridRefineProvider") or "")
    )
    cloud_refine_queue: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue(maxsize=64)
    cloud_refine_worker_started = False
    cloud_refine_worker_lock = threading.Lock()

    def _maybe_schedule_cloud_refine(utt_item: Dict[str, Any]) -> None:
        if not (use_hybrid_cloud_refine and hybrid_refine_provider):
            return
        dur_ms = int(utt_item.get("endMs") or 0) - int(utt_item.get("startMs") or 0)
        if dur_ms < 450:
            return
        try:
            cloud_refine_queue.put_nowait(dict(utt_item))
        except queue.Full:
            pass

    def _ensure_cloud_refine_worker() -> None:
        nonlocal cloud_refine_worker_started
        if not (use_hybrid_cloud_refine and hybrid_refine_provider):
            return
        with cloud_refine_worker_lock:
            if cloud_refine_worker_started:
                return
            cloud_refine_worker_started = True

        def _run_cloud_refine_worker() -> None:
            while True:
                item = cloud_refine_queue.get()
                if item is None:
                    break
                try:
                    uid = str(item.get("id") or "")
                    s_ms = int(item.get("startMs") or 0)
                    e_ms = int(item.get("endMs") or 0)
                    local_text = str(item.get("text") or "").strip()
                    if not uid or e_ms <= s_ms:
                        continue
                    pcm_i16 = resolver.ring.slice_int16(s_ms, e_ms)
                    if pcm_i16 is None or int(pcm_i16.size) < 4000:
                        continue
                    pcm_f32 = pcm_i16.astype(np.float32) / 32768.0
                    refined_tokens: List[Dict[str, Any]] = []
                    if hybrid_refine_provider == "volcengine_doubao":
                        import podcraft_ai
                        sp_order, _, sp_tokens_map = podcraft_ai.transcribe_with_volcengine_auc(
                            pcm_f32,
                            asr_config=asr_config,
                            hotwords=hotwords,
                            pct_base=0,
                            pct_span=1,
                        )
                        for sp_id in sp_order:
                            refined_tokens.extend(sp_tokens_map.get(sp_id, []))
                    elif hybrid_refine_provider == "xfyun" and live_cloud_proxy and auth_token:
                        import xfyun_client
                        accent_val = str(asr_config.get("xfyunAccent") or "mandarin").strip() or "mandarin"
                        app_id, ws_url = xfyun_client.request_xfyun_iat_auth(
                            live_cloud_proxy, auth_token
                        )
                        refined_tokens = xfyun_client.transcribe_audio_with_xfyun_iat(
                            pcm_f32,
                            cloud_proxy_url=live_cloud_proxy,
                            auth_token=auth_token,
                            accent=accent_val,
                            initial_app_id=app_id,
                            initial_ws_url=ws_url,
                        )
                    elif hybrid_refine_provider == "deepseek":
                        import podcraft_ai
                        refined_tokens = podcraft_ai.transcribe_with_deepseek_asr(
                            pcm_f32,
                            api_key=str(asr_config.get("apiKey") or ""),
                            base_url=str(asr_config.get("baseUrl") or ""),
                            model=str(asr_config.get("model") or ""),
                            cloud_proxy_url=live_cloud_proxy,
                            auth_token=auth_token,
                            project_name=str(start_cmd.get("title") or "实时听写"),
                            hotwords=hotwords,
                        )

                    if not refined_tokens:
                        continue
                    refined_text = "".join(
                        str(t.get("text") or "") for t in refined_tokens if t.get("type") != "silence"
                    ).strip()
                    if not refined_text or refined_text == local_text:
                        continue
                    shifted_words: List[Dict[str, Any]] = []
                    for tok in refined_tokens:
                        if tok.get("type") == "silence":
                            continue
                        w_s = max(s_ms, s_ms + int(tok.get("startMs") or 0))
                        w_e = max(w_s + 20, s_ms + int(tok.get("endMs") or 0))
                        shifted_words.append(
                            {
                                "text": str(tok.get("text") or ""),
                                "startMs": w_s,
                                "endMs": w_e,
                            }
                        )
                    with state_lock:
                        for u in utterances:
                            if u.get("id") == uid:
                                u["rawText"] = local_text
                                u["text"] = refined_text
                                if shifted_words:
                                    u["words"] = shifted_words
                                u["refinedByCloud"] = True
                                u["refineEngine"] = hybrid_refine_provider
                                break
                    emit(
                        {
                            "type": "utterance_update",
                            "utteranceId": uid,
                            "text": refined_text,
                            "rawText": local_text,
                            "words": shifted_words if shifted_words else None,
                            "refinedByCloud": True,
                            "refineEngine": hybrid_refine_provider,
                        }
                    )
                except Exception:
                    pass

        threading.Thread(target=_run_cloud_refine_worker, name="LiveCloudRefine", daemon=True).start()

    _ensure_cloud_refine_worker()

    def _maybe_schedule_live_vp_match(utt_item: Dict[str, Any]) -> None:
        if not (use_saved_xfyun_vp and want_xfyun_live and saved_vp_profiles and live_cloud_proxy and auth_token):
            return
        if utt_item.get("speakerSource") in ("manual", "track"):
            return
        dur_ms = int(utt_item.get("endMs") or 0) - int(utt_item.get("startMs") or 0)
        if dur_ms < 2000:
            return
        cluster_key = str(utt_item.get("speakerLabel") or utt_item.get("voiceprintCluster") or utt_item.get("id") or "")
        if cluster_key in vp_matched_clusters:
            return
        vp_matched_clusters.add(cluster_key)
        try:
            vp_match_queue.put_nowait(dict(utt_item))
        except queue.Full:
            pass

    if use_saved_xfyun_vp and want_xfyun_live and live_cloud_proxy and auth_token:
        def _init_and_run_vp_matcher() -> None:
            nonlocal saved_vp_profiles
            try:
                import xfyun_client
                saved_vp_profiles = xfyun_client.fetch_saved_xfyun_voiceprints(
                    live_cloud_proxy, auth_token
                )
                if not saved_vp_profiles:
                    return
                while True:
                    item = vp_match_queue.get()
                    if item is None:
                        break
                    try:
                        s_ms = int(item.get("startMs") or 0)
                        e_ms = int(item.get("endMs") or 0)
                        with resolver._lock:
                            seg = resolver.ring.slice_float32(s_ms, e_ms)
                        if seg.size < 16000:
                            continue
                        audio_b64, _ = xfyun_client.extract_best_speaker_sample_pcm16_b64(seg)
                        matches = xfyun_client.match_xfyun_voiceprint_profiles(
                            live_cloud_proxy,
                            auth_token,
                            audio_b64=audio_b64,
                            top_k=1,
                            project_name=title,
                        )
                        if not matches:
                            continue
                        top = matches[0]
                        score = float(top.get("score") or 0.0)
                        matched_name = str(top.get("speakerName") or "").strip()
                        if score < 0.65 or not matched_name:
                            continue
                        uid = str(item.get("id") or "")
                        cur_sid = str(item.get("speakerId") or "")
                        existing_spk = next(
                            (s for s in resolver.speakers if str(s.get("name") or "").strip() == matched_name),
                            None,
                        )
                        if existing_spk:
                            target_sid = str(existing_spk["id"])
                        else:
                            new_sid = f"vp_{str(top.get('featureId') or len(resolver.speakers) + 1)[:12]}"
                            added = resolver.add_speaker(new_sid, matched_name, "counterpart")
                            copilot.add_speaker(added)
                            content_analyzer.add_speaker(added)
                            emit({"type": "speaker_added", "speaker": added})
                            target_sid = str(added["id"])
                        if target_sid and target_sid != cur_sid:
                            upd = resolver.assign(uid, target_sid, apply_to_label=True)
                            if upd is not None:
                                with state_lock:
                                    for u in utterances:
                                        if u.get("id") == uid:
                                            u["speakerId"] = target_sid
                                            u["speakerSource"] = "voiceprint"
                                            u["speakerReason"] = f"讯飞声纹库匹配「{matched_name}」({int(round(score * 100))}%)"
                                            break
                                copilot.update_utterance_speaker(uid, target_sid)
                                content_analyzer.update_utterance_speaker(uid, target_sid, "voiceprint")
                                emit(
                                    {
                                        "type": "utterance_update",
                                        "utteranceId": uid,
                                        "speakerId": target_sid,
                                        "speakerSource": "voiceprint",
                                        "speakerReason": f"讯飞声纹库匹配「{matched_name}」({int(round(score * 100))}%)",
                                    }
                                )
                    except Exception:
                        continue
            except Exception:
                return

        threading.Thread(target=_init_and_run_vp_matcher, name="LiveXfyunVpMatcher", daemon=True).start()
    if (want_xfyun_live or (want_volc_live and not allow_byok)) and live_cloud_proxy:
        try:
            live_ticket = podcraft_ai._request_asr_billing_ticket(
                cloud_proxy_url=live_cloud_proxy,
                auth_token=auth_token,
                provider="xfyun" if want_xfyun_live else "volcengine_doubao",
                model="iat-v2" if want_xfyun_live else "live_asr",
                feature="live_asr",
                estimated_duration_sec=1800.0,
                project_name=title,
            )
            live_asr_ticket_id = str(live_ticket.get("ticketId") or "")
            creds = live_ticket.get("managedCredentials")
            if isinstance(creds, dict):
                for k, v in creds.items():
                    if v:
                        asr_config[k] = v
        except Exception as ticket_exc:
            asr_mode = "local"
            asr_config["provider"] = "local_sensevoice"
            if llm_cfg.get("preferCloudProxy") or not str(llm_cfg.get("apiKey") or "").strip():
                _on_billing_downgrade(f"实时云端转写已自动切换为本地 SenseVoice：{ticket_exc}")
            else:
                emit(
                    {
                        "type": "status",
                        "asr": "connecting",
                        "message": f"实时云端转写已自动切换为本地 SenseVoice：{ticket_exc}",
                    }
                )

    active_track_chs = track_tracker.active_channels()
    asr = AsrRouter(
        mode=asr_mode,
        asr_config=asr_config,
        hotwords=hotwords,
        ring=resolver.ring,
        on_status=_on_asr_status,
        on_partial=_on_partial,
        on_final=_on_final,
        on_error=_on_asr_error,
        on_engine_switch=_on_engine_switch,
        track_channels=active_track_chs if len(active_track_chs) >= 2 else None,
    )

    stop_autosave = threading.Event()
    autosave_wake = threading.Event()
    autosave_dirty = False

    def _mark_autosave_dirty() -> None:
        nonlocal autosave_dirty
        autosave_dirty = True
        autosave_wake.set()

    def _autosave_loop() -> None:
        nonlocal autosave_dirty
        last_saved_at = 0.0
        while not stop_autosave.is_set():
            triggered = autosave_wake.wait(timeout=5.0)
            if stop_autosave.is_set():
                break
            autosave_wake.clear()
            now_mono = time.monotonic()
            if triggered and (now_mono - last_saved_at) < 1.5:
                # Coalesce rapid bursts (e.g. multiple utterances / speaker updates)
                if stop_autosave.wait(timeout=1.5 - (now_mono - last_saved_at)):
                    break
                autosave_wake.clear()
            if not autosave_dirty and (now_mono - last_saved_at) < 15.0:
                continue
            try:
                autosave_dirty = False
                _atomic_write_json(session_json_path, _build_session_doc())
                last_saved_at = time.monotonic()
            except Exception:
                autosave_dirty = True

    autosave_thread = threading.Thread(target=_autosave_loop, name="LiveAutosave", daemon=True)
    autosave_thread.start()

    emit(
        {
            "type": "ready",
            "asrEngine": asr.initial_engine_name,
            "audioFormat": actual_audio_format,
            "wavPath": wav_path,
            "outputDir": output_dir,
            "trackWavPaths": {str(k): v for k, v in track_wav_paths.items()} if track_wav_paths else None,
            "trackFiles": [track_files[k] for k in sorted(track_files.keys())] if track_files else None,
        }
    )
    copilot.start()
    content_analyzer.start()
    corrector.start()
    asr.start()

    paused = False
    last_track_status_at = 0.0
    last_track_status_sig: Optional[Tuple[Optional[int], Tuple[int, ...], Tuple[int, ...]]] = None
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
        except Exception:
            continue
        ctype = cmd.get("type")
        if ctype == "audio":
            if paused:
                continue
            b64 = cmd.get("pcm") or ""
            if not b64:
                continue
            try:
                pcm_bytes = base64.b64decode(b64)
            except Exception:
                continue
            if not pcm_bytes:
                continue
            pcm_arr = np.frombuffer(pcm_bytes, dtype="<i2")
            resolver.append_audio(pcm_arr)
            with wav_lock:
                audio_writer.write_pcm(pcm_bytes)
            asr.push_audio(pcm_bytes)
        elif ctype == "audio_multitrack":
            if paused:
                continue
            ch_list = cmd.get("channels") or []
            if not ch_list:
                continue
            ch_pcms: Dict[int, np.ndarray] = {}
            for item in ch_list:
                if not isinstance(item, dict):
                    continue
                try:
                    ch_idx = int(item.get("channelIndex"))
                except (TypeError, ValueError):
                    continue
                b64 = item.get("pcm") or ""
                if not b64:
                    continue
                try:
                    raw_bytes = base64.b64decode(b64)
                except Exception:
                    continue
                if not raw_bytes:
                    continue
                arr = np.frombuffer(raw_bytes, dtype="<i2")
                ch_pcms[ch_idx] = arr
                tw = track_audio_writers.get(ch_idx)
                if tw is not None:
                    with wav_lock:
                        tw.write_pcm(raw_bytes)
            if not ch_pcms:
                continue
            frame_res = track_tracker.process_frame(ch_pcms)
            raw_mixed_arr = frame_res["rawMixed"]
            if len(raw_mixed_arr) == 0:
                continue
            resolver.append_audio(raw_mixed_arr)
            with wav_lock:
                audio_writer.write_pcm(raw_mixed_arr.tobytes())
            if asr.is_multitrack:
                asr.push_multitrack(frame_res)
            else:
                automix_arr = frame_res["automix"]
                push_arr = automix_arr if len(automix_arr) > 0 else raw_mixed_arr
                asr.push_audio(push_arr.tobytes(), start_ms=int(frame_res.get("startMs") or 0))

            dom_ch = frame_res.get("dominantChannel")
            act_chs = tuple(frame_res.get("activeChannels") or [])
            bld_chs = tuple(frame_res.get("bleedChannels") or [])
            low_chs = tuple(frame_res.get("lowLevelChannels") or [])
            sig = (dom_ch, act_chs, bld_chs, low_chs)
            now_ts = time.monotonic()
            if sig != last_track_status_sig or (now_ts - last_track_status_at) >= 0.25:
                last_track_status_sig = sig
                last_track_status_at = now_ts
                emit(
                    {
                        "type": "track_status",
                        "dominantChannel": dom_ch,
                        "activeChannels": list(act_chs),
                        "bleedChannels": list(bld_chs),
                        "lowLevelChannels": list(low_chs),
                    }
                )
        elif ctype == "update_track_mappings":
            new_maps = cmd.get("trackMappings") or []
            track_tracker.update_mappings(new_maps)
            asr.update_active_channels(track_tracker.active_channels())
            if not native_track_recording and track_tracker.enabled:
                for order_i, ch_idx in enumerate(track_tracker.active_channels()):
                    if ch_idx not in track_audio_writers:
                        m_info = track_tracker.mappings.get(ch_idx, {})
                        with wav_lock:
                            _open_sidecar_track_audio(ch_idx, order_i, m_info, prefill_ms=resolver.ring.total_ms)
            for m in new_maps:
                if not isinstance(m, dict) or m.get("enabled") is False:
                    continue
                sid = str(m.get("speakerId") or "").strip()
                sname = str(m.get("speakerName") or "").strip()
                srole = "self" if m.get("role") == "self" else "counterpart"
                try:
                    ch_i = int(m.get("channelIndex"))
                except (TypeError, ValueError):
                    ch_i = None
                if ch_i is not None and ch_i in track_files and sname:
                    track_files[ch_i]["speakerName"] = sname
                if not sid:
                    continue
                if sid not in resolver.speaker_ids:
                    added = resolver.add_speaker(sid, sname or str(m.get("channelLabel") or "发言人"), srole)
                    copilot.add_speaker(added)
                    content_analyzer.add_speaker(added)
                elif sname:
                    resolver.rename_speaker(sid, sname)
                    copilot.rename_speaker(sid, sname)
                    content_analyzer.rename_speaker(sid, sname)
        elif ctype == "register_track_files":
            _apply_registered_track_files(cmd.get("trackFiles") or [])
        elif ctype == "sync_edit_state":
            with state_lock:
                if isinstance(cmd.get("editSuggestions"), list):
                    edit_suggestions = list(cmd.get("editSuggestions") or [])
                if isinstance(cmd.get("goldenQuotes"), list):
                    golden_quotes = list(cmd.get("goldenQuotes") or [])
        elif ctype == "pause":
            paused = True
            asr.pause()
        elif ctype == "resume":
            paused = False
            asr.resume()
        elif ctype == "set_max_speakers":
            raw_max = cmd.get("maxSpeakers")
            try:
                parsed_max = int(raw_max) if raw_max is not None else 0
            except (TypeError, ValueError):
                parsed_max = 0
            next_limit = parsed_max if parsed_max > 0 else None
            resolver.set_max_speakers(next_limit)
            content_analyzer.max_speakers = next_limit
            if scenario == "chat" and not is_multitrack_mode:
                content_analyzer.allow_new_speakers = next_limit is None
        elif ctype == "add_speaker":
            spk = cmd.get("speaker") or {}
            sid = str(spk.get("id") or "").strip()
            sname = str(spk.get("name") or "").strip()
            srole = str(spk.get("role") or "counterpart").strip()
            if sid:
                added = resolver.add_speaker(sid, sname, srole)
                copilot.add_speaker(added)
                content_analyzer.add_speaker(added)
        elif ctype == "rename_speaker":
            sid = str(cmd.get("speakerId") or "").strip()
            sname = str(cmd.get("name") or "").strip()
            if sid and sname:
                resolver.rename_speaker(sid, sname)
                copilot.rename_speaker(sid, sname)
                content_analyzer.rename_speaker(sid, sname)
        elif ctype == "assign_speaker":
            uid = str(cmd.get("utteranceId") or "")
            sid = str(cmd.get("speakerId") or "")
            apply_lbl = bool(cmd.get("applyToLabel", True))
            upd = resolver.assign(uid, sid, apply_to_label=apply_lbl)
            if upd is not None:
                with state_lock:
                    for u in utterances:
                        if u["id"] == uid:
                            u["speakerId"] = upd["speakerId"]
                            u["speakerSource"] = "manual"
                            break
                copilot.update_utterance_speaker(uid, sid)
                content_analyzer.update_utterance_speaker(uid, sid, "manual")
                emit({"type": "utterance_update", **upd})
        elif ctype == "set_speaker_analysis_mode":
            next_mode = str(cmd.get("mode") or "hybrid").strip()
            cleaned = resolver.set_analysis_mode(next_mode)
            content_analyzer.set_mode(cleaned)
        elif ctype == "set_pinned_speaker":
            raw_pin = cmd.get("speakerId")
            applied_pin = resolver.set_pinned_speaker(str(raw_pin).strip() if raw_pin else None)
            content_analyzer.set_pinned_speaker(applied_pin)
        elif ctype == "update_llm_config":
            raw_llm_cfg = cmd.get("llmConfig") or {}
            raw_corr_cfg = cmd.get("correctionLlmConfig") or raw_llm_cfg
            cmd_auth_token = str(cmd.get("authToken") or auth_token or "").strip()
            cmd_allow_byok = (
                bool(cmd.get("allowByok"))
                if "allowByok" in cmd
                else allow_byok
            )
            next_llm_cfg = podcraft_ai.resolve_effective_llm_config(
                {"llmConfig": raw_llm_cfg, "asrConfig": asr_config}
            )
            if cmd_auth_token and not next_llm_cfg.get("authToken"):
                next_llm_cfg["authToken"] = cmd_auth_token
            next_llm_cfg["allowByok"] = cmd_allow_byok
            if title and not next_llm_cfg.get("projectName"):
                next_llm_cfg["projectName"] = title

            next_corr_cfg = podcraft_ai.resolve_effective_llm_config(
                {"llmConfig": raw_corr_cfg, "asrConfig": asr_config}
            )
            if cmd_auth_token and not next_corr_cfg.get("authToken"):
                next_corr_cfg["authToken"] = cmd_auth_token
            next_corr_cfg["allowByok"] = cmd_allow_byok
            if title and not next_corr_cfg.get("projectName"):
                next_corr_cfg["projectName"] = title

            if "enableStreamCorrection" in cmd:
                enable_stream_correction = bool(cmd.get("enableStreamCorrection"))

            llm_cfg = next_llm_cfg
            correction_llm_cfg = next_corr_cfg
            billing_downgraded = False
            copilot.update_llm_config(llm_cfg)
            content_analyzer.update_llm_config(llm_cfg)
            corrector.update_llm_config(
                correction_llm_cfg,
                enable_stream_correction=enable_stream_correction,
            )
        elif ctype == "switch_asr_engine":
            next_asr_mode = str(cmd.get("asrEngine") or "auto").strip()
            next_asr_cfg = dict(cmd.get("asrConfig") or asr_config)
            if auth_token and not next_asr_cfg.get("authToken"):
                next_asr_cfg["authToken"] = auth_token
            if live_cloud_proxy and not next_asr_cfg.get("cloudProxyUrl"):
                next_asr_cfg["cloudProxyUrl"] = live_cloud_proxy

            next_want_xfyun = next_asr_mode == "xfyun" or (
                next_asr_mode == "auto" and str(next_asr_cfg.get("provider") or "") == "xfyun"
            )
            next_want_volc = next_asr_mode == "volcengine" or str(next_asr_cfg.get("provider") or "") == "volcengine_doubao"
            if (next_want_xfyun or next_want_volc) and next_asr_mode not in ("local", "hybrid"):
                if live_cloud_proxy and auth_token and not _has_volcengine_credentials(next_asr_cfg):
                    try:
                        sw_ticket = podcraft_ai._request_asr_billing_ticket(
                            cloud_proxy_url=live_cloud_proxy,
                            auth_token=auth_token,
                            provider="xfyun" if next_want_xfyun else "volcengine_doubao",
                            model="iat-v2" if next_want_xfyun else "live_asr",
                            feature="live_asr",
                            estimated_duration_sec=1800.0,
                            project_name=title,
                        )
                        creds = sw_ticket.get("managedCredentials")
                        if isinstance(creds, dict):
                            for k, v in creds.items():
                                if v:
                                    next_asr_cfg[k] = v
                    except Exception as sw_exc:
                        next_asr_mode = "local"
                        next_asr_cfg["provider"] = "local_sensevoice"
                        emit(
                            {
                                "type": "status",
                                "asr": "connecting",
                                "message": f"云端识别凭证获取失败，已切换为本地 SenseVoice：{sw_exc}",
                            }
                        )

            asr_mode = next_asr_mode
            asr_config = next_asr_cfg
            use_hybrid_cloud_refine = asr_mode == "hybrid"
            hybrid_refine_provider = _resolve_hybrid_refine_provider(
                asr_config, str(cmd.get("hybridRefineProvider") or "")
            )
            _ensure_cloud_refine_worker()
            asr.switch_mode(asr_mode, asr_config=asr_config, paused=paused)
        elif ctype == "analyze_speakers":
            if not is_single_speaker_session:
                mode_ovr = cmd.get("mode")
                content_analyzer.trigger_manual(
                    str(mode_ovr).strip() if mode_ovr in VALID_SPEAKER_ANALYSIS_MODES else None
                )
        elif ctype == "request_insight":
            copilot.trigger_manual()
        elif ctype == "question_feedback":
            copilot.record_question_feedback(
                str(cmd.get("questionId") or ""),
                str(cmd.get("action") or ""),
            )
        elif ctype == "outline_override":
            copilot.set_outline_override(
                str(cmd.get("id") or ""),
                str(cmd.get("status") or "not_started"),
            )
        elif ctype == "enroll_speaker_voiceprint":
            req_sid = str(cmd.get("speakerId") or "").strip()
            req_name = str(cmd.get("speakerName") or "").strip()
            req_role = str(cmd.get("role") or "guest").strip()
            req_pid = str(cmd.get("profileId") or "").strip()
            req_fid = str(cmd.get("featureId") or "").strip()
            req_segs = cmd.get("segmentsMs")

            def _do_live_vp_enroll() -> None:
                try:
                    import xfyun_client
                    if not live_cloud_proxy or not auth_token:
                        raise RuntimeError("请先登录声裁账号后再保存讯飞声纹特征")
                    if not req_name:
                        raise RuntimeError("请先确认发言人姓名后再提取声纹")
                    segs_list: List[Tuple[int, int]] = []
                    if isinstance(req_segs, list) and req_segs:
                        for s in req_segs:
                            if isinstance(s, (list, tuple)) and len(s) >= 2:
                                segs_list.append((int(s[0]), int(s[1])))
                    if not segs_list:
                        with state_lock:
                            segs_list = [
                                (int(u.get("startMs") or 0), int(u.get("endMs") or 0))
                                for u in utterances
                                if str(u.get("speakerId") or "") == req_sid
                            ]
                    chunks: List[np.ndarray] = []
                    with resolver._lock:
                        for s_ms, e_ms in segs_list:
                            seg = resolver.ring.slice_float32(s_ms, e_ms)
                            if seg.size > 0:
                                chunks.append(seg)
                    if chunks:
                        joined = np.concatenate(chunks)
                    elif wav_path and os.path.exists(wav_path):
                        joined = podcraft_ai.decode_audio_16khz_mono_f32(wav_path)
                        audio_b64, dur_ms = xfyun_client.extract_best_speaker_sample_pcm16_b64(
                            joined, segments_ms=segs_list or None
                        )
                        res = xfyun_client.enroll_xfyun_voiceprint_profile(
                            cloud_proxy_url=live_cloud_proxy,
                            auth_token=auth_token,
                            speaker_name=req_name,
                            audio_b64=audio_b64,
                            role=req_role,
                            sample_duration_ms=dur_ms,
                            source_label=title,
                            profile_id=req_pid,
                            feature_id=req_fid,
                            project_name=title,
                        )
                        emit({"type": "voiceprint_enrolled", "ok": True, "speakerId": req_sid, "profile": res.get("profile")})
                        return
                    else:
                        raise RuntimeError("当前缓冲中尚无足够语音片段，无法提取声纹")
                    audio_b64, dur_ms = xfyun_client.extract_best_speaker_sample_pcm16_b64(joined)
                    res = xfyun_client.enroll_xfyun_voiceprint_profile(
                        cloud_proxy_url=live_cloud_proxy,
                        auth_token=auth_token,
                        speaker_name=req_name,
                        audio_b64=audio_b64,
                        role=req_role,
                        sample_duration_ms=dur_ms,
                        source_label=title,
                        profile_id=req_pid,
                        feature_id=req_fid,
                        project_name=title,
                    )
                    emit({"type": "voiceprint_enrolled", "ok": True, "speakerId": req_sid, "profile": res.get("profile")})
                except Exception as exc:
                    emit({"type": "voiceprint_enrolled", "ok": False, "speakerId": req_sid, "error": str(exc)})

            threading.Thread(target=_do_live_vp_enroll, name="LiveVpEnroll", daemon=True).start()
        elif ctype == "stop":
            try:
                vp_match_queue.put_nowait(None)
            except queue.Full:
                pass
            try:
                cloud_refine_queue.put_nowait(None)
            except queue.Full:
                pass
            break

    # Ordered fast shutdown: save audio files FIRST before ASR/LLM teardown
    stop_autosave.set()
    autosave_wake.set()
    emit(
        {
            "type": "stopping_progress",
            "stage": "audio",
            "message": "正在封装并保存录音文件…",
        }
    )

    with wav_lock:
        all_writers = [audio_writer] + list(track_audio_writers.values())
        for w in all_writers:
            try:
                w.close_input()
            except Exception:
                pass
        close_deadline = time.monotonic() + 10.0
        for w in all_writers:
            try:
                rem = max(0.2, close_deadline - time.monotonic())
                w.wait_closed(timeout_sec=rem)
            except Exception:
                pass
    for tf in track_files.values():
        tf["status"] = "saved"

    ordered_track_files = [track_files[k] for k in sorted(track_files.keys())] if track_files else None
    track_paths_map = {str(k): v for k, v in track_wav_paths.items()} if track_wav_paths else None

    emit(
        {
            "type": "stopping_progress",
            "stage": "asr",
            "message": "录音已保存，正在收尾语音转写…",
            "audioFormat": actual_audio_format,
            "wavPath": wav_path,
            "trackWavPaths": track_paths_map,
            "trackFiles": ordered_track_files,
        }
    )

    try:
        asr.stop()
    except Exception:
        pass

    try:
        live_dur_sec = max(0.0, float(resolver.ring.total_ms) / 1000.0)
        live_asr_pts: Optional[int] = None
        if live_asr_ticket_id and live_cloud_proxy:
            live_settle_res = podcraft_ai._settle_asr_billing_ticket(
                cloud_proxy_url=live_cloud_proxy,
                auth_token=auth_token,
                ticket_id=live_asr_ticket_id,
                status="success" if live_dur_sec > 0 else "error",
                billed_duration_sec=live_dur_sec,
            )
            if isinstance(live_settle_res, dict) and isinstance(
                live_settle_res.get("settledPoints"), (int, float)
            ):
                live_asr_pts = max(0, int(live_settle_res["settledPoints"]))
        if live_dur_sec > 0.0:
            asr_eng = str(getattr(asr, "initial_engine_name", "sense_voice_int8") or "sense_voice_int8")
            asr_prov = (
                "volcengine_doubao"
                if "volcengine" in asr_eng
                else "xfyun"
                if "xfyun" in asr_eng
                else "local_sensevoice"
            )
            if asr_prov == "local_sensevoice":
                live_asr_pts = 0
            podcraft_ai.record_ai_usage(
                category="asr",
                feature="live_asr",
                provider=asr_prov,
                model=asr_eng,
                audio_duration_sec=live_dur_sec,
                latency_ms=int(live_dur_sec * 1000),
                status="success",
                points_spent=live_asr_pts,
                project_name=title,
            )
    except Exception:
        pass

    # Signal all background LLM workers simultaneously and wait with a single shared 2.5s budget
    content_analyzer.signal_stop()
    corrector.signal_stop()
    copilot.signal_stop()
    worker_deadline = time.monotonic() + 2.5
    for worker in (content_analyzer, corrector):
        try:
            worker.join_stop(timeout_sec=max(0.1, worker_deadline - time.monotonic()))
        except Exception:
            pass
    try:
        copilot.join_stop(timeout_sec=max(0.1, worker_deadline - time.monotonic()))
    except Exception:
        pass

    def _persist_podcast_project_and_srt() -> None:
        nonlocal project_file_path, srt_path
        if scenario != "dialogue":
            return
        if not (wav_path or track_files or track_wav_paths):
            return
        safe_base = _sanitize_project_base_name(title)
        target_srt = os.path.join(output_dir, f"{safe_base}.srt")
        target_proj = os.path.join(output_dir, f"{safe_base}.podcraft")
        with state_lock:
            cur_utts = list(utterances)
            cur_sugs = list(edit_suggestions)
            cur_quotes = list(golden_quotes)
            cur_tf = [track_files[k] for k in sorted(track_files.keys())] if track_files else None
            cur_twp = dict(track_wav_paths) if track_wav_paths else None
            cur_spks = list(resolver.speakers)
            cur_summary = final_summary
        srt_text, _cue_count = _build_srt_from_live_utterances(
            cur_utts, cur_spks, cur_tf, track_mappings_cmd if is_multitrack_mode else None
        )
        srt_hash = _compute_subtitle_content_hash(srt_text)
        _atomic_write_text(target_srt, srt_text)
        env_doc = _build_podcraft_project_envelope(
            title=title,
            output_dir=output_dir,
            project_file_path=target_proj,
            srt_path=target_srt,
            srt_hash=srt_hash,
            wav_path=wav_path,
            track_files=cur_tf,
            track_wav_paths=cur_twp,
            track_mappings=track_mappings_cmd if is_multitrack_mode else None,
            speakers=cur_spks,
            utterances=cur_utts,
            edit_suggestions=cur_sugs,
            golden_quotes=cur_quotes,
            final_summary=cur_summary,
            duration_ms=resolver.ring.total_ms,
        )
        _atomic_write_json(target_proj, env_doc)
        project_file_path = target_proj
        srt_path = target_srt

    # Persist podcast .podcraft + .srt (when in dialogue mode) and session.json right after ASR teardown
    try:
        _persist_podcast_project_and_srt()
    except Exception as exc:
        emit({"type": "error", "message": f"保存剪辑工程或 SRT 字幕失败: {exc}", "fatal": False})

    try:
        _atomic_write_json(session_json_path, _build_session_doc())
    except Exception as exc:
        emit({"type": "error", "message": f"保存 session.json 失败: {exc}", "fatal": False})

    # Generate final summary in a bounded daemon thread so slow network/DNS never hangs shutdown
    if copilot.enabled:
        emit(
            {
                "type": "stopping_progress",
                "stage": "summary",
                "message": "录音与文稿已保存，正在生成全场总结…",
                "audioFormat": actual_audio_format,
                "wavPath": wav_path,
                "trackWavPaths": track_paths_map,
                "trackFiles": ordered_track_files,
            }
        )
        summary_holder: List[Optional[Dict[str, Any]]] = [None]

        def _run_summary() -> None:
            try:
                summary_holder[0] = copilot.generate_final_summary(timeout_sec=10.0)
            except Exception:
                summary_holder[0] = None

        sum_thread = threading.Thread(target=_run_summary, name="LiveFinalSummary", daemon=True)
        sum_thread.start()
        sum_thread.join(timeout=12.0)
        final_summary = summary_holder[0]
        if final_summary is not None:
            emit({"type": "final_summary", **final_summary})
            try:
                _persist_podcast_project_and_srt()
            except Exception:
                pass
            try:
                _atomic_write_json(session_json_path, _build_session_doc())
            except Exception:
                pass

    emit(
        {
            "type": "stopped",
            "audioFormat": actual_audio_format,
            "wavPath": wav_path,
            "trackWavPaths": track_paths_map,
            "trackFiles": ordered_track_files,
            "sessionJsonPath": session_json_path,
            "projectFilePath": project_file_path,
            "srtPath": srt_path,
            "durationMs": resolver.ring.total_ms,
        }
    )
