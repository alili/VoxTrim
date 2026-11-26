#!/usr/bin/env python3
"""
iFLYTEK (科大讯飞) IAT v2 streaming ASR & s782b4996 voiceprint client for VoxTrim sidecar.
Uses pure Python stdlib + live_ws.SimpleWebSocket (zero extra third-party dependencies).
Credentials (APISecret) remain on the backend proxy; sidecar fetches short-lived signed wsUrl
via `/api/ai/xfyun/iat-auth` and proxies voiceprint calls via `/api/ai/xfyun/voiceprint`.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from email.utils import formatdate
from typing import Any, Callable, Dict, List, Optional, Tuple

from live_ws import SimpleWebSocket, WsClosed


def extract_xfyun_ws_text(ws_list: Any) -> str:
    if not isinstance(ws_list, list):
        return ""
    parts: List[str] = []
    for item in ws_list:
        if not isinstance(item, dict):
            continue
        cw = item.get("cw")
        if isinstance(cw, list) and cw:
            first = cw[0]
            if isinstance(first, dict):
                w = first.get("w")
                if isinstance(w, str):
                    parts.append(w)
    return "".join(parts)


def parse_xfyun_iat_wpgs(pages: Dict[int, str], result: Dict[str, Any]) -> str:
    """
    Applies iFLYTEK dynamic correction (`dwa: "wpgs"`) to `pages` in place
    and returns the assembled full transcript string so far.
    """
    if not isinstance(result, dict):
        return "".join(pages[k] for k in sorted(pages))

    sn = int(result.get("sn") or (max(pages.keys()) + 1 if pages else 1))
    pgs = str(result.get("pgs") or "").strip()
    text = extract_xfyun_ws_text(result.get("ws"))

    if pgs == "rpl":
        rg = result.get("rg")
        if isinstance(rg, list) and len(rg) >= 2:
            start_sn = int(rg[0])
            end_sn = int(rg[1])
            for key in list(pages.keys()):
                if start_sn <= key <= end_sn:
                    del pages[key]
    pages[sn] = text
    return "".join(pages[k] for k in sorted(pages))


def build_xfyun_local_signed_url(
    host: str,
    path: str,
    method: str,
    api_key: str,
    api_secret: str,
    protocol: str = "wss",
    date_str: Optional[str] = None,
) -> str:
    date_val = date_str or formatdate(usegmt=True)
    signature_origin = f"host: {host}\ndate: {date_val}\n{method.upper()} {path} HTTP/1.1"
    sig_sha = hmac.new(
        api_secret.strip().encode("utf-8"),
        signature_origin.encode("utf-8"),
        digestmod=hashlib.sha256,
    ).digest()
    signature = base64.b64encode(sig_sha).decode("ascii")
    authorization_origin = (
        f'api_key="{api_key.strip()}", algorithm="hmac-sha256", '
        f'headers="host date request-line", signature="{signature}"'
    )
    authorization = base64.b64encode(authorization_origin.encode("utf-8")).decode("ascii")
    qs = urllib.parse.urlencode(
        {
            "authorization": authorization,
            "date": date_val,
            "host": host,
        }
    )
    return f"{protocol}://{host}{path}?{qs}"


def request_xfyun_iat_auth(
    cloud_proxy_url: str,
    auth_token: str,
    timeout_sec: float = 12.0,
) -> Tuple[str, str]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    if not clean_proxy:
        app_id = os.environ.get("XFYUN_APP_ID", "").strip()
        api_key = os.environ.get("XFYUN_API_KEY", "").strip()
        api_secret = os.environ.get("XFYUN_API_SECRET", "").strip()
        if app_id and api_key and api_secret:
            return app_id, build_xfyun_local_signed_url(
                host="iat-api.xfyun.cn",
                path="/v2/iat",
                method="GET",
                api_key=api_key,
                api_secret=api_secret,
                protocol="wss",
            )
        raise RuntimeError("缺少云端代理地址，无法获取讯飞听写鉴权")

    req = urllib.request.Request(
        f"{clean_proxy}/api/ai/xfyun/iat-auth",
        data=b"{}",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {auth_token.strip()}",
            "User-Agent": "VoxTrim-Sidecar/3.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            data = json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
            msg = err_json.get("error") or err_body
        except Exception:
            msg = err_body
        raise RuntimeError(f"获取讯飞听写鉴权失败 ({exc.code}): {msg}") from exc
    except Exception as exc:
        raise RuntimeError(f"获取讯飞听写鉴权异常: {exc}") from exc

    app_id = str(data.get("appId") or "").strip()
    ws_url = str(data.get("wsUrl") or "").strip()
    if not app_id or not ws_url:
        raise RuntimeError("后端未返回有效的讯飞 appId 或 wsUrl")
    return app_id, ws_url


def call_xfyun_voiceprint(
    cloud_proxy_url: str,
    auth_token: str,
    func: str,
    payload: Dict[str, Any],
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    if not clean_proxy:
        raise RuntimeError("缺少云端代理地址，无法调用讯飞声纹接口")
    body = dict(payload)
    body["func"] = func
    return _request_cloud_json(
        url=f"{clean_proxy}/api/ai/xfyun/voiceprint",
        auth_token=auth_token,
        method="POST",
        body=body,
        err_prefix="讯飞声纹代理",
        timeout_sec=timeout_sec,
    )


def _request_cloud_json(
    url: str,
    auth_token: str,
    method: str = "GET",
    body: Optional[Dict[str, Any]] = None,
    err_prefix: str = "云端声纹接口",
    timeout_sec: float = 15.0,
) -> Dict[str, Any]:
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {auth_token.strip()}",
        "User-Agent": "VoxTrim-Sidecar/3.1",
    }
    data_bytes = (
        json.dumps(body, ensure_ascii=False).encode("utf-8")
        if body is not None
        else None
    )
    req = urllib.request.Request(
        url,
        data=data_bytes,
        headers=headers,
        method=method.upper(),
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return json.loads(raw)
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        try:
            err_json = json.loads(err_body)
            msg = err_json.get("error") or err_body
        except Exception:
            msg = err_body
        raise RuntimeError(f"{err_prefix}失败 ({exc.code}): {msg}") from exc
    except Exception as exc:
        raise RuntimeError(f"{err_prefix}异常: {exc}") from exc


def fetch_saved_xfyun_voiceprints(
    cloud_proxy_url: str,
    auth_token: str,
    timeout_sec: float = 12.0,
) -> List[Dict[str, Any]]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    clean_token = auth_token.strip()
    if not clean_proxy or not clean_token:
        return []
    try:
        res = _request_cloud_json(
            url=f"{clean_proxy}/api/ai/xfyun/voiceprints",
            auth_token=clean_token,
            method="GET",
            err_prefix="获取已保存声纹库",
            timeout_sec=timeout_sec,
        )
        profiles = res.get("profiles")
        return list(profiles) if isinstance(profiles, list) else []
    except Exception:
        return []


def enroll_xfyun_voiceprint_profile(
    cloud_proxy_url: str,
    auth_token: str,
    speaker_name: str,
    audio_b64: str,
    role: str = "guest",
    notes: str = "",
    sample_duration_ms: int = 0,
    source_label: str = "",
    profile_id: str = "",
    feature_id: str = "",
    project_name: str = "桌面端工程",
    timeout_sec: float = 20.0,
) -> Dict[str, Any]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    clean_token = auth_token.strip()
    if not clean_proxy:
        raise RuntimeError("缺少云端代理地址，无法保存讯飞声纹特征")
    if not clean_token:
        raise RuntimeError("请先登录声裁账号后再保存讯飞声纹特征")
    body: Dict[str, Any] = {
        "speakerName": speaker_name.strip(),
        "role": (role or "guest").strip() or "guest",
        "notes": notes.strip(),
        "audioBase64": audio_b64,
        "encoding": "raw",
        "sampleRate": 16000,
        "channels": 1,
        "bitDepth": 16,
        "sampleDurationMs": int(max(0, sample_duration_ms)),
        "sourceLabel": source_label.strip(),
        "projectName": project_name,
    }
    if profile_id.strip():
        body["profileId"] = profile_id.strip()
    if feature_id.strip():
        body["featureId"] = feature_id.strip()
    return _request_cloud_json(
        url=f"{clean_proxy}/api/ai/xfyun/voiceprints/enroll",
        auth_token=clean_token,
        method="POST",
        body=body,
        err_prefix="保存讯飞声纹特征",
        timeout_sec=timeout_sec,
    )


def match_xfyun_voiceprint_profiles(
    cloud_proxy_url: str,
    auth_token: str,
    audio_b64: str,
    top_k: int = 3,
    project_name: str = "桌面端工程",
    timeout_sec: float = 15.0,
) -> List[Dict[str, Any]]:
    clean_proxy = cloud_proxy_url.strip().rstrip("/")
    clean_token = auth_token.strip()
    if not clean_proxy or not clean_token or not audio_b64:
        return []
    res = _request_cloud_json(
        url=f"{clean_proxy}/api/ai/xfyun/voiceprints/match",
        auth_token=clean_token,
        method="POST",
        body={
            "audioBase64": audio_b64,
            "encoding": "raw",
            "sampleRate": 16000,
            "channels": 1,
            "bitDepth": 16,
            "topK": max(1, min(10, int(top_k))),
            "projectName": project_name,
        },
        err_prefix="检索已保存讯飞声纹",
        timeout_sec=timeout_sec,
    )
    matches = res.get("matches")
    return list(matches) if isinstance(matches, list) else []


def transcribe_pcm16_chunk_with_xfyun_iat(
    pcm16_bytes: bytes,
    app_id: str,
    ws_url: str,
    accent: str = "mandarin",
    language: str = "zh_cn",
    vad_eos: int = 5000,
    timeout_sec: float = 30.0,
    audio_encoding: str = "raw",
) -> str:
    if not pcm16_bytes:
        return ""
    ws = SimpleWebSocket.connect(ws_url, timeout=10.0)
    pages: Dict[int, str] = {}
    final_text = ""
    encoding_mode = "lame" if str(audio_encoding or "").strip().lower() == "lame" else "raw"
    try:
        frame_size = 1280 * 4 if encoding_mode == "lame" else 1280 * 8  # 320ms raw or compact MP3 frames
        total_len = len(pcm16_bytes)
        offset = 0
        first_frame = True

        while offset < total_len:
            end = min(total_len, offset + frame_size)
            chunk = pcm16_bytes[offset:end]
            audio_b64 = base64.b64encode(chunk).decode("ascii")
            if first_frame:
                business: Dict[str, Any] = {
                    "domain": "iat",
                    "language": language,
                    "vad_eos": vad_eos,
                    "dwa": "wpgs",
                }
                if language == "zh_cn" and accent:
                    business["accent"] = accent
                msg = {
                    "common": {"app_id": app_id},
                    "business": business,
                    "data": {
                        "status": 0,
                        "format": "audio/L16;rate=16000",
                        "encoding": encoding_mode,
                        "audio": audio_b64,
                    },
                }
                first_frame = False
            else:
                msg = {
                    "data": {
                        "status": 1,
                        "format": "audio/L16;rate=16000",
                        "encoding": encoding_mode,
                        "audio": audio_b64,
                    }
                }
            ws.send_text(json.dumps(msg, ensure_ascii=False))
            offset = end
            if offset < total_len:
                time.sleep(0.02)

        # Send final end-of-stream frame
        ws.send_text(
            json.dumps(
                {
                    "data": {
                        "status": 2,
                        "format": "audio/L16;rate=16000",
                        "encoding": encoding_mode,
                        "audio": "",
                    }
                }
            )
        )

        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            try:
                opcode, raw_payload = ws.recv()
            except WsClosed:
                break
            if opcode != 0x1 or not raw_payload:
                continue
            resp = json.loads(raw_payload.decode("utf-8", errors="replace"))
            code = int(resp.get("code") or 0)
            if code != 0:
                raise RuntimeError(f"讯飞听写返回错误 (code={code}): {resp.get('message')}")
            data = resp.get("data") or {}
            result = data.get("result")
            if result:
                final_text = parse_xfyun_iat_wpgs(pages, result)
            if int(data.get("status") or 0) == 2:
                break
    finally:
        ws.close()
    return final_text.strip()


def transcribe_buffer_with_xfyun(
    samples,
    track_label: str,
    pct_base: int,
    pct_span: int,
    cloud_proxy_url: str,
    auth_token: str,
    accent: str = "mandarin",
    initial_app_id: str = "",
    initial_ws_url: str = "",
    emit_progress: Optional[Callable[[int, str], None]] = None,
) -> List[Dict[str, Any]]:
    import numpy as np  # type: ignore
    import podcraft_ai

    norm_samples = podcraft_ai.normalize_for_asr(samples)
    raw_vad = podcraft_ai.segment_speech_with_silero_vad(norm_samples)
    # Keep each IAT session <= 42s (iFLYTEK IAT single-session hard limit is 60s)
    vad_segments = podcraft_ai.coalesce_vad_segments_for_cloud_asr(
        raw_vad,
        norm_samples,
        hard_max_sec=42.0,
    )
    if not vad_segments:
        return []

    total_segs = len(vad_segments)
    if emit_progress:
        emit_progress(
            pct_base,
            f"正在切分「{track_label}」人声片段并通过科大讯飞听写并发识别 ({total_segs} 段)...",
        )

    language = "en_us" if accent == "en_us" else "zh_cn"

    def _recognize_chunk(seg_idx: int, s_samp: int, e_samp: int) -> Tuple[int, str]:
        chunk = norm_samples[s_samp:e_samp]
        audio_fmt, audio_bytes = podcraft_ai.encode_compact_asr_audio(chunk, sample_rate=16000)
        if audio_fmt == "mp3":
            payload_bytes = audio_bytes
            audio_encoding = "lame"
        else:
            payload_bytes = np.clip(np.rint(chunk * 32767.0), -32768, 32767).astype("<i2").tobytes()
            audio_encoding = "raw"
        if seg_idx == 0 and initial_app_id and initial_ws_url:
            app_id, ws_url = initial_app_id, initial_ws_url
        else:
            app_id, ws_url = request_xfyun_iat_auth(cloud_proxy_url, auth_token)
        text = transcribe_pcm16_chunk_with_xfyun_iat(
            pcm16_bytes=payload_bytes,
            app_id=app_id,
            ws_url=ws_url,
            accent=accent,
            language=language,
            audio_encoding=audio_encoding,
        )
        return seg_idx, text

    texts_by_idx: Dict[int, str] = {}
    workers = min(2, max(1, total_segs))
    completed = 0
    with ThreadPoolExecutor(max_workers=workers) as executor:
        future_map = {
            executor.submit(_recognize_chunk, idx, s_samp, e_samp): idx
            for idx, (s_samp, e_samp) in enumerate(vad_segments)
        }
        try:
            for fut in as_completed(future_map):
                seg_idx, text = fut.result()
                texts_by_idx[seg_idx] = text
                completed += 1
                if emit_progress:
                    sub_pct = pct_base + int((completed / max(1, total_segs)) * pct_span)
                    emit_progress(
                        sub_pct,
                        f"讯飞听写「{track_label}」：已完成 {completed}/{total_segs} 个语音段...",
                    )
        except Exception:
            for pending_fut in future_map:
                pending_fut.cancel()
            raise

    all_tokens: List[Dict[str, Any]] = []
    for idx, (s_samp, e_samp) in enumerate(vad_segments):
        seg_text = texts_by_idx.get(idx, "")
        seg_start_ms = int(round((s_samp / 16000.0) * 1000.0))
        seg_end_ms = int(round((e_samp / 16000.0) * 1000.0))
        raw_toks, event_tag = podcraft_ai.tokenize_asr_text_into_units(seg_text)
        if not raw_toks and not event_tag:
            continue
        rel_ts = podcraft_ai.estimate_energy_weighted_timestamps(
            norm_samples[s_samp:e_samp], raw_toks
        )
        seg_tokens = podcraft_ai.postprocess_asr_tokens(
            raw_toks, rel_ts, seg_start_ms, seg_end_ms, event_tag=event_tag
        )
        all_tokens.extend(seg_tokens)

    return podcraft_ai.refine_tokens_with_16k_envelope(all_tokens, norm_samples)


def _group_tokens_into_utterances(
    raw_tokens: List[Dict[str, Any]],
    pause_gap_ms: int = 600,
    max_utt_ms: int = 7500,
) -> List[List[Dict[str, Any]]]:
    groups: List[List[Dict[str, Any]]] = []
    cur: List[Dict[str, Any]] = []
    for tok in raw_tokens:
        if not cur:
            cur.append(tok)
            continue
        gap = int(tok["startMs"]) - int(cur[-1]["endMs"])
        span = int(tok["endMs"]) - int(cur[0]["startMs"])
        if gap > pause_gap_ms or span > max_utt_ms:
            groups.append(cur)
            cur = [tok]
        else:
            cur.append(tok)
    if cur:
        groups.append(cur)
    return groups


def _extract_best_voiceprint_pcm16_b64(samples_16k, start_ms: int, end_ms: int) -> str:
    import numpy as np  # type: ignore

    s_samp = max(0, int(round((start_ms / 1000.0) * 16000.0)))
    e_samp = min(len(samples_16k), int(round((end_ms / 1000.0) * 16000.0)))
    seg = samples_16k[s_samp:e_samp]
    max_len = 5 * 16000
    if len(seg) > max_len:
        # Pick the 5s window with highest RMS energy
        best_start = 0
        best_energy = -1.0
        step = 16000
        for off in range(0, len(seg) - max_len + 1, step):
            win = seg[off : off + max_len]
            energy = float(np.mean(win * win))
            if energy > best_energy:
                best_energy = energy
                best_start = off
        seg = seg[best_start : best_start + max_len]
    pcm16 = np.clip(np.rint(seg * 32767.0), -32768, 32767).astype("<i2").tobytes()
    return base64.b64encode(pcm16).decode("ascii")


def extract_best_speaker_sample_pcm16_b64(
    samples_16k,
    segments_ms: Optional[List[Tuple[int, int]]] = None,
    target_sec: float = 4.5,
    min_sec: float = 1.0,
    max_sec: float = 5.0,
    min_rms: float = 0.003,
) -> Tuple[str, int]:
    """
    Extracts a clean 16kHz PCM16 voiceprint sample (default 1.0s~5.0s) from confirmed
    speaker segments or a whole track. Raises RuntimeError if insufficient voiced speech.
    """
    import numpy as np  # type: ignore

    if samples_16k is None or len(samples_16k) == 0:
        raise RuntimeError("音频为空，无法提取声纹特征")

    sr = 16000
    total_len = len(samples_16k)
    min_samples = max(1600, int(round(min_sec * sr)))
    max_samples = max(min_samples, int(round(max_sec * sr)))
    target_samples = min(max_samples, max(min_samples, int(round(target_sec * sr))))
    chosen_chunks: List[Any] = []

    if segments_ms:
        candidates: List[Tuple[float, Any]] = []
        for seg_item in segments_ms:
            if not seg_item or len(seg_item) < 2:
                continue
            s_ms, e_ms = int(seg_item[0]), int(seg_item[1])
            s_samp = max(0, int(round((s_ms / 1000.0) * sr)))
            e_samp = min(total_len, int(round((e_ms / 1000.0) * sr)))
            if e_samp - s_samp < int(0.3 * sr):
                continue
            chunk = samples_16k[s_samp:e_samp]
            rms = float(np.sqrt(np.mean(chunk * chunk)))
            if rms <= max(0.001, min_rms):
                continue
            candidates.append((rms, chunk))

        # Prefer a single continuous voiced segment >= 3.0s
        long_candidates = [c for c in candidates if len(c[1]) >= int(3.0 * sr)]
        if long_candidates:
            best_rms, best_chunk = max(long_candidates, key=lambda x: x[0])
            _ = best_rms
            if len(best_chunk) <= max_samples:
                chosen_chunks = [best_chunk]
            else:
                win_len = target_samples
                best_off = 0
                best_win_energy = -1.0
                step = int(0.5 * sr)
                for off in range(0, len(best_chunk) - win_len + 1, step):
                    win = best_chunk[off : off + win_len]
                    peak = float(np.max(np.abs(win)))
                    if peak >= 0.995:
                        continue
                    e = float(np.mean(win * win))
                    if e > best_win_energy:
                        best_win_energy = e
                        best_off = off
                chosen_chunks = [best_chunk[best_off : best_off + win_len]]
        elif candidates:
            # Concatenate highest-energy segments up to target_samples
            candidates.sort(key=lambda x: x[0], reverse=True)
            accum_len = 0
            for _rms, chunk in candidates:
                need = target_samples - accum_len
                if need <= 0:
                    break
                piece = chunk[:need] if len(chunk) > need else chunk
                chosen_chunks.append(piece)
                accum_len += len(piece)
    else:
        win_len = min(total_len, target_samples)
        if win_len >= min_samples:
            step = max(int(0.5 * sr), (total_len - win_len) // 600 if total_len > win_len else 1)
            best_off = 0
            best_score = -1.0
            offsets = list(range(0, max(1, total_len - win_len + 1), step))
            if not offsets:
                offsets = [0]
            for off in offsets:
                win = samples_16k[off : off + win_len]
                peak = float(np.max(np.abs(win)))
                rms = float(np.sqrt(np.mean(win * win)))
                voiced_ratio = float(np.mean(np.abs(win) > 0.015))
                clip_penalty = 0.5 if peak >= 0.995 else 1.0
                score = rms * (0.4 + voiced_ratio) * clip_penalty
                if score > best_score:
                    best_score = score
                    best_off = off
            chosen_chunks = [samples_16k[best_off : best_off + win_len]]

    if not chosen_chunks:
        raise RuntimeError("该发言人有效清晰人声不足 1 秒，无法提取声纹特征")

    if len(chosen_chunks) == 1:
        selected = np.asarray(chosen_chunks[0], dtype=np.float32)
    else:
        fade_len = min(int(0.015 * sr), 240)
        pieces: List[Any] = []
        for idx, ch in enumerate(chosen_chunks):
            arr = np.asarray(ch, dtype=np.float32).copy()
            if idx > 0 and len(arr) > fade_len * 2:
                ramp = np.linspace(0.0, 1.0, fade_len, dtype=np.float32)
                arr[:fade_len] *= ramp
            if idx < len(chosen_chunks) - 1 and len(arr) > fade_len * 2:
                ramp_out = np.linspace(1.0, 0.0, fade_len, dtype=np.float32)
                arr[-fade_len:] *= ramp_out
            pieces.append(arr)
        selected = np.concatenate(pieces)

    if len(selected) < min_samples:
        raise RuntimeError("该发言人有效清晰人声不足 1 秒，无法提取声纹特征")

    rms_val = float(np.sqrt(np.mean(selected * selected)))
    if rms_val < min_rms:
        raise RuntimeError("该发言人语音音量过低或为静音，无法提取有效声纹特征")

    # Mild gain normalization to target RMS ~0.12 without clipping
    if rms_val > 1e-4:
        gain = min(4.0, 0.12 / rms_val)
        peak = float(np.max(np.abs(selected)))
        if peak * gain > 0.92:
            gain = 0.92 / max(peak, 1e-4)
        selected = selected * gain

    pcm16 = np.clip(np.rint(selected * 32767.0), -32768, 32767).astype("<i2").tobytes()
    duration_ms = int(round((len(selected) / float(sr)) * 1000.0))
    return base64.b64encode(pcm16).decode("ascii"), duration_ms


def diarize_single_track_with_xfyun_voiceprint(
    samples_16k,
    raw_tokens: List[Dict[str, Any]],
    cloud_proxy_url: str,
    auth_token: str,
    max_speakers: int = 6,
    score_threshold: float = 0.62,
    project_name: str = "桌面端工程",
    use_saved_voiceprints: bool = True,
    saved_score_threshold: float = 0.65,
    speaker_meta_out: Optional[Dict[str, Dict[str, Any]]] = None,
) -> Tuple[List[str], List[Tuple[int, int, str]], Dict[str, List[Dict[str, Any]]]]:
    """
    Uses iFLYTEK s782b4996 voiceprint API to cluster single-file utterances into speakers,
    reusing user's saved persistent voiceprints when available and lazily creating a temporary
    group only for unknown speakers.
    """
    if not raw_tokens:
        return [], [], {}

    groups = _group_tokens_into_utterances(raw_tokens)
    if len(groups) < 2:
        return [], [], {}

    saved_profiles: List[Dict[str, Any]] = []
    if use_saved_voiceprints and cloud_proxy_url.strip() and auth_token.strip():
        saved_profiles = fetch_saved_xfyun_voiceprints(cloud_proxy_url, auth_token)

    group_id = f"vt_{hashlib.sha1(f'{time.time()}_{len(raw_tokens)}'.encode('utf-8')).hexdigest()[:12]}"
    temp_group_created = False
    temp_speaker_ids: List[str] = []
    speaker_order: List[str] = []
    assigned_speakers: List[Optional[str]] = [None] * len(groups)

    def _ensure_temp_group() -> None:
        nonlocal temp_group_created
        if temp_group_created:
            return
        call_xfyun_voiceprint(
            cloud_proxy_url,
            auth_token,
            "createGroup",
            {
                "groupId": group_id,
                "groupName": "VoxTrim Diarize Temp",
                "groupInfo": project_name[:80],
            },
        )
        temp_group_created = True

    try:
        for idx, grp in enumerate(groups):
            s_ms = int(grp[0]["startMs"])
            e_ms = int(grp[-1]["endMs"])
            dur_ms = e_ms - s_ms
            if dur_ms < 1600:
                continue

            audio_b64 = _extract_best_voiceprint_pcm16_b64(samples_16k, s_ms, e_ms)

            # 1. Try matching against user's saved persistent voiceprint library first
            if saved_profiles:
                try:
                    saved_matches = match_xfyun_voiceprint_profiles(
                        cloud_proxy_url,
                        auth_token,
                        audio_b64=audio_b64,
                        top_k=min(3, len(saved_profiles)),
                        project_name=project_name,
                    )
                except Exception:
                    saved_matches = []
                if saved_matches:
                    top_match = saved_matches[0]
                    top_score = float(top_match.get("score") or 0.0)
                    top_fid = str(top_match.get("featureId") or "").strip()
                    if top_fid and top_score >= saved_score_threshold:
                        spk_key = f"vp_{top_fid}"
                        if spk_key not in speaker_order:
                            speaker_order.append(spk_key)
                        assigned_speakers[idx] = spk_key
                        if speaker_meta_out is not None:
                            prev_meta = speaker_meta_out.get(spk_key)
                            if not prev_meta or top_score > float(prev_meta.get("score") or 0.0):
                                speaker_meta_out[spk_key] = {
                                    "name": str(top_match.get("speakerName") or spk_key),
                                    "role": str(top_match.get("role") or "guest"),
                                    "featureId": top_fid,
                                    "profileId": str(top_match.get("profileId") or ""),
                                    "score": round(top_score, 4),
                                }
                        continue

            # 2. Fallback to ephemeral per-file speaker clustering
            _ensure_temp_group()
            if not temp_speaker_ids:
                spk_id = "spk_1"
                call_xfyun_voiceprint(
                    cloud_proxy_url,
                    auth_token,
                    "createFeature",
                    {
                        "groupId": group_id,
                        "featureId": spk_id,
                        "featureInfo": f"Speaker 1 ({s_ms}ms)",
                        "audioBase64": audio_b64,
                        "encoding": "raw",
                        "sampleRate": 16000,
                        "channels": 1,
                        "bitDepth": 16,
                        "projectName": project_name,
                    },
                )
                temp_speaker_ids.append(spk_id)
                if spk_id not in speaker_order:
                    speaker_order.append(spk_id)
                assigned_speakers[idx] = spk_id
                continue

            search_res = call_xfyun_voiceprint(
                cloud_proxy_url,
                auth_token,
                "searchFea",
                {
                    "groupId": group_id,
                    "topK": min(3, len(temp_speaker_ids)),
                    "audioBase64": audio_b64,
                    "encoding": "raw",
                    "sampleRate": 16000,
                    "channels": 1,
                    "bitDepth": 16,
                    "projectName": project_name,
                },
            )
            score_list = (search_res.get("result") or {}).get("scoreList") or []
            best_item = score_list[0] if isinstance(score_list, list) and score_list else {}
            best_score = float(best_item.get("score") or 0.0)
            best_fid = str(best_item.get("featureId") or "").strip()

            if best_fid and best_score >= score_threshold:
                assigned_speakers[idx] = best_fid
            elif len(speaker_order) < max_speakers and dur_ms >= 2200:
                spk_id = f"spk_{len(temp_speaker_ids) + 1}"
                call_xfyun_voiceprint(
                    cloud_proxy_url,
                    auth_token,
                    "createFeature",
                    {
                        "groupId": group_id,
                        "featureId": spk_id,
                        "featureInfo": f"Speaker {len(temp_speaker_ids) + 1} ({s_ms}ms)",
                        "audioBase64": audio_b64,
                        "encoding": "raw",
                        "sampleRate": 16000,
                        "channels": 1,
                        "bitDepth": 16,
                        "projectName": project_name,
                    },
                )
                temp_speaker_ids.append(spk_id)
                if spk_id not in speaker_order:
                    speaker_order.append(spk_id)
                assigned_speakers[idx] = spk_id
            elif best_fid:
                assigned_speakers[idx] = best_fid
            else:
                assigned_speakers[idx] = temp_speaker_ids[0]
    finally:
        if temp_group_created:
            try:
                call_xfyun_voiceprint(
                    cloud_proxy_url,
                    auth_token,
                    "deleteGroup",
                    {"groupId": group_id},
                )
            except Exception:
                pass

    if len(speaker_order) < 2:
        return [], [], {}

    # Fill short unassigned segments from nearest neighbor
    last_spk = speaker_order[0]
    for i in range(len(assigned_speakers)):
        if assigned_speakers[i]:
            last_spk = assigned_speakers[i]  # type: ignore[assignment]
        else:
            assigned_speakers[i] = last_spk

    segments: List[Tuple[int, int, str]] = []
    tokens_by_speaker: Dict[str, List[Dict[str, Any]]] = {sp: [] for sp in speaker_order}
    for idx, grp in enumerate(groups):
        sp = assigned_speakers[idx] or speaker_order[0]
        s_ms = int(grp[0]["startMs"])
        e_ms = int(grp[-1]["endMs"])
        segments.append((s_ms, e_ms, sp))
        for tok in grp:
            t_copy = dict(tok)
            t_copy["speakerId"] = sp
            tokens_by_speaker[sp].append(t_copy)

    return speaker_order, segments, tokens_by_speaker


def identify_tracks_with_xfyun_voiceprint(
    tracks_samples: List[Dict[str, Any]],
    cloud_proxy_url: str,
    auth_token: str,
    score_threshold: float = 0.65,
    project_name: str = "桌面端工程",
) -> Dict[str, Dict[str, Any]]:
    """
    Matches each track's audio against the user's saved persistent xfyun voiceprint library.
    Each item in `tracks_samples` should have `trackId`, `samples16k`, and optional `segmentsMs`.
    """
    results: Dict[str, Dict[str, Any]] = {}
    if not tracks_samples:
        return results
    saved_profiles = fetch_saved_xfyun_voiceprints(cloud_proxy_url, auth_token)
    if not saved_profiles:
        return results

    for item in tracks_samples:
        tid = str(item.get("trackId") or "").strip()
        samples = item.get("samples16k")
        if not tid or samples is None:
            continue
        try:
            audio_b64, _dur_ms = extract_best_speaker_sample_pcm16_b64(
                samples,
                segments_ms=item.get("segmentsMs"),
            )
            matches = match_xfyun_voiceprint_profiles(
                cloud_proxy_url,
                auth_token,
                audio_b64=audio_b64,
                top_k=3,
                project_name=project_name,
            )
            if matches:
                top = matches[0]
                score = float(top.get("score") or 0.0)
                if score >= score_threshold:
                    results[tid] = {
                        "profileId": str(top.get("profileId") or ""),
                        "featureId": str(top.get("featureId") or ""),
                        "speakerName": str(top.get("speakerName") or ""),
                        "role": str(top.get("role") or "guest"),
                        "score": round(score, 4),
                    }
        except Exception:
            continue
    return results
