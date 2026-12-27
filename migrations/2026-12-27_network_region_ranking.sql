ALTER TABLE playback_feedback_events ADD COLUMN network_region TEXT;

CREATE INDEX IF NOT EXISTS idx_playback_feedback_region_source_time
ON playback_feedback_events(network_region, source_key, recorded_at DESC);
