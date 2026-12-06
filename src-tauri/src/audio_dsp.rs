use crate::models::{
    ColdOpenRenderSpec, DetectedSpeechSegment, ImportProgressPayload, InspectProjectRequest,
    RenderMixRequest, RenderMixResponse, TimeRangeMs, TrackInspectionResult,
};
use hound::{SampleFormat, WavReader};
use rustfft::{num_complex::Complex, FftPlanner};
use std::f32::consts::PI;
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};

pub const SAMPLE_RATE: u32 = 48_000;
const INSPECT_RATE: u32 = 8_000;
const TARGET_TRACK_LUFS: f64 = -16.0;
const AUTO_GAIN_MIN_DB: f64 = -12.0;
const AUTO_GAIN_MAX_DB: f64 = 18.0;

#[derive(Clone, Copy)]
struct KWeightBiquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

fn k_weighting_biquads(sample_rate: f64) -> (KWeightBiquad, KWeightBiquad) {
    let fs = sample_rate.max(4000.0);
    // Stage 1: ITU-R BS.1770-4 High-shelf (~+4dB @ >1.5kHz)
    let f0_s1 = 1681.974450955533_f64;
    let db_gain = 3.999843853973347_f64;
    let q_s1 = 0.7071752369554196_f64;
    let k1 = (std::f64::consts::PI * f0_s1 / fs).tan();
    let vh = 10.0_f64.powf(db_gain / 20.0);
    let vb = vh.powf(0.4996667741545416);
    let a0_s1 = 1.0 + k1 / q_s1 + k1 * k1;
    let s1 = KWeightBiquad {
        b0: (vh + vb * k1 / q_s1 + k1 * k1) / a0_s1,
        b1: 2.0 * (k1 * k1 - vh) / a0_s1,
        b2: (vh - vb * k1 / q_s1 + k1 * k1) / a0_s1,
        a1: 2.0 * (k1 * k1 - 1.0) / a0_s1,
        a2: (1.0 - k1 / q_s1 + k1 * k1) / a0_s1,
    };

    // Stage 2: High-pass (RLB ~38Hz)
    let f0_s2 = 38.13547087602444_f64;
    let q_s2 = 0.5003270373238773_f64;
    let k2 = (std::f64::consts::PI * f0_s2 / fs).tan();
    let a0_s2 = 1.0 + k2 / q_s2 + k2 * k2;
    let s2 = KWeightBiquad {
        b0: 1.0 / a0_s2,
        b1: -2.0 / a0_s2,
        b2: 1.0 / a0_s2,
        a1: 2.0 * (k2 * k2 - 1.0) / a0_s2,
        a2: (1.0 - k2 / q_s2 + k2 * k2) / a0_s2,
    };

    (s1, s2)
}

fn compute_gated_lufs_from_100ms_energies(win_100ms_msq: &[f64]) -> f64 {
    if win_100ms_msq.is_empty() {
        return -70.0;
    }
    let mut blocks: Vec<(f64, f64)> = Vec::new();
    if win_100ms_msq.len() >= 4 {
        for i in 0..=win_100ms_msq.len() - 4 {
            let msq = (win_100ms_msq[i]
                + win_100ms_msq[i + 1]
                + win_100ms_msq[i + 2]
                + win_100ms_msq[i + 3])
                * 0.25;
            let lufs = -0.691 + 10.0 * msq.max(1e-12).log10();
            blocks.push((msq, lufs));
        }
    } else {
        let msq = win_100ms_msq.iter().sum::<f64>() / (win_100ms_msq.len() as f64);
        let lufs = -0.691 + 10.0 * msq.max(1e-12).log10();
        blocks.push((msq, lufs));
    }

    let abs_blocks: Vec<f64> = blocks
        .iter()
        .filter(|&&(_, lufs)| lufs > -70.0)
        .map(|&(msq, _)| msq)
        .collect();
    if abs_blocks.is_empty() {
        return -70.0;
    }
    let avg_abs = abs_blocks.iter().sum::<f64>() / (abs_blocks.len() as f64);
    let initial_lufs = -0.691 + 10.0 * avg_abs.max(1e-12).log10();
    if initial_lufs <= -68.0 {
        return -70.0;
    }

    let rel_threshold = initial_lufs - 10.0;
    let rel_blocks: Vec<f64> = blocks
        .iter()
        .filter(|&&(_, lufs)| lufs > -70.0 && lufs > rel_threshold)
        .map(|&(msq, _)| msq)
        .collect();
    if rel_blocks.is_empty() {
        initial_lufs
    } else {
        let avg_rel = rel_blocks.iter().sum::<f64>() / (rel_blocks.len() as f64);
        -0.691 + 10.0 * avg_rel.max(1e-12).log10()
    }
}

pub fn find_ffmpeg_bin() -> String {
    let mut candidates: Vec<String> = vec![
        "/opt/homebrew/bin/ffmpeg".to_string(),
        "/usr/local/bin/ffmpeg".to_string(),
        "/opt/local/bin/ffmpeg".to_string(),
    ];
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home_path = Path::new(&home);
        candidates.push(home_path.join(".local/bin/ffmpeg").to_string_lossy().to_string());
        candidates.push(home_path.join("bin/ffmpeg").to_string_lossy().to_string());
        #[cfg(target_os = "windows")]
        {
            candidates.push(home_path.join("scoop/shims/ffmpeg.exe").to_string_lossy().to_string());
        }
    }
    #[cfg(target_os = "windows")]
    {
        candidates.push(r"C:\ffmpeg\bin\ffmpeg.exe".to_string());
        candidates.push(r"C:\Program Files\ffmpeg\bin\ffmpeg.exe".to_string());
        candidates.push(r"C:\ProgramData\chocolatey\bin\ffmpeg.exe".to_string());
    }
    for candidate in candidates {
        if Path::new(&candidate).exists() {
            return candidate;
        }
    }
    "ffmpeg".to_string()
}

pub fn check_ffmpeg_available() -> (bool, String) {
    let bin = find_ffmpeg_bin();
    let mut cmd = Command::new(&bin);
    cmd.arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let ok = cmd.output().map(|o| o.status.success()).unwrap_or(false);
    (ok, bin)
}

pub fn find_ffprobe_bin() -> String {
    let mut candidates: Vec<String> = vec![
        "/opt/homebrew/bin/ffprobe".to_string(),
        "/usr/local/bin/ffprobe".to_string(),
        "/opt/local/bin/ffprobe".to_string(),
    ];
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home_path = Path::new(&home);
        candidates.push(home_path.join(".local/bin/ffprobe").to_string_lossy().to_string());
        candidates.push(home_path.join("bin/ffprobe").to_string_lossy().to_string());
        #[cfg(target_os = "windows")]
        {
            candidates.push(home_path.join("scoop/shims/ffprobe.exe").to_string_lossy().to_string());
        }
    }
    #[cfg(target_os = "windows")]
    {
        candidates.push(r"C:\ffmpeg\bin\ffprobe.exe".to_string());
        candidates.push(r"C:\Program Files\ffmpeg\bin\ffprobe.exe".to_string());
        candidates.push(r"C:\ProgramData\chocolatey\bin\ffprobe.exe".to_string());
    }
    for candidate in candidates {
        if Path::new(&candidate).exists() {
            return candidate;
        }
    }
    "ffprobe".to_string()
}

pub fn probe_duration_ms(file_path: &str) -> Option<i64> {
    let output = Command::new(find_ffprobe_bin())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args([
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            file_path,
        ])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&output.stdout);
    let secs: f64 = s.trim().parse().ok()?;
    if secs.is_finite() && secs > 0.0 {
        Some((secs * 1000.0).round() as i64)
    } else {
        None
    }
}

pub fn db_to_linear(db: f64) -> f32 {
    10.0_f64.powf(db / 20.0) as f32
}

/// Safe non-interactive FFmpeg normalizer (used during offline master bounce).
/// Passes `-nostdin` and `Stdio::null()` so FFmpeg can NEVER hang on SIGTTIN or stdout pipe!
pub fn normalize_to_wav48k(input_path: &str, out_wav_path: &str) -> Result<(), String> {
    if let Ok(reader) = WavReader::open(input_path) {
        let spec = reader.spec();
        if spec.sample_rate == SAMPLE_RATE
            && spec.channels == 1
            && spec.sample_format == SampleFormat::Int
            && spec.bits_per_sample == 16
        {
            if input_path != out_wav_path {
                fs::copy(input_path, out_wav_path).map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
    }

    if let Some(parent) = Path::new(out_wav_path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let output = Command::new(find_ffmpeg_bin())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-threads",
            "0",
            "-i",
            input_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-sample_fmt",
            "s16",
            out_wav_path,
        ])
        .output()
        .map_err(|e| format!("无法启动 ffmpeg ({}): {}", find_ffmpeg_bin(), e))?;

    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("音频转码失败 ({}): {}", input_path, err_msg.trim()));
    }
    Ok(())
}

/// Fast bulk WAV reader avoiding slow per-sample debug iterators on large PCM16 files.
pub fn read_wav_f32(path: &str) -> Result<Vec<f32>, String> {
    let reader = WavReader::open(path).map_err(|e| format!("读取 WAV 失败 {}: {}", path, e))?;
    let spec = reader.spec();
    let channels = spec.channels.max(1) as usize;

    // Fast path for standard 16-bit PCM WAV via raw chunk reading after header
    if spec.sample_format == SampleFormat::Int && spec.bits_per_sample == 16 {
        drop(reader);
        let mut file = BufReader::with_capacity(131_072, File::open(path).map_err(|e| e.to_string())?);
        let mut raw_bytes = Vec::new();
        file.read_to_end(&mut raw_bytes).map_err(|e| e.to_string())?;

        // Locate "data" chunk in RIFF WAV
        let mut data_offset = 44usize.min(raw_bytes.len());
        let mut pos = 12usize;
        while pos + 8 <= raw_bytes.len() {
            let chunk_id = &raw_bytes[pos..pos + 4];
            let chunk_sz = u32::from_le_bytes([
                raw_bytes[pos + 4],
                raw_bytes[pos + 5],
                raw_bytes[pos + 6],
                raw_bytes[pos + 7],
            ]) as usize;
            if chunk_id == b"data" {
                data_offset = pos + 8;
                break;
            }
            pos = pos.saturating_add(8).saturating_add(chunk_sz + (chunk_sz % 2));
        }

        let pcm_bytes = &raw_bytes[data_offset..];
        let frame_bytes = 2 * channels;
        let num_frames = pcm_bytes.len() / frame_bytes;
        let mut out = Vec::with_capacity(num_frames);
        let inv = 1.0_f32 / 32768.0;
        for frame in pcm_bytes.chunks_exact(frame_bytes) {
            let s = i16::from_le_bytes([frame[0], frame[1]]);
            out.push((s as f32) * inv);
        }
        return Ok(out);
    }

    let mut reader = WavReader::open(path).map_err(|e| e.to_string())?;
    match spec.sample_format {
        SampleFormat::Int => {
            let scale = (1_i64 << (spec.bits_per_sample.saturating_sub(1))) as f32;
            let raw: Result<Vec<i32>, _> = reader.samples::<i32>().collect();
            let raw = raw.map_err(|e| e.to_string())?;
            Ok(raw.chunks(channels).map(|ch| ch[0] as f32 / scale).collect())
        }
        SampleFormat::Float => {
            let raw: Result<Vec<f32>, _> = reader.samples::<f32>().collect();
            let raw = raw.map_err(|e| e.to_string())?;
            Ok(raw.chunks(channels).map(|ch| ch[0]).collect())
        }
    }
}

#[inline]
fn apply_soft_limiter_f32(s: f32, ceiling: f32) -> f32 {
    let limited = if s.abs() > ceiling {
        s.signum() * (ceiling + (1.0 - ceiling) * ((s.abs() - ceiling) / 0.5).tanh() * 0.08)
    } else {
        s
    };
    limited.clamp(-0.999, 0.999)
}

/// Directly loads any audio file into 48kHz mono f32 PCM in memory with zero temp WAV files.
/// Fast path reads 48kHz mono WAV directly from disk without spawning ffmpeg.
pub fn load_audio_48k_mono_f32(input_path: &str) -> Result<Vec<f32>, String> {
    if let Ok(reader) = WavReader::open(input_path) {
        let spec = reader.spec();
        if spec.sample_rate == SAMPLE_RATE && spec.channels == 1 {
            drop(reader);
            return read_wav_f32(input_path);
        }
    }

    let mut child = Command::new(find_ffmpeg_bin())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-threads",
            "0",
            "-i",
            input_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "48000",
            "-f",
            "f32le",
            "pipe:1",
        ])
        .spawn()
        .map_err(|e| format!("无法启动 ffmpeg 解码 {}: {}", input_path, e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 ffmpeg 解码输出流".to_string())?;
    let mut reader = BufReader::with_capacity(262_144, stdout);
    let mut raw_bytes = Vec::new();
    reader
        .read_to_end(&mut raw_bytes)
        .map_err(|e| format!("读取解码音频流失败: {}", e))?;

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("音频解码失败 ({}): {}", input_path, err_msg.trim()));
    }

    let n_samples = raw_bytes.len() / 4;
    let mut samples = Vec::with_capacity(n_samples);
    for chunk in raw_bytes.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(samples)
}

/// Streams f32 PCM through an ffmpeg audio filter graph in memory without temp files.
fn pipe_f32_through_ffmpeg_filter(samples: &[f32], af: &str) -> Result<Vec<f32>, String> {
    let mut child = Command::new(find_ffmpeg_bin())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-af",
            af,
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "1",
            "pipe:1",
        ])
        .spawn()
        .map_err(|e| format!("无法启动 ffmpeg 滤波: {}", e))?;

    let mut stdin = child
        .stdin
        .take()
        .ok_or_else(|| "无法打开 ffmpeg 输入管道".to_string())?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法打开 ffmpeg 输出管道".to_string())?;

    let out_bytes: Vec<u8> = std::thread::scope(|s| -> Result<Vec<u8>, String> {
        let writer_handle = s.spawn(move || -> Result<(), String> {
            let mut buf_writer = BufWriter::with_capacity(262_144, &mut stdin);
            let mut byte_chunk = Vec::with_capacity(65_536 * 4);
            for chunk in samples.chunks(65_536) {
                byte_chunk.clear();
                for &v in chunk {
                    byte_chunk.extend_from_slice(&v.to_le_bytes());
                }
                buf_writer
                    .write_all(&byte_chunk)
                    .map_err(|e| format!("写入 ffmpeg 管道失败: {}", e))?;
            }
            buf_writer
                .flush()
                .map_err(|e| format!("刷新 ffmpeg 管道失败: {}", e))?;
            drop(buf_writer);
            drop(stdin);
            Ok(())
        });

        let mut out_reader = BufReader::with_capacity(262_144, stdout);
        let mut buf = Vec::with_capacity(samples.len() * 4);
        out_reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("读取 ffmpeg 滤波输出失败: {}", e))?;

        writer_handle
            .join()
            .map_err(|_| "ffmpeg 管道写入线程异常".to_string())??;

        Ok(buf)
    })?;

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg 滤波处理失败: {}", err_msg.trim()));
    }

    let n_samples = out_bytes.len() / 4;
    let mut out_samples = Vec::with_capacity(n_samples);
    for chunk in out_bytes.chunks_exact(4) {
        out_samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(out_samples)
}

/// Encodes f32 PCM samples directly to MP3 via ffmpeg stdin pipe without temp WAV files.
fn encode_mp3_from_f32_pipe(samples: &[f32], output_path: &str) -> Result<(), String> {
    if let Some(parent) = Path::new(output_path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut child = Command::new(find_ffmpeg_bin())
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .args([
            "-nostdin",
            "-loglevel",
            "error",
            "-y",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-ac",
            "1",
            "-i",
            "pipe:0",
            "-codec:a",
            "libmp3lame",
            "-b:a",
            "192k",
            output_path,
        ])
        .spawn()
        .map_err(|e| format!("无法启动 ffmpeg MP3 编码: {}", e))?;

    {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| "无法打开 ffmpeg MP3 输入管道".to_string())?;
        let mut buf_writer = BufWriter::with_capacity(262_144, &mut stdin);
        let ceiling = db_to_linear(-1.0);
        let mut byte_chunk = Vec::with_capacity(65_536 * 4);
        for chunk in samples.chunks(65_536) {
            byte_chunk.clear();
            for &s in chunk {
                let clamped = apply_soft_limiter_f32(s, ceiling);
                byte_chunk.extend_from_slice(&clamped.to_le_bytes());
            }
            buf_writer
                .write_all(&byte_chunk)
                .map_err(|e| format!("写入 MP3 编码管道失败: {}", e))?;
        }
        buf_writer
            .flush()
            .map_err(|e| format!("刷新 MP3 编码管道失败: {}", e))?;
    }

    let output = child.wait_with_output().map_err(|e| e.to_string())?;
    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("导出 MP3 编码失败: {}", err_msg.trim()));
    }
    Ok(())
}

/// Fast buffered bulk WAV writer (16-bit PCM mono 48kHz) avoiding per-sample hound calls.
pub fn write_wav_f32(path: &str, samples: &[f32]) -> Result<(), String> {
    if let Some(parent) = Path::new(path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let file = File::create(path).map_err(|e| e.to_string())?;
    let mut writer = BufWriter::with_capacity(262_144, file);
    let data_bytes = (samples.len() as u64).saturating_mul(2);
    let data_size_u32 = data_bytes.min(u32::MAX as u64 - 36) as u32;
    let riff_size_u32 = data_size_u32.saturating_add(36);
    let byte_rate = SAMPLE_RATE * 2;

    let mut header = [0u8; 44];
    header[0..4].copy_from_slice(b"RIFF");
    header[4..8].copy_from_slice(&riff_size_u32.to_le_bytes());
    header[8..12].copy_from_slice(b"WAVE");
    header[12..16].copy_from_slice(b"fmt ");
    header[16..20].copy_from_slice(&16u32.to_le_bytes());
    header[20..22].copy_from_slice(&1u16.to_le_bytes()); // PCM
    header[22..24].copy_from_slice(&1u16.to_le_bytes()); // Mono
    header[24..28].copy_from_slice(&SAMPLE_RATE.to_le_bytes());
    header[28..32].copy_from_slice(&byte_rate.to_le_bytes());
    header[32..34].copy_from_slice(&2u16.to_le_bytes()); // Block align
    header[34..36].copy_from_slice(&16u16.to_le_bytes()); // Bits per sample
    header[36..40].copy_from_slice(b"data");
    header[40..44].copy_from_slice(&data_size_u32.to_le_bytes());
    writer.write_all(&header).map_err(|e| e.to_string())?;

    let ceiling = db_to_linear(-1.0);
    let mut byte_chunk = Vec::with_capacity(65_536 * 2);
    for chunk in samples.chunks(65_536) {
        byte_chunk.clear();
        for &s in chunk {
            let clamped = apply_soft_limiter_f32(s, ceiling);
            let pcm = (clamped * 32767.0) as i16;
            byte_chunk.extend_from_slice(&pcm.to_le_bytes());
        }
        writer.write_all(&byte_chunk).map_err(|e| e.to_string())?;
    }
    writer.flush().map_err(|e| e.to_string())?;
    Ok(())
}

struct StreamInspectSummary {
    duration_ms: i64,
    measured_lufs: f64,
    room_tone_range_ms: TimeRangeMs,
    peaks: Vec<f32>,
    detected_segments: Vec<DetectedSpeechSegment>,
    align_2khz_head: Vec<f32>, // Up to first 45s at 2kHz (max 90,000 floats = 360 KB!)
}

/// Streams any audio file (WAV/MP3/M4A/FLAC of any size, even 2+ hours) via 8kHz mono s16le pipe
/// in <0.5s with <10MB RAM, emitting smooth progress callbacks and never writing giant temp files!
fn stream_inspect_audio_8khz<F>(
    file_path: &str,
    mut on_progress: F,
) -> Result<StreamInspectSummary, String>
where
    F: FnMut(f64),
{
    if !Path::new(file_path).exists() {
        return Err(format!("音频文件不存在: {}", file_path));
    }

    let est_duration_ms = probe_duration_ms(file_path).unwrap_or(0);

    let mut child = Command::new(find_ffmpeg_bin())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args([
            "-nostdin",
            "-loglevel",
            "quiet",
            "-threads",
            "0",
            "-i",
            file_path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "8000",
            "-f",
            "s16le",
            "pipe:1",
        ])
        .spawn()
        .map_err(|e| format!("无法启动 ffmpeg 解码 {}: {}", file_path, e))?;

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "无法读取 ffmpeg 输出流".to_string())?;
    let mut reader = BufReader::with_capacity(65_536, stdout);

    // 100ms window at 8000 Hz = 800 samples (1600 bytes), split into ten 10ms sub-windows for syllable & gap-exact alignment
    let win_samples = (INSPECT_RATE as usize) / 10; // 800
    let tenth_win = (win_samples / 10).max(1); // 80 (10ms)
    let mut carry_samples: Vec<f32> = Vec::with_capacity(win_samples * 2);
    let mut sub_peaks_10ms: Vec<f32> = Vec::new();
    let mut window_rms_db: Vec<f64> = Vec::new();
    let mut k_win_msq: Vec<f64> = Vec::new();
    let (kw_s1, kw_s2) = k_weighting_biquads(INSPECT_RATE as f64);
    let mut kw_x1_s1 = 0.0_f64;
    let mut kw_x2_s1 = 0.0_f64;
    let mut kw_y1_s1 = 0.0_f64;
    let mut kw_y2_s1 = 0.0_f64;
    let mut kw_x1_s2 = 0.0_f64;
    let mut kw_x2_s2 = 0.0_f64;
    let mut kw_y1_s2 = 0.0_f64;
    let mut kw_y2_s2 = 0.0_f64;

    let mut quietest_msq = f64::MAX;
    let mut quietest_win_idx = 0usize;

    let max_align_2k_len = 45 * 2000; // 45s @ 2kHz
    let mut align_2khz_head: Vec<f32> = Vec::with_capacity(max_align_2k_len);
    let mut decimate_acc = 0.0_f32;
    let mut decimate_cnt = 0usize;

    let mut total_samples: u64 = 0;
    let mut read_buf = [0u8; 32_768];
    let mut leftover_byte: Option<u8> = None;
    let mut last_reported_pct = -1.0_f64;

    loop {
        let n = reader.read(&mut read_buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }

        let mut slice = &read_buf[..n];
        if let Some(prev_b) = leftover_byte.take() {
            let s = i16::from_le_bytes([prev_b, slice[0]]) as f32 / 32768.0;
            carry_samples.push(s);
            total_samples += 1;
            if align_2khz_head.len() < max_align_2k_len {
                decimate_acc += s;
                decimate_cnt += 1;
                if decimate_cnt == 4 {
                    align_2khz_head.push(decimate_acc * 0.25);
                    decimate_acc = 0.0;
                    decimate_cnt = 0;
                }
            }
            slice = &slice[1..];
        }

        if slice.len() % 2 == 1 {
            leftover_byte = Some(slice[slice.len() - 1]);
            slice = &slice[..slice.len() - 1];
        }

        for pair in slice.chunks_exact(2) {
            let s = i16::from_le_bytes([pair[0], pair[1]]) as f32 / 32768.0;
            carry_samples.push(s);
            total_samples += 1;

            if align_2khz_head.len() < max_align_2k_len {
                decimate_acc += s;
                decimate_cnt += 1;
                if decimate_cnt == 4 {
                    align_2khz_head.push(decimate_acc * 0.25);
                    decimate_acc = 0.0;
                    decimate_cnt = 0;
                }
            }
        }

        while carry_samples.len() >= win_samples {
            let win = &carry_samples[..win_samples];
            let mut sub_peaks = [0.0_f32; 10];
            let mut sub_sq = [0.0_f64; 10];
            let mut sum_sq = 0.0_f64;
            let mut k_sum_sq = 0.0_f64;
            for (idx_s, &v) in win.iter().enumerate() {
                let av = v.abs();
                let s_idx = (idx_s / tenth_win).min(9);
                if av > sub_peaks[s_idx] {
                    sub_peaks[s_idx] = av;
                }
                let vf = v as f64;
                let vsq = vf * vf;
                sub_sq[s_idx] += vsq;
                sum_sq += vsq;

                let y_s1 = kw_s1.b0 * vf + kw_s1.b1 * kw_x1_s1 + kw_s1.b2 * kw_x2_s1
                    - kw_s1.a1 * kw_y1_s1
                    - kw_s1.a2 * kw_y2_s1;
                kw_x2_s1 = kw_x1_s1;
                kw_x1_s1 = vf;
                kw_y2_s1 = kw_y1_s1;
                kw_y1_s1 = y_s1;

                let y_s2 = kw_s2.b0 * y_s1 + kw_s2.b1 * kw_x1_s2 + kw_s2.b2 * kw_x2_s2
                    - kw_s2.a1 * kw_y1_s2
                    - kw_s2.a2 * kw_y2_s2;
                kw_x2_s2 = kw_x1_s2;
                kw_x1_s2 = y_s1;
                kw_y2_s2 = kw_y1_s2;
                kw_y1_s2 = y_s2;

                k_sum_sq += y_s2 * y_s2;
            }
            let msq = sum_sq / (win_samples as f64);
            let db = 10.0 * msq.max(1e-10).log10();

            let win_idx = window_rms_db.len();
            if msq < quietest_msq {
                quietest_msq = msq;
                quietest_win_idx = win_idx;
            }
            k_win_msq.push(k_sum_sq / (win_samples as f64));
            for s_idx in 0..10 {
                let rms = (sub_sq[s_idx] / (tenth_win as f64)).sqrt() as f32;
                let blended = (0.62 * sub_peaks[s_idx] + 0.38 * (rms * 1.4142).min(1.0)).min(1.0);
                sub_peaks_10ms.push(blended);
            }
            window_rms_db.push(db);

            carry_samples.drain(..win_samples);
        }

        if est_duration_ms > 0 {
            let cur_ms = ((total_samples * 1000) / (INSPECT_RATE as u64)) as f64;
            let pct = (cur_ms / (est_duration_ms as f64) * 100.0).clamp(0.0, 99.0);
            if pct - last_reported_pct >= 5.0 {
                last_reported_pct = pct;
                on_progress(pct);
            }
        }
    }

    let status = child.wait().map_err(|e| e.to_string())?;
    if !status.success() && total_samples == 0 {
        return Err(format!("无法解码音频文件 (请检查格式是否损坏): {}", file_path));
    }
    on_progress(100.0);

    let duration_ms = (((total_samples * 1000) / (INSPECT_RATE as u64)) as i64).max(100);

    let raw_lufs = compute_gated_lufs_from_100ms_energies(&k_win_msq);
    let measured_lufs = if raw_lufs <= -68.0 {
        -24.0
    } else {
        (raw_lufs.clamp(-45.0, -5.0) * 10.0).round() / 10.0
    };

    let rt_start = (quietest_win_idx as i64) * 100;
    let room_tone_range_ms = TimeRangeMs {
        start_ms: rt_start,
        end_ms: (rt_start + 1000).min(duration_ms).max(rt_start + 100),
    };

    // Resample 10ms sub-peaks into ultra-dense display & alignment buckets (up to 120,000 buckets!)
    let num_buckets = sub_peaks_10ms.len().clamp(360, 120_000);
    let mut peaks = Vec::with_capacity(num_buckets);
    if sub_peaks_10ms.is_empty() {
        peaks.resize(360, 0.0);
    } else {
        let src_len = sub_peaks_10ms.len();
        for b in 0..num_buckets {
            let s = (b * src_len) / num_buckets;
            let e = (((b + 1) * src_len) / num_buckets).max(s + 1).min(src_len);
            let max_p = sub_peaks_10ms[s..e]
                .iter()
                .copied()
                .fold(0.0_f32, f32::max);
            peaks.push((max_p * 10000.0).round() / 10000.0);
        }
    }

    // Build acoustic VAD segments (100ms per window -> coalesce speech & >=500ms silences)
    let detected_segments = extract_vad_segments(&window_rms_db, duration_ms);

    Ok(StreamInspectSummary {
        duration_ms,
        measured_lufs,
        room_tone_range_ms,
        peaks,
        detected_segments,
        align_2khz_head,
    })
}

fn extract_vad_segments(window_rms_db: &[f64], total_duration_ms: i64) -> Vec<DetectedSpeechSegment> {
    if window_rms_db.is_empty() {
        return Vec::new();
    }
    // Dynamic noise-floor aware threshold
    let mut sorted = window_rms_db.to_vec();
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let floor_db = sorted[sorted.len() / 5];
    let threshold_db = (floor_db + 10.0).clamp(-44.0, -28.0);

    let mut raw_flags: Vec<bool> = window_rms_db.iter().map(|&db| db >= threshold_db).collect();

    // Bridge short <300ms (3 windows) micro-gaps inside continuous speech
    let mut idx = 0;
    while idx < raw_flags.len() {
        if !raw_flags[idx] {
            let gap_start = idx;
            while idx < raw_flags.len() && !raw_flags[idx] {
                idx += 1;
            }
            let gap_len = idx - gap_start;
            if gap_start > 0 && idx < raw_flags.len() && gap_len <= 3 {
                for f in &mut raw_flags[gap_start..idx] {
                    *f = true;
                }
            }
        } else {
            idx += 1;
        }
    }

    let mut segments = Vec::new();
    let mut seg_start_win = 0usize;
    let mut cur_speech = raw_flags[0];

    for (i, &flag) in raw_flags.iter().enumerate().skip(1) {
        if flag != cur_speech {
            let s_ms = (seg_start_win as i64) * 100;
            let e_ms = (i as i64) * 100;
            if e_ms > s_ms {
                segments.push(DetectedSpeechSegment {
                    start_ms: s_ms,
                    end_ms: e_ms,
                    is_silence: !cur_speech,
                });
            }
            seg_start_win = i;
            cur_speech = flag;
        }
    }

    let last_s_ms = (seg_start_win as i64) * 100;
    if total_duration_ms > last_s_ms {
        segments.push(DetectedSpeechSegment {
            start_ms: last_s_ms,
            end_ms: total_duration_ms,
            is_silence: !cur_speech,
        });
    }

    segments
}

/// GCC-PHAT directly on pre-decimated 2kHz buffers (`0.5ms` per bin).
pub fn compute_gcc_phat_from_2khz(ref_2k: &[f32], tgt_2k: &[f32]) -> i64 {
    let n_raw = ref_2k.len().max(tgt_2k.len()) * 2;
    if n_raw < 64 {
        return 0;
    }
    let n = n_raw.next_power_of_two();

    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n);
    let ifft = planner.plan_fft_inverse(n);

    let mut buf_r: Vec<Complex<f32>> = (0..n)
        .map(|i| Complex::new(*ref_2k.get(i).unwrap_or(&0.0), 0.0))
        .collect();
    let mut buf_t: Vec<Complex<f32>> = (0..n)
        .map(|i| Complex::new(*tgt_2k.get(i).unwrap_or(&0.0), 0.0))
        .collect();

    fft.process(&mut buf_r);
    fft.process(&mut buf_t);

    let mut cross: Vec<Complex<f32>> = buf_r
        .iter()
        .zip(buf_t.iter())
        .map(|(&r, &t)| {
            let prod = r * t.conj();
            let mag = prod.norm();
            if mag > 1e-6 {
                prod / mag
            } else {
                Complex::new(0.0, 0.0)
            }
        })
        .collect();

    ifft.process(&mut cross);

    let max_lag_bins = (10 * 2000).min(n / 2 - 1);
    let mut best_lag: isize = 0;
    let mut best_val = f32::MIN;

    for lag in -(max_lag_bins as isize)..=(max_lag_bins as isize) {
        let idx = if lag >= 0 {
            lag as usize
        } else {
            (n as isize + lag) as usize
        };
        let val = cross[idx].re;
        if val > best_val {
            best_val = val;
            best_lag = lag;
        }
    }

    ((best_lag as f64) * 0.5).round() as i64
}

pub fn compute_gcc_phat_offset_ms(reference: &[f32], target: &[f32], max_search_sec: usize) -> i64 {
    let decimate = 24usize; // 48kHz -> 2kHz
    let max_samples = SAMPLE_RATE as usize * max_search_sec;
    let ref_2k: Vec<f32> = reference
        .iter()
        .take(max_samples)
        .copied()
        .collect::<Vec<f32>>()
        .chunks(decimate)
        .map(|c| c.iter().sum::<f32>() / (c.len() as f32))
        .collect();
    let tgt_2k: Vec<f32> = target
        .iter()
        .take(max_samples)
        .copied()
        .collect::<Vec<f32>>()
        .chunks(decimate)
        .map(|c| c.iter().sum::<f32>() / (c.len() as f32))
        .collect();
    compute_gcc_phat_from_2khz(&ref_2k, &tgt_2k)
}

pub fn find_best_splice_index(samples: &[f32], target_idx: usize, radius: usize) -> usize {
    if samples.is_empty() {
        return 0;
    }
    let center = target_idx.min(samples.len().saturating_sub(1));
    let start = center.saturating_sub(radius);
    let end = (center + radius).min(samples.len().saturating_sub(2));
    if start >= end {
        return center;
    }

    let mut best_idx = center;
    let mut best_score = f32::MAX;
    let local_win = 48usize;

    for i in start..=end {
        let is_zero_cross = (samples[i] >= 0.0 && samples[i + 1] <= 0.0)
            || (samples[i] <= 0.0 && samples[i + 1] >= 0.0)
            || samples[i].abs() < 1e-4;
        let w_s = i.saturating_sub(local_win / 2);
        let w_e = (i + local_win / 2).min(samples.len());
        let local_abs: f32 =
            samples[w_s..w_e].iter().map(|x| x.abs()).sum::<f32>() / ((w_e - w_s).max(1) as f32);
        let penalty = if is_zero_cross { 0.0 } else { 0.05 };
        let dist_penalty =
            ((i as isize - center as isize).unsigned_abs() as f32 / (radius.max(1) as f32)) * 0.01;
        let score = local_abs + penalty + dist_penalty;
        if score < best_score {
            best_score = score;
            best_idx = i;
        }
    }
    best_idx
}

pub fn append_with_equal_power_crossfade(
    accumulated: &mut Vec<f32>,
    next_segment: &[f32],
    crossfade_samples: usize,
) {
    if accumulated.is_empty() {
        accumulated.extend_from_slice(next_segment);
        return;
    }
    if next_segment.is_empty() {
        return;
    }
    let xf = crossfade_samples
        .min(accumulated.len() / 2)
        .min(next_segment.len() / 2);
    if xf == 0 {
        accumulated.extend_from_slice(next_segment);
        return;
    }

    let tail_start = accumulated.len() - xf;
    for i in 0..xf {
        let tau = (i as f32) / (xf as f32);
        let gain_out = (0.5 * PI * tau).cos();
        let gain_in = (0.5 * PI * tau).sin();
        accumulated[tail_start + i] =
            accumulated[tail_start + i] * gain_out + next_segment[i] * gain_in;
    }
    accumulated.extend_from_slice(&next_segment[xf..]);
}

/// Phase-aligned adaptive crossfade across cut seams in offline bounce: searches ±5.5ms (264 samples)
/// into `next_segment` for maximum correlation / slope continuity with outgoing tail before crossfading.
pub fn append_with_phase_aligned_crossfade(
    accumulated: &mut Vec<f32>,
    next_segment: &[f32],
    crossfade_samples: usize,
) {
    if accumulated.is_empty() {
        accumulated.extend_from_slice(next_segment);
        return;
    }
    if next_segment.is_empty() {
        return;
    }
    let xf = crossfade_samples
        .min(accumulated.len() / 2)
        .min(next_segment.len() / 3);
    if xf == 0 {
        accumulated.extend_from_slice(next_segment);
        return;
    }

    let corr_win = 240usize.min(xf);
    let max_shift = 264usize.min(next_segment.len().saturating_sub(xf + 16));
    let tail_start = accumulated.len() - xf;

    let mut best_shift = 0usize;
    let mut best_corr = 0.0_f32;
    if max_shift >= 8 && corr_win >= 32 {
        let out_slice = &accumulated[tail_start..tail_start + corr_win];
        let out_e: f32 = out_slice.iter().map(|v| v * v).sum();
        if out_e > 1e-5 {
            let out_norm = out_e.sqrt();
            let y_prev = accumulated[tail_start];
            let mut best_score = f32::NEG_INFINITY;
            for shift in 0..=max_shift {
                let in_slice = &next_segment[shift..shift + corr_win];
                let mut dot = 0.0_f32;
                let mut in_e = 0.0_f32;
                for k in 0..corr_win {
                    dot += out_slice[k] * in_slice[k];
                    in_e += in_slice[k] * in_slice[k];
                }
                let denom = out_norm * in_e.sqrt();
                let corr = if denom > 1e-6 { dot / denom } else { 0.0 };
                let step_err = (in_slice[0] - y_prev).abs();
                let score = corr - 1.2 * step_err - 0.02 * (shift as f32 / max_shift as f32);
                if score > best_score {
                    best_score = score;
                    best_shift = shift;
                    best_corr = corr;
                }
            }
        }
    }

    let aligned = &next_segment[best_shift..];
    let xf_eff = xf.min(aligned.len());
    let alpha = best_corr.clamp(0.0, 1.0);
    for i in 0..xf_eff {
        let p = (i as f32 + 0.5) / (xf_eff as f32);
        let theta = 0.5 * PI * p;
        let w_out = (1.0 - alpha) * theta.cos() + alpha * (1.0 - p);
        let w_in = (1.0 - alpha) * theta.sin() + alpha * p;
        accumulated[tail_start + i] = accumulated[tail_start + i] * w_out + aligned[i] * w_in;
    }
    accumulated.extend_from_slice(&aligned[xf_eff..]);
}

pub fn inspect_and_align_project_with_progress<F>(
    req: &InspectProjectRequest,
    mut report_progress: F,
) -> Result<Vec<TrackInspectionResult>, String>
where
    F: FnMut(ImportProgressPayload),
{
    let total = req.tracks.len().max(1);
    let mut inspected_raw = Vec::with_capacity(req.tracks.len());
    let mut ref_2khz: Option<Vec<f32>> = None;

    for (idx, tr) in req.tracks.iter().enumerate() {
        report_progress(ImportProgressPayload {
            stage: "decode_inspect".into(),
            completed: idx,
            total,
            sub_percent: 0.0,
            message: format!("正在流式解析音轨 ({}/{}): {} ...", idx + 1, total, tr.name),
        });

        let tr_name = tr.name.clone();
        let summary = stream_inspect_audio_8khz(&tr.file_path, |sub_pct| {
            report_progress(ImportProgressPayload {
                stage: "decode_inspect".into(),
                completed: idx,
                total,
                sub_percent: sub_pct.clamp(0.0, 100.0) as f32,
                message: format!(
                    "正在解析波形与响度 ({}/{}): {} ({:.0}%)",
                    idx + 1,
                    total,
                    tr_name,
                    sub_pct
                ),
            });
        })?;

        if tr.is_ref {
            ref_2khz = Some(summary.align_2khz_head.clone());
        }
        inspected_raw.push((tr.clone(), summary));
    }

    // Fallback reference if user selected multi_device_align without a dedicated Ref track: align against track 0
    if ref_2khz.is_none() && req.recording_mode != "same_room_sync" {
        if let Some((_, first_sum)) = inspected_raw.first() {
            ref_2khz = Some(first_sum.align_2khz_head.clone());
        }
    }

    report_progress(ImportProgressPayload {
        stage: "align".into(),
        completed: total,
        total,
        sub_percent: 0.0,
        message: if req.recording_mode == "same_room_sync" {
            "同屋录制等长锁定完成".into()
        } else {
            "正在执行 GCC-PHAT 参考时钟互相关对齐...".into()
        },
    });

    let same_room = req.recording_mode == "same_room_sync";
    let mut results = Vec::with_capacity(inspected_raw.len());

    for (i, (tr, sum)) in inspected_raw.into_iter().enumerate() {
        let sync_offset_ms = if same_room || tr.is_ref || (i == 0 && ref_2khz.is_some()) {
            0
        } else if let Some(ref r2k) = ref_2khz {
            compute_gcc_phat_from_2khz(r2k, &sum.align_2khz_head)
        } else {
            0
        };

        let auto_gain_db = if tr.is_ref {
            0.0
        } else {
            ((TARGET_TRACK_LUFS - sum.measured_lufs).clamp(AUTO_GAIN_MIN_DB, AUTO_GAIN_MAX_DB) * 10.0)
                .round()
                / 10.0
        };

        results.push(TrackInspectionResult {
            id: tr.id,
            name: tr.name,
            role: tr.role,
            color: tr.color,
            // Preserve original file path directly so streaming player needs 0 disk copy!
            normalized_wav_path: tr.file_path,
            duration_ms: sum.duration_ms,
            sync_offset_ms,
            drift_ratio: 1.0,
            measured_lufs: sum.measured_lufs,
            auto_gain_db,
            room_tone_range_ms: sum.room_tone_range_ms,
            peaks: sum.peaks,
            detected_segments: sum.detected_segments,
            is_ref: tr.is_ref,
        });
    }

    Ok(results)
}

pub fn inspect_and_align_project(
    req: &InspectProjectRequest,
) -> Result<Vec<TrackInspectionResult>, String> {
    inspect_and_align_project_with_progress(req, |_| {})
}

fn slice_bgm_samples(samples: Vec<f32>, source_start_ms: Option<i64>, source_end_ms: Option<i64>) -> Vec<f32> {
    if samples.is_empty() {
        return samples;
    }
    let s_idx = source_start_ms
        .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
        .unwrap_or(0)
        .min(samples.len().saturating_sub(1));
    let e_idx = source_end_ms
        .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
        .unwrap_or(samples.len())
        .min(samples.len());
    if e_idx > s_idx + 480 {
        samples[s_idx..e_idx].to_vec()
    } else {
        samples
    }
}

fn render_cold_open_block(full_aligned_mix: &[f32], spec: &ColdOpenRenderSpec) -> (Vec<f32>, Vec<(usize, usize)>) {
    let has_clips = spec.enabled && !spec.clips.is_empty();
    let has_intro_vo = spec.intro_vo_wav_path.as_ref().map_or(false, |p| !p.trim().is_empty());
    let has_intro_bgm = spec.bgm_wav_path.as_ref().map_or(false, |p| !p.trim().is_empty());
    let explicit_prefix_samples = spec
        .prefix_duration_ms
        .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000);
    if !has_clips && !has_intro_vo && !has_intro_bgm && explicit_prefix_samples.unwrap_or(0) == 0 {
        return (Vec::new(), Vec::new());
    }

    // Pure Intro BGM mode (no highlights clips and no intro voiceover)
    if !has_clips && !has_intro_vo {
        let bgm_total_samples = ((spec.intro_bgm_duration_ms.unwrap_or(10_000).max(500) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let canvas_samples = explicit_prefix_samples
            .map(|p| if has_intro_bgm { p.max(bgm_total_samples) } else { p })
            .unwrap_or(bgm_total_samples);
        let mut voice_track = vec![0.0_f32; canvas_samples];
        let mut bgm_samples = spec
            .bgm_wav_path
            .as_ref()
            .and_then(|p| {
                let tmp_bgm = std::env::temp_dir().join(format!("podcraft_bgm_pure_{}.wav", std::process::id()));
                let tmp_str = tmp_bgm.to_string_lossy().to_string();
                normalize_to_wav48k(p, &tmp_str).ok()?;
                read_wav_f32(&tmp_str).ok()
            })
            .unwrap_or_default();

        if !bgm_samples.is_empty() {
            bgm_samples = slice_bgm_samples(bgm_samples, spec.intro_bgm_source_start_ms, spec.intro_bgm_source_end_ms);
            let _ = normalize_master_mix_loudness(&mut bgm_samples, -16.0, -1.0);
            let normal_g = db_to_linear(spec.normal_gain_db);
            let fade_in_len = ((spec.intro_bgm_fade_in_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
            let fade_out_len = ((spec.intro_bgm_fade_out_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
            let bgm_start = spec
                .intro_bgm_start_offset_ms
                .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
                .unwrap_or(0)
                .min(voice_track.len());
            let bgm_end = (bgm_start + bgm_total_samples).min(voice_track.len());
            let bgm_span = bgm_end.saturating_sub(bgm_start);

            for rel_i in 0..bgm_span {
                let mut edge_fade = 1.0_f32;
                if rel_i < fade_in_len {
                    edge_fade = (rel_i as f32) / (fade_in_len as f32);
                } else if bgm_span > fade_out_len && rel_i >= bgm_span - fade_out_len {
                    let rem = bgm_span - rel_i;
                    edge_fade = (rem as f32) / (fade_out_len as f32);
                }
                let bgm_val = bgm_samples[rel_i % bgm_samples.len()];
                voice_track[bgm_start + rel_i] = bgm_val * normal_g * edge_fade;
            }
        }
        return (voice_track, Vec::new());
    }

    let lead_samples = ((spec.intro_lead_in_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
    let tail_samples = ((spec.outro_tail_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
    let gap_samples = ((spec.gap_ms.max(200) as usize) * (SAMPLE_RATE as usize)) / 1000;

    let mut placed_segments: Vec<(usize, Vec<f32>)> = Vec::new();
    let mut cursor_samples = lead_samples;
    let mut max_clips_end = 0usize;

    if has_clips {
        for clip in &spec.clips {
            let s_idx = ((clip.source_start_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            let e_idx = ((clip.source_end_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            if s_idx < full_aligned_mix.len() && e_idx > s_idx {
                let clamped_e = e_idx.min(full_aligned_mix.len());
                let mut clip_buf = full_aligned_mix[s_idx..clamped_e].to_vec();
                if clip_buf.len() >= (SAMPLE_RATE as usize) / 10 {
                    let _ = normalize_master_mix_loudness(&mut clip_buf, -16.0, -1.0);
                }
                let start_idx = clip
                    .intro_start_ms
                    .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
                    .unwrap_or(cursor_samples);
                let end_idx = start_idx + clip_buf.len();
                if end_idx > max_clips_end {
                    max_clips_end = end_idx;
                }
                cursor_samples = end_idx + gap_samples;
                placed_segments.push((start_idx, clip_buf));
            }
        }
    }

    // Place Fixed Intro Voiceover at its timeline startOffsetMs (or after clips if omitted)
    if let Some(ref vo_path) = spec.intro_vo_wav_path {
        let vo_samples = (|| -> Option<Vec<f32>> {
            let tmp_vo = std::env::temp_dir().join(format!("podcraft_vo_{}.wav", std::process::id()));
            let tmp_str = tmp_vo.to_string_lossy().to_string();
            normalize_to_wav48k(vo_path, &tmp_str).ok()?;
            read_wav_f32(&tmp_str).ok()
        })();
        if let Some(mut vo_buf) = vo_samples {
            if !vo_buf.is_empty() {
                let _ = normalize_master_mix_loudness(&mut vo_buf, -16.0, -1.0);
                let vo_lead_gap = (350usize * (SAMPLE_RATE as usize)) / 1000;
                let default_vo_start = if max_clips_end > 0 {
                    max_clips_end + vo_lead_gap
                } else {
                    0
                };
                let vo_start_idx = spec
                    .intro_vo_start_offset_ms
                    .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
                    .unwrap_or(default_vo_start);
                placed_segments.push((vo_start_idx, vo_buf));
            }
        }
    }

    let max_voice_end = placed_segments
        .iter()
        .map(|(s, b)| s + b.len())
        .max()
        .unwrap_or(0);
    let mut total_samples = if let Some(prefix_samples) = explicit_prefix_samples {
        max_voice_end.max(prefix_samples)
    } else if max_voice_end > 0 {
        max_voice_end + tail_samples
    } else {
        0
    };

    if has_intro_bgm {
        let bgm_start_off = spec
            .intro_bgm_start_offset_ms
            .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
            .unwrap_or(0);
        let bgm_target_len = spec
            .intro_bgm_duration_ms
            .map(|ms| bgm_start_off + ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
            .unwrap_or(total_samples);
        if bgm_target_len > total_samples {
            total_samples = bgm_target_len;
        }
    }

    let mut voice_track = vec![0.0_f32; total_samples];
    let mut voice_active_mask = vec![false; total_samples];
    let mut voice_ranges: Vec<(usize, usize)> = Vec::new();
    let edge_fade_max = (10usize * (SAMPLE_RATE as usize)) / 1000; // 10ms anti-click fade

    for (start_idx, buf) in placed_segments {
        let len = buf.len();
        if len == 0 || start_idx >= voice_track.len() {
            continue;
        }
        let fade_len = edge_fade_max.min(len / 4);
        let usable = len.min(voice_track.len() - start_idx);
        voice_ranges.push((start_idx, start_idx + usable));
        for i in 0..usable {
            let mut env = 1.0_f32;
            if fade_len > 0 {
                if i < fade_len {
                    env = (i as f32) / (fade_len as f32);
                } else if i >= len - fade_len {
                    env = ((len - i) as f32) / (fade_len as f32);
                }
            }
            voice_track[start_idx + i] += buf[i] * env;
            voice_active_mask[start_idx + i] = true;
        }
    }

    let mut bgm_samples = spec
        .bgm_wav_path
        .as_ref()
        .and_then(|p| {
            let tmp_bgm = std::env::temp_dir().join("podcraft_bgm_norm.wav");
            let tmp_str = tmp_bgm.to_string_lossy().to_string();
            normalize_to_wav48k(p, &tmp_str).ok()?;
            read_wav_f32(&tmp_str).ok()
        })
        .unwrap_or_default();

    if !bgm_samples.is_empty() {
        bgm_samples = slice_bgm_samples(bgm_samples, spec.intro_bgm_source_start_ms, spec.intro_bgm_source_end_ms);
        let _ = normalize_master_mix_loudness(&mut bgm_samples, -16.0, -1.0);
        let normal_g = db_to_linear(spec.normal_gain_db);
        let ducked_g = db_to_linear(spec.ducked_gain_db);
        let fade_in_len = ((spec.intro_bgm_fade_in_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let fade_out_len = ((spec.intro_bgm_fade_out_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
        // 金句之前按设置的淡出时间提前开始 ducking，金句后按淡入时间恢复
        let lookahead = fade_out_len;
        let attack_tau = ((fade_out_len as f32) / (SAMPLE_RATE as f32) / 3.0).max(0.02);
        let release_tau = ((fade_in_len as f32) / (SAMPLE_RATE as f32) / 3.0).max(0.02);
        let coeff_attack = 1.0_f32 - (-1.0_f32 / (attack_tau * SAMPLE_RATE as f32)).exp();
        let coeff_release = 1.0_f32 - (-1.0_f32 / (release_tau * SAMPLE_RATE as f32)).exp();
        let mut current_g = normal_g;

        let active_bgm_start = spec
            .intro_bgm_start_offset_ms
            .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
            .unwrap_or(0)
            .min(voice_track.len());
        let bgm_target_len = spec.intro_bgm_duration_ms
            .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
            .unwrap_or_else(|| voice_track.len().saturating_sub(active_bgm_start));
        let active_bgm_end = (active_bgm_start + bgm_target_len).min(voice_track.len());
        let active_bgm_span = active_bgm_end.saturating_sub(active_bgm_start);

        for i in 0..voice_track.len() {
            let upcoming_end = (i + lookahead).min(voice_active_mask.len());
            let voice_soon = voice_active_mask[i..upcoming_end].iter().any(|&v| v);
            let target_g = if voice_soon { ducked_g } else { normal_g };
            let coeff = if target_g < current_g {
                coeff_attack
            } else {
                coeff_release
            };
            current_g += coeff * (target_g - current_g);

            if i < active_bgm_start || i >= active_bgm_end {
                continue;
            }

            let rel_i = i - active_bgm_start;
            let mut edge_fade = 1.0_f32;
            if rel_i < fade_in_len {
                edge_fade = (rel_i as f32) / (fade_in_len as f32);
            } else if active_bgm_span > fade_out_len && rel_i >= active_bgm_span - fade_out_len {
                let rem = active_bgm_span - rel_i;
                edge_fade = (rem as f32) / (fade_out_len as f32);
            }

            let bgm_val = bgm_samples[rel_i % bgm_samples.len()];
            voice_track[i] += bgm_val * current_g * edge_fade;
        }
    }

    // 合并后的片头区块整体对齐至 -16.0 LUFS / -1.0 dBTP 广播标准，避免叠加过冲
    if !voice_track.is_empty() && voice_track.iter().any(|&s| s.abs() > 1e-6) {
        let _ = normalize_master_mix_loudness(&mut voice_track, -16.0, -1.0);
    }

    (voice_track, voice_ranges)
}

/// Measures ITU-R BS.1770-4 / EBU R128 integrated loudness (LUFS) of 48kHz mono samples.
pub fn measure_integrated_lufs(samples: &[f32]) -> f64 {
    if samples.is_empty() {
        return -70.0;
    }

    // 1. Two-stage K-weighting IIR filter (calibrated for 48kHz sample rate)
    // Stage 1: High shelf filter (~+4dB @ 1.5kHz)
    let b0_s1 = 1.53512485958697_f64;
    let b1_s1 = -2.69169618940638_f64;
    let b2_s1 = 1.19839281085285_f64;
    let a1_s1 = -1.69065929318241_f64;
    let a2_s1 = 0.73248077421585_f64;

    // Stage 2: High pass filter (~38Hz RLB curve)
    let b0_s2 = 1.0_f64;
    let b1_s2 = -2.0_f64;
    let b2_s2 = 1.0_f64;
    let a1_s2 = -1.99004745483398_f64;
    let a2_s2 = 0.99007225036621_f64;

    let n = samples.len();
    let mut filtered = Vec::with_capacity(n);

    let mut x1_s1 = 0.0_f64;
    let mut x2_s1 = 0.0_f64;
    let mut y1_s1 = 0.0_f64;
    let mut y2_s1 = 0.0_f64;

    let mut x1_s2 = 0.0_f64;
    let mut x2_s2 = 0.0_f64;
    let mut y1_s2 = 0.0_f64;
    let mut y2_s2 = 0.0_f64;

    for &s in samples.iter() {
        let x = s as f64;
        let y_s1 = b0_s1 * x + b1_s1 * x1_s1 + b2_s1 * x2_s1 - a1_s1 * y1_s1 - a2_s1 * y2_s1;
        x2_s1 = x1_s1;
        x1_s1 = x;
        y2_s1 = y1_s1;
        y1_s1 = y_s1;

        let y_s2 = b0_s2 * y_s1 + b1_s2 * x1_s2 + b2_s2 * x2_s2 - a1_s2 * y1_s2 - a2_s2 * y2_s2;
        x2_s2 = x1_s2;
        x1_s2 = y_s1;
        y2_s2 = y1_s2;
        y1_s2 = y_s2;

        filtered.push(y_s2);
    }

    // 2. Gated block measurement (400ms window, 100ms hop)
    let block_size = (SAMPLE_RATE as usize * 400) / 1000; // 19200 samples @ 48kHz
    let hop_size = (SAMPLE_RATE as usize * 100) / 1000; // 4800 samples @ 48kHz

    let mut block_energies = Vec::new();
    if n >= block_size {
        for start in (0..=n - block_size).step_by(hop_size) {
            let slice = &filtered[start..start + block_size];
            let sum_sq: f64 = slice.iter().map(|&v| v * v).sum();
            let mean_sq = sum_sq / (block_size as f64);
            let lufs_unbounded = -0.691 + 10.0 * mean_sq.max(1e-12).log10();
            block_energies.push((mean_sq, lufs_unbounded));
        }
    } else {
        let sum_sq: f64 = filtered.iter().map(|&v| v * v).sum();
        let mean_sq = sum_sq / (n.max(1) as f64);
        let lufs_unbounded = -0.691 + 10.0 * mean_sq.max(1e-12).log10();
        block_energies.push((mean_sq, lufs_unbounded));
    }

    // Absolute threshold gating: -70.0 LUFS
    let abs_blocks: Vec<f64> = block_energies
        .iter()
        .filter(|&&(_, lufs)| lufs > -70.0)
        .map(|&(msq, _)| msq)
        .collect();

    let initial_lufs = if abs_blocks.is_empty() {
        -70.0
    } else {
        let avg_abs = abs_blocks.iter().sum::<f64>() / (abs_blocks.len() as f64);
        -0.691 + 10.0 * avg_abs.max(1e-12).log10()
    };

    if initial_lufs <= -68.0 {
        return initial_lufs;
    }

    // Relative threshold gating: Gamma_r = initial_lufs - 10.0 dB
    let rel_threshold_lufs = initial_lufs - 10.0;
    let rel_blocks: Vec<f64> = block_energies
        .iter()
        .filter(|&&(_, lufs)| lufs > -70.0 && lufs > rel_threshold_lufs)
        .map(|&(msq, _)| msq)
        .collect();

    if rel_blocks.is_empty() {
        initial_lufs
    } else {
        let avg_rel = rel_blocks.iter().sum::<f64>() / (rel_blocks.len() as f64);
        -0.691 + 10.0 * avg_rel.max(1e-12).log10()
    }
}

/// Broadcast-grade lookahead peak limiter: tames transient spikes smoothly to <= ceiling_linear
/// without pulling down the global loudness of surrounding speech.
fn apply_lookahead_peak_limiter(samples: &mut [f32], ceiling_linear: f32) {
    let n = samples.len();
    if n == 0 || ceiling_linear <= 0.0 {
        return;
    }

    // Quick check: if no sample exceeds ceiling, no limiting needed
    let max_abs = samples.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
    if max_abs <= ceiling_linear {
        return;
    }

    // 2ms lookahead @ 48kHz = 96 samples, ~35ms release
    let lookahead = ((SAMPLE_RATE as usize) * 2) / 1000;
    let release_coeff = (-1.0_f32 / (0.035_f32 * SAMPLE_RATE as f32)).exp();

    // Compute per-sample target gain over sliding lookahead window using monotonic deque O(n)
    let mut target_gains = vec![1.0_f32; n];
    let mut deque: std::collections::VecDeque<(usize, f32)> = std::collections::VecDeque::new();
    let init_end = lookahead.min(n);
    for (idx, &s) in samples.iter().enumerate().take(init_end) {
        let a = s.abs();
        while let Some(&(_, back_val)) = deque.back() {
            if back_val <= a {
                deque.pop_back();
            } else {
                break;
            }
        }
        deque.push_back((idx, a));
    }

    for i in 0..n {
        let add_idx = i + lookahead;
        if add_idx < n {
            let a = samples[add_idx].abs();
            while let Some(&(_, back_val)) = deque.back() {
                if back_val <= a {
                    deque.pop_back();
                } else {
                    break;
                }
            }
            deque.push_back((add_idx, a));
        }
        while let Some(&(front_idx, _)) = deque.front() {
            if front_idx < i {
                deque.pop_front();
            } else {
                break;
            }
        }
        let window_peak = deque.front().map(|&(_, v)| v).unwrap_or(0.0);
        if window_peak > ceiling_linear {
            target_gains[i] = ceiling_linear / window_peak;
        }
    }

    // Smooth gain envelope: instant attack (already ahead by 2ms), smooth release
    let mut env = 1.0_f32;
    let mut env_gains = vec![1.0_f32; n];
    for i in 0..n {
        let tg = target_gains[i];
        if tg < env {
            env = tg;
        } else {
            env = tg + (env - tg) * release_coeff;
        }
        env_gains[i] = env;
    }

    // Apply envelope + soft-knee safety guard so output strictly respects ceiling_linear
    for (s, g) in samples.iter_mut().zip(env_gains.iter()) {
        let limited = *s * *g;
        *s = limited.clamp(-ceiling_linear, ceiling_linear);
    }
}

/// Measures ITU-R BS.1770-4 / EBU R128 integrated loudness of audio samples,
/// and applies closed-loop mastering normalization gain towards target_lufs (e.g. -16.0 LUFS)
/// with broadcast-grade lookahead peak limiting to guarantee <= ceiling_db (e.g. -1.0 dBTP).
pub fn normalize_master_mix_loudness(
    samples: &mut [f32],
    target_lufs: f64,
    ceiling_db: f64,
) -> Result<(f64, f64), String> {
    if samples.is_empty() {
        return Ok((-70.0, 0.0));
    }

    let initial_lufs = measure_integrated_lufs(samples);
    if initial_lufs <= -68.0 {
        return Ok((initial_lufs, 0.0));
    }

    let ceiling_linear = db_to_linear(ceiling_db);

    // Closed-loop iterative gain + lookahead peak limiting (up to 4 passes)
    // so transient limiting never leaves the integrated loudness below target_lufs.
    let mut total_delta_db = 0.0_f64;
    for pass in 0..4 {
        let current_lufs = if pass == 0 {
            initial_lufs
        } else {
            measure_integrated_lufs(samples)
        };
        if current_lufs <= -68.0 {
            break;
        }
        let residual_db = target_lufs - current_lufs;
        if pass > 0 && residual_db.abs() <= 0.2 {
            break;
        }
        let step_db = if pass == 0 {
            residual_db.clamp(-24.0, 24.0)
        } else {
            residual_db.clamp(-12.0, 12.0)
        };
        let gain = 10.0_f64.powf(step_db / 20.0) as f32;
        for s in samples.iter_mut() {
            *s *= gain;
        }
        apply_lookahead_peak_limiter(samples, ceiling_linear);
        total_delta_db += step_db;
    }

    Ok((initial_lufs, total_delta_db))
}

#[derive(Debug, Clone, Copy)]
pub struct PcmBleedSimilarity {
    pub wave_ncc: f32,
    pub env_corr: f32,
    pub is_similar_bleed: bool,
}

/// 评估两路 48kHz PCM 切片的波形与包络相似度，用于主发言强力避让模式识别大音量同源串音。
pub fn compute_pcm_bleed_similarity(dom: &[f32], sec: &[f32]) -> PcmBleedSimilarity {
    let n = dom.len().min(sec.len());
    if n < 240 {
        return PcmBleedSimilarity {
            wave_ncc: 0.0,
            env_corr: 0.0,
            is_similar_bleed: false,
        };
    }

    // 1. 4x 降采样（12kHz）延迟容错归一化互相关（覆盖 ±8ms 同屋麦距）
    let m = n / 4;
    let mut ds_a = Vec::with_capacity(m);
    let mut ds_b = Vec::with_capacity(m);
    for i in 0..m {
        ds_a.push(dom[i * 4]);
        ds_b.push(sec[i * 4]);
    }

    let max_lag = 96usize.min(m / 3);
    let mut max_wave_ncc = 0.0_f32;
    let mut lag = -(max_lag as isize);
    while lag <= max_lag as isize {
        let start_a = if lag < 0 { (-lag) as usize } else { 0 };
        let start_b = if lag > 0 { lag as usize } else { 0 };
        let overlap = m.saturating_sub(start_a.max(start_b));
        if overlap >= 32 {
            let mut sum_a = 0.0_f64;
            let mut sum_b = 0.0_f64;
            for k in 0..overlap {
                sum_a += ds_a[start_a + k] as f64;
                sum_b += ds_b[start_b + k] as f64;
            }
            let mean_a = sum_a / overlap as f64;
            let mean_b = sum_b / overlap as f64;
            let mut dot = 0.0_f64;
            let mut ea = 0.0_f64;
            let mut eb = 0.0_f64;
            for k in 0..overlap {
                let da = ds_a[start_a + k] as f64 - mean_a;
                let db = ds_b[start_b + k] as f64 - mean_b;
                dot += da * db;
                ea += da * da;
                eb += db * db;
            }
            if ea > 1e-12 && eb > 1e-12 {
                let ncc = (dot.abs() / (ea * eb).sqrt()) as f32;
                if ncc > max_wave_ncc {
                    max_wave_ncc = ncc;
                }
            }
        }
        lag += 2;
    }

    // 2. 2.5ms 子帧 RMS 包络 Pearson 相关（应对房间混响导致的相位失真）
    let mut best_env_corr = 0.0_f32;
    const ENV_BLOCK: usize = 120;
    if n >= 720 {
        let num_blocks = (n / ENV_BLOCK).min(16);
        let mut env_a = Vec::with_capacity(num_blocks);
        let mut env_b = Vec::with_capacity(num_blocks);
        for b in 0..num_blocks {
            let s = b * ENV_BLOCK;
            let e = s + ENV_BLOCK;
            let mut sq_a = 0.0_f64;
            let mut sq_b = 0.0_f64;
            for idx in s..e {
                let va = dom[idx] as f64;
                let vb = sec[idx] as f64;
                sq_a += va * va;
                sq_b += vb * vb;
            }
            env_a.push((sq_a / ENV_BLOCK as f64).sqrt() as f32);
            env_b.push((sq_b / ENV_BLOCK as f64).sqrt() as f32);
        }

        let calc_cv = |v: &[f32]| -> f32 {
            let mean = v.iter().sum::<f32>() / (v.len().max(1) as f32);
            if mean <= 1e-6 {
                return 0.0;
            }
            let var = v.iter().map(|x| (x - mean) * (x - mean)).sum::<f32>() / (v.len() as f32);
            var.sqrt() / mean
        };

        if calc_cv(&env_a) >= 0.08 && calc_cv(&env_b) >= 0.08 {
            for elag in -2isize..=2isize {
                let sa = if elag < 0 { (-elag) as usize } else { 0 };
                let sb = if elag > 0 { elag as usize } else { 0 };
                let olen = num_blocks.saturating_sub(sa.max(sb));
                if olen < 4 {
                    continue;
                }
                let mean_a = env_a[sa..sa + olen].iter().sum::<f32>() / (olen as f32);
                let mean_b = env_b[sb..sb + olen].iter().sum::<f32>() / (olen as f32);
                let mut dot = 0.0_f64;
                let mut ea = 0.0_f64;
                let mut eb = 0.0_f64;
                for k in 0..olen {
                    let da = (env_a[sa + k] - mean_a) as f64;
                    let db = (env_b[sb + k] - mean_b) as f64;
                    dot += da * db;
                    ea += da * da;
                    eb += db * db;
                }
                if ea > 1e-12 && eb > 1e-12 {
                    let corr = (dot / (ea * eb).sqrt()) as f32;
                    if corr > best_env_corr {
                        best_env_corr = corr;
                    }
                }
            }
        }
    }

    let is_similar_bleed =
        max_wave_ncc >= 0.62 || (max_wave_ncc >= 0.38 && best_env_corr >= 0.78);

    PcmBleedSimilarity {
        wave_ncc: max_wave_ncc,
        env_corr: best_env_corr,
        is_similar_bleed,
    }
}

/// Precomputes a per-frame boolean mask for millisecond intervals in O(N_intervals) time.
fn build_interval_frame_mask<'a, I>(
    intervals: I,
    n_frames: usize,
    frame_step_ms: i64,
    pre_ms: i64,
    post_ms: i64,
) -> Vec<bool>
where
    I: IntoIterator<Item = (i64, i64)>,
{
    let mut mask = vec![false; n_frames];
    if n_frames == 0 || frame_step_ms <= 0 {
        return mask;
    }
    for (start_ms, end_ms) in intervals {
        let lo_ms = (start_ms - pre_ms).max(0);
        let hi_ms = end_ms + post_ms;
        if hi_ms < 0 || hi_ms < lo_ms {
            continue;
        }
        let s_idx = ((lo_ms + frame_step_ms - 1) / frame_step_ms) as usize;
        let e_idx = ((hi_ms / frame_step_ms) as usize).min(n_frames - 1);
        if s_idx <= e_idx && s_idx < n_frames {
            for flag in &mut mask[s_idx..=e_idx] {
                *flag = true;
            }
        }
    }
    mask
}

pub fn render_master_podcast_mix(req: &RenderMixRequest) -> Result<RenderMixResponse, String> {
    render_master_podcast_mix_with_progress(req, |_, _, _| {})
}

pub fn render_master_podcast_mix_with_progress<F>(
    req: &RenderMixRequest,
    mut on_progress: F,
) -> Result<RenderMixResponse, String>
where
    F: FnMut(u8, &str, &str),
{
    let speaker_tracks: Vec<&TrackInspectionResult> =
        req.tracks.iter().filter(|t| !t.is_ref).collect();
    if speaker_tracks.is_empty() {
        return Err("没有可导出的发言人音轨".into());
    }

    on_progress(15, "export_load", "正在并行读取并解码发言人音轨...");

    let raw_stems_res: Vec<Result<Vec<f32>, String>> = std::thread::scope(|s| {
        let handles: Vec<_> = speaker_tracks
            .iter()
            .map(|tr| s.spawn(move || load_audio_48k_mono_f32(&tr.normalized_wav_path)))
            .collect();
        handles
            .into_iter()
            .map(|h| {
                h.join()
                    .map_err(|_| "音轨解码线程异常".to_string())?
            })
            .collect()
    });

    let mut loaded_stems: Vec<(&TrackInspectionResult, Vec<f32>, Vec<f32>)> =
        Vec::with_capacity(speaker_tracks.len());
    let mut max_len = 0usize;

    for (tr, raw_res) in speaker_tracks.iter().zip(raw_stems_res) {
        let raw = raw_res?;

        let offset_samples = ((tr.sync_offset_ms as i128) * (SAMPLE_RATE as i128)) / 1000;
        let mut aligned = Vec::new();
        if offset_samples > 0 {
            aligned.resize(offset_samples as usize, 0.0);
            aligned.extend_from_slice(&raw);
        } else if offset_samples < 0 {
            let skip = (-offset_samples as usize).min(raw.len());
            aligned.extend_from_slice(&raw[skip..]);
        } else {
            aligned = raw;
        }

        let rt_s =
            ((tr.room_tone_range_ms.start_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let rt_e = ((tr.room_tone_range_ms.end_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let room_tone = if rt_s < aligned.len() && rt_e > rt_s {
            aligned[rt_s..rt_e.min(aligned.len())].to_vec()
        } else {
            vec![0.0002; SAMPLE_RATE as usize / 2]
        };

        if aligned.len() > max_len {
            max_len = aligned.len();
        }
        loaded_stems.push((tr, aligned, room_tone));
    }

    if max_len == 0 {
        return Err("音轨内容为空".into());
    }

    on_progress(35, "export_mix", "正在进行多轨门限防串音与混音合成...");

    let mut master_timeline = vec![0.0_f32; max_len];
    let default_room_tone = loaded_stems
        .first()
        .map(|(_, _, rt)| rt.clone())
        .unwrap_or_else(|| vec![0.00015_f32; 48_000]);
    let duck_linear = if req.auto_solo_mode == "hard_mute" {
        0.06_f32
    } else {
        db_to_linear(req.duck_attenuation_db).clamp(0.10, 0.55)
    };
    let single_bleed_gain = if req.auto_solo_mode == "hard_mute" {
        0.02_f32
    } else {
        (duck_linear * 0.45).clamp(0.045, 0.095)
    };
    let idle_noise_gain = if req.auto_solo_mode == "hard_mute" {
        0.18_f32
    } else {
        0.28_f32
    };
    let has_primary_spec = !req.primary_intervals.is_empty();
    let lookahead_ms = 100i64;
    let hold_ms = 200i64;
    let coeff_att = 1.0 - (-1.0 / (0.0025 * SAMPLE_RATE as f32)).exp();
    let coeff_rel = 1.0 - (-1.0 / (0.045 * SAMPLE_RATE as f32)).exp();
    let hpf_alpha = 0.988996_f32; // 85Hz 1st-order high-pass @ 48kHz

    let mut prep_stems: Vec<(String, Vec<f32>, Vec<f32>, f32)> =
        Vec::with_capacity(loaded_stems.len());
    for (tr, mut stem, room_tone) in loaded_stems {
        stem.resize(max_len, 0.0);
        // Apply 85Hz high-pass filter to clean low-frequency room rumble & DC offset
        let mut x1 = 0.0_f32;
        let mut y1 = 0.0_f32;
        for s in stem.iter_mut() {
            let x = *s;
            let y = hpf_alpha * (y1 + x - x1);
            x1 = x;
            y1 = y;
            *s = y;
        }
        let base_gain = if req.loudness_align_enabled {
            db_to_linear(tr.auto_gain_db + (req.target_lufs - (-16.0)))
        } else {
            1.0_f32
        };
        for m in req.track_mutes.iter().filter(|m| m.track_id == tr.id) {
            let ms = ((m.start_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            let me = ((m.end_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            for i in ms..me.min(stem.len()) {
                stem[i] = room_tone[i % room_tone.len()] * 0.25;
            }
        }
        prep_stems.push((tr.id.clone(), stem, room_tone, base_gain));
    }

    let n_stems = prep_stems.len();
    let mut gate_g = vec![-1.0_f32; n_stems];
    let mut noise_floor = vec![0.0025_f32; n_stems];
    let mut hold_frames_rem = vec![0usize; n_stems];
    let frame_step = 480usize; // 10ms
    let frame_step_ms = 10i64;
    let look_extra = 240usize; // 5ms lookahead
    let n_frames = (max_len + frame_step - 1) / frame_step;

    let laughter_mask = build_interval_frame_mask(
        req.active_intervals
            .iter()
            .filter(|iv| iv.is_laughter_or_overlap)
            .map(|iv| (iv.start_ms, iv.end_ms)),
        n_frames,
        frame_step_ms,
        lookahead_ms,
        hold_ms,
    );
    let stem_primary_masks: Vec<Vec<bool>> = prep_stems
        .iter()
        .map(|(id, _, _, _)| {
            if !has_primary_spec {
                vec![false; n_frames]
            } else {
                build_interval_frame_mask(
                    req.primary_intervals
                        .iter()
                        .filter(|iv| iv.track_id == *id)
                        .map(|iv| (iv.start_ms, iv.end_ms)),
                    n_frames,
                    frame_step_ms,
                    lookahead_ms,
                    hold_ms,
                )
            }
        })
        .collect();
    let stem_active_masks: Vec<Vec<bool>> = prep_stems
        .iter()
        .map(|(id, _, _, _)| {
            if req.auto_solo_mode == "off" || n_stems <= 1 {
                vec![false; n_frames]
            } else {
                build_interval_frame_mask(
                    req.active_intervals
                        .iter()
                        .filter(|iv| iv.track_id == *id)
                        .map(|iv| (iv.start_ms, iv.end_ms)),
                    n_frames,
                    frame_step_ms,
                    80,
                    180,
                )
            }
        })
        .collect();

    let mut rms_cur = vec![0.0_f32; n_stems];
    let mut rms_eff = vec![0.0_f32; n_stems];
    let mut primary_hit = vec![false; n_stems];

    for (frame_idx, chunk_start) in (0..max_len).step_by(frame_step).enumerate() {
        let chunk_end = (chunk_start + frame_step).min(max_len);
        let look_end = (chunk_end + look_extra).min(max_len);
        let chunk_len = (chunk_end - chunk_start).max(1) as f64;
        let mut max_rms = 0.0_f32;

        for (ti, (_id, stem, _rt, base_gain)) in prep_stems.iter().enumerate() {
            let mut sq_cur = 0.0_f64;
            for &s in &stem[chunk_start..chunk_end] {
                let gs = (s * *base_gain) as f64;
                sq_cur += gs * gs;
            }
            let r_cur = (sq_cur / chunk_len).sqrt() as f32;

            let mut sq_look = 0.0_f64;
            let l_tail = look_end.saturating_sub(chunk_end);
            if l_tail > 0 {
                for &s in &stem[chunk_end..look_end] {
                    let gs = (s * *base_gain) as f64;
                    sq_look += gs * gs;
                }
            }
            let r_look = if l_tail > 0 {
                (sq_look / l_tail as f64).sqrt() as f32
            } else {
                r_cur
            };
            let eff = r_cur.max(r_look);
            rms_cur[ti] = r_cur;
            rms_eff[ti] = eff;
            if eff > max_rms {
                max_rms = eff;
            }
            if r_cur < noise_floor[ti] {
                noise_floor[ti] = (0.75 * noise_floor[ti] + 0.25 * r_cur).max(0.0002);
            } else if r_cur < 0.016 {
                noise_floor[ti] = (0.992 * noise_floor[ti] + 0.008 * r_cur).min(0.008);
            }
        }

        let any_laughter = laughter_mask[frame_idx];
        let mut any_primary_now = false;
        let mut dom_ti = 0usize;
        let mut dom_loudness = -1.0_f32;
        for ti in 0..n_stems {
            let hit = stem_primary_masks[ti][frame_idx];
            primary_hit[ti] = hit;
            if hit {
                any_primary_now = true;
            }
            if rms_eff[ti] > dom_loudness {
                dom_loudness = rms_eff[ti];
                dom_ti = ti;
            }
        }
        if any_primary_now {
            let mut pri_best_ti: Option<usize> = None;
            let mut pri_best_rms = -1.0_f32;
            for ti in 0..n_stems {
                if primary_hit[ti] && rms_eff[ti] >= max_rms * 0.80 && rms_eff[ti] > pri_best_rms {
                    pri_best_rms = rms_eff[ti];
                    pri_best_ti = Some(ti);
                }
            }
            if let Some(pti) = pri_best_ti {
                dom_ti = pti;
            }
        }

        for (ti, (_id, stem, room_tone, base_gain)) in prep_stems.iter().enumerate() {
            let eff = rms_eff[ti];
            let floor_thr = (noise_floor[ti] * 3.1).max(0.011);
            let dom_ratio = if max_rms > 1e-6 { eff / max_rms } else { 1.0 };
            let sub_len = chunk_end - chunk_start;

            let mut target_gate = if req.auto_solo_mode == "off" || n_stems <= 1 {
                1.0_f32
            } else {
                let transcript_active = stem_active_masks[ti][frame_idx];
                let indep_speech = eff >= floor_thr && (max_rms < 0.018 || dom_ratio >= 0.35);

                if any_primary_now {
                    if primary_hit[ti] {
                        if eff >= floor_thr * 0.7 || transcript_active {
                            1.0
                        } else {
                            idle_noise_gain.max(0.45)
                        }
                    } else if max_rms >= 0.016 && dom_ratio < 0.35 {
                        hold_frames_rem[ti] = 0;
                        single_bleed_gain
                    } else if eff >= 0.014 || (transcript_active && eff >= 0.008) {
                        hold_frames_rem[ti] = 7_680;
                        1.0
                    } else if hold_frames_rem[ti] > 0 && dom_ratio >= 0.22 {
                        hold_frames_rem[ti] = hold_frames_rem[ti].saturating_sub(sub_len);
                        1.0
                    } else {
                        hold_frames_rem[ti] = 0;
                        single_bleed_gain
                    }
                } else if any_laughter {
                    if eff >= floor_thr * 0.8 || dom_ratio >= 0.28 {
                        1.0
                    } else {
                        single_bleed_gain
                    }
                } else if max_rms >= 0.014 {
                    if dom_ratio >= 0.70 || indep_speech {
                        hold_frames_rem[ti] = 7_680;
                        1.0
                    } else if hold_frames_rem[ti] > 0 && dom_ratio >= 0.22 {
                        hold_frames_rem[ti] = hold_frames_rem[ti].saturating_sub(sub_len);
                        1.0
                    } else {
                        hold_frames_rem[ti] = 0;
                        single_bleed_gain
                    }
                } else {
                    hold_frames_rem[ti] = hold_frames_rem[ti].saturating_sub(sub_len);
                    if hold_frames_rem[ti] > 0 {
                        1.0
                    } else {
                        idle_noise_gain
                    }
                }
            };

            if req.auto_solo_mode == "hard_mute"
                && n_stems > 1
                && max_rms >= 0.014
                && ti != dom_ti
                && target_gate > single_bleed_gain + 0.05
                && eff >= floor_thr * 0.8
            {
                let win_start = chunk_start.saturating_sub(960);
                let sim = compute_pcm_bleed_similarity(
                    &prep_stems[dom_ti].1[win_start..chunk_end],
                    &stem[win_start..chunk_end],
                );
                if sim.is_similar_bleed {
                    hold_frames_rem[ti] = 0;
                    target_gate = single_bleed_gain;
                }
            }

            let mut g = if gate_g[ti] < 0.0 { target_gate } else { gate_g[ti] };
            let coeff = if target_gate > g { coeff_att } else { coeff_rel };
            for i in chunk_start..chunk_end {
                g += coeff * (target_gate - g);
                let sample = stem[i] * *base_gain * g;
                let bed = if req.auto_solo_mode == "hard_mute" && g < 0.03 {
                    room_tone[i % room_tone.len()] * 0.2
                } else {
                    0.0
                };
                master_timeline[i] += sample + bed;
            }
            gate_g[ti] = g;
        }
    }

    let fade_bleep = 480usize;
    for red in &req.redactions {
        let rs = ((red.start_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let re = (((red.end_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
            .min(master_timeline.len());
        if re <= rs {
            continue;
        }
        if red.style == "reverse_blur" {
            master_timeline[rs..re].reverse();
            for s in &mut master_timeline[rs..re] {
                *s *= 0.45;
            }
        } else if red.style == "room_tone_mute" {
            for s in &mut master_timeline[rs..re] {
                *s = 0.0003;
            }
        } else {
            let amp = db_to_linear(-14.0);
            let span_len = re - rs;
            for (k, s) in master_timeline[rs..re].iter_mut().enumerate() {
                let mut env = 1.0_f32;
                if k < fade_bleep {
                    env = (k as f32) / (fade_bleep as f32);
                } else if span_len > fade_bleep && k >= span_len - fade_bleep {
                    env = ((span_len - k) as f32) / (fade_bleep as f32);
                }
                let phase = 2.0 * PI * 1000.0 * ((k as f32) / (SAMPLE_RATE as f32));
                *s = phase.sin() * amp * env;
            }
        }
    }

    on_progress(55, "export_edit", "正在执行气口剪辑拼接与垫乐混音...");

    let (cold_open_pcm, mut voice_ranges) = render_cold_open_block(&master_timeline, &req.cold_open);
    let cold_open_duration_ms = ((cold_open_pcm.len() as i64) * 1000) / (SAMPLE_RATE as i64);

    let mut edited_body: Vec<f32> = Vec::new();
    let snap_radius = (20usize * (SAMPLE_RATE as usize)) / 1000;

    if req.keep_segments.is_empty() {
        edited_body.extend_from_slice(&master_timeline);
    } else {
        for seg in &req.keep_segments {
            let raw_s = ((seg.source_start_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            let raw_e = ((seg.source_end_ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000;
            if raw_s >= master_timeline.len() || raw_e <= raw_s {
                continue;
            }
            let snapped_s = find_best_splice_index(&master_timeline, raw_s, snap_radius);
            let snapped_e = find_best_splice_index(
                &master_timeline,
                raw_e.min(master_timeline.len() - 1),
                snap_radius,
            );
            if snapped_e <= snapped_s {
                continue;
            }
            let xf_samples =
                ((seg.crossfade_ms.clamp(16, 80) as usize) * (SAMPLE_RATE as usize)) / 1000;
            append_with_phase_aligned_crossfade(
                &mut edited_body,
                &master_timeline[snapped_s..snapped_e],
                xf_samples,
            );

            if seg.pause_after_ms > 0 {
                let pause_samples =
                    ((seg.pause_after_ms as usize) * (SAMPLE_RATE as usize)) / 1000;
                if pause_samples > 0 && !default_room_tone.is_empty() {
                    let rt_len = default_room_tone.len();
                    let rt_slice: Vec<f32> = (0..pause_samples)
                        .map(|i| default_room_tone[i % rt_len] * 0.35)
                        .collect();
                    let rt_xf = (240usize).min(pause_samples / 4);
                    append_with_equal_power_crossfade(&mut edited_body, &rt_slice, rt_xf);
                }
            }
        }
    }

    let mut final_mix = cold_open_pcm;
    let body_start_idx = final_mix.len();
    if !edited_body.is_empty() {
        if req.cold_open.prefix_duration_ms.is_some() {
            final_mix.extend_from_slice(&edited_body);
        } else {
            append_with_equal_power_crossfade(&mut final_mix, &edited_body, 1200);
        }
    }

    // =========================================================================
    // 片尾 BGM 混音叠加（支持截取区间、起止位置、广播级 -16 LUFS 对齐与自动人声避让）
    // =========================================================================
    // 统一等价 BGM 片段混音（支持多个 BGM 或同一 BGM 多次使用，独立位置与截取长度，超出片尾自动延长）
    // =========================================================================
    let speech_end_idx = final_mix.len();
    if speech_end_idx > body_start_idx {
        // 正式内容作为单一连续整体做避让：内部哪怕存在静止/停顿，也不会被 ducking 填充
        voice_ranges.push((body_start_idx, speech_end_idx));
    }
    let mix_bgm_clip_into_final = |final_mix: &mut Vec<f32>, clip: &crate::models::OutroBgmRenderSpec, _idx: usize| {
        if !clip.enabled || final_mix.is_empty() {
            return;
        }
        let Some(ref p) = clip.bgm_wav_path else {
            return;
        };
        let Ok(mut bgm_samples) = load_audio_48k_mono_f32(p) else {
            return;
        };
        if bgm_samples.is_empty() {
            return;
        }
        bgm_samples = slice_bgm_samples(bgm_samples, clip.source_start_ms, clip.source_end_ms);
        if bgm_samples.is_empty() {
            return;
        }
        let _ = normalize_master_mix_loudness(&mut bgm_samples, -16.0, -1.0);

        let default_win_ms = ((speech_end_idx as f64 / SAMPLE_RATE as f64) * 0.18).clamp(6.0, 20.0) * 1000.0;
        let clip_dur_samples = ((clip.duration_ms.unwrap_or(default_win_ms as i64).max(500) as usize)
            * (SAMPLE_RATE as usize))
            / 1000;
        let start_idx = if let Some(from_end_ms) = clip.offset_from_end_ms {
            if from_end_ms >= 0 {
                let back_samples = ((from_end_ms as usize) * (SAMPLE_RATE as usize)) / 1000;
                speech_end_idx.saturating_sub(back_samples)
            } else {
                let fwd_samples = (((-from_end_ms) as usize) * (SAMPLE_RATE as usize)) / 1000;
                speech_end_idx + fwd_samples
            }
        } else {
            clip.start_offset_ms
                .map(|ms| ((ms.max(0) as usize) * (SAMPLE_RATE as usize)) / 1000)
                .unwrap_or_else(|| speech_end_idx.saturating_sub(clip_dur_samples))
        };
        let end_idx = start_idx + clip_dur_samples;
        if end_idx > final_mix.len() {
            final_mix.resize(end_idx, 0.0);
        }
        let span = end_idx.saturating_sub(start_idx);
        if span == 0 {
            return;
        }

        let normal_g = db_to_linear(clip.normal_gain_db);
        let ducked_g = db_to_linear(clip.ducked_gain_db);
        let fade_in_len = ((clip.fade_in_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let fade_out_len = ((clip.fade_out_ms.unwrap_or(800).max(50) as usize) * (SAMPLE_RATE as usize)) / 1000;
        let lookahead = fade_out_len.min(span);
        let attack_tau = ((fade_out_len as f32) / (SAMPLE_RATE as f32) / 3.0).max(0.02);
        let release_tau = ((fade_in_len as f32) / (SAMPLE_RATE as f32) / 3.0).max(0.02);
        let coeff_attack = 1.0_f32 - (-1.0_f32 / (attack_tau * SAMPLE_RATE as f32)).exp();
        let coeff_release = 1.0_f32 - (-1.0_f32 / (release_tau * SAMPLE_RATE as f32)).exp();

        // 仅金句间隙与正片结束后的区域保持未避让；正片整体与每段金句/口播保持持续避让
        let mut voice_mask = vec![false; span];
        for &(vs, ve) in &voice_ranges {
            if ve <= start_idx || vs >= end_idx {
                continue;
            }
            let local_s = vs.saturating_sub(start_idx);
            let local_e = (ve - start_idx).min(span);
            for f in &mut voice_mask[local_s..local_e] {
                *f = true;
            }
        }

        let mut current_g = normal_g;
        for rel_i in 0..span {
            let upcoming = (rel_i + lookahead).min(span);
            let voice_soon = voice_mask[rel_i..upcoming].iter().any(|&v| v);
            let target_g = if voice_soon { ducked_g } else { normal_g };
            let coeff = if target_g < current_g { coeff_attack } else { coeff_release };
            current_g += coeff * (target_g - current_g);

            let mut edge_fade = 1.0_f32;
            if rel_i < fade_in_len {
                edge_fade = (rel_i as f32) / (fade_in_len as f32);
            } else if span > fade_out_len && rel_i >= span - fade_out_len {
                edge_fade = ((span - rel_i) as f32) / (fade_out_len as f32);
            }
            let bgm_val = bgm_samples[rel_i % bgm_samples.len()];
            final_mix[start_idx + rel_i] += bgm_val * current_g * edge_fade;
        }
    };

    if !req.bgm_clips.is_empty() {
        for (idx, clip) in req.bgm_clips.iter().enumerate() {
            mix_bgm_clip_into_final(&mut final_mix, clip, idx);
        }
    } else if let Some(ref outro) = req.outro_bgm {
        mix_bgm_clip_into_final(&mut final_mix, outro, 0);
    }

    // 若开启去口水音/高通降噪，先在响度标准化之前通过内存管道执行，避免大文件磁盘读写
    if req.de_click_enabled {
        on_progress(70, "export_declick", "正在执行高通降噪与去口水音瞬态修复...");
        let af = if req.de_click_strength == "strong" {
            "highpass=f=85,adeclick=w=55:o=75:a=2:t=1.6:b=2,equalizer=f=6200:t=q:w=2.4:g=-3.5"
        } else {
            "highpass=f=80,adeclick=w=45:o=75:a=2:t=2.2:b=2"
        };
        if let Ok(cleaned) = pipe_f32_through_ffmpeg_filter(&final_mix, af) {
            if !cleaned.is_empty() {
                final_mix = cleaned;
            }
        }
    }

    // =========================================================================
    // 全局母带级音量二次标准化 (Mastering Loudness Normalization to Target LUFS)
    // 多轨合并叠加、气口剪辑及垫乐融合后，再次全音频对齐至 -16.0 LUFS 广播母带标准，
    // 并应用 -1.0 dBTP 广播级峰值透明保护，杜绝任何有损编码过冲削波爆音。
    // =========================================================================
    if req.loudness_align_enabled {
        on_progress(78, "export_loudness", "正在执行 -16.0 LUFS 母带响度二次标准化...");
        match normalize_master_mix_loudness(&mut final_mix, req.target_lufs, -1.0) {
            Ok((meas_lufs, delta_db)) => {
                eprintln!(
                    "[render_master_podcast_mix] 最终合并成片二次音量标准化完成: 测量响度 {:.1} LUFS -> 目标 {:.1} LUFS (调整 {:+.1} dB, 预计成片 {:.1} LUFS)",
                    meas_lufs, req.target_lufs, delta_db, meas_lufs + delta_db
                );
            }
            Err(e) => {
                eprintln!("[render_master_podcast_mix] 二次标准化警告: {}", e);
            }
        }
    }

    let duration_ms = ((final_mix.len() as i64) * 1000) / (SAMPLE_RATE as i64);

    if req.output_path.to_lowercase().ends_with(".mp3") {
        on_progress(86, "export_encode", "正在编码输出 192kbps MP3 成片...");
        encode_mp3_from_f32_pipe(&final_mix, &req.output_path)?;
    } else {
        on_progress(86, "export_encode", "正在写入无损 WAV 成片...");
        write_wav_f32(&req.output_path, &final_mix)?;
    }

    Ok(RenderMixResponse {
        output_path: req.output_path.clone(),
        duration_ms,
        cold_open_duration_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::SpeakerTrackInput;

    #[test]
    fn test_gcc_phat_offset_detection() {
        let len = SAMPLE_RATE as usize * 4;
        let mut ref_sig = vec![0.0_f32; len];
        for i in 48000..96000 {
            let t = (i - 48000) as f32 / SAMPLE_RATE as f32;
            let chirp = (2.0 * PI * (140.0 + 260.0 * t) * t).sin();
            let env = (2.0 * PI * 7.3 * t).sin() * (2.0 * PI * 3.1 * t).cos();
            ref_sig[i] = chirp * env;
        }

        let shift_samples = (0.350 * SAMPLE_RATE as f32) as usize;
        let mut tgt_sig = vec![0.0_f32; len];
        for i in 48000..96000 {
            tgt_sig[i - shift_samples] = ref_sig[i];
        }

        let detected_ms = compute_gcc_phat_offset_ms(&ref_sig, &tgt_sig, 4);
        assert!(
            (detected_ms - 350).abs() <= 2,
            "Expected ~350ms offset, got {}ms",
            detected_ms
        );
    }

    #[test]
    fn test_equal_power_crossfade_preserves_continuity() {
        let mut left = vec![0.5_f32; 2400];
        let right = vec![0.5_f32; 2400];
        append_with_equal_power_crossfade(&mut left, &right, 480);
        assert_eq!(left.len(), 2400 + 2400 - 480);
        let mid_val = left[2400 - 240];
        assert!(mid_val > 0.65 && mid_val < 0.75);
    }

    #[test]
    fn test_zero_crossing_valley_snap() {
        let mut sig = vec![0.6_f32; 2000];
        sig[1019] = 0.01;
        sig[1020] = 0.00;
        sig[1021] = -0.01;
        let snapped = find_best_splice_index(&sig, 1000, 50);
        assert!((snapped as isize - 1020).abs() <= 2);
    }

    #[test]
    fn test_streaming_8khz_inspect_never_blocks_and_detects_vad() {
        let dir = std::env::temp_dir().join("podcraft_stream_test");
        let _ = fs::create_dir_all(&dir);
        let wav_path = dir.join("test_voice.wav").to_string_lossy().to_string();

        // Create a 3-second WAV with 1.0s speech + 1.0s silence + 1.0s speech
        let mut pcm = vec![0.0001_f32; (SAMPLE_RATE as usize) * 3];
        for i in 0..(SAMPLE_RATE as usize) {
            let t = i as f32 / SAMPLE_RATE as f32;
            pcm[i] = (2.0 * PI * 180.0 * t).sin() * 0.35;
            pcm[(SAMPLE_RATE as usize) * 2 + i] = (2.0 * PI * 220.0 * t).sin() * 0.35;
        }
        write_wav_f32(&wav_path, &pcm).expect("Write test wav");

        let inspected = inspect_and_align_project(&InspectProjectRequest {
            recording_mode: "same_room_sync".into(),
            work_dir: dir.to_string_lossy().to_string(),
            tracks: vec![SpeakerTrackInput {
                id: "t1".into(),
                name: "Speaker1".into(),
                role: "host".into(),
                color: "#3b82f6".into(),
                file_path: wav_path,
                is_ref: false,
            }],
        })
        .expect("Streaming inspect should succeed");

        assert_eq!(inspected.len(), 1);
        assert!((inspected[0].duration_ms - 3000).abs() <= 150);
        assert!(inspected[0].detected_segments.len() >= 2);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_master_mix_loudness_normalization_and_limiting() {
        // 创建一个偏低音量（例如 -26 LUFS）的测试信号，持续 2.0s
        let len = (SAMPLE_RATE as usize) * 2;
        let mut pcm = vec![0.0_f32; len];
        for i in 0..len {
            let t = i as f32 / SAMPLE_RATE as f32;
            // 产生一个 440Hz 正弦波，初始振幅较小
            pcm[i] = (2.0 * PI * 440.0 * t).sin() * 0.08;
        }

        // 执行合并二次音量标准化，目标 -16.0 LUFS，天花板 -1.0 dBTP
        let (initial_lufs, delta_db) =
            normalize_master_mix_loudness(&mut pcm, -16.0, -1.0).expect("Normalizing should succeed");

        assert!(initial_lufs < -20.0, "Initial LUFS should be quiet (~-25 LUFS)");
        assert!(delta_db > 5.0, "Delta gain should be positive boost");

        // 校验标准化后所有采样点绝不超过 -1.0 dBTP (0.89125)
        let ceiling_linear = db_to_linear(-1.0);
        let max_val = pcm.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
        assert!(
            max_val <= ceiling_linear + 1e-4,
            "Max peak ({}) must not exceed ceiling ({})",
            max_val,
            ceiling_linear
        );

        let final_lufs = measure_integrated_lufs(&pcm);
        assert!(
            (final_lufs - (-16.0)).abs() <= 0.4,
            "Final LUFS ({}) should match -16.0 LUFS",
            final_lufs
        );
    }

    #[test]
    fn test_high_crest_factor_speech_reaches_minus_16_lufs() {
        // 模拟真实人声播客：整体响度偏轻 (~-26 LUFS)，但中间有 -2 dBFS (0.78) 的瞬态尖峰
        let len = (SAMPLE_RATE as usize) * 3;
        let mut pcm = vec![0.0_f32; len];
        for i in 0..len {
            let t = i as f32 / SAMPLE_RATE as f32;
            pcm[i] = (2.0 * PI * 320.0 * t).sin() * 0.06;
        }
        // 在 1.0s 和 2.0s 处加入 20ms 瞬态尖峰 (0.78)
        for offset in [SAMPLE_RATE as usize, (SAMPLE_RATE as usize) * 2] {
            for k in 0..960 {
                let t = k as f32 / SAMPLE_RATE as f32;
                pcm[offset + k] = (2.0 * PI * 1200.0 * t).sin() * 0.78;
            }
        }

        normalize_master_mix_loudness(&mut pcm, -16.0, -1.0).expect("Normalizing should succeed");

        let ceiling_linear = db_to_linear(-1.0);
        let max_val = pcm.iter().fold(0.0_f32, |acc, &s| acc.max(s.abs()));
        assert!(
            max_val <= ceiling_linear + 1e-4,
            "Max peak ({}) must not exceed ceiling ({})",
            max_val,
            ceiling_linear
        );

        let final_lufs = measure_integrated_lufs(&pcm);
        assert!(
            (final_lufs - (-16.0)).abs() <= 0.4,
            "High crest-factor speech final LUFS ({}) must still reach -16.0 LUFS",
            final_lufs
        );
    }

    #[test]
    fn test_streaming_8khz_gated_lufs_and_18db_headroom() {
        let dir = std::env::temp_dir().join("podcraft_lufs_8k_test");
        let _ = fs::create_dir_all(&dir);
        let loud_wav = dir.join("loud.wav").to_string_lossy().to_string();
        let quiet_wav = dir.join("quiet.wav").to_string_lossy().to_string();

        let sr = SAMPLE_RATE as usize;
        // 4 seconds total: 1.5s speech + 2.5s low room bleed (-40 dBFS)
        let mut loud_pcm = vec![0.0_f32; sr * 4];
        let mut quiet_pcm = vec![0.0_f32; sr * 4];
        for i in 0..(sr * 4) {
            let t = i as f32 / SAMPLE_RATE as f32;
            if i < (sr * 3) / 2 {
                loud_pcm[i] = (2.0 * PI * 400.0 * t).sin() * 0.25;
                quiet_pcm[i] = (2.0 * PI * 400.0 * t).sin() * 0.04; // ~-15.9 dB quieter
            } else {
                loud_pcm[i] = (2.0 * PI * 150.0 * t).sin() * 0.002;
                quiet_pcm[i] = (2.0 * PI * 150.0 * t).sin() * 0.002;
            }
        }
        write_wav_f32(&loud_wav, &loud_pcm).expect("Write loud wav");
        write_wav_f32(&quiet_wav, &quiet_pcm).expect("Write quiet wav");

        let inspected = inspect_and_align_project(&InspectProjectRequest {
            recording_mode: "same_room_sync".into(),
            work_dir: dir.to_string_lossy().to_string(),
            tracks: vec![
                SpeakerTrackInput {
                    id: "loud".into(),
                    name: "Loud".into(),
                    role: "host".into(),
                    color: "#3b82f6".into(),
                    file_path: loud_wav,
                    is_ref: false,
                },
                SpeakerTrackInput {
                    id: "quiet".into(),
                    name: "Quiet".into(),
                    role: "guest".into(),
                    color: "#10b981".into(),
                    file_path: quiet_wav,
                    is_ref: false,
                },
            ],
        })
        .expect("Inspect should succeed");

        let lufs_diff = inspected[0].measured_lufs - inspected[1].measured_lufs;
        assert!(
            (lufs_diff - 15.9).abs() <= 1.0,
            "Expected ~15.9 dB LUFS diff, got {} (loud={}, quiet={})",
            lufs_diff,
            inspected[0].measured_lufs,
            inspected[1].measured_lufs
        );
        assert!(
            inspected[1].auto_gain_db > 14.0 && inspected[1].auto_gain_db <= 18.0,
            "Expected quiet track auto_gain_db > 14 and <= 18, got {}",
            inspected[1].auto_gain_db
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_buffered_wav_roundtrip() {
        let dir = std::env::temp_dir().join(format!("podcraft_wav_rt_{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        let wav_path = dir.join("roundtrip.wav").to_string_lossy().to_string();

        let src: Vec<f32> = (0..4800)
            .map(|i| 0.35 * (2.0 * PI * 440.0 * (i as f32) / SAMPLE_RATE as f32).sin())
            .collect();
        write_wav_f32(&wav_path, &src).expect("write_wav_f32 should succeed");
        let loaded = load_audio_48k_mono_f32(&wav_path).expect("load_audio_48k_mono_f32 should succeed");

        assert_eq!(loaded.len(), src.len());
        let max_err = src
            .iter()
            .zip(loaded.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f32, f32::max);
        assert!(max_err < 0.0005, "WAV roundtrip max error too high: {}", max_err);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_interval_frame_mask_equivalence() {
        let intervals = vec![(120_i64, 350_i64), (1000_i64, 1020_i64)];
        let n_frames = 150;
        let pre = 100_i64;
        let post = 200_i64;
        let mask = build_interval_frame_mask(intervals.iter().copied(), n_frames, 10, pre, post);

        for (idx, &hit) in mask.iter().enumerate() {
            let t_ms = (idx as i64) * 10;
            let expected = intervals
                .iter()
                .any(|&(s, e)| t_ms >= s - pre && t_ms <= e + post);
            assert_eq!(hit, expected, "Mismatch at frame {} (t_ms={})", idx, t_ms);
        }
    }

    #[test]
    fn test_pcm_bleed_similarity_distinguishes_crosstalk_from_distinct_speech() {
        let len = 1440usize; // 30ms @ 48kHz
        let mut dom = vec![0.0_f32; len];
        let mut bleed = vec![0.0_f32; len];
        let mut distinct = vec![0.0_f32; len];
        let delay = 144usize; // 3ms delay

        for i in 0..len {
            let t = i as f32 / SAMPLE_RATE as f32;
            let env = 0.5 + 0.5 * (2.0 * PI * 40.0 * t).sin();
            dom[i] = env * ((2.0 * PI * 220.0 * t).sin() * 0.6 + (2.0 * PI * 440.0 * t).sin() * 0.4);
            let env_dist = 0.5 + 0.5 * (2.0 * PI * 65.0 * t + 1.2).cos();
            distinct[i] =
                env_dist * ((2.0 * PI * 610.0 * t + 0.7).sin() * 0.55 + (2.0 * PI * 930.0 * t).cos() * 0.35);
        }
        for i in delay..len {
            bleed[i] = dom[i - delay] * 0.65;
        }

        let sim_bleed = compute_pcm_bleed_similarity(&dom, &bleed);
        assert!(
            sim_bleed.is_similar_bleed,
            "expected delayed loud bleed to be detected as similar, got {:?}",
            sim_bleed
        );

        let sim_distinct = compute_pcm_bleed_similarity(&dom, &distinct);
        assert!(
            !sim_distinct.is_similar_bleed,
            "expected distinct speaker signal not to be flagged as bleed, got {:?}",
            sim_distinct
        );
    }
}
