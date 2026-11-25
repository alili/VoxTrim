use crate::models::{EdlKeepSegment, TrackInspectionResult};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReaperRequest {
    pub output_rpp_path: String,
    pub project_title: String,
    pub tracks: Vec<TrackInspectionResult>,
    pub keep_segments: Vec<EdlKeepSegment>,
}

pub fn export_reaper_rpp(req: &ExportReaperRequest) -> Result<String, String> {
    if let Some(parent) = Path::new(&req.output_rpp_path).parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    let mut rpp = String::new();
    rpp.push_str("<REAPER_PROJECT 0.1 \"7.0\" 1730000000\n");
    rpp.push_str("  SAMPLERATE 48000 0 0\n");

    for tr in req.tracks.iter().filter(|t| !t.is_ref) {
        rpp.push_str("  <TRACK\n");
        rpp.push_str(&format!("    NAME \"{} ({})\"\n", tr.name, tr.role));
        let vol_linear = 10.0_f64.powf(tr.auto_gain_db / 20.0);
        rpp.push_str(&format!("    VOLPAN {:.4} 0 -1 -1 1\n", vol_linear));

        let mut timeline_pos_sec = 0.0_f64;
        for seg in &req.keep_segments {
            let src_start_sec = ((seg.source_start_ms - tr.sync_offset_ms).max(0) as f64) / 1000.0;
            let len_sec = ((seg.source_end_ms - seg.source_start_ms).max(10) as f64) / 1000.0;
            let xfade_sec = (seg.crossfade_ms.clamp(10, 80) as f64) / 1000.0;

            rpp.push_str("    <ITEM\n");
            rpp.push_str(&format!("      POSITION {:.4}\n", timeline_pos_sec));
            rpp.push_str(&format!("      LENGTH {:.4}\n", len_sec));
            rpp.push_str(&format!("      SOFFS {:.4}\n", src_start_sec));
            rpp.push_str(&format!("      FADEIN 1 {:.4} 0 1 0 0 0\n", xfade_sec));
            rpp.push_str(&format!("      FADEOUT 1 {:.4} 0 1 0 0 0\n", xfade_sec));
            rpp.push_str("      <SOURCE WAVE\n");
            rpp.push_str(&format!("        FILE \"{}\"\n", tr.normalized_wav_path));
            rpp.push_str("      >\n");
            rpp.push_str("    >\n");

            timeline_pos_sec += len_sec + (seg.pause_after_ms.max(0) as f64) / 1000.0;
        }

        rpp.push_str("  >\n");
    }

    rpp.push_str(">\n");
    fs::write(&req.output_rpp_path, rpp).map_err(|e| e.to_string())?;
    Ok(req.output_rpp_path.clone())
}
